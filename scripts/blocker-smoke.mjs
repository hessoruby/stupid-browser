import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";

const profile = await mkdtemp(join(tmpdir(), "sb-blocker-runtime-"));
await mkdir(join(profile, "browser"));
await writeFile(join(profile, "browser/shortcuts.json"), "[]");
await mkdir("test-results/blocker", { recursive: true });
const completed = [], errors = [];
let app, page, port;
const received = [];
const fixture = http.createServer((request, response) => {
  received.push({ host: request.headers.host, path: request.url });
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Content-Type", "text/html");
  if (request.url === "/ad.js") { response.setHeader("Content-Type", "text/javascript"); response.end("window.__adExecuted=true"); return; }
  if (request.url === "/analytics.js") { response.setHeader("Content-Type", "text/javascript"); response.end("window.__trackerExecuted=true"); return; }
  if (request.url === "/ordinary.js") { response.setHeader("Content-Type", "text/javascript"); response.end("window.__ordinaryExecuted=true"); return; }
  if (request.url === "/file") { response.setHeader("Content-Disposition", 'attachment; filename="blocker-fixture.txt"'); response.end("DOWNLOAD WITH BLOCKER"); return; }
  if (request.url === "/oauth") { response.end('<title>OAuth fixture</title><script>opener?.postMessage("oauth-ok","*")</script>'); return; }
  const ad = `http://ads.doubleclick.net:${port}/ad.js`, tracker = `http://sb-fixture.scorecardresearch.com:${port}/analytics.js`;
  response.end(`<title>Blocker fixture</title><h1>Working page</h1><input id="upload" type="file"><a href="/file">Download</a><script src="/ordinary.js"></script>${request.url === "/clean" ? "" : `<script src="${ad}"></script><script src="${tracker}"></script>`}`);
});
await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
port = fixture.address().port;
const origin = `http://sb-blocker.example:${port}`;
const invoke = (action, payload) => page.evaluate(({ action, payload }) => window.pixel.invoke(action, payload), { action, payload });
const state = () => invoke("state:get");
async function wait(check, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const result = await check(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 40)); }
  throw new Error("Blocker check timed out.");
}
async function check(name, run) { console.log("RUN", name); await run(); completed.push(name); console.log("PASS", name); }
async function guest(url) { return wait(() => app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(w => w.getURL() === url)?.id, url)); }
const evaluateGuest = (id, code) => app.evaluate(({ webContents }, { id, code }) => webContents.fromId(id).executeJavaScript(code, true), { id, code });
async function navigate(url) {
  await invoke("navigate", { input: url });
  await wait(async () => { const s = await state(), tab = s.tabs.find(t => t.id === s.activeTabId); return tab.url === new URL(url).href && !tab.loading; });
  if (url.startsWith("pixel:")) return;
  return guest(new URL(url).href);
}
async function launch() {
  const started = performance.now();
  app = await electron.launch({ args: [resolve("."), "--no-proxy-server", "--host-resolver-rules=MAP sb-blocker.example 127.0.0.1, MAP ads.doubleclick.net 127.0.0.1, MAP sb-fixture.scorecardresearch.com 127.0.0.1"],
    chromiumSandbox: true, env: { ...process.env, PIXEL_USER_DATA: profile } });
  page = await wait(() => app.context().pages().find(page => page.url() === "pixel-app://ui/index.html"));
  await page.waitForFunction(() => !!window.pixel);
  page.on("pageerror", error => errors.push(error.message));
  console.log("STARTUP_MS", Math.round(performance.now() - started));
}
try {
  await launch();
  let normalId;
  await check("balanced default blocks real EasyList ads and EasyPrivacy trackers before the server receives them", async () => {
    normalId = await navigate(origin + "/");
    await wait(async () => (await state()).blocker.total >= 2);
    const s = await state();
    assert.equal(s.blocker.mode, "balanced"); assert.equal(s.blocker.active, true);
    assert.ok(s.blocker.ads > 0); assert.ok(s.blocker.trackers > 0);
    assert.ok(!received.some(r => /doubleclick|scorecardresearch/.test(r.host)));
    assert.equal(await evaluateGuest(normalId, "!!window.__ordinaryExecuted && !window.__adExecuted && !window.__trackerExecuted"), true);
  });
  await check("shield panel displays working page counters and mode controls", async () => {
    await page.getByRole("button", { name: "Ad and tracker blocker", exact: true }).click();
    await page.getByRole("region", { name: "Ad blocker panel" }).waitFor();
    await page.getByText("BLOCKING: ON", { exact: true }).waitFor();
    await page.screenshot({ path: "test-results/blocker/panel.png" });
    await page.getByRole("button", { name: "CLOSE", exact: true }).click();
  });
  await check("site exception disables filtering, reloads and can be re-enabled", async () => {
    await invoke("blocker:site", { disabled: true });
    await wait(() => evaluateGuest(normalId, "!!window.__adExecuted && !!window.__trackerExecuted"));
    assert.equal((await state()).blocker.siteDisabled, true);
    await invoke("blocker:site", { disabled: false });
    await wait(async () => (await state()).blocker.total >= 2);
    assert.equal((await state()).blocker.active, true);
  });
  await check("counters reset for top-level navigation and same-document page changes", async () => {
    normalId = await navigate(origin + "/clean");
    assert.equal((await state()).blocker.total, 0);
    await evaluateGuest(normalId, "history.pushState({},'', '/clean?next=1');'changed'");
    assert.equal((await state()).blocker.total, 0);
  });
  await check("OFF mode leaves ordinary browsing functional and BALANCED can be restored", async () => {
    await invoke("blocker:configure", { mode: "off" });
    normalId = await navigate(origin + "/");
    assert.equal(await evaluateGuest(normalId, "!!window.__adExecuted && !!window.__trackerExecuted"), true);
    assert.equal((await state()).blocker.total, 0);
    await invoke("blocker:configure", { mode: "balanced" });
    await invoke("reload", {});
    await wait(async () => (await state()).blocker.total >= 2);
  });
  await check("normal, private and temp sessions block but private/temp exceptions do not persist", async () => {
    const normalPage = page, normalTab = (await state()).activeTabId;
    await invoke("window:new", { private: true, url: origin + "/" });
    page = await wait(() => app.context().pages().find(candidate => candidate !== normalPage && candidate.url() === "pixel-app://ui/index.html"));
    await page.waitForFunction(() => !!window.pixel);
    await wait(async () => (await state()).blocker.total >= 2);
    await invoke("blocker:site", { disabled: true });
    assert.ok((await state()).blocker.exceptions.includes("sb-blocker.example"));
    const privatePage = page; page = normalPage;
    assert.equal((await state()).blocker.exceptions.includes("sb-blocker.example"), false);
    await invoke("tab:new", { url: origin + "/", temporary: true });
    await wait(async () => (await state()).blocker.total >= 2);
    const tempTab = (await state()).activeTabId;
    await invoke("blocker:site", { disabled: true });
    await invoke("tab:activate", { id: normalTab });
    assert.equal((await state()).blocker.exceptions.includes("sb-blocker.example"), false);
    await invoke("tab:close", { id: tempTab });
    page = privatePage;
    await invoke("window:close").catch(error => { if (!privatePage.isClosed()) throw error; });
    await wait(() => privatePage.isClosed());
    page = normalPage;
    await wait(async () => !((await readFile(join(profile, "browser/blocker.json"), "utf8")).includes("sb-blocker.example")));
  });
  await check("STRICT list compilation, EasyList/EasyPrivacy toggles and settings exceptions work", async () => {
    await invoke("blocker:configure", { mode: "strict" });
    assert.equal((await state()).blocker.mode, "strict");
    await invoke("blocker:configure", { mode: "balanced", easyList: false, easyPrivacy: false });
    await navigate(origin + "/");
    assert.equal((await state()).blocker.total, 0);
    await invoke("blocker:configure", { easyList: true, easyPrivacy: true });
    await invoke("blocker:site", { disabled: true });
    await navigate("pixel://settings");
    await page.getByRole("heading", { name: "AD BLOCKER", exact: true }).waitFor();
    await page.getByText("sb-blocker.example", { exact: true }).waitFor();
    await page.getByRole("button", { name: "REMOVE", exact: true }).click();
    await wait(async () => !(await state()).blocker.exceptions.length);
  });
  await check("localhost compatibility, upload fields, downloads and OAuth popups remain functional", async () => {
    const local = `http://127.0.0.1:${port}/`;
    const id = await navigate(local);
    assert.equal((await state()).blocker.local, true);
    assert.equal(await evaluateGuest(id, "!!window.__adExecuted && !!window.__trackerExecuted"), true);
    assert.equal(await evaluateGuest(id, "document.querySelector('#upload').type"), "file");
    await invoke("settings:save", { downloadPath: profile });
    await evaluateGuest(id, "document.querySelector('a').click();'download'");
    await wait(async () => (await state()).downloads.some(d => d.state === "completed"));
    await evaluateGuest(id, `window.__oauth=false;addEventListener('message',e=>{if(e.data==='oauth-ok')window.__oauth=true;});window.open(${JSON.stringify(local.replace(/\/$/, "/oauth"))},'oauth');'popup'`);
    await wait(() => evaluateGuest(id, "window.__oauth"));
  });
  await check("new blocker IPC still rejects website callers and malformed payloads", async () => {
    const id = await navigate(origin + "/clean");
    assert.equal(await evaluateGuest(id, "typeof window.pixel+':'+typeof require+':'+typeof unlockBrowser"), "undefined:undefined:undefined");
    const reply = await app.evaluate(async ({ ipcMain, webContents }, id) => {
      const wc = webContents.fromId(id);
      return ipcMain._invokeHandlers.get("pixel:action")({ sender: wc, senderFrame: wc.mainFrame }, "blocker:configure", { mode: "off" });
    }, id);
    assert.equal(reply.ok, false);
    for (const payload of [{ mode: "evil" }, { script: "evil" }, { url: "https://evil.example/rules" }]) await assert.rejects(invoke("blocker:configure", payload));
  });
  if (process.env.PIXEL_TEST_FILTER_UPDATE === "1") await check("settings update button downloads, validates and compiles the live maintained lists", async () => {
    await navigate("pixel://settings");
    const previous = (await state()).blocker.lastUpdate;
    await page.getByRole("button", { name: "UPDATE FILTER LISTS", exact: true }).click();
    await wait(async () => (await state()).blocker.updating);
    await wait(async () => !(await state()).blocker.updating, 60000);
    const updated = (await state()).blocker;
    assert.ok(updated.lastUpdate > previous, updated.message);
    assert.equal(updated.message, "Filter lists updated.");
    await navigate(origin + "/");
    await wait(async () => (await state()).blocker.total >= 2);
  });
  await check("compiled cache survives restart without startup filter requests", async () => {
    await app.close();
    const cached = JSON.parse(await readFile(join(profile, "browser/filters/rules-3.json"), "utf8"));
    assert.ok(cached.dataHash); assert.ok(cached.updatedAt > 0);
    await launch();
    await navigate(origin + "/");
    await wait(async () => (await state()).blocker.total >= 2);
  });
  assert.deepEqual(errors, []);
  await writeFile("test-results/blocker/runtime.json", JSON.stringify({ passed: completed, errors }, null, 2));
} finally {
  if (app) await app.close().catch(() => {});
  await new Promise(resolve => fixture.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
