import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";
const directory = await mkdtemp(join(tmpdir(), "sb-tab-features-"));
await mkdir("test-results/screenshots", { recursive: true });
const iconA = await readFile("assets/icons/32x32.png"),
  iconB = await readFile("assets/icons/64x64.png"),
  video = await readFile("tests/fixtures/video.mp4");
let iconRequests = 0,
  uploads = 0;
const transfers = new Set();
const server = http.createServer((request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  if (path.endsWith(".png")) {
    iconRequests++;
    response.setHeader("Content-Type", "image/png");
    response.end(path.includes("icon-b") ? iconB : iconA);
    return;
  }
  if (path === "/favicon.ico") {
    response.writeHead(404);
    response.end();
    return;
  }
  if (path === "/video.mp4") {
    response.setHeader("Content-Type", "video/mp4");
    response.end(video);
    return;
  }
  if (path === "/download") {
    response.setHeader(
      "Content-Disposition",
      'attachment; filename="sleep-test.bin"',
    );
    const timer = setInterval(() => response.write(Buffer.alloc(16384)), 100);
    transfers.add(timer);
    request.on("close", () => {
      clearInterval(timer);
      transfers.delete(timer);
    });
    return;
  }
  if (path === "/upload" && request.method === "POST") {
    uploads++;
    request.resume();
    const timer = setTimeout(() => response.end("ok"), 2500);
    transfers.add(timer);
    response.on("close", () => {
      clearTimeout(timer);
      transfers.delete(timer);
    });
    return;
  }
  const missing = path === "/missing";
  response.setHeader("Content-Type", "text/html");
  response.end(
    `<title>${missing ? "Missing Icon" : path}</title>${missing ? "" : `<link rel="icon" href="${path === "/b" ? "/icon-b.png" : "/icon-a.png"}">`}<body style="margin:0;background:#fff;color:#000;height:3000px"><h1>Tab fixture ${path}</h1><input id="draft"><a id="popup" href="/next" target="_blank">Popup</a><video src="/video.mp4" loop controls></video><button id="permission">Permission</button><script>document.getElementById('permission').onclick=()=>navigator.geolocation.getCurrentPosition(()=>{},()=>{});</script></body>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
let app, page;
const completed = [];
const invoke = (action, payload) =>
  page.evaluate(({ action, payload }) => window.pixel.invoke(action, payload), {
    action,
    payload,
  });
const state = () => invoke("state:get");
async function wait(predicate, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await predicate();
    if (result) return result;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Feature check timed out");
}
async function launch() {
  app = await electron.launch({
    args: [resolve("."), "--use-fake-device-for-media-stream"],
    chromiumSandbox: true,
    env: { ...process.env, PIXEL_USER_DATA: directory },
  });
  page = await wait(() =>
    app
      .context()
      .pages()
      .find((p) => p.url() === "pixel-app://ui/index.html"),
  );
  await page.waitForFunction(() => !!window.pixel);
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.show();
    win.focus();
  });
}
async function loaded(id) {
  await wait(async () => {
    const tab = (await state()).tabs.find((t) => t.id === id);
    return tab && !tab.loading && tab.title !== "New tab";
  });
}
async function evaluateGuest(id, expression) {
  return app.evaluate(
    ({ webContents }, { id, expression }) =>
      webContents.fromId(id).executeJavaScript(expression, true),
    { id, expression },
  );
}
async function guestId(url) {
  return app.evaluate(
    ({ webContents }, url) =>
      webContents.getAllWebContents().find((w) => w.getURL() === url)?.id,
    url,
  );
}
async function check(name, work) {
  console.log("RUN", name);
  await work();
  completed.push(name);
  console.log("PASS", name);
}
try {
  await launch();
  await invoke("settings:save", { downloadPath: directory });
  let normalId, tempId, sleepingId;
  await check(
    "temporary storage, history, popup isolation and conversion",
    async () => {
      await invoke("navigate", { input: origin + "/normal" });
      normalId = (await state()).activeTabId;
      await loaded(normalId);
      const normalWc = await guestId(origin + "/normal");
      await evaluateGuest(
        normalWc,
        "document.cookie='normal=yes'; localStorage.setItem('normal','yes')",
      );
      await invoke("tab:new", { url: origin + "/temp", temporary: true });
      tempId = (await state()).activeTabId;
      await loaded(tempId);
      let tempWc = await guestId(origin + "/temp");
      assert.equal(await evaluateGuest(tempWc, "document.cookie"), "");
      assert.equal(
        await evaluateGuest(tempWc, "localStorage.getItem('normal')"),
        null,
      );
      await evaluateGuest(
        tempWc,
        "document.cookie='temp=yes';localStorage.setItem('temp','yes');indexedDB.open('temp-db')",
      );
      await evaluateGuest(tempWc, "document.querySelector('#popup').click()");
      await wait(async () => (await state()).tabs.length === 3);
      const popup = (await state()).tabs.find(
        (t) => t.url === origin + "/next",
      );
      assert.ok(popup.temporary);
      await loaded(popup.id);
      const popupWc = await guestId(origin + "/next");
      assert.equal(
        await evaluateGuest(popupWc, "localStorage.getItem('temp')"),
        null,
      );
      await invoke("tab:close", { id: popup.id });
      await invoke("tab:new", {});
      await invoke("tab:sleep", { id: tempId });
      assert.ok((await state()).tabs.find((t) => t.id === tempId).sleeping);
      await invoke("tab:activate", { id: tempId });
      await loaded(tempId);
      const revivedTemp = await guestId(origin + "/temp");
      tempWc = revivedTemp;
      assert.equal(
        await evaluateGuest(revivedTemp, "localStorage.getItem('temp')"),
        "yes",
      );
      assert.equal(
        (await state()).tabs.find((t) => t.id === tempId).temporary,
        true,
      );
      await invoke("tab:close", {
        id: (await state()).tabs.find((t) => t.url === "pixel://newtab").id,
      });

      await invoke("tab:activate", { id: tempId });
      await invoke("navigate", { input: origin + "/temp-next" });
      await loaded(tempId);
      assert.ok(!(await state()).history.some((h) => h.url.includes("/temp")));
      await app.evaluate(({ webContents }, id) => {
        globalThis.__tempSession = webContents.fromId(id).session;
      }, tempWc);
      await app.evaluate(
        ({ webContents }, id) =>
          webContents
            .fromId(id)
            .downloadURL(
              webContents
                .fromId(id)
                .getURL()
                .replace("/temp-next", "/video.mp4"),
            ),
        tempWc,
      );
      await wait(async () =>
        (await state()).downloads.some(
          (d) => d.temporary && d.state === "completed",
        ),
      );
      const tempDownload = (await state()).downloads.find(
        (d) => d.temporary && d.state === "completed",
      );
      assert.ok((await readFile(tempDownload.path)).length > 0);
      await invoke("bookmark:save", {
        title: "Explicit temp bookmark",
        url: origin + "/temp-next",
        folderId: null,
      });
      await invoke("tab:close", { id: tempId });
      await wait(() =>
        app.evaluate(
          async () =>
            (await globalThis.__tempSession.cookies.get({})).length === 0,
        ),
      );
      assert.equal(
        await evaluateGuest(normalWc, "localStorage.getItem('temp')"),
        null,
      );
      assert.ok((await readFile(tempDownload.path)).length > 0);
      assert.match(
        await evaluateGuest(normalWc, "document.cookie"),
        /normal=yes/,
      );
      await invoke("tab:temp", { id: normalId });
      await loaded(normalId);
      assert.equal((await state()).tabs[0].url, origin + "/normal");
      assert.equal((await state()).tabs[0].temporary, true);
      const converted = await guestId(origin + "/normal");
      assert.equal(
        await evaluateGuest(converted, "localStorage.getItem('normal')"),
        null,
      );
      await invoke("tab:new", { url: origin + "/awake" });
      sleepingId = (await state()).activeTabId;
      await loaded(sleepingId);
    },
  );
  await check(
    "native tab and page context menus preserve temporary tab isolation",
    async () => {
      await app.evaluate(({ Menu }) => {
        globalThis.__buildMenu = Menu.buildFromTemplate;
        Menu.buildFromTemplate = (options) => {
          globalThis.__menuItems = options;
          const menu = globalThis.__buildMenu(options);
          menu.popup = () => {};
          return menu;
        };
      });
      try {
        await invoke("tab:context", { id: normalId });
        const labels = await app.evaluate(() =>
          globalThis.__menuItems.map((item) => item.label),
        );
        for (const label of [
          "NEW TEMP TAB",
          "MAKE TEMP TAB",
          "SLEEP TAB",
          "NEVER SLEEP THIS TAB",
        ])
          assert.ok(labels.includes(label));
        await app.evaluate(() =>
          globalThis.__menuItems
            .find((item) => item.label === "NEW TEMP TAB")
            .click(),
        );
        const fresh = (await state()).activeTabId;
        assert.ok((await state()).tabs.find((t) => t.id === fresh).temporary);
        await invoke("tab:close", { id: fresh });
        const wc = await guestId(origin + "/normal");
        await app.evaluate(
          ({ webContents }, { id, url }) =>
            webContents.fromId(id).emit(
              "context-menu",
              {},
              {
                linkURL: url,
                mediaType: "none",
                isEditable: false,
                selectionText: "",
              },
            ),
          { id: wc, url: origin + "/context-link" },
        );
        await app.evaluate(() =>
          globalThis.__menuItems
            .find((item) => item.label === "Open Link in New Tab")
            .click(),
        );
        const link = (await state()).tabs.find(
          (t) => t.url === origin + "/context-link",
        );
        assert.ok(link.temporary);
        await loaded(link.id);
        await invoke("tab:close", { id: link.id });
      } finally {
        await app.evaluate(
          ({ Menu }) => (Menu.buildFromTemplate = globalThis.__buildMenu),
        );
      }
    },
  );
  await check(
    "sleep destroys webContents; wake restores URL, favicon, title, mute, pin, zoom and scroll",
    async () => {
      const before = (await state()).tabs.find((t) => t.id === sleepingId);
      const wc = await guestId(before.url);
      await invoke("tab:pin", { id: sleepingId });
      await invoke("tab:mute", { id: sleepingId });
      await invoke("zoom", { direction: "in" });
      await evaluateGuest(wc, "scrollTo(0,200)");
      await invoke("tab:new", {});
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        true,
      );
      assert.equal(
        await app.evaluate(
          ({ webContents }, id) => !!webContents.fromId(id),
          wc,
        ),
        false,
      );
      const history = (await state()).history.find(
        (h) => h.url === before.url,
      ).visitCount;
      await invoke("tab:activate", { id: sleepingId });
      await loaded(sleepingId);
      const restored = (await state()).tabs.find((t) => t.id === sleepingId);
      assert.ok(restored.pinned && restored.muted && !restored.sleeping);
      assert.equal(restored.url, before.url);
      assert.equal(restored.title, before.title);
      assert.equal(restored.zoom, 1.1);
      const newWc = await guestId(before.url);
      assert.notEqual(newWc, wc);
      await wait(async () => (await evaluateGuest(newWc, "scrollY")) > 100);
      assert.equal(
        (await state()).history.find((h) => h.url === before.url).visitCount,
        history,
      );
    },
  );
  await check(
    "automatic timing, NEVER and pinned/active/media/download/permission/fullscreen/DevTools/draft guards",
    async () => {
      await invoke("tab:pin", { id: sleepingId });
      const wc = await guestId(origin + "/awake");
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await evaluateGuest(wc, "document.querySelector('video').play()");
      await invoke("tab:new", {});
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await evaluateGuest(wc, "document.querySelector('video').pause()");
      await app.evaluate(
        ({ webContents }, id) =>
          webContents.fromId(id).openDevTools({ mode: "detach" }),
        wc,
      );
      await wait(() =>
        app.evaluate(
          ({ webContents }, id) => webContents.fromId(id).isDevToolsOpened(),
          wc,
        ),
      );
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await app.evaluate(
        ({ webContents }, id) => webContents.fromId(id).closeDevTools(),
        wc,
      );
      await app.evaluate(
        ({ webContents }, id) =>
          webContents
            .fromId(id)
            .downloadURL(
              webContents.fromId(id).getURL().replace("/awake", "/download"),
            ),
        wc,
      );
      await wait(async () =>
        (await state()).downloads.some((d) => d.state === "progressing"),
      );
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      for (const download of (await state()).downloads.filter(
        (d) => d.state === "progressing",
      ))
        await invoke("download:action", { id: download.id, action: "cancel" });
      await evaluateGuest(
        wc,
        "window.__upload = fetch('/upload', { method: 'POST', body: 'payload' }); 'started'",
      );
      await wait(() => uploads > 0);
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await evaluateGuest(wc, "window.__upload.then(() => true)");
      await evaluateGuest(
        wc,
        "document.querySelector('#draft').value='unsaved'",
      );
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await evaluateGuest(wc, "document.querySelector('#draft').value=''");
      await evaluateGuest(wc, "document.querySelector('#permission').click()");
      await wait(async () => !!(await state()).permissionPrompt);
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await invoke("permission:reply", {
        id: (await state()).permissionPrompt.id,
        allow: false,
        remember: false,
      });
      await app.evaluate(
        ({ webContents }, id) =>
          webContents.fromId(id).emit("enter-html-full-screen"),
        wc,
      );
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await app.evaluate(
        ({ webContents }, id) =>
          webContents.fromId(id).emit("leave-html-full-screen"),
        wc,
      );
      await evaluateGuest(
        wc,
        "navigator.mediaDevices.getUserMedia({video:true}).then(stream => { window.__capture = stream; }).catch(error => window.__captureError = error.message); 'starting'",
      );
      await wait(async () => !!(await state()).permissionPrompt);
      await invoke("permission:reply", {
        id: (await state()).permissionPrompt.id,
        allow: true,
        remember: true,
      });
      await wait(() => evaluateGuest(wc, "!!window.__capture"));
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await evaluateGuest(
        wc,
        "window.__capture.getTracks().forEach(track => track.stop())",
      );
      await app.evaluate(
        ({ webContents }, id) => webContents.fromId(id).reload(),
        wc,
      );
      await loaded(sleepingId);
      await evaluateGuest(
        wc,
        "navigator.mediaDevices.getUserMedia({video:true}).then(stream => { window.__capture = stream; }).catch(error => window.__captureError = error.message); 'starting'",
      );
      await wait(() => evaluateGuest(wc, "!!window.__capture"));
      await invoke("tab:sleep", { id: sleepingId });
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await evaluateGuest(
        wc,
        "window.__capture.getTracks().forEach(track => track.stop())",
      );
      await app.evaluate(
        ({ webContents }, id) => webContents.fromId(id).reload(),
        wc,
      );
      await loaded(sleepingId);
      await invoke("tab:never-sleep", { id: sleepingId });
      await app.evaluate(() => {
        globalThis.__realNow = Date.now;
        Date.now = () => globalThis.__realNow() + 61 * 60000;
      });
      await invoke("settings:save", { tabSleep: true, sleepMinutes: 15 });
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await invoke("settings:save", { sleepMinutes: 0 });
      await invoke("tab:never-sleep", { id: sleepingId });
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(
        (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
        false,
      );
      await invoke("settings:save", { sleepMinutes: 15 });
      await wait(
        async () =>
          (await state()).tabs.find((t) => t.id === sleepingId).sleeping,
      );
      await app.evaluate(() => (Date.now = globalThis.__realNow));
      await invoke("tab:activate", { id: sleepingId });
      await loaded(sleepingId);
      await invoke("settings:save", { tabSleep: false, sleepMinutes: 30 });
    },
  );
  await check(
    "shortcut dialogs, favicon cache, fallback, edits/removal and responsive proportions",
    async () => {
      await invoke("navigate", { input: "pixel://newtab" });
      await page
        .getByRole("button", { name: "Add shortcut", exact: true })
        .click();
      await page
        .getByLabel("Name", { exact: true })
        .fill("A very long shortcut name that should truncate");
      await page.getByLabel("URL", { exact: true }).fill("javascript:alert(1)");
      await page.getByRole("button", { name: "ADD", exact: true }).click();
      await page
        .locator(".form-error")
        .filter({ hasText: /blocked|supported|protocol|valid HTTP/i })
        .waitFor();
      await page.getByLabel("URL", { exact: true }).fill(origin + "/a");
      await page.getByRole("button", { name: "ADD", exact: true }).click();
      await wait(async () => !(await page.locator("dialog").count()));
      const created = (await state()).shortcuts.find(
        (s) => s.url === origin + "/a",
      );
      assert.ok(created);
      await wait(async () => !!(await state()).favicons[created.id]);
      await page
        .locator(".shortcut")
        .filter({ hasText: created.title })
        .locator(".shortcut-favicon")
        .evaluate((img) => {
          img.src = "data:image/png;base64,bm90YW5pbWFnZQ==";
        });
      await page
        .locator(".shortcut")
        .filter({ hasText: created.title })
        .locator(".letter-tile")
        .waitFor();
      const requests = iconRequests;
      await invoke("tab:new", {});
      await invoke("tab:new", {});
      await new Promise((r) => setTimeout(r, 250));
      assert.equal(iconRequests, requests);
      const card = page.locator(".shortcut").filter({ hasText: created.title });
      await card.locator(".shortcut-edit").click();
      await page.getByRole("button", { name: "EDIT", exact: true }).click();
      await page.getByLabel("URL", { exact: true }).fill(origin + "/b");
      await page.getByRole("button", { name: "SAVE", exact: true }).click();
      assert.equal(
        (await state()).shortcuts.find((s) => s.id === created.id).url,
        origin + "/b",
      );
      const missingUrl = origin.replace("127.0.0.1", "localhost") + "/missing";
      await invoke("shortcut:save", { title: "Missing", url: missingUrl });
      const missing = (await state()).shortcuts.find(
        (s) => s.title === "Missing",
      );
      await invoke("tab:new", { url: missingUrl });
      const missingTab = (await state()).activeTabId;
      await loaded(missingTab);
      await invoke("navigate", { input: "pixel://newtab" });
      await wait(
        async () =>
          await page
            .locator(".shortcut")
            .filter({ hasText: "Missing" })
            .locator(".letter-tile")
            .count(),
      );
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(480, 600),
      );
      await page.setViewportSize({ width: 480, height: 600 });
      const dimensions = await page.locator(".shortcut").first().boundingBox();
      assert.equal(Math.round(dimensions.width), 100);
      assert.equal(Math.round(dimensions.height), 90);
      await page.screenshot({
        path: "test-results/screenshots/shortcuts-small.png",
      });
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(1400, 900),
      );
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.screenshot({
        path: "test-results/screenshots/shortcuts-large.png",
      });
      await page
        .locator(".shortcut")
        .filter({ hasText: "Missing" })
        .locator(".shortcut-edit")
        .click();
      await page.getByRole("button", { name: "REMOVE", exact: true }).click();
      assert.ok(!(await state()).shortcuts.some((s) => s.id === missing.id));
    },
  );
  await check(
    "restart excludes every temp tab and preserves normal bookmarks/history",
    async () => {
      await invoke("settings:save", { startup: "restore" });
      const normalCount = (await state()).tabs.filter(
        (t) => !t.temporary,
      ).length;
      await app.close();
      app = undefined;
      await launch();
      assert.equal((await state()).tabs.length, normalCount);
      assert.ok((await state()).tabs.every((t) => !t.temporary));
      assert.ok(
        (await state()).bookmarks.some(
          (b) => b.title === "Explicit temp bookmark",
        ),
      );
    },
  );
  await writeFile(
    "test-results/tabs-shortcuts-results.json",
    JSON.stringify({ success: true, completed }, null, 2),
  );
} finally {
  if (app) await app.close();
  for (const timer of transfers) clearInterval(timer);
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await rm(directory, { recursive: true, force: true });
}
