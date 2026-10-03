import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import http from "node:http";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = await mkdtemp(join(tmpdir(), "sb-lifecycle-stress-"));
const profile = join(directory, "profile");
const output = join(project, "test-results/lifecycle-stress-results.json");
const workBudgetMs = 240000;
const operationTimeoutMs = 15000;
const launchTimeoutMs = 35000;
const shutdownTimeoutMs = 15000;
const forcedExitWaitMs = 2000;
const deadline = Date.now() + workBudgetMs;
const report = {
  success: false, cycles: [], completed: [], pageErrors: [], cleanupErrors: [], shutdownOutcomes: [],
  deadlinePolicy: {
    workBudgetMs, maximumTimedOperationMs: launchTimeoutMs, maximumShutdownAndForcedCleanupMs: shutdownTimeoutMs + 2 * forcedExitWaitMs,
    enforcement: "Cooperative checks before operations and poll iterations; an active timed operation and shutdown may extend wall time. Artifact writes and filesystem cleanup are outside the work budget.",
  },
};
let app, page, privatePage, origin, interrupted = false;
let normalWindowId, normalTabId, normalGuestId, privateGuestId;
let profileSafeToRemove = true;
const interrupt = () => { interrupted = true; };
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);

const server = http.createServer((request, response) => {
  const path = new URL(request.url, "http://127.0.0.1").pathname;
  response.setHeader("Cache-Control", "no-store");
  if (path === "/favicon.ico") { response.writeHead(404); response.end(); return; }
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(`<title>Lifecycle ${path}</title><body style="margin:0;padding:16px"><h1>Lifecycle ${path}</h1><input id="draft"><button id="ready">Ready</button></body>`);
});

