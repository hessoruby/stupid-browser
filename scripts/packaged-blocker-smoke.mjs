import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";

const production = resolve(process.env.PIXEL_PRODUCTION_DIRECTORY || "release/linux-unpacked");
const binary = join(production, "stupid-browser");
const output = resolve(process.env.PIXEL_TEST_OUTPUT || "test-results/blocker-packaged");
const profiles = await mkdtemp(join(tmpdir(), "sb-packaged-blocker-"));
const reports = [], requests = [], results = [], children = [];
const cases = [
  { name: "balanced", mode: "balanced", selection: 3, ad: false, tracker: false, hidden: false },
  { name: "strict", mode: "strict", selection: 7, ad: false, tracker: false, hidden: true },
  { name: "off", mode: "off", selection: 0, ad: true, tracker: true, hidden: false },
  { name: "ads-only", mode: "balanced", selection: 1, ad: false, tracker: true, hidden: false },
  { name: "site-exception", mode: "strict", selection: 7, excepted: true, ad: true, tracker: true, hidden: false },
  { name: "localhost", mode: "strict", selection: 7, local: true, ad: true, tracker: true, hidden: false },
];
let port;
const server = http.createServer((request, response) => {
  requests.push({ host: request.headers.host, path: request.url });
  response.setHeader("Access-Control-Allow-Origin", "*");
  if (request.url === "/report") {
    let body = "";
    request.on("data", chunk => body += chunk);
    request.on("end", () => { reports.push(JSON.parse(body)); response.end("ok"); });
    return;
  }
  if (request.url === "/favicon.ico") { response.writeHead(204); response.end(); return; }
  if (/^\/(?:ad|analytics|ordinary)\.js\?/.test(request.url)) {
    response.setHeader("Content-Type", "text/javascript");
    response.end(request.url.startsWith("/ad.js") ? "window.adExecuted=true" :
      request.url.startsWith("/analytics.js") ? "window.trackerExecuted=true" : "window.ordinaryExecuted=true");
    return;
  }
  const name = new URL(request.url, "http://fixture").searchParams.get("case");
  response.setHeader("Content-Type", "text/html");
  response.end(`<title>Packaged blocker fixture</title><h1>Ordinary content</h1><div id="ad-slot">Ad slot</div><script src="/ordinary.js?case=${name}"></script><script src="http://ads.doubleclick.net:${port}/ad.js?case=${name}"></script><script src="http://sb-fixture.scorecardresearch.com:${port}/analytics.js?case=${name}"></script><script>addEventListener('load',()=>{setTimeout(()=>{const late=document.createElement('div');late.className='adsbygoogle-wrapper';late.id='late-ad';late.textContent='Late ad';document.body.append(late)},800);setTimeout(()=>fetch('/report',{method:'POST',body:JSON.stringify({name:${JSON.stringify(name)},ordinary:!!window.ordinaryExecuted,ad:!!window.adExecuted,tracker:!!window.trackerExecuted,hidden:getComputedStyle(document.querySelector('#ad-slot')).display==='none',lateHidden:getComputedStyle(document.querySelector('#late-ad')).display==='none',node:typeof require,bridge:typeof pixel})}),2000)});</script>`);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
port = server.address().port;
async function wait(predicate, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await predicate();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Packaged blocker check timed out.");
}
try {
  await mkdir(output, { recursive: true });
  for (const entry of cases) {
    const profile = join(profiles, entry.name);
    await mkdir(join(profile, "browser"), { recursive: true });
    await writeFile(join(profile, "browser/blocker.json"), JSON.stringify({ mode: entry.mode, easyList: true,
      easyPrivacy: entry.name !== "ads-only", exceptions: entry.excepted ? ["sb-blocker.example"] : [] }));
    await writeFile(join(profile, "browser/shortcuts.json"), "[]");
    const diagnostics = [];
    const environment = { ...process.env, PIXEL_USER_DATA: profile };
    delete environment.ELECTRON_RUN_AS_NODE;
    const child = spawn(binary, [
      ...(process.env.WAYLAND_DISPLAY ? ["--ozone-platform=wayland"] : []),
      "--no-proxy-server",
      "--host-resolver-rules=MAP sb-blocker.example 127.0.0.1, MAP ads.doubleclick.net 127.0.0.1, MAP sb-fixture.scorecardresearch.com 127.0.0.1",
      `http://${entry.local ? "127.0.0.1" : "sb-blocker.example"}:${port}/?case=${entry.name}`,
    ], { env: environment, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    child.stderr.on("data", chunk => diagnostics.push(chunk.toString()));
    const report = await wait(() => {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(`Packaged browser exited during ${entry.name}: ${diagnostics.join("")}`);
      return reports.find(report => report.name === entry.name);
    });
    const cached = JSON.parse(await readFile(join(profile, `browser/filters/rules-${entry.selection}.json`), "utf8"));
    results.push({ name: entry.name, report, selection: cached.selection, networkCount: cached.networkCount, diagnostics });
    await writeFile(join(output, "results.json"), JSON.stringify({ binary, results, requests }, null, 2));
    child.kill("SIGTERM");
    await wait(() => child.exitCode !== null || child.signalCode !== null);
    assert.equal(report.ordinary, true, entry.name);
    assert.equal(report.node, "undefined", entry.name);
    assert.equal(report.bridge, "undefined", entry.name);
    assert.equal(report.ad, entry.ad, entry.name + " ad script");
    assert.equal(report.tracker, entry.tracker, entry.name + " tracker script");
    assert.equal(report.hidden, entry.hidden, entry.name + " generic ad container");
    assert.equal(report.lateHidden, entry.hidden, entry.name + " dynamic generic ad container");
    assert.equal(cached.selection, entry.selection);
    const delivered = requests.filter(request => request.path.includes(`case=${entry.name}`));
    assert.equal(delivered.some(request => request.host.startsWith("ads.doubleclick.net:")), entry.ad, entry.name);
    assert.equal(delivered.some(request => request.host.startsWith("sb-fixture.scorecardresearch.com:")), entry.tracker, entry.name);
    console.log("PASS packaged", entry.name);
  }
} finally {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await new Promise(resolve => server.close(resolve));
  await rm(profiles, { recursive: true, force: true });
}
