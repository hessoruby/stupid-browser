import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const profile = await mkdtemp(join(tmpdir(), "sb-progress-"));
const video = await readFile("tests/fixtures/video.mp4");
let application, origin;
const received = [];
const server = http.createServer((request,response) => {
  if (request.url === "/video.mp4") {
    received.push({ referrer: request.headers.referer || "none" });
    if (request.headers.referer !== origin + "/") { response.writeHead(403);response.end();return; }
    response.setHeader("Content-Type","video/mp4");response.setHeader("Content-Length",video.length);
    response.write(video.subarray(0,100));setTimeout(()=>response.end(video.subarray(100)),2000);return;
  }
  response.setHeader("Content-Type","text/html");response.end('<title>Download progress</title><video preload="none" src="/video.mp4"></video>');
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));origin="http://127.0.0.1:"+server.address().port;
try {
  application=await electron.launch({args:[resolve(".")],chromiumSandbox:true,env:{...process.env,PIXEL_USER_DATA:profile}});
  const page=await application.firstWindow();await page.waitForFunction(()=>!!window.pixel);
  const invoke=(action,payload)=>page.evaluate(({action,payload})=>window.pixel.invoke(action,payload),{action,payload});
  await invoke("settings:save",{downloadPath:profile});await invoke("navigate",{input:origin});
  await page.waitForFunction(()=>document.title.startsWith("Download progress"));await invoke("video:inspect");
  const state=await invoke("state:get");assert.ok(state.video.resources.length);
  const resource = state.video.resources.find(resource => resource.url === origin + "/video.mp4" && resource.engine !== "yt-dlp");
  assert.ok(resource, "Direct video source is missing");
  await invoke("video:download",{id:resource.id});
  await page.locator('.video-panel progress').waitFor();
  await mkdir("test-results/screenshots",{recursive:true});await page.screenshot({path:"test-results/screenshots/video-progress.png"});
  let done;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const downloads = (await invoke("state:get")).downloads;
    done = downloads.find(download => download.url === resource.url && download.state === "completed");
    if (done) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(done, "Video did not finish downloading");
  const saved = await readFile(done.path);
  assert.equal(saved.length, video.length, "Unexpected downloaded length: " + JSON.stringify({ received, download: done }));
  assert.ok(saved.equals(video), "Downloaded content differs from its source");
  await page.locator('.video-panel').getByText(/COMPLETED/).first().waitFor({ timeout: 5000 });
  console.log("PASS Save Source: required referrer, live progress, completed status and exact saved bytes");
} finally { if(application)await application.close();await new Promise(resolve=>server.close(resolve));await rm(profile,{recursive:true,force:true}); }