async function timed(promise, label, timeout = operationTimeoutMs) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} exceeded ${timeout}ms`)), timeout);
    })]);
  } finally { clearTimeout(timer); }
}

function checkDeadline() {
  if (interrupted) throw new Error("Lifecycle stress interrupted");
  if (Date.now() >= deadline) throw new Error(`Lifecycle stress exceeded its four-minute cooperative work budget; active operations may take up to ${launchTimeoutMs}ms and shutdown up to ${shutdownTimeoutMs + 2 * forcedExitWaitMs}ms beyond it`);
}

async function wait(label, predicate, timeout = 20000) {
  const end = Math.min(deadline, Date.now() + timeout);
  while (Date.now() < end) {
    checkDeadline();
    const value = await predicate();
    if (value) return value;
    await delay(50);
  }
  checkDeadline();
  throw new Error(`${label} timed out`);
}

function evaluate(work, argument) {
  checkDeadline();
  return timed(app.evaluate(work, argument), "Main-process probe");
}

function invoke(action, payload, target = page) {
  checkDeadline();
  return timed(target.evaluate(({ action, payload }) => window.pixel.invoke(action, payload), { action, payload }), `IPC ${action}`);
}

const state = (target = page) => invoke("state:get", undefined, target);
const guestEval = (id, expression) => evaluate(({ webContents }, { id, expression }) => {
  const guest = webContents.fromId(id);
  if (!guest || guest.isDestroyed()) throw new Error(`Guest ${id} is unavailable`);
  return guest.executeJavaScript(expression);
}, { id, expression });

async function snapshot() {
  const value = await evaluate(({ BrowserWindow, webContents }) => ({
    webContents: webContents.getAllWebContents().filter(contents => !contents.isDestroyed()).map(contents => ({ id: contents.id, url: contents.getURL(), type: contents.getType() })).sort((a, b) => a.id - b.id),
    windows: BrowserWindow.getAllWindows().filter(window => !window.isDestroyed()).map(window => ({
      id: window.id, bounds: window.getBounds(), contentSize: window.getContentSize(),
      views: window.contentView.children.map(view => ({ webContentsId: view.webContents && !view.webContents.isDestroyed() ? view.webContents.id : null, bounds: view.getBounds(), visible: view.getVisible() })),
    })).sort((a, b) => a.id - b.id),
  }));
  report.lastSnapshot = value;
  return value;
}

const identifiers = value => JSON.stringify({ webContents: value.webContents.map(contents => contents.id), windows: value.windows.map(window => ({ id: window.id, views: window.views.map(view => view.webContentsId).sort((a, b) => (a ?? -1) - (b ?? -1)) })) });

async function exactBaseline(baseline, retired, label) {
  let matches = 0;
  return wait(label, async () => {
    const current = await snapshot();
    const absent = [...retired].every(id => !current.webContents.some(contents => contents.id === id));
    matches = absent && identifiers(current) === identifiers(baseline) ? matches + 1 : 0;
    return matches >= 3 ? current : false;
  });
}

async function loaded(tabs, target = page) {
  await wait("All requested guest documents loaded", async () => {
    const current = await state(target);
    return tabs.every(expected => {
      const tab = current.tabs.find(tab_ => tab_.id === expected.id);
      return tab && tab.url === expected.url && !tab.loading && !tab.error && tab.title === `Lifecycle ${new URL(expected.url).pathname}`;
    });
  });
}

async function guestIds(tabs) {
  return wait("Guest WebContents identities available", async () => {
    const current = await snapshot();
    const values = tabs.map(tab => current.webContents.find(contents => contents.url === tab.url)?.id);
    return values.every(Number.isInteger) ? values : false;
  });
}

const storage = id => guestEval(id, "({cookie:document.cookie,storage:localStorage.getItem('lifecycleSession')})");
const writeMarker = (id, marker, persistent = false) => guestEval(id, `(() => { const marker = ${JSON.stringify(marker)}; document.cookie = 'lifecycleSession=' + encodeURIComponent(marker) + ';SameSite=Lax' + (${JSON.stringify(persistent)} ? ';Max-Age=3600' : ''); localStorage.setItem('lifecycleSession', marker); return true; })()`);

async function verifySentinels() {
  assert.deepEqual(await storage(normalGuestId), { cookie: "lifecycleSession=normal", storage: "normal" });
  if (privateGuestId) assert.deepEqual(await storage(privateGuestId), { cookie: "lifecycleSession=private", storage: "private" });
}

async function launch() {
  checkDeadline();
  app = await timed(electron.launch({ args: [project], chromiumSandbox: true, timeout: 30000, env: { ...process.env, PIXEL_USER_DATA: profile } }), "Electron launch", launchTimeoutMs);
  page = await wait("Normal browser interface available", () => app.context().pages().find(candidate => candidate.url() === "pixel-app://ui/index.html"));
  await timed(page.waitForFunction(() => !!window.pixel), "Browser bridge initialization");
  page.on("pageerror", error => report.pageErrors.push(error.message));
}

async function closeApplication(phase = "final-cleanup") {
  if (!app) return;
  const owned = app;
  const child = owned.process();
  app = undefined;
  const started = Date.now();
  const outcome = { phase, rootPid: child.pid, method: "app.quit through Playwright", forcedCleanup: false, signalAttempts: [], descendantExitVerified: false };
  report.shutdownOutcomes.push(outcome);
  let closeError;
  try {
    try { await timed(owned.close(), "Browser shutdown", shutdownTimeoutMs); }
    catch (error) { closeError = error; }
    if (child.exitCode === null && child.signalCode === null) {
      outcome.forcedCleanup = true;
      profileSafeToRemove = false;
      report.profileRetentionReason = "Forced root cleanup; descendant exits were not verified";
      outcome.signalAttempts.push({ signal: "SIGTERM", sent: child.kill("SIGTERM") });
      const end = Date.now() + forcedExitWaitMs;
      while (child.exitCode === null && child.signalCode === null && Date.now() < end) await delay(50);
      if (child.exitCode === null && child.signalCode === null) {
        outcome.signalAttempts.push({ signal: "SIGKILL", sent: child.kill("SIGKILL") });
      }
      const killedDeadline = Date.now() + forcedExitWaitMs;
      while (child.exitCode === null && child.signalCode === null && Date.now() < killedDeadline) await delay(50);
      closeError ??= new Error("Browser required forced root cleanup; temporary profile retained because descendant exits were not verified");
    }
    if (child.exitCode === null && child.signalCode === null) {
      profileSafeToRemove = false;
      throw new Error("Owned browser exit could not be verified; temporary profile retained");
    }
    if (child.exitCode !== 0 || child.signalCode !== null) closeError ??= new Error(`Browser did not shut down normally: exitCode=${child.exitCode}, signal=${child.signalCode}`);
    if (closeError) throw closeError;
  } catch (error) {
    outcome.error = error.message;
    throw error;
  } finally {
    outcome.exitCode = child.exitCode;
    outcome.signalCode = child.signalCode;
    outcome.rootExitVerified = child.exitCode !== null || child.signalCode !== null;
    outcome.normalExitVerified = child.exitCode === 0 && child.signalCode === null && !outcome.forcedCleanup && !outcome.error;
    outcome.elapsedMs = Date.now() - started;
  }
}

async function check(name, work) {
  checkDeadline();
  console.log("RUN", name);
  await work();
  report.completed.push(name);
  console.log("PASS", name);
}

let failure;
try {
  await mkdir(join(profile, "browser"), { recursive: true });
  await writeFile(join(profile, "browser/shortcuts.json"), "[]");
  await new Promise((resolve_, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve_); });
  origin = "http://127.0.0.1:" + server.address().port;
  await launch();
  await invoke("settings:save", { tabSleep: false, startup: "restore" });
  await invoke("navigate", { input: origin + "/normal-sentinel" });
  let current = await state();
  normalWindowId = current.windowId;
  normalTabId = current.activeTabId;
  await loaded([{ id: normalTabId, url: origin + "/normal-sentinel" }]);
  [normalGuestId] = await guestIds([{ url: origin + "/normal-sentinel" }]);
  await writeMarker(normalGuestId, "normal", true);
  const normalBaseline = await snapshot();
  report.normalBaseline = normalBaseline;
  report.runtimeVersions = await evaluate(() => ({ electron: process.versions.electron, chromium: process.versions.chrome, node: process.versions.node }));

  await invoke("window:new", { private: true, url: origin + "/private-sentinel" });
  privatePage = await wait("Private browser interface available", () => app.context().pages().find(candidate => candidate !== page && candidate.url() === "pixel-app://ui/index.html"));
  await timed(privatePage.waitForFunction(() => !!window.pixel), "Private bridge initialization");
  privatePage.on("pageerror", error => report.pageErrors.push(error.message));
  const privateState = await state(privatePage);
  assert.equal(privateState.private, true);
  await loaded([{ id: privateState.activeTabId, url: origin + "/private-sentinel" }], privatePage);
  [privateGuestId] = await guestIds([{ url: origin + "/private-sentinel" }]);
  assert.deepEqual(await storage(privateGuestId), { cookie: "", storage: null });
  await writeMarker(privateGuestId, "private");
  await verifySentinels();
  await delay(250);
  const baseline = await snapshot();
  report.baselineWithPrivateWindow = baseline;
  const originalBounds = baseline.windows.find(window => window.id === normalWindowId).bounds;

  for (let cycle = 1; cycle <= 3; cycle++) {
    await check(`cycle ${cycle}: 20 background guests, replacement views, session retention and exact destruction`, async () => {
      const tabs = [], retired = new Set();
      const result = { cycle, requestedTabs: 20, temporaryTabs: 5, sleepWakeTabs: 4, initialGuestIds: [], replacementGuestIds: [] };
      report.cycles.push(result);
      for (let index = 0; index < 20; index++) {
        const url = `${origin}/cycle-${cycle}/tab-${index}`;
        const temporary = index % 4 === 0;
        await invoke("tab:new", { url, background: true, temporary });
        current = await state();
        const tab = current.tabs.find(tab_ => tab_.url === url);
        assert.ok(tab);
        assert.equal(tab.temporary, temporary);
        assert.equal(current.activeTabId, normalTabId);
        tabs.push({ id: tab.id, url, temporary, marker: `temporary-${cycle}-${index}` });
      }
      await loaded(tabs);
      const ids = await guestIds(tabs);
      result.initialGuestIds = ids;
      tabs.forEach((tab, index) => { tab.guestId = ids[index]; retired.add(ids[index]); });
      assert.equal(new Set(ids).size, 20);
      for (const tab of tabs) {
        if (tab.temporary) {
          assert.deepEqual(await storage(tab.guestId), { cookie: "", storage: null });
          await writeMarker(tab.guestId, tab.marker);
        } else assert.deepEqual(await storage(tab.guestId), { cookie: "lifecycleSession=normal", storage: "normal" });
      }
      await evaluate(({ BrowserWindow }, { id, width, height }) => BrowserWindow.fromId(id).setSize(width, height), { id: normalWindowId, width: 850 + cycle * 100, height: 600 + cycle * 50 });
      await wait("Hidden guest geometry follows window resize", async () => {
        const viewState = (await snapshot()).windows.find(window => window.id === normalWindowId);
        const active = viewState.views.find(view => view.webContentsId === normalGuestId);
        if (!active || active.bounds.width !== viewState.contentSize[0]) return false;
        return tabs.every(tab => {
          const view = viewState.views.find(view_ => view_.webContentsId === tab.guestId);
          return view && !view.visible && JSON.stringify(view.bounds) === JSON.stringify(active.bounds);
        });
      });
      for (const index of [0, 1, 4, 5]) {
        const tab = tabs[index];
        const originalGuestId = tab.guestId;
        await invoke("tab:sleep", { id: tab.id });
        await wait("Sleeping guest releases its original WebContents and view", async () => {
          const sleeping = (await state()).tabs.find(tab_ => tab_.id === tab.id);
          const value = await snapshot();
          return sleeping?.sleeping && !value.webContents.some(contents => contents.id === originalGuestId) && !value.windows.some(window => window.views.some(view => view.webContentsId === originalGuestId));
        });
        await invoke("tab:wake", { id: tab.id });
        await loaded([tab]);
        [tab.guestId] = await guestIds([tab]);
        assert.notEqual(tab.guestId, originalGuestId);
        retired.add(tab.guestId);
        result.replacementGuestIds.push(tab.guestId);
        const marker = tab.temporary ? tab.marker : "normal";
        assert.deepEqual(await storage(tab.guestId), { cookie: `lifecycleSession=${marker}`, storage: marker });
        assert.equal((await state()).activeTabId, normalTabId);
        const window = (await snapshot()).windows.find(window_ => window_.id === normalWindowId);
        const replacement = window.views.find(view => view.webContentsId === tab.guestId);
        assert.ok(replacement);
        assert.equal(replacement.visible, false);
        assert.deepEqual(replacement.bounds, window.views.find(view => view.webContentsId === normalGuestId).bounds);
      }
      if (cycle === 2) {
        const victim = tabs[8];
        result.crashDocumentBeforeInjection = await guestEval(victim.guestId, "({readyState:document.readyState,title:document.title,href:location.href,hasControls:!!document.querySelector('#ready')})");
        assert.equal(result.crashDocumentBeforeInjection.readyState, "complete");
        assert.equal(result.crashDocumentBeforeInjection.href, victim.url);
        assert.equal(result.crashDocumentBeforeInjection.hasControls, true);
        try {
          await evaluate(({ webContents }, { id, url }) => {
            const guest = webContents.fromId(id);
            if (!guest || guest.isDestroyed() || guest.getURL() !== url) throw new Error("Crash fixture WebContents identity or URL changed");
            const read = () => guest.isDestroyed() ? { id, isDestroyed: true } : {
              id, osProcessId: guest.getOSProcessId(), type: guest.getType(), url: guest.getURL(), isDestroyed: false, isCrashed: guest.isCrashed(), isLoading: guest.isLoading(),
            };
            const probe = {
              before: read(), events: [],
              peers: webContents.getAllWebContents().filter(contents => !contents.isDestroyed()).map(contents => ({ id: contents.id, osProcessId: contents.getOSProcessId(), url: contents.getURL() })),
            };
            globalThis.__lifecycleCrashProbe = probe;
            globalThis.__lifecycleCrashRead = read;
            const record = (event, details) => { if (probe.events.length < 64) probe.events.push({ event, details, observedAtUTC: new Date().toISOString(), contents: read() }); };
            guest.on("render-process-gone", (_event, details) => record("render-process-gone", details));
            guest.on("did-fail-load", (_event, code, description, url, isMainFrame) => record("did-fail-load", { code, description, url, isMainFrame }));
            guest.on("destroyed", () => record("destroyed", {}));
            guest.on("did-start-loading", () => record("did-start-loading", {}));
            guest.on("did-stop-loading", () => record("did-stop-loading", {}));
            guest.on("did-finish-load", () => record("did-finish-load", {}));
            const pid = probe.before.osProcessId;
            probe.injection = { method: "SIGKILL to unique owned renderer", pid, webContentsId: id, url, identityRechecked: false, signalSent: false };
            try {
              if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || probe.peers.some(peer => peer.id !== id && peer.osProcessId === pid)) throw new Error("Crash fixture renderer PID is not a unique owned target");
              const readIdentity = targetPid => {
                if (!Number.isSafeInteger(targetPid) || targetPid <= 1) throw new Error("Crash fixture process identity is unavailable");
                const text = process.getBuiltinModule("node:fs").readFileSync(`/proc/${targetPid}/stat`, "utf8");
                const fields = text.slice(text.lastIndexOf(")") + 1).trim().split(/\s+/);
                const parentPid = Number(fields[1]);
                const startTimeTicks = Number(fields[19]);
                if (Number(text.slice(0, text.indexOf("("))) !== targetPid || fields.length < 20 || ["Z", "X"].includes(fields[0]) ||
                    !Number.isSafeInteger(parentPid) || parentPid < 1 || !Number.isSafeInteger(startTimeTicks) || startTimeTicks < 0) throw new Error("Crash fixture process identity is unavailable");
                return { pid: targetPid, parentPid, startTimeTicks };
              };
              const root = readIdentity(process.pid), ancestry = [], seen = new Set();
              let ancestorPid = pid;
              for (let depth = 0; depth < 64; depth++) {
                if (seen.has(ancestorPid)) throw new Error("Crash fixture process ancestry contains a cycle");
                seen.add(ancestorPid);
                const identity = readIdentity(ancestorPid);
                ancestry.push(identity);
                if (identity.pid === root.pid) break;
                ancestorPid = identity.parentPid;
              }
              if (ancestry.at(-1)?.pid !== root.pid) throw new Error("Crash fixture renderer does not descend from this Electron process");
              const startTimeTicks = ancestry[0].startTimeTicks;
              Object.assign(probe.injection, { startTimeTicks, ancestry });
              if (webContents.fromId(id) !== guest || guest.isDestroyed() || guest.getURL() !== url || guest.getOSProcessId() !== pid || guest.isCrashed() ||
                  webContents.getAllWebContents().some(contents => !contents.isDestroyed() && contents.id !== id && contents.getOSProcessId() === pid)) {
                throw new Error("Crash fixture renderer ownership changed before injection");
              }
              for (const identity of [...ancestry, root]) {
                const current = readIdentity(identity.pid);
                if (current.parentPid !== identity.parentPid || current.startTimeTicks !== identity.startTimeTicks) throw new Error("Crash fixture process ancestry changed before injection");
              }
              const target = readIdentity(pid);
              if (target.parentPid !== ancestry[0].parentPid || target.startTimeTicks !== startTimeTicks) throw new Error("Crash fixture renderer PID changed before injection");
              probe.injection.identityRechecked = true;
              probe.injection.signalSent = process.kill(pid, "SIGKILL");
              probe.afterCall = read();
            } catch (error) {
              probe.injection.error = error.message;
              throw error;
            }
          }, { id: victim.guestId, url: victim.url });
        } catch (error) {
          try { result.crashProbe = await evaluate(() => ({ ...globalThis.__lifecycleCrashProbe, current: globalThis.__lifecycleCrashRead?.() })); }
          catch (probeError) { result.crashProbeReadError = probeError.message; }
          throw error;
        }
        await wait("Temporary guest crash becomes a recoverable error", async () => {
          result.crashFinalTabState = (await state()).tabs.find(tab => tab.id === victim.id) ?? null;
          result.crashProbe = await evaluate(() => ({ ...globalThis.__lifecycleCrashProbe, current: globalThis.__lifecycleCrashRead() }));
          return result.crashFinalTabState?.error?.code === "PAGE_CRASHED" && result.crashProbe.events.some(event => event.event === "render-process-gone");
        });
        assert.ok((await state()).tabs.filter(tab => tab.id !== victim.id).every(tab => !tab.error));
        await invoke("tab:activate", { id: victim.id });
        await invoke("navigate", { input: victim.url });
        await loaded([victim]);
        [victim.guestId] = await guestIds([victim]);
        retired.add(victim.guestId);
        assert.deepEqual(await storage(victim.guestId), { cookie: `lifecycleSession=${victim.marker}`, storage: victim.marker });
        await invoke("tab:activate", { id: normalTabId });
        result.crashRecovered = true;
      }
      await verifySentinels();
      for (const tab of tabs) await invoke("tab:close", { id: tab.id });
      await evaluate(({ BrowserWindow }, { id, width, height }) => BrowserWindow.fromId(id).setSize(width, height), { id: normalWindowId, width: originalBounds.width, height: originalBounds.height });
      result.settledAfterClose = await exactBaseline(baseline, retired, "Closed cohort leaves no orphan WebContents or views");
      assert.equal((await state()).tabs.length, 1);
      await verifySentinels();
    });
  }

  await check("normal shutdown and restart restore normal tabs while excluding Temp and private guests", async () => {
    const restoreURL = origin + "/normal-restored";
    const temporaryURL = origin + "/temporary-not-restored";
    await invoke("tab:new", { url: restoreURL, background: true });
    await invoke("tab:new", { url: temporaryURL, background: true, temporary: true });
    current = await state();
    await loaded(current.tabs.filter(tab => tab.url === restoreURL || tab.url === temporaryURL));
    await closeApplication("restart");
    await launch();
    await wait("Only normal session tabs restore", async () => {
      current = await state();
      return current.tabs.length === 2 && current.tabs.every(tab => !tab.temporary && !tab.sleeping) && current.tabs.some(tab => tab.url === restoreURL);
    });
    assert.equal(current.private, false);
    assert.deepEqual(current.tabs.map(tab => tab.url).sort(), [origin + "/normal-sentinel", restoreURL].sort());
    await loaded(current.tabs);
    [normalGuestId] = await guestIds([{ url: origin + "/normal-sentinel" }]);
    privateGuestId = undefined;
    await verifySentinels();
    const restored = await snapshot();
    assert.equal(restored.windows.length, 1);
    assert.equal(restored.webContents.length, normalBaseline.webContents.length + 1);
    assert.equal(restored.windows[0].views.length, normalBaseline.windows[0].views.length + 1);
    assert.ok(!restored.webContents.some(contents => contents.url === temporaryURL || contents.url === origin + "/private-sentinel"));
    report.restored = restored;
  });
  assert.deepEqual(report.pageErrors, []);
  report.success = true;
} catch (error) {
  failure = error;
  report.error = error.message;
} finally {
  try { await closeApplication(); }
  catch (error) { report.cleanupErrors.push(error.message); report.success = false; failure ??= error; }
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve_ => server.close(resolve_));
  report.temporaryProfileRemoved = false;
  if (profileSafeToRemove) {
    try { await rm(directory, { recursive: true, force: true }); report.temporaryProfileRemoved = true; }
    catch (error) { report.cleanupErrors.push(error.message); report.success = false; failure ??= error; }
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  process.removeListener("SIGINT", interrupt);
  process.removeListener("SIGTERM", interrupt);
}
if (failure) throw failure;
console.log("PASS 60 background guests across 3 lifecycle cycles and normal-only session restart");
