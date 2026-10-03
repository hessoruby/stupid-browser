import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import http from "node:http";

const profile = await mkdtemp(join(tmpdir(), "sb-background-viewport-"));
const resultPath = process.env.SB_VIEWPORT_RESULT || "test-results/background-viewport/results.json";
const observations = new Map(), passed = [], focusComparisons = [], resizeObservations = [];
let app, page, failure;
const cleanup = { rootExited: false, profileRemoved: false };
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  response.setHeader("Cache-Control", "no-store");
  if (url.pathname === "/beacon" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    const value = JSON.parse(body);
    const entries = observations.get(value.key) || [];
    entries.push(value);
    observations.set(value.key, entries);
    response.writeHead(204).end();
    return;
  }
  const key = url.pathname.slice(1), intolerant = key.includes("intolerant");
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(`<!doctype html><html><head><script>
    window.initialViewport={width:innerWidth,height:innerHeight,visibility:document.visibilityState};
    window.bootstrapSucceeded=${intolerant ? "innerWidth>0&&innerHeight>0" : "true"};
    document.addEventListener('DOMContentLoaded',()=>{if(bootstrapSucceeded)document.querySelector('button').addEventListener('click',()=>document.querySelector('output').textContent='clicked')},{once:true});
    fetch('/beacon',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:${JSON.stringify(key)},initial:initialViewport,initialized:bootstrapSucceeded,node:typeof require,bridge:typeof window.pixel})});
    </script><title>${key}</title><style>body{margin:20px;background:white;color:black}button{width:40%;min-height:40px}</style></head>
    <body><h1>${key}</h1><input id="draft" aria-label="Draft"><button>Ready</button><output>ready</output><a id="popup" href="/popup-intolerant" target="_blank">Background popup</a></body></html>`);
});
await new Promise(resolve_ => server.listen(0, "127.0.0.1", resolve_));
const origin = `http://127.0.0.1:${server.address().port}`;
const wait = async predicate => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await new Promise(resolve_ => setTimeout(resolve_, 40));
  }
  throw new Error("Background viewport check timed out");
};
const invoke = (action, payload) => page.evaluate(({ action, payload }) => window.pixel.invoke(action, payload), { action, payload });
const state = () => invoke("state:get");
const focus = async () => {
  return app.evaluate(({ webContents }) => ({ id: webContents.getFocusedWebContents()?.id ?? null, url: webContents.getFocusedWebContents()?.getURL() ?? null }));
};
const native = key => app.evaluate(({ BrowserWindow }, url) => {
  const window = BrowserWindow.getAllWindows()[0];
  const view = window.contentView.children.find(value => value.webContents?.getURL() === url);
  return view && { bounds: view.getBounds(), visible: view.getVisible(), focused: view.webContents.isFocused(), id: view.webContents.id, contentSize: window.getContentSize() };
}, `${origin}/${key}`);
const launch = async (urls = []) => {
  app = await electron.launch({ args: [resolve("."), ...urls], chromiumSandbox: true, env: { ...process.env, PIXEL_USER_DATA: profile } });
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.pixel);
};
const background = async (key, activeId, previous = 0) => {
  const observed = await wait(() => (observations.get(key)?.length || 0) > previous && observations.get(key).at(-1));
  const view = await wait(() => native(key));
  const settled = await wait(async () => {
    const snapshot = await app.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript("({ready:document.readyState,visibility:document.visibilityState,focused:document.hasFocus(),width:innerWidth,height:innerHeight})"), view.id);
    return snapshot.ready === "complete" && snapshot;
  });
  observed.settled = settled;
  observed.native = { visible: view.visible, focused: view.focused, bounds: view.bounds };
  assert.ok(observed.initial.width > 0 && observed.initial.height > 0, `${key} first script viewport: ${JSON.stringify(observed.initial)}`);
  assert.equal(observed.initial.width, view.bounds.width);
  assert.equal(observed.initialized, true, `${key} initialization rejected its initial viewport`);
  assert.equal(observed.node, "undefined");
  assert.equal(observed.bridge, "undefined");
  assert.equal(view.visible, false);
  assert.equal(view.bounds.width, view.contentSize[0]);
  assert.ok(view.bounds.height > 0);
  assert.equal((await state()).activeTabId, activeId);
  assert.equal(settled.width, view.bounds.width);
  return view;
};
const check = async (name, run) => { await run(); passed.push(name); console.log("PASS", name); };
try {
  await launch([`${origin}/startup-intolerant`]);
  const originalActive = (await state()).activeTabId;
  await check("first startup tab has a meaningful viewport in its first script", async () => {
    const observed = await wait(() => observations.get("startup-intolerant")?.at(-1));
    assert.ok(observed.initial.width > 0 && observed.initial.height > 0, `startup first script viewport: ${JSON.stringify(observed.initial)}`);
    assert.equal(observed.initialized, true);
    assert.equal(observed.node, "undefined");
    assert.equal(observed.bridge, "undefined");
  });
  let safeId, conversionId;
  await check("safe and zero-width-intolerant background pages initialize before activation", async () => {
    for (const key of ["safe", "create-intolerant", "temporary-intolerant"]) {
      const before = await focus();
      await invoke("tab:new", { url: `${origin}/${key}`, background: true, temporary: key.startsWith("temporary") });
      await wait(() => observations.get(key)?.length);
      const after = await focus();
      focusComparisons.push({ key, before, after });
      await background(key, originalActive);
    }
    const tabs = (await state()).tabs;
    safeId = tabs.find(tab => tab.url === `${origin}/safe`).id;
    conversionId = tabs.find(tab => tab.url === `${origin}/create-intolerant`).id;
    assert.equal(tabs.find(tab => tab.url === `${origin}/temporary-intolerant`).temporary, true);
  });
  await check("viewport-intolerant widget remains usable after background initialization", async () => {
    await invoke("tab:activate", { id: conversionId });
    const guest = await wait(() => app.context().pages().find(value => value.url() === `${origin}/create-intolerant`));
    await guest.getByRole("button", { name: "Ready", exact: true }).click();
    assert.equal(await guest.locator("output").textContent(), "clicked");
    assert.equal(observations.get("create-intolerant").length, 1);
    await invoke("tab:activate", { id: originalActive });
  });
  await check("inactive Temp conversion replaces contents with a sized hidden view", async () => {
    const before = await native("create-intolerant");
    const count = observations.get("create-intolerant").length;
    await invoke("tab:temp", { id: conversionId });
    const after = await background("create-intolerant", originalActive, count);
    assert.notEqual(after.id, before.id);
    assert.equal((await state()).tabs.find(tab => tab.id === conversionId).temporary, true);
  });
  await check("resize updates hidden view bounds without activation", async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 700));
    await wait(async () => (await native("safe"))?.bounds.width === 900);
    const view = await native("safe");
    assert.equal(view.visible, false);
    const viewport = () => app.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript("({width:innerWidth,height:innerHeight,visibility:document.visibilityState,focused:document.hasFocus()})"), view.id);
    const hidden = await viewport();
    assert.equal((await state()).activeTabId, originalActive);
    await invoke("tab:activate", { id: safeId });
    const activated = await wait(async () => { const value = await viewport(); return value.width === 900 && value; });
    assert.equal((await native("safe")).visible, true);
    resizeObservations.push({ nativeWidth: view.bounds.width, hidden, activated });
    await invoke("tab:activate", { id: originalActive });
    assert.equal((await native("safe")).visible, false);
  });
  await check("background sleep and wake size replacement before its first script", async () => {
    const before = await native("safe"), count = observations.get("safe").length;
    await invoke("tab:sleep", { id: safeId });
    assert.equal((await state()).tabs.find(tab => tab.id === safeId).sleeping, true);
    assert.equal(await native("safe"), undefined);
    await invoke("tab:wake", { id: safeId });
    const after = await background("safe", originalActive, count);
    assert.notEqual(after.id, before.id);
    assert.equal(after.bounds.width, 900);
  });
  await check("adopted native background popup receives bounds before navigation", async () => {
    await invoke("navigate", { input: `${origin}/opener` });
    const opener = await wait(() => app.context().pages().find(value => value.url() === `${origin}/opener`));
    await opener.locator("#popup").click({ button: "middle" });
    await background("popup-intolerant", originalActive);
    const popup = (await state()).tabs.filter(tab => tab.url === `${origin}/popup-intolerant`);
    assert.equal(popup.length, 1);
    assert.equal(observations.get("popup-intolerant").length, 1);
  });
  await check("session restore initializes background pages while retaining the selected tab", async () => {
    await invoke("settings:save", { startup: "restore" });
    const count = observations.get("safe").length;
    await app.close();
    app = undefined;
    await launch();
    const restored = await state();
    assert.equal(restored.tabs.find(tab => tab.id === restored.activeTabId).url, `${origin}/opener`);
    await background("safe", restored.activeTabId, count);
    assert.ok(restored.tabs.every(tab => !tab.temporary));
  });
  await mkdir("test-results/background-viewport", { recursive: true });
  await page.screenshot({ path: "test-results/background-viewport/ui.png" });
} catch (error) {
  failure = { message: error.message, stack: error.stack };
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) {
    const child = app.process();
    try { await app.close(); }
    catch (error) {
      cleanup.closeError = error.message;
      failure ||= { message: `Viewport runtime cleanup failed: ${error.message}` };
      process.exitCode = 1;
    }
    cleanup.rootExited = child.exitCode !== null || child.signalCode !== null;
  }
  if (cleanup.rootExited && !cleanup.closeError) {
    await rm(profile, { recursive: true, force: true });
    cleanup.profileRemoved = true;
  } else {
    cleanup.retainedProfile = profile;
    failure ||= { message: "Viewport runtime exit was not verified; temporary profile retained." };
    process.exitCode = 1;
  }
  await new Promise(resolve_ => server.close(resolve_));
  await mkdir(resolve(resultPath, ".."), { recursive: true });
  await writeFile(resultPath, JSON.stringify({ success: !failure, passed, failure, observations: Object.fromEntries(observations), focusComparisons, resizeObservations, cleanup, automation: "Playwright defaults; DOM focus/visibility observations are emulated, native input is checked separately" }, null, 2));
}
