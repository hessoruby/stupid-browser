import { _electron as electron } from "playwright";
import { build } from "esbuild";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function verifyRendererFinalChunks(root) {
  const directory = await mkdtemp(join(root, "renderer-regression-"));
  const fixture = join(directory, "fixture.cjs");
  const renderer = join(directory, "renderer.js");
  await build({ entryPoints: ["src/renderer/recording.ts"], outfile: renderer, bundle: true, platform: "browser", format: "iife", globalName: "RecordingFixture" });
  await writeFile(fixture, "const {app,BrowserWindow}=require('electron');app.setPath('userData',process.env.PIXEL_USER_DATA);app.enableSandbox();app.whenReady().then(()=>{const window=new BrowserWindow({webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});window.loadURL('data:text/html,<h1>Recording regression fixture</h1>')});");
  const application = await electron.launch({
    args: [fixture, ...(process.env.STUPID_BROWSER_TEST_WAYLAND === "1" ? ["--ozone-platform=wayland"] : [])],
    chromiumSandbox: true, env: { ...process.env, PIXEL_USER_DATA: join(directory, "profile") },
  });
  try {
    const page = await application.firstWindow();
    await page.waitForLoadState();
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 2;
      canvas.getContext("2d").fillRect(0, 0, 2, 2);
      const data = Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), character => character.charCodeAt(0));
      window.fixtureCalls = [];
      window.fixtureStop = undefined;
      window.fixtureMode = "normal";
      window.pixel = {
        onEvent(callback) { window.fixtureStop = callback; },
        async invoke(action, payload) {
          window.fixtureCalls.push({ action, bytes: payload?.data?.byteLength });
          if (action === "recording:prepare") return { id: "job", native: false };
          if (action === "recording:frame") return { width: 2, height: 2, data };
          if (action === "recording:begin" && window.fixtureMode === "cancel")
            window.fixtureStop({ type: "stop-recording" });
        },
      };
    });
    await page.addScriptTag({ path: renderer });
    await page.evaluate(async () => {
      window.fixtureRecorder = new RecordingFixture.ScreenRecorder();
      await window.fixtureRecorder.toggle({ phase: "idle" });
      window.fixtureEvents = [];
      for (const type of ["error", "dataavailable", "stop"])
        window.fixtureRecorder.recorder.addEventListener(type, event => window.fixtureEvents.push({ type, state: window.fixtureRecorder.recorder?.state, bytes: event.data?.size }));
    });
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      const extra = document.createElement("canvas");
      extra.width = extra.height = 2;
      extra.getContext("2d").fillRect(0, 0, 2, 2);
      window.fixtureRecorder.stream.addTrack(extra.captureStream(15).getVideoTracks()[0]);
    });
    await page.waitForFunction(() => window.fixtureCalls.some(call => call.action === "recording:finish"));
    const failure = await page.evaluate(() => ({ calls: window.fixtureCalls, events: window.fixtureEvents, id: window.fixtureRecorder.id }));
    assert.ok(failure.events.some(event => event.type === "error" && event.state === "inactive"));
    assert.ok(failure.events.some(event => event.type === "dataavailable" && event.bytes > 0));
    const chunk = failure.calls.findIndex(call => call.action === "recording:chunk" && call.bytes > 0);
    const finish = failure.calls.findIndex(call => call.action === "recording:finish");
    assert.ok(chunk >= 0 && finish > chunk, "The encoder's final blob must reach the file before recording:finish.");
    assert.equal(failure.id, undefined);
    await page.evaluate(async () => {
      window.fixtureCalls = [];
      window.fixtureMode = "cancel";
      window.fixtureRecorder = new RecordingFixture.ScreenRecorder();
      await window.fixtureRecorder.toggle({ phase: "idle" });
    });
    const cancelled = await page.evaluate(() => ({ calls: window.fixtureCalls, id: window.fixtureRecorder.id, stopping: !!window.fixtureRecorder.stopping }));
    assert.ok(cancelled.calls.some(call => call.action === "recording:finish"));
    assert.equal(cancelled.calls.some(call => call.action === "recording:chunk"), false);
    assert.equal(cancelled.id, undefined);
    assert.equal(cancelled.stopping, false);
    return { finalChunkBeforeFinish: true, inactiveEncoderError: true, unstartedEncoderCancellation: true };
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
}
