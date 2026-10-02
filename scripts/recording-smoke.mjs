import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import http from "node:http";
const run = promisify(execFile),
  profile = await mkdtemp(join(tmpdir(), "sb-tab-recording-"));
const server = http.createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(
    '<title>Current tab recording</title><body style="margin:0;background:rgb(0,128,0);height:100vh"><canvas width="100" height="100"></canvas><script>let i=0;setInterval(()=>{const ctx=document.querySelector("canvas").getContext("2d");ctx.fillStyle=i++%2?"white":"black";ctx.fillRect(0,0,100,100)},100)</script></body>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = "http://127.0.0.1:" + server.address().port;
let application;
const files = [];
try {
  application = await electron.launch({
    args: [resolve(".")],
    chromiumSandbox: true,
    env: { ...process.env, PIXEL_USER_DATA: profile },
  });
  const page = await application.firstWindow();
  await page.waitForFunction(() => !!window.pixel);
  const invoke = (action, payload) =>
    page.evaluate(
      ({ action, payload }) => window.pixel.invoke(action, payload),
      { action, payload },
    );
  await application.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.show();
    win.focus();
    win.setSize(900, 650);
  });
  await invoke("navigate", { input: url });
  await page.waitForFunction(
    () => document.title === "Current tab recording / STUPID BROWSER",
  );
  await new Promise((r) => setTimeout(r, 200));
  const viewport = await application.evaluate(
    async ({ webContents }, url) =>
      (
        await webContents
          .getAllWebContents()
          .find((w) => w.getURL() === url + "/")
          .capturePage()
      ).getSize(),
    url,
  );
  await page
    .getByRole("button", { name: "Record current tab", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Stop recording and save", exact: true })
    .waitFor({ timeout: 15000 });
  assert.equal(
    await page
      .locator(".record-button")
      .evaluate((n) => getComputedStyle(n).backgroundColor),
    "rgb(208, 0, 0)",
  );
  let state = await invoke("state:get");
  const path = state.recording.path;
  files.push(path);
  await new Promise((r) => setTimeout(r, 2400));
  await page
    .getByRole("button", { name: "Stop recording and save", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Record current tab", exact: true })
    .waitFor({ timeout: 15000 });
  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type,width,height,codec_name:format=duration",
    "-of",
    "json",
    path,
  ]);
  const metadata = JSON.parse(stdout);
  assert.equal(metadata.streams[0].codec_type, "video");
  assert.equal(metadata.streams[0].width, Math.floor(viewport.width / 2) * 2);
  assert.equal(metadata.streams[0].height, Math.floor(viewport.height / 2) * 2);
  assert.ok(Number(metadata.format.duration) > 1);
  await run("ffmpeg", ["-v", "error", "-i", path, "-f", "null", "-"]);
  const pixels = await run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      path,
      "-vf",
      "crop=2:2:450:250",
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ],
    { encoding: "buffer" },
  );
  assert.ok(
    pixels.stdout[1] > 110 &&
      pixels.stdout[1] < 150 &&
      pixels.stdout[0] < 20 &&
      pixels.stdout[2] < 20,
    "Captured frame must contain the tab pixels, not the desktop or toolbar",
  );
  await page
    .getByRole("button", { name: "Record current tab", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Stop recording and save", exact: true })
    .waitFor();
  state = await invoke("state:get");
  files.push(state.recording.path);
  await new Promise((r) => setTimeout(r, 1500));
  await application.close();
  application = undefined;
  await run("ffmpeg", [
    "-v",
    "error",
    "-i",
    state.recording.path,
    "-f",
    "null",
    "-",
  ]);
  await mkdir("test-results", { recursive: true });
  await writeFile(
    "test-results/recording-results.json",
    JSON.stringify(
      {
        success: true,
        metadata,
        tested:
          "Current tab viewport, changing frames, red scissors, stop/save and quit/save",
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS current-tab capture, viewport dimensions/pixels, red scissors, playable output and quit finalization",
  );
} finally {
  if (application) await application.close();
  for (const file of files) await rm(file, { force: true });
  await new Promise((r) => server.close(r));
  await rm(profile, { recursive: true, force: true });
}
