import { _electron as electron } from "playwright";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BlockerRules } from "../src/main/blocker/rules.ts";
import http from "node:http";
const root = await mkdtemp(join(tmpdir(), "sb-blocker-benchmark-")), results = {};
let port;
const server = http.createServer((request, response) => {
  if (request.url === "/banner.js") { response.setHeader("Content-Type", "text/javascript"); setTimeout(() => response.end("window.ad=true"), 200); return; }
  response.setHeader("Content-Type", "text/html");
  response.end(`<title>Page load benchmark</title><h1>Ordinary page content</h1><script src="http://ads.doubleclick.net:${port}/banner.js"></script>`);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
port = server.address().port;
await mkdir("test-results/blocker", { recursive: true });
try {
  for (const mode of ["off", "balanced"]) {
    const profile = join(root, mode);
    await mkdir(join(profile, "browser"), { recursive: true });
    await writeFile(join(profile, "browser/shortcuts.json"), "[]");
    await writeFile(join(profile, "browser/blocker.json"), JSON.stringify({ mode, easyList: true, easyPrivacy: true, exceptions: [] }));
    const runs = [];
    for (let i = 0; i < 4; i++) {
      const start = performance.now();
      const app = await electron.launch({ args: [resolve("."), "--no-proxy-server", "--host-resolver-rules=MAP sb-benchmark.example 127.0.0.1, MAP ads.doubleclick.net 127.0.0.1"], chromiumSandbox: true, env: { ...process.env, PIXEL_USER_DATA: profile } });
      try {
        let page;
        const deadline = Date.now() + 20000;
        while (!page && Date.now() < deadline) {
          page = app.context().pages().find(page => page.url() === "pixel-app://ui/index.html");
          if (!page) await new Promise(resolve => setTimeout(resolve, 30));
        }
        if (!page) throw new Error("Browser UI did not open");
        await page.waitForFunction(() => !!window.pixel);
        const startupMs = performance.now() - start;
        const metrics = await app.evaluate(({ app }) => app.getAppMetrics().map(({ type, memory }) => ({ type, memory })));
        let pageLoadMs;
        if (i === 3) {
          const origin = `http://sb-benchmark.example:${port}/`, started = performance.now();
          await page.evaluate(url => window.pixel.invoke("navigate", { input: url }), origin);
          let loaded = false;
          while (!loaded && performance.now() - started < 20000) {
            const state = await page.evaluate(() => window.pixel.invoke("state:get"));
            const tab = state.tabs.find(t => t.id === state.activeTabId);
            loaded = tab.url === origin && !tab.loading && !tab.error;
            if (!loaded) await new Promise(resolve => setTimeout(resolve, 20));
          }
          if (!loaded) throw new Error("Page load benchmark failed");
          pageLoadMs = Math.round(performance.now() - started);
        }
        runs.push({ startupMs: Math.round(startupMs), metrics, pageLoadMs });
      } finally { await app.close(); }
    }
    results[mode] = { cold: runs[0], warm: runs.slice(1) };
  }
  const saved = JSON.parse(await readFile("assets/filters/default.json", "utf8"));
  const before = process.memoryUsage().heapUsed, load = performance.now();
  const rules = new BlockerRules({ ...saved, data: new Uint8Array(Buffer.from(saved.data, "base64")) });
  const decodeMs = performance.now() - load, heapDelta = process.memoryUsage().heapUsed - before;
  const timings = [], outcomes = { ads: 0, trackers: 0, allowed: 0 };
  for (let i = 0; i < 12000; i++) {
    const url = i % 3 === 0 ? "https://ads.doubleclick.net/banner.js?n=" + i : i % 3 === 1 ? "https://sb-fixture.scorecardresearch.com/analytics.js?n=" + i : "https://github.com/assets/app.js?n=" + i;
    const start = performance.now();
    const category = rules.match(url, "https://news.example/", "script");
    if (i >= 2000) timings.push((performance.now() - start) * 1000);
    outcomes[category || "allowed"]++;
  }
  timings.sort((a, b) => a - b);
  results.rules = { decodeMs: +decodeMs.toFixed(2), approximateHeapDeltaMiB: +(heapDelta / 1048576).toFixed(2),
    serializedMiB: +(saved.data.length * 0.75 / 1048576).toFixed(2), outcomes,
    matchMicroseconds: { p50: +timings[Math.floor(timings.length * .5)].toFixed(2), p95: +timings[Math.floor(timings.length * .95)].toFixed(2), p99: +timings[Math.floor(timings.length * .99)].toFixed(2) } };
  results.scope = "Local machine, sequential launches with empty new-tab shortcuts. Warm runs use compiled caches. Synthetic page contains one ad script with a deliberate 200 ms server delay. Match timing includes URL parsing; RAM and startup are measurements, not promises.";
  await writeFile("test-results/blocker/performance.json", JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally { await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); }
