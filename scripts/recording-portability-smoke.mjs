import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import http from "node:http";
import { verifyRendererFinalChunks } from "./recording-renderer-regression.mjs";

const native = process.argv.includes("--native");
const root = process.env.STUPID_BROWSER_TEST_ARTIFACTS || resolve("test-results/recording-portability");
await mkdir(root, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(join(root, native ? "recording-native-" : "recording-chromium-"));
const profile = join(directory, "profile");
const cleanPath = join(directory, "empty-path");
await mkdir(cleanPath);
await mkdir(join(profile, "browser"), { recursive: true });
await writeFile(join(profile, "browser", "shortcuts.json"), "[]");
const run = promisify(execFile);
const ffmpeg = process.env.STUPID_BROWSER_TEST_FFMPEG || "ffmpeg";
const ffprobe = process.env.STUPID_BROWSER_TEST_FFPROBE || "ffprobe";
const server = http.createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end('<title>Recording portability</title><body style="margin:0;background:rgb(0,128,0);height:100vh"><canvas width="100" height="100"></canvas><script>let i=0;setInterval(()=>{const ctx=document.querySelector("canvas").getContext("2d");ctx.fillStyle=i++%2?"white":"black";ctx.fillRect(0,0,100,100)},100)</script>');
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const url = "http://127.0.0.1:" + server.address().port;
const paths = [];
const results = [];
let application;

try {
  application = await electron.launch({
    args: [resolve("."), ...(process.env.STUPID_BROWSER_TEST_WAYLAND === "1" ? ["--ozone-platform=wayland"] : [])],
    chromiumSandbox: true,
    env: { ...process.env, PIXEL_USER_DATA: profile, ...(native ? {} : { PATH: cleanPath }) },
  });
  await application.evaluate(() => {
    const childProcess = process.getBuiltinModule("node:child_process");
    const spawn = childProcess.spawn;
    globalThis.recordingHelperLaunches = [];
    childProcess.spawn = function (command, ...args) {
      if (/ffmpeg(?:\.exe)?$/.test(command)) globalThis.recordingHelperLaunches.push(command);
      return spawn.call(this, command, ...args);
    };
  });
  let page = await application.firstWindow();
  await page.waitForFunction(() => !!window.pixel);
  const invoke = (action, payload) => page.evaluate(({ action, payload }) => window.pixel.invoke(action, payload), { action, payload });
  await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.show(); window.focus(); window.setSize(900, 650);
  });
  await invoke("navigate", { input: url });
  await page.waitForFunction(() => document.title === "Recording portability / STUPID BROWSER");
  const viewport = await application.evaluate(async ({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find(contents => contents.getURL() === url + "/");
    const preferences = contents.getLastWebPreferences();
    assertSecurity(preferences);
    function assertSecurity(preferences) {
      if (preferences.sandbox !== true || preferences.webSecurity !== true || preferences.nodeIntegration !== false || preferences.contextIsolation !== true || preferences.preload)
        throw new Error("Website security preferences changed.");
    }
    if (await contents.executeJavaScript("typeof window.pixel + ':' + typeof require") !== "undefined:undefined")
      throw new Error("The website gained privileged APIs.");
    return (await contents.capturePage()).getSize();
  }, url);
  for (const payload of [{ id: "missing" }, { id: "missing", webContentsId: 123 }, { id: "missing", path: "/etc/passwd" }])
    await assert.rejects(invoke("recording:frame", payload), /expired|Invalid|field|Unexpected/i);
  const start = async () => {
    await page.getByRole("button", { name: "Record current tab", exact: true }).click();
    await page.getByRole("button", { name: "Stop recording and save", exact: true }).waitFor({ timeout: 15000 });
    const state = await invoke("state:get");
    paths.push(state.recording.path);
    const local = state.tabs.find(tab => tab.id === state.activeTabId).url.startsWith("pixel://");
    const top = local ? await page.locator(".chrome").evaluate(element => element.getBoundingClientRect().height) : 0;
    const size = await application.evaluate(async ({ webContents, BrowserWindow }, { url, local, top }) => {
      if (!local) return (await webContents.getAllWebContents().find(contents => contents.getURL() === url + "/").capturePage()).getSize();
      const window = BrowserWindow.getAllWindows()[0], [width, height] = window.getContentSize();
      const y = Math.max(0, Math.round(Math.min(top, height - 80)));
      return (await window.webContents.capturePage({ x: 0, y, width, height: Math.max(1, height - y) })).getSize();
    }, { url, local, top });
    const scale = Math.min(1, native ? 1 : 1920 / size.width, native ? 1 : 1080 / size.height);
    sizes.set(state.recording.path, { width: Math.floor(size.width * scale / 2) * 2, height: Math.floor(size.height * scale / 2) * 2 });
    assert.equal(await page.locator(".record-button").evaluate(element => getComputedStyle(element).backgroundColor), "rgb(208, 0, 0)");
    return state.recording.path;
  };
  const idle = () => page.getByRole("button", { name: "Record current tab", exact: true }).waitFor({ timeout: 15000 });
  const sizes = new Map();
  const verify = async path => {
    assert.ok((await readFile(path)).byteLength > 1000);
    const { stdout } = await run(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height:packet=pts_time", "-of", "json", path]);
    const metadata = JSON.parse(stdout);
    assert.equal(metadata.streams[0].width, sizes.get(path).width);
    assert.equal(metadata.streams[0].height, sizes.get(path).height);
    assert.ok(metadata.packets.length > 4);
    await run(ffmpeg, ["-v", "error", "-i", path, "-f", "null", "-"]);
    results.push({ codec: metadata.streams[0].codec_name, packets: metadata.packets.length });
    return metadata;
  };
  const path = await start();
  await new Promise(resolve => setTimeout(resolve, 2200));
  await page.getByRole("button", { name: "Stop recording and save", exact: true }).click();
  await idle();
  const metadata = await verify(path);
  assert.ok(Math.max(...metadata.packets.map(packet => Number(packet.pts_time))) > 1);
  const pixels = await run(ffmpeg, ["-v", "error", "-i", path, "-vf", "crop=2:2:450:250", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer" });
  assert.ok(pixels.stdout[1] > 110 && pixels.stdout[1] < 150 && pixels.stdout[0] < 20 && pixels.stdout[2] < 20, "Recording includes current-tab pixels.");
  const hashes = await run(ffmpeg, ["-v", "error", "-i", path, "-vf", "crop=50:50:0:0", "-f", "framemd5", "-"]);
  assert.ok(new Set(hashes.stdout.split("\n").filter(line => line && !line.startsWith("#")).map(line => line.split(",").at(-1).trim())).size > 1, "Recording must contain changing page frames.");
  const switching = await start();
  await new Promise(resolve => setTimeout(resolve, 900));
  await invoke("tab:new", { url: "pixel://newtab" });
  await idle();
  await verify(switching);
  await invoke("navigate", { input: url });
  await page.waitForFunction(() => document.title === "Recording portability / STUPID BROWSER");
  const closingTab = await start();
  await new Promise(resolve => setTimeout(resolve, 900));
  const state = await invoke("state:get");
  await invoke("tab:close", { id: state.activeTabId });
  await idle();
  await verify(closingTab);
  if (!native) {
    await invoke("navigate", { input: "pixel://newtab" });
    await page.getByRole("heading", { name: "STUPID BROWSER", exact: true }).waitFor();
    const internal = await start();
    await new Promise(resolve => setTimeout(resolve, 900));
    await page.getByRole("button", { name: "Stop recording and save", exact: true }).click();
    await idle();
    await verify(internal);
    const cancelled = await invoke("recording:prepare");
    const cancellationState = await invoke("state:get");
    paths.push(cancellationState.recording.path);
    assert.equal(cancelled.native, false);
    await invoke("recording:finish", { id: cancelled.id });
    await assert.rejects(readFile(cancellationState.recording.path), { code: "ENOENT" });
    await assert.rejects(readFile(cancellationState.recording.path + ".part"), { code: "ENOENT" });
  }
  await invoke("navigate", { input: url });
  await page.waitForFunction(() => document.title === "Recording portability / STUPID BROWSER");
  const quitting = await start();
  await new Promise(resolve => setTimeout(resolve, 900));
  const helpers = await application.evaluate(() => globalThis.recordingHelperLaunches);
  assert.equal(helpers.length > 0, native, "No-FFmpeg recording must never launch an FFmpeg subprocess.");
  await application.close();
  application = undefined;
  await verify(quitting);
  if (!native) {
    application = await electron.launch({
      args: [resolve("."), ...(process.env.STUPID_BROWSER_TEST_WAYLAND === "1" ? ["--ozone-platform=wayland"] : [])],
      chromiumSandbox: true, env: { ...process.env, PIXEL_USER_DATA: profile, PATH: cleanPath },
    });
    page = await application.firstWindow();
    await page.waitForFunction(() => !!window.pixel);
    await invoke("navigate", { input: url });
    await page.waitForFunction(() => document.title === "Recording portability / STUPID BROWSER");
    const crashing = await start();
    const streamingDeadline = Date.now() + 12000;
    let streamed = false;
    while (Date.now() < streamingDeadline) {
      try { streamed = (await stat(crashing + ".part")).size > 1000; } catch {}
      if (streamed) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(streamed, true, "The renderer must stream video to disk before the crash preservation check.");
    await application.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      globalThis.recordingCrashObserved = [];
      contents.on("render-process-gone", (_event, details) => globalThis.recordingCrashObserved.push({ event: "gone", reason: details.reason }));
      contents.on("did-finish-load", () => globalThis.recordingCrashObserved.push({ event: "load" }));
      const pid = contents.getOSProcessId();
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) throw new Error("The owned recording renderer has no safe process identity.");
      process.kill(pid, "SIGKILL");
    });
    const deadline = Date.now() + 12000;
    let saved = false;
    while (Date.now() < deadline) {
      try { saved = (await readFile(crashing)).byteLength > 0; } catch {}
      if (saved) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!saved) {
      const diagnostics = await application.evaluate(async ({ BrowserWindow, ipcMain }) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        return { crash: globalThis.recordingCrashObserved, crashed: contents.isCrashed(), url: contents.getURL(), frameURL: contents.mainFrame.url, state: await ipcMain._invokeHandlers.get("pixel:action")({ sender: contents, senderFrame: contents.mainFrame }, "state:get") };
      });
      let part;
      try { part = (await stat(crashing + ".part")).size; } catch {}
      await writeFile(join(root, "recording-crash-failure.json"), JSON.stringify({ diagnostics, part }, null, 2));
    }
    assert.equal(saved, true, "The main watchdog must preserve streamed video after the recording renderer crashes.");
    await verify(crashing);
    const reply = await application.evaluate(async ({ BrowserWindow, ipcMain }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      return ipcMain._invokeHandlers.get("pixel:action")({ sender: contents, senderFrame: contents.mainFrame }, "state:get");
    });
    assert.equal(reply.ok, true);
    assert.equal(reply.value.recording.phase, "idle");
    await application.close();
    application = undefined;
  }
  const renderer = await verifyRendererFinalChunks(root);
  console.log(JSON.stringify({ success: true, mode: native ? "ffmpeg" : "chromium-with-empty-path", helperLaunches: helpers, results, renderer }));
} finally {
  if (application) await application.close();
  for (const path of paths) { await rm(path, { force: true }); await rm(path + ".part", { force: true }); }
  await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
