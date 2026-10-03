import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
const sampleVideo = await readFile("tests/fixtures/video.mp4");
const profile = await mkdtemp(join(tmpdir(), "pixel-runtime-"));
const root = resolve(".");
const results = [];
let application;
let startupMs;
const fixture = http.createServer((req, res) => {
  if (req.url === "/video.mp4") {
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Length", sampleVideo.length);
    res.end(sampleVideo);
    return;
  }
  if (req.url === "/file") {
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="pixel-test.txt"',
    );
    res.end("PIXEL REAL DOWNLOAD");
    return;
  }
  if (req.url === "/slow") {
    res.setHeader("Content-Disposition", 'attachment; filename="slow.bin"');
    let sent = 0;
    const timer = setInterval(() => {
      if (sent++ > 200) {
        clearInterval(timer);
        res.end();
      } else res.write(Buffer.alloc(8192));
    }, 30);
    req.on("close", () => clearInterval(timer));
    return;
  }
  if (req.url === "/next") {
    res.end("<title>Second fixture</title><h1>Second page</h1>");
    return;
  }
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<title>PIXEL fixture</title><h1>Pixel fixture needle needle</h1><a id="next" href="/next">Next</a><a id="popup" href="/next" target="_blank">New tab</a><a href="/file">Download</a><input type="file" id="upload"><canvas id="gl"></canvas><video controls src="/video.mp4"></video><button id="permission">Geolocation</button><script>document.cookie="pixelCookie=yes; SameSite=Lax";localStorage.setItem("pixelStorage","yes");document.querySelector("#permission").onclick=()=>navigator.geolocation.getCurrentPosition(()=>{},()=>{});</script>',
  );
});
await new Promise((r) => fixture.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + fixture.address().port;
async function check(name, fn) {
  console.log("RUN", name);
  let deadline;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        deadline = setTimeout(
          () => reject(new Error("Timed out: " + name)),
          25000,
        );
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
  results.push(name);
  console.log("PASS", name);
}
async function launch(args = []) {
  const started = performance.now();
  application = await electron.launch({
    args: [root, ...args],
    chromiumSandbox: true,
    env: { ...process.env, PIXEL_USER_DATA: profile },
    timeout: 30000,
  });
  application
    .process()
    .on("exit", (code, signal) => console.log("APP EXIT", code, signal));
  application.process().stderr.on("data", (chunk) => {
    const msg = chunk.toString();
    if (!msg.includes("vaInitialize")) console.error(msg.trim());
  });
  application.on("console", (message) => {
    if (message.type() === "error") console.error("ELECTRON:", message.text());
  });
  let page;
  const deadline = Date.now() + 20000;
  while (!page && Date.now() < deadline) {
    page = application
      .context()
      .pages()
      .find((candidate) => candidate.url() === "pixel-app://ui/index.html");
    if (!page) await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.ok(page, "Trusted browser interface did not open");
  await page.waitForFunction(() => !!window.pixel);

  assert.equal(
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].isVisible(),
    ),
    true,
  );
  startupMs = performance.now() - started;
  return page;
}
async function wcEval(fn, arg) {
  return application.evaluate(
    ({ webContents }, { url, fn, arg }) => {
      const wc = webContents
        .getAllWebContents()
        .find((w) => w.getURL() === url);
      if (!wc) throw new Error("Guest missing: " + url);
      return wc.executeJavaScript(
        "(" + fn + ")(" + JSON.stringify(arg) + ")",
        true,
      );
    },
    { url: origin + "/", fn: fn.toString(), arg },
  );
}
async function waitState(page, predicate, argument) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate, argument)) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("State timeout: " + predicate.toString());
}
async function invoke(page, action, payload) {
  return page.evaluate(
    ({ action, payload }) => window.pixel.invoke(action, payload),
    { action, payload },
  );
}
async function controlKey(key) {
  await application.evaluate(({ BrowserWindow }, key) => {
    const wc = BrowserWindow.getAllWindows().find(
      (w) =>
        !w.isDestroyed() &&
        w.webContents.getURL() === "pixel-app://ui/index.html",
    ).webContents;
    wc.sendInputEvent({
      type: "keyDown",
      keyCode: key,
      modifiers: ["control"],
    });
    wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers: ["control"] });
  }, key);
}
try {
  let page = await launch();
  page.on("pageerror", (error) => console.error("SHELL ERROR", error));
  await check(
    "local UI, secure web preferences and original new tab",
    async () => {
      await mkdir("test-results/screenshots", { recursive: true });
      await page
        .getByRole("heading", { name: "STUPID BROWSER", exact: true })
        .waitFor();
      await page.screenshot({ path: "test-results/screenshots/newtab.png" });
      const prefs = await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(),
      );
      assert.equal(prefs.sandbox, true);
      assert.equal(prefs.contextIsolation, true);
      assert.equal(prefs.nodeIntegration, false);
    },
  );
  await check("real website navigation and history", async () => {
    await invoke(page, "navigate", { input: origin });
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return (
        s.tabs[0].title === "PIXEL fixture" &&
        !s.tabs[0].loading &&
        s.history.length > 0
      );
    });
    assert.equal(
      (await invoke(page, "state:get")).history[0].url,
      origin + "/",
    );
  });
  await check(
    "website cannot access Node or PIXEL bridge; cookies, storage and WebGL work",
    async () => {
      const data = await wcEval(() => ({
        node: typeof require,
        api: typeof window.pixel,
        cookie: document.cookie,
        storage: localStorage.getItem("pixelStorage"),
        webgl: !!document.querySelector("#gl").getContext("webgl"),
      }));
      assert.equal(data.node, "undefined");
      assert.equal(data.api, "undefined");
      assert.match(data.cookie, /pixelCookie=yes/);
      assert.equal(data.storage, "yes");
      assert.equal(data.webgl, true);
    },
  );
  await check("back, forward and hard reload", async () => {
    await invoke(page, "navigate", { input: origin + "/next" });
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return s.tabs[0].title === "Second fixture" && !s.tabs[0].loading;
    });
    await invoke(page, "back");
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return s.tabs[0].url.endsWith("/") && !s.tabs[0].loading;
    });
    await invoke(page, "forward");
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return s.tabs[0].url.endsWith("/next") && !s.tabs[0].loading;
    });
    await invoke(page, "reload", { hard: true });
    await invoke(page, "navigate", { input: origin });
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return s.tabs[0].title === "PIXEL fixture" && !s.tabs[0].loading;
    });
  });
  await check("find in page and zoom", async () => {
    let s = await invoke(page, "state:get");
    await invoke(page, "tab:activate", {
      id: s.tabs.find((t) => t.url === origin + "/").id,
    });
    await invoke(page, "find:show");
    await invoke(page, "find:query", {
      query: "needle",
      forward: true,
      next: false,
      matchCase: false,
    });
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return s.find.matches === 2;
    });
    await invoke(page, "find:close");
    await invoke(page, "zoom", { direction: "reset" });
    await invoke(page, "zoom", { direction: "in" });
    const current = await invoke(page, "state:get");
    assert.equal(
      current.tabs.find((t) => t.id === current.activeTabId).zoom,
      1.1,
    );
  });
  await check("tabs, duplicate, pin, mute, reorder and reopen", async () => {
    await invoke(page, "tab:new", { url: origin + "/next" });
    let s = await invoke(page, "state:get");
    assert.equal(s.tabs.length, 2);
    const id = s.activeTabId;
    await invoke(page, "tab:pin", { id });
    await invoke(page, "tab:mute", { id });
    await invoke(page, "tab:duplicate", { id });
    s = await invoke(page, "state:get");
    assert.equal(s.tabs.length, 3);
    await invoke(page, "tab:move", { id: s.activeTabId, index: 0 });
    await invoke(page, "tab:close", { id: s.activeTabId });
    await invoke(page, "tab:reopen");
    assert.equal((await invoke(page, "state:get")).tabs.length, 3);
  });
  await check("bookmark folders and edits persist", async () => {
    await invoke(page, "folder:save", { title: "Fixture folder" });
    let s = await invoke(page, "state:get");
    await invoke(page, "bookmark:save", {
      title: "Fixture bookmark",
      url: origin,
      folderId: s.folders[0].id,
    });
    s = await invoke(page, "state:get");
    assert.equal(s.bookmarks[0].title, "Fixture bookmark");
    await invoke(page, "bookmark:save", {
      id: s.bookmarks[0].id,
      title: "Renamed fixture",
      url: origin,
      folderId: null,
    });
  });

  const activeFixture = async () => {
    const s = await invoke(page, "state:get");
    const t = s.tabs.find((t) => t.url === origin + "/");
    await invoke(page, "tab:activate", { id: t.id });
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return (
        s.tabs.find((t) => t.id === s.activeTabId).url.endsWith("/") &&
        !s.tabs.find((t) => t.id === s.activeTabId).loading
      );
    });
  };
  await check("popup links create sandboxed browser tabs", async () => {
    await activeFixture();
    const count = (await invoke(page, "state:get")).tabs.length;
    await wcEval(() => document.querySelector("#popup").click());
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return s.tabs.length > 3;
    });
    assert.equal((await invoke(page, "state:get")).tabs.length, count + 1);
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      const tab = s.tabs.find((t) => t.id === s.activeTabId);
      return tab.title === "Second fixture" && !tab.loading;
    });
    const prefs = await application.evaluate(
      ({ webContents }, url) =>
        webContents
          .getAllWebContents()
          .find((w) => w.getURL() === url)
          .getLastWebPreferences(),
      origin + "/next",
    );
    assert.equal(prefs.sandbox, true);
    assert.equal(prefs.nodeIntegration, false);
    assert.equal(prefs.contextIsolation, true);
  });
  await check("file uploads, IndexedDB and service workers", async () => {
    await activeFixture();
    const file = join(profile, "upload.txt");
    await writeFile(file, "REAL UPLOAD");
    const guest = application
      .context()
      .pages()
      .find((p) => p.url() === origin + "/");
    assert.ok(guest);
    await guest.locator("#upload").setInputFiles(file);
    assert.equal(
      await wcEval(() => document.querySelector("#upload").files[0].name),
      "upload.txt",
    );
    assert.equal(
      await wcEval(
        () =>
          new Promise((resolve, reject) => {
            const request = indexedDB.open("browser-test");
            request.onsuccess = () => resolve(request.result.name);
            request.onerror = () => reject(request.error);
          }),
      ),
      "browser-test",
    );
    assert.equal(
      await wcEval(() => typeof navigator.serviceWorker.register),
      "function",
    );
  });
  await check(
    "real video/audio playback and unchanged direct video download",
    async () => {
      const media = await wcEval(async () => {
        const v = document.querySelector("video");
        await v.play();
        await new Promise((r) => setTimeout(r, 300));
        const result = { time: v.currentTime, width: v.videoWidth };
        v.pause();
        return result;
      });
      assert.ok(media.time > 0);
      assert.equal(media.width, 128);
      await invoke(page, "settings:save", { downloadPath: profile });
      await invoke(page, "video:inspect");
      let s = await invoke(page, "state:get");
      const source = s.video.resources.find(
        (v) => v.url === origin + "/video.mp4",
      );
      assert.ok(source);
      await invoke(page, "video:download", { id: source.id });
      await waitState(page, async () => {
        const s = await window.pixel.invoke("state:get");
        return s.downloads.some(
          (d) => d.url.endsWith("/video.mp4") && d.state === "completed",
        );
      });
      s = await invoke(page, "state:get");
      const saved = s.downloads.find((d) => d.url.endsWith("/video.mp4"));
      assert.deepEqual(await readFile(saved.path), sampleVideo);
      await invoke(page, "video:close");
    },
  );
  await check("real downloads, pause and cancellation", async () => {
    await application.evaluate(
      ({ webContents }, { url, download }) =>
        webContents
          .getAllWebContents()
          .find((w) => w.getURL() === url)
          .downloadURL(download),
      { url: origin + "/", download: origin + "/file" },
    );
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return s.downloads.some(
        (d) => d.name === "pixel-test.txt" && d.state === "completed",
      );
    });
    assert.equal(
      await readFile(join(profile, "pixel-test.txt"), "utf8"),
      "PIXEL REAL DOWNLOAD",
    );
    await application.evaluate(
      ({ webContents }, { url, download }) =>
        webContents
          .getAllWebContents()
          .find((w) => w.getURL() === url)
          .downloadURL(download),
      { url: origin + "/", download: origin + "/slow" },
    );
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return s.downloads.some((d) => d.name === "slow.bin" && d.received > 0);
    });
    const d = (await invoke(page, "state:get")).downloads.find(
      (d) => d.name === "slow.bin",
    );
    await invoke(page, "download:action", { id: d.id, action: "pause" });
    assert.equal(
      (await invoke(page, "state:get")).downloads.find((x) => x.id === d.id)
        .paused,
      true,
    );
    await invoke(page, "download:action", { id: d.id, action: "cancel" });
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return s.downloads.some(
        (d) => d.name === "slow.bin" && d.state === "cancelled",
      );
    });
  });
  await check(
    "video scan resists page overrides and expires on navigation",
    async () => {
      await wcEval(() => {
        document.querySelectorAll = () => {
          throw new Error("Page override");
        };
      });
      await invoke(page, "video:inspect");
      const resource = (await invoke(page, "state:get")).video.resources[0];
      assert.ok(resource);
      await wcEval(() => {
        location.href = "/next";
      });
      await waitState(page, async () => {
        const s = await window.pixel.invoke("state:get");
        const t = s.tabs.find((t) => t.id === s.activeTabId);
        return t.title === "Second fixture" && !t.loading;
      });
      assert.equal((await invoke(page, "state:get")).video.resources.length, 0);
      await assert.rejects(() =>
        invoke(page, "video:download", { id: resource.id }),
      );
      await invoke(page, "back");
      await waitState(page, async () => {
        const s = await window.pixel.invoke("state:get");
        const t = s.tabs.find((t) => t.id === s.activeTabId);
        return t.title === "PIXEL fixture" && !t.loading;
      });
    },
  );
  await check(
    "origin-bound permission popup and remembered blocking",
    async () => {
      await wcEval(() => document.querySelector("#permission").click());
      await waitState(
        page,
        async () => !!(await window.pixel.invoke("state:get")).permissionPrompt,
      );
      let s = await invoke(page, "state:get");
      assert.equal(s.permissionPrompt.origin, origin);
      await invoke(page, "permission:reply", {
        id: s.permissionPrompt.id,
        allow: false,
        remember: true,
      });
      s = await invoke(page, "state:get");
      assert.ok(
        s.permissions.some(
          (p) => p.origin === origin && p.decision === "block",
        ),
      );
    },
  );
  await check("IPC and guest navigation reject privileged URLs", async () => {
    for (const [a, p] of [
      ["fs:read", {}],
      ["navigate", { input: "file:///etc/passwd" }],
      ["navigate", { input: "javascript:alert(1)" }],
      ["layout", { top: "bad" }],
      ["settings:save", { extra: 1 }],
    ])
      await assert.rejects(() => invoke(page, a, p));
    await wcEval(() => {
      window.location.href = "pixel-app://ui/index.html";
    });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await wcEval(() => typeof window.pixel), "undefined");
    const s = await invoke(page, "state:get");
    assert.equal(s.tabs.find((t) => t.id === s.activeTabId).url, origin + "/");
  });
  await check("private cookies and history remain separate", async () => {
    await invoke(page, "window:new", { private: true });
    let privatePage;
    for (let n = 0; n < 100 && !privatePage; n++) {
      privatePage = application
        .windows()
        .find((p) => p !== page && p.url() === "pixel-app://ui/index.html");
      if (!privatePage) await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(privatePage);
    await privatePage.waitForFunction(() => !!window.pixel);
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().forEach((w) => w.hide()),
    );
    await invoke(privatePage, "navigate", { input: origin + "/?private-test" });
    await waitState(privatePage, async () => {
      const s = await window.pixel.invoke("state:get");
      return !s.tabs[0].loading && s.tabs[0].title === "PIXEL fixture";
    });
    assert.equal((await invoke(privatePage, "state:get")).history.length, 0);
    await application.evaluate(
      ({ webContents }, url) =>
        webContents
          .getAllWebContents()
          .find((w) => w.getURL() === url)
          .executeJavaScript('document.cookie="privateOnly=yes"'),
      origin + "/?private-test",
    );
    assert.doesNotMatch(await wcEval(() => document.cookie), /privateOnly/);
    const closed = privatePage.waitForEvent("close");
    await invoke(privatePage, "window:close").catch((error) => {
      if (!error.message.includes("has been closed")) throw error;
    });
    await closed;
    assert.ok(
      !(await invoke(page, "state:get")).history.some((h) =>
        h.url.endsWith("?private-test"),
      ),
    );
  });
  await check("fullscreen hides chrome and DevTools/source work", async () => {
    await invoke(page, "fullscreen");
    await waitState(
      page,
      async () => (await window.pixel.invoke("state:get")).fullscreen,
    );
    await page.locator(".chrome").waitFor({ state: "hidden" });
    await invoke(page, "fullscreen");
    await waitState(
      page,
      async () => !(await window.pixel.invoke("state:get")).fullscreen,
    );
    await invoke(page, "devtools");
    await application.evaluate(({ webContents }, url) => {
      const wc = webContents
        .getAllWebContents()
        .find((w) => w.getURL() === url);
      if (wc.isDevToolsOpened()) return;
      return new Promise((resolve) => wc.once("devtools-opened", resolve));
    }, origin + "/");
    assert.equal(
      await application.evaluate(
        ({ webContents }, url) =>
          webContents
            .getAllWebContents()
            .find((w) => w.getURL() === url)
            .isDevToolsOpened(),
        origin + "/",
      ),
      true,
    );
    await invoke(page, "devtools");
    await invoke(page, "source");
    assert.ok(
      (await invoke(page, "state:get")).tabs.some((t) =>
        t.url.startsWith("view-source:"),
      ),
    );
  });
  await check("renderer crashes show a recoverable error", async () => {
    await activeFixture();
    await application.evaluate(
      ({ webContents }, url) =>
        process.kill(
          webContents
            .getAllWebContents()
            .find((w) => w.getURL() === url)
            .getOSProcessId(),
          "SIGKILL",
        ),
      origin + "/",
    );
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      return s.tabs.some((t) => t.error?.code === "PAGE_CRASHED");
    });
    await invoke(page, "reload", {});
    await waitState(page, async () => {
      const s = await window.pixel.invoke("state:get");
      const t = s.tabs.find((t) => t.id === s.activeTabId);
      return !t.error && !t.loading && t.title === "PIXEL fixture";
    });
  });
  await check(
    "keyboard focus, new/close tab and responsive toolbar",
    async () => {
      await application.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.show();
        win.focus();
        win.webContents.focus();
      });
      await invoke(page, "navigate", { input: "pixel://newtab" });
      await page
        .getByRole("heading", { name: "STUPID BROWSER", exact: true })
        .waitFor();
      await controlKey("L");
      await page.waitForFunction(
        () =>
          document.activeElement?.getAttribute("aria-label") ===
          "Address and search",
      );
      assert.equal(
        await page
          .locator('input[aria-label="Address and search"]')
          .evaluate((n) => document.activeElement === n),
        true,
      );
      const count = (await invoke(page, "state:get")).tabs.length;
      await controlKey("T");
      await waitState(page, async expected => {
        const s = await window.pixel.invoke("state:get");
        return s.tabs.length === expected;
      }, count + 1);
      assert.equal((await invoke(page, "state:get")).tabs.length, count + 1);
      await page.waitForFunction(
        () =>
          document.activeElement?.getAttribute("aria-label") ===
          "Address and search",
      );
      await controlKey("W");
      await application.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.unmaximize();
        win.setSize(480, 550);
      });
      await new Promise((r) => setTimeout(r, 150));
      assert.ok(
        await page
          .locator(".toolbar")
          .evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
      );
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(1200, 850),
      );
    },
  );
  await check(
    "restart restores tabs, pinned state, bookmarks and cookies",
    async () => {
      await invoke(page, "settings:save", { startup: "restore" });
      const before = await invoke(page, "state:get");
      await application.close();
      application = undefined;
      page = await launch();
      const after = await invoke(page, "state:get");
      assert.equal(after.tabs.length, before.tabs.length);
      assert.equal(
        after.tabs.filter((t) => t.pinned).length,
        before.tabs.filter((t) => t.pinned).length,
      );
      assert.equal(
        after.activeTabId,
        after.tabs[before.tabs.findIndex((t) => t.id === before.activeTabId)]
          .id,
      );
      assert.equal(after.bookmarks[0].title, "Renamed fixture");
      await invoke(page, "tab:new", { url: origin });
      await waitState(page, async () => {
        const s = await window.pixel.invoke("state:get");
        return (
          s.tabs.find((t) => t.id === s.activeTabId).title ===
            "PIXEL fixture" &&
          !s.tabs.find((t) => t.id === s.activeTabId).loading
        );
      });
      assert.match(await wcEval(() => document.cookie), /pixelCookie=yes/);
    },
  );
  await check("external URL launches use the existing instance", async () => {
    const count = (await invoke(page, "state:get")).tabs.length;
    const child = spawn(
      join(root, "node_modules/electron/dist/electron"),
      [root, origin + "/next"],
      { env: { ...process.env, PIXEL_USER_DATA: profile }, stdio: "ignore" },
    );
    await new Promise((r, j) => {
      child.on("exit", (code) =>
        code === 0 ? r() : j(new Error("URL launch " + code)),
      );
      child.on("error", j);
    });
    await waitState(page, async before => {
      const s = await window.pixel.invoke("state:get");
      return s.tabs.length > before;
    }, count);
    assert.equal((await invoke(page, "state:get")).tabs.length, count + 1);
  });
  await check("settings UI renders real controls", async () => {
    await invoke(page, "navigate", { input: "pixel://settings" });
    await page
      .getByRole("heading", { name: "SETTINGS", exact: true })
      .waitFor();
    await page.screenshot({ path: "test-results/screenshots/settings.png" });
  });
  await check("closing tabs destroys their webContents", async () => {
    const count = await application.evaluate(
      ({ webContents }) => webContents.getAllWebContents().length,
    );
    for (let n = 0; n < 10; n++) {
      await invoke(page, "tab:new", {});
      const s = await invoke(page, "state:get");
      await invoke(page, "tab:close", { id: s.activeTabId });
    }
    assert.equal(
      await application.evaluate(
        ({ webContents }) => webContents.getAllWebContents().length,
      ),
      count,
    );
  });
  await application.evaluate(({ app }) => app.getAppMetrics());
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const metrics = await application.evaluate(({ app }) =>
    app.getAppMetrics().map((m) => ({
      type: m.type,
      cpu: m.cpu.percentCPUUsage,
      workingSetKiB: m.memory.workingSetSize,
    })),
  );
  await writeFile(
    "test-results/performance-metrics.json",
    JSON.stringify(
      {
        date: new Date().toISOString(),
        startupMs,
        sampleIntervalMs: 1200,
        metrics,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (application) await application.close();
  fixture.close();
  await writeFile(
    join(root, "test-results/runtime-results.json"),
    JSON.stringify(
      {
        date: new Date().toISOString(),
        passed: results,
        total: results.length,
        success: !process.exitCode,
      },
      null,
      2,
    ),
  );
  await rm(profile, { recursive: true, force: true });
}
