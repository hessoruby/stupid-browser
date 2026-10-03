import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { getCurrentFuseWire } = require("@electron/fuses");
const { listPackage } = require("@electron/asar");
const production = resolve(process.env.PIXEL_PRODUCTION_DIRECTORY || "release/linux-unpacked");
const binary = join(production, "stupid-browser");
const root = await mkdtemp(join(tmpdir(), "sb-production-"));
const reports = [], children = [], diagnostics = [];
let server;
const wait = async (predicate, timeout = 20000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Production browser check timed out.");
};
function launch(args, extra = {}) {
  const child = spawn(binary, args, { env: { ...process.env, PIXEL_USER_DATA: join(root, "profile"), ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  child.stderr.on("data", chunk => diagnostics.push(chunk.toString()));
  return child;
}
try {
  const wire = await getCurrentFuseWire(binary);
  for (const key of [0, 2, 3, 7]) assert.equal(wire[key], 48);
  assert.equal(wire[5], 49);
  const files = listPackage(join(production, "resources/app.asar"));
  assert.ok(files.every(file => /^\/(?:dist|assets)(?:\/|$)/.test(file) || ["/package.json", "/LICENSE"].includes(file)));
  assert.ok(files.includes("/LICENSE"));
  assert.ok(!files.some(file => /\.map$|\.log$|\.env$|\.git|test-results|browser\/history/.test(file)));
  await writeFile(join(root, "injected.cjs"), `require('node:fs').writeFileSync(${JSON.stringify(join(root, "injected"))},'unsafe');`);
  server = http.createServer((request, response) => {
    if (request.url === "/report") {
      let body = "";
      request.on("data", chunk => body += chunk);
      request.on("end", () => { reports.push(JSON.parse(body)); response.end("ok"); });
      return;
    }
    response.setHeader("Content-Type", "text/html");
    response.end(`<title>Production security fixture</title><h1>Production security fixture</h1><script>(async()=>{document.cookie='production=yes';localStorage.setItem('production','yes');const idb=await new Promise(resolve=>{const r=indexedDB.open('production');r.onsuccess=()=>{r.result.close();resolve(true)};r.onerror=()=>resolve(false)});fetch('/report',{method:'POST',body:JSON.stringify({path:location.pathname,node:typeof require,process:typeof process,bridge:typeof pixel,cookie:document.cookie,storage:localStorage.getItem('production'),idb})})})()</script>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  await mkdir(join(root, "profile/browser"), { recursive: true });
  await writeFile(join(root, "profile/browser/blocker.json"), JSON.stringify({ mode: "strict", easyList: true, easyPrivacy: true, exceptions: [] }));
  const main = launch([origin + "/first"], { ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--require=" + join(root, "injected.cjs") });
  await wait(() => reports.find(report => report.path === "/first"));
  const second = launch([origin + "/second", "file:///etc/passwd", "javascript:alert(1)", "pixel-app://ui/index.html"]);
  await wait(() => reports.find(report => report.path === "/second"));
  await wait(() => second.exitCode !== null);
  assert.equal(second.exitCode, 0);
  for (const report of reports) {
    assert.equal(report.node, "undefined"); assert.equal(report.process, "undefined"); assert.equal(report.bridge, "undefined");
    assert.equal(report.cookie, "production=yes"); assert.equal(report.storage, "yes"); assert.equal(report.idb, true);
  }
  assert.equal(await readFile(join(root, "injected")).then(() => true, () => false), false);
  main.kill("SIGTERM");
  await wait(() => main.exitCode !== null || main.signalCode !== null);
  for (const flag of ["--remote-debugging-port=9237", "--disable-web-security", "--ignore-certificate-errors"]) {
    const child = launch([flag], { PIXEL_USER_DATA: join(root, "rejected") });
    await wait(() => child.exitCode !== null || child.signalCode !== null);
    assert.notEqual(child.exitCode, 0, flag);
  }
  await mkdir("test-results/security", { recursive: true });
  await writeFile("test-results/security/production-results.json", JSON.stringify({ wire, files, reports, checks: ["production fuses", "package allowlist", "normal executable launch", "Node environment injection ignored", "website sandbox", "cookies/localStorage/IndexedDB", "single-instance URL forwarding", "dangerous launch flags rejected"], diagnostics }, null, 2));
  console.log("PASS production fuses, package contents, strict filter worker and 8 packaged runtime checks");
} catch (error) {
  console.error(diagnostics.join(""));
  throw error;
} finally {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
