import { mkdir as ensureResultsDirectory } from "node:fs/promises";
await ensureResultsDirectory("test-results/screenshots", { recursive: true });
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
const profile = await mkdtemp(join(tmpdir(), "sb-youtube-ui-"));
let application;
try {
  application = await electron.launch({
    args: [resolve(".")],
    chromiumSandbox: true,
    env: { ...process.env, PIXEL_USER_DATA: profile },
  });
  const page = await application.firstWindow();
  await page.waitForFunction(() => !!window.pixel);
  await application.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.show();
    win.setSize(1400, 900);
  });
  await page
    .getByRole("heading", { name: "STUPID BROWSER", exact: true })
    .waitFor();
  await page.screenshot({
    path: "test-results/screenshots/newtab-refined.png",
  });
  const invoke = (action, payload) =>
    page.evaluate(
      ({ action, payload }) => window.pixel.invoke(action, payload),
      { action, payload },
    );
  await invoke("settings:save", { downloadPath: profile });
  await invoke("navigate", {
    input: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
  });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await invoke("video:inspect");
  const state = await invoke("state:get");
  assert.ok(
    state.video.resources.some((r) => r.engine === "yt-dlp"),
    state.video.message,
  );
  await page
    .getByRole("button", { name: "DOWNLOAD", exact: true })
    .first()
    .click();
  const deadline = Date.now() + 120000;
  let result;
  while (Date.now() < deadline) {
    const state = await invoke("state:get");
    result = state.downloads.find((d) => d.engine === "yt-dlp");
    if (result && result.state !== "progressing") break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(result?.state, "completed", result?.error);
  await invoke("navigate", { input: "pixel://downloads" });
  await page.getByRole("button", { name: "OPEN FILE", exact: true }).waitFor();
  await page.screenshot({
    path: "test-results/screenshots/video-downloaded.png",
  });
  const { stdout } = await promisify(execFile)("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type,width,height",
    "-of",
    "json",
    result.path,
  ]);
  const streams = JSON.parse(stdout).streams;
  assert.ok(streams.some((s) => s.codec_type === "video"));
  assert.ok(streams.some((s) => s.codec_type === "audio"));
  await invoke("navigate", {
    input: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
  });
  await invoke("video:inspect");
  await page
    .locator(".list-row")
    .filter({ hasText: "AUDIO ONLY" })
    .getByRole("button", { name: "DOWNLOAD", exact: true })
    .click();
  let audio;
  const audioDeadline = Date.now() + 120000;
  while (Date.now() < audioDeadline) {
    const current = await invoke("state:get");
    audio = current.downloads.find(
      (d) => d.engine === "yt-dlp" && d.format === "ba",
    );
    if (audio && audio.state !== "progressing") break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(audio?.state, "completed", audio?.error);
  const audioProbe = await promisify(execFile)("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type",
    "-of",
    "json",
    audio.path,
  ]);
  const audioStreams = JSON.parse(audioProbe.stdout).streams;
  assert.ok(audioStreams.some((s) => s.codec_type === "audio"));
  assert.ok(!audioStreams.some((s) => s.codec_type === "video"));
  await page
    .getByRole("button", { name: "UPDATE HELPER", exact: true })
    .click();
  await page
    .getByText("Video helper ready:", { exact: false })
    .waitFor({ timeout: 240000 });
  const helper = (await invoke("state:get")).videoTools;
  assert.equal(helper.updating, false);
  await writeFile(
    "test-results/youtube-browser-results.json",
    JSON.stringify(
      {
        date: new Date().toISOString(),
        state: result.state,
        bytes: result.received,
        qualityChoices: state.video.resources.length,
        streams,
        audioStreams,
        helper,
        tested: "Toolbar quality panel → Download → Downloads completed file",
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS YouTube video and audio-only downloads, helper update and playable files",
  );
} finally {
  if (application) await application.close();
  await rm(profile, { recursive: true, force: true });
}
