import { before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

let fixture: Record<string, any>;
let runtime: Record<string, any>;
before(async () => {
  fixture = await import(pathToFileURL(join(__dirname, "../scripts/bench/fixture.mjs")).href).catch(() => ({}));
  runtime = await import(pathToFileURL(join(__dirname, "../scripts/bench/native-runtime.mjs")).href).catch(() => ({}));
});

test("the fixture accepts only registered tab beacons and preserves the first visible readiness observation", async (t) => {
  assert.equal(typeof fixture.createFixtureServer, "function");
  const server = await fixture.createFixtureServer();
  t.after(() => server.close());
  const trial = server.registerTrial("test-trial", 2);
  const page = await fetch(trial.urls[0]);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const endpoint = new URL(trial.urls[0]);
  endpoint.pathname = endpoint.pathname.replace("/page/", "/beacon/");
  const payload = { stage: "ready", visibility: "visible", userAgent: "Test Browser", viewport: { width: 1000, height: 700 }, navigation: { responseEnd: 12, domContentLoadedEventEnd: 20, loadEventEnd: 25, serverTiming: [], notRestoredReasons: null } };
  const send = (url: URL, body: unknown) => fetch(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  assert.equal((await send(endpoint, payload)).status, 204);
  const first = trial.snapshot().firstVisibleReady;
  assert.equal(first.tab, 0);
  assert.equal(first.visibility, "visible");
  assert.deepEqual(first.navigation, { responseEnd: 12, domContentLoadedEventEnd: 20, loadEventEnd: 25 });
  assert.equal((await send(endpoint, payload)).status, 204);
  assert.deepEqual(trial.snapshot().firstVisibleReady, first);
  const unknown = new URL(endpoint);
  unknown.pathname = unknown.pathname.replace(/\/0$/, "/99");
  assert.equal((await send(unknown, payload)).status, 404);
  const forged = new URL(endpoint);
  forged.searchParams.set("token", "unregistered");
  assert.equal((await send(forged, payload)).status, 404);
  assert.equal(trial.snapshot().loaded.length, 0);
  assert.equal((await send(endpoint, { ...payload, stage: "loaded" })).status, 204);
  assert.equal(trial.snapshot().loaded.length, 1);
});

test("invalid or hidden ready beacons cannot complete a benchmark trial", async (t) => {
  assert.equal(typeof fixture.createFixtureServer, "function");
  const server = await fixture.createFixtureServer();
  t.after(() => server.close());
  const trial = server.registerTrial("invalid-trial", 1);
  const endpoint = new URL(trial.urls[0]);
  endpoint.pathname = endpoint.pathname.replace("/page/", "/beacon/");
  for (const body of [ {}, { stage: "ready", visibility: "hidden" }, { stage: "loaded", visibility: "visible", userAgent: "x", viewport: { width: -1, height: 700 }, navigation: {} } ]) {
    assert.equal((await fetch(endpoint, { method: "POST", body: JSON.stringify(body) })).status, 400);
  }
  assert.equal(trial.snapshot().firstVisibleReady, null);
  assert.equal(trial.snapshot().loaded.length, 0);
});

test("loaded background views may have a zero viewport without counting as visibly ready", async (t) => {
  const server = await fixture.createFixtureServer();
  t.after(() => server.close());
  const trial = server.registerTrial("zero-viewport", 1);
  const endpoint = new URL(trial.urls[0]);
  endpoint.pathname = endpoint.pathname.replace("/page/", "/beacon/");
  const payload = { stage: "loaded", visibility: "hidden", userAgent: "Test Browser", viewport: { width: 0, height: 0 }, navigation: { loadEventEnd: 25 } };
  assert.equal((await fetch(endpoint, { method: "POST", body: JSON.stringify(payload) })).status, 204);
  assert.deepEqual(trial.snapshot().loaded[0].viewport, { width: 0, height: 0 });
  assert.equal(trial.snapshot().firstVisibleReady, null);
  assert.equal((await fetch(endpoint, { method: "POST", body: JSON.stringify({ ...payload, stage: "ready", visibility: "visible" }) })).status, 400);
});

test("operator options reject unsafe numeric ranges and unknown switches before launching", () => {
  assert.equal(typeof runtime.parseOptions, "function");
  const options = runtime.parseOptions(["--chrome", "/chrome", "--stupid", "/stupid", "--repetitions", "1", "--tabs", "1,5", "--settle-ms", "1000", "--sample-ms", "1000", "--seed", "pilot"]);
  assert.deepEqual(options.tabs, [1, 5]);
  assert.equal(options.repetitions, 1);
  assert.equal(runtime.parseOptions(["--chrome", "/chrome", "--stupid", "/stupid", "--display-kind", "xvfb"]).displayKind, "xvfb");
  for (const extra of [["--tabs", "1,1"], ["--tabs", "2"], ["--repetitions", "0"], ["--sample-ms", "1"], ["--settle-ms", "-1"], ["--no-sandbox"], ["--seed", ""]]) {
    assert.throws(() => runtime.parseOptions(["--chrome", "/chrome", "--stupid", "/stupid", ...extra]));
  }
});

test("Chrome edition detection accepts official product labels without relabeling Chromium", () => {
  assert.equal(typeof runtime.chromeIdentity, "function");
  assert.deepEqual(runtime.chromeIdentity("Google Chrome for Testing 154.0.8037.92"), { edition: "Google Chrome for Testing", reportedVersion: "154.0.8037.92" });
  assert.deepEqual(runtime.chromeIdentity("Google Chrome 154.0.8037.92"), { edition: "Google Chrome", reportedVersion: "154.0.8037.92" });
  assert.throws(() => runtime.chromeIdentity("Chromium 154.0.8037.92"));
});

test("CPU intervals report missing accounting as null instead of a complete zero", () => {
  assert.equal(typeof runtime.cpuIntervals, "function");
  const samples = [
    { startedAtMonotonicMs: 1000, endedAtMonotonicMs: 1000, cpuTicks: 10, clockTicksPerSecond: 100, completeness: { cpu: true } },
    { startedAtMonotonicMs: 2000, endedAtMonotonicMs: 2000, cpuTicks: 15, clockTicksPerSecond: 100, completeness: { cpu: true } },
    { startedAtMonotonicMs: 3000, endedAtMonotonicMs: 3000, cpuTicks: 18, clockTicksPerSecond: 100, completeness: { cpu: false } },
  ];
  const intervals = runtime.cpuIntervals(samples);
  assert.equal(intervals[0].cpuPercent, 5);
  assert.equal(intervals[0].complete, true);
  assert.equal(intervals[1].cpuPercent, null);
  assert.equal(intervals[1].observedCpuPercentLowerBound, 3);
  assert.equal(intervals[1].complete, false);
});

test("renderer classification accepts observed flattened Chrome argv without matching URL values or longer flags", () => {
  assert.equal(typeof runtime.isRendererCommandLine, "function");
  for (const command of [
    "chrome\0--type=renderer\0--gpu-client-id=7\0",
    "/cache/chrome-linux64/chrome --type=renderer --gpu-client-id=7 --user-data-dir=/temporary-profile\0\0\0",
    "/path/stupid browser/stupid-browser --type=renderer --renderer-client-id=2\0",
  ]) assert.equal(runtime.isRendererCommandLine(command), true);
  for (const command of [
    "chrome\0--type=renderer-evil\0",
    "chrome\0https://example.test/?value=--type=renderer\0",
    "chrome --type=renderer-evil --gpu-client-id=7\0",
    "chrome --url=https://example.test/?value=--type=renderer\0",
    "chrome https://example.test/?value=--type=renderer\0",
    "chrome https://example.test/?value= --type=renderer\0",
    "chrome --user-data-dir=/temporary-profile https://example.test/ --type=renderer\0",
  ]) assert.equal(runtime.isRendererCommandLine(command), false);
});

test("sandbox proof requires an owned renderer identity, namespace separation, and seccomp filtering", async (t) => {
  assert.equal(typeof runtime.rendererSandboxEvidence, "function");
  const root = await mkdtemp(join(tmpdir(), "sb-benchmark-sandbox-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const pid of [100, 101]) await mkdir(join(root, String(pid)));
  await writeFile(join(root, "100/uid_map"), "0 0 4294967295\n");
  await writeFile(join(root, "100/status"), "NSpid:\t100\n");
  const fields = Array.from({ length: 30 }, () => "0");
  fields[0] = "S";
  fields[1] = "100";
  fields[19] = "110";
  await writeFile(join(root, "101/stat"), "101 (renderer) " + fields.join(" "));
  await writeFile(join(root, "101/cmdline"), "chrome\0--type=renderer\0");
  await writeFile(join(root, "101/uid_map"), "0 1000 1\n");
  const status = "NoNewPrivs:\t1\nSeccomp:\t2\nNSpid:\t101 7\n";
  await writeFile(join(root, "101/status"), status);
  const sample = { rootPid: 100, processes: [{ pid: 101, startTimeTicks: 110 }], completeness: { discovery: true, identity: true } };
  assert.equal((await runtime.rendererSandboxEvidence(sample, root)).verified, true);
  await writeFile(join(root, "101/cmdline"), "/cache/chrome-linux64/chrome --type=renderer --gpu-client-id=7\0\0");
  assert.equal((await runtime.rendererSandboxEvidence(sample, root)).verified, true);
  sample.completeness.discovery = false;
  assert.equal((await runtime.rendererSandboxEvidence(sample, root)).verified, false);
  sample.completeness.discovery = true;
  await writeFile(join(root, "100/status"), "NSpid:\t100 5\n");
  assert.equal((await runtime.rendererSandboxEvidence(sample, root)).verified, false);
  await writeFile(join(root, "100/status"), "NSpid:\t100\n");
  await writeFile(join(root, "101/status"), status.replace("Seccomp:\t2", "Seccomp:\t0"));
  assert.equal((await runtime.rendererSandboxEvidence(sample, root)).verified, false);
  await writeFile(join(root, "101/status"), status);
  sample.processes[0].startTimeTicks = 999;
  assert.equal((await runtime.rendererSandboxEvidence(sample, root)).verified, false);
});

test("cleanup finds an exact temporary-profile orphan after its browser root exits and leaves unrelated processes alive", async (t) => {
  const profile = await mkdtemp(join(tmpdir(), "sb-benchmark-owned-test-"));
  const root = spawn(process.execPath, ["-e", "setTimeout(()=>{},150)"], { detached: true, stdio: "ignore" });
  const helper = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)", "--", `--database=${profile}/Crashpad`], { detached: true, stdio: "ignore" });
  const unrelated = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });
  t.after(async () => { for (const child of [root, helper, unrelated]) child.kill("SIGKILL"); await rm(profile, { recursive: true, force: true }); });
  const identity = await runtime.readIdentity(root.pid);
  await new Promise(resolve => root.once("exit", resolve));
  await runtime.stopOwnedProcesses(root, new Map([[root.pid, identity]]), profile);
  const helperExited = helper.exitCode !== null || helper.signalCode !== null || await Promise.race([
    new Promise(resolve => helper.once("exit", () => resolve(true))), delay(200).then(() => false),
  ]);
  assert.equal(helperExited, true);
  assert.equal(unrelated.exitCode, null);
  assert.equal(unrelated.signalCode, null);
});

test("replacement root samples cannot add cleanup owners or overwrite the original root identity", () => {
  assert.equal(typeof runtime.mergeOwnedSample, "function");
  const original = { pid: 100, startTimeTicks: 110 };
  const identities = new Map([[100, original]]);
  const replacement = { rootPid: 100, rootStartTimeTicks: 999, processes: [{ pid: 100, startTimeTicks: 999 }, { pid: 101, startTimeTicks: 1000 }] };
  assert.throws(() => runtime.mergeOwnedSample(identities, replacement, 100), /root identity/i);
  assert.deepEqual([...identities], [[100, original]]);
  runtime.mergeOwnedSample(identities, { rootPid: 100, rootStartTimeTicks: 110, processes: [{ pid: 100, startTimeTicks: 110 }, { pid: 102, startTimeTicks: 200 }] }, 100);
  assert.equal(identities.get(100), original);
  assert.deepEqual(identities.get(102), { pid: 102, startTimeTicks: 200 });
});
