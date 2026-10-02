import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const profile = await mkdtemp(join(tmpdir(), "sb-progress-"));
const video = await readFile("tests/fixtures/video.mp4");
let application, origin;
const server = http.createServer((request,response) => {
  if (request.url === "/video.mp4") {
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
  await invoke("video:download",{id:state.video.resources[0].id});
  await page.locator('.video-panel progress').waitFor();
  await mkdir("test-results/screenshots",{recursive:true});await page.screenshot({path:"test-results/screenshots/video-progress.png"});
  await page.waitForFunction(async()=>{const s=await window.pixel.invoke("state:get");return s.downloads.some(d=>d.state==="completed")});
  const done=(await invoke("state:get")).downloads[0];assert.deepEqual(await readFile(done.path),video);
  assert.ok(await page.locator('.video-panel').getByText(/COMPLETED/).count());
  console.log("PASS Save Source: required referrer, live progress, completed status and exact saved bytes");
} finally { if(application)await application.close();await new Promise(resolve=>server.close(resolve));await rm(profile,{recursive:true,force:true}); }
