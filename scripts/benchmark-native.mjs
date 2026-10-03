import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { spawn, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { createFixtureServer, fixtureVersion } from "./bench/fixture.mjs";
import { parseOptions, chromeIdentity, readIdentity, mergeOwnedSample, rendererSandboxEvidence, cpuIntervals, isolatedEnvironment, stopOwnedProcesses } from "./bench/native-runtime.mjs";
import { createProcessSampler } from "./bench/processes.ts";
import { summarize, createTrialOrder, trialOrderAlgorithm } from "./bench/statistics.ts";
import { collectMachineContext } from "./bench/machine.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const timeoutMs = 30000;
const idleIntervals = 3;

async function fileHash(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function command(file, args) {
  return new Promise((resolve_, reject) => execFile(file, args, { encoding: "utf8", timeout: 10000, maxBuffer: 16384 }, (error, stdout) => error ? reject(error) : resolve_(stdout.trim())));
}

async function checkpoint(path, value) {
  await fs.mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${performance.now().toString().replace(".", "-")}`;
  const file = await fs.open(temporary, "wx", 0o600);
  try {
    try { await file.writeFile(JSON.stringify(value, null, 2) + "\n"); await file.sync(); }
    finally { await file.close(); }
    await fs.rename(temporary, path);
  } catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
}

function sanitized(text, profile) {
  return text.split(profile).join("$TRIAL_PROFILE").replace(/token=[a-zA-Z0-9]+/g, "token=$FIXTURE_TOKEN").slice(-8192);
}

function summaries(trials) {
  const groups = new Map();
  for (const trial of trials) {
    const key = `${trial.browser}/${trial.profileMode}/${trial.tabs}`;
    const group = groups.get(key) ?? [];
    group.push(trial);
    groups.set(key, group);
  }
  return [...groups].map(([case_, trials_]) => {
    const collect = getter => {
      const values = trials_.filter(trial => trial.status === "passed").map(getter).filter(value => typeof value === "number" && Number.isFinite(value));
      return { measuredTrials: values.length, summary: values.length ? summarize(values) : null };
    };
    return { case: case_, attempted: trials_.length, failed: trials_.filter(trial => trial.status !== "passed").length,
      launchToFirstVisibleFixtureReadyMs: collect(trial => trial.launchToFirstVisibleFixtureReadyMs),
      launchToAllFixtureTabsLoadedMs: collect(trial => trial.launchToAllFixtureTabsLoadedMs),
      descendantTreeProcessCount: collect(trial => {
        const sample = trial.processSamples.at(-1);
        return sample?.completeness.discovery && sample?.completeness.identity ? sample.processCount : null;
      }),
      observedProcessCountLowerBound: collect(trial => trial.processSamples.at(-1)?.processCount),
      descendantTreeRssBytes: collect(trial => trial.processSamples.at(-1)?.rssBytes),
      descendantTreePssBytes: collect(trial => trial.processSamples.at(-1)?.pssBytes),
      idleCpuPercent: collect(trial => trial.idleCpuPercent),
    };
  });
}

async function environment(options) {
  if (process.platform !== "linux" || typeof process.getuid !== "function" || process.getuid() === 0) throw new Error("Native benchmark requires a non-root Linux user");
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) throw new Error("A headed desktop display is required");
  for (const path of [options.chrome, options.stupid]) await fs.access(path, fs.constants.X_OK);
  const asar = join(dirname(options.stupid), "resources/app.asar");
  await fs.access(asar, fs.constants.R_OK);
  const chromeReportedVersion = await command(options.chrome, ["--version"]);
  const chrome = chromeIdentity(chromeReportedVersion);
  const manifest = JSON.parse(await fs.readFile(join(project, "package.json"), "utf8"));
  let commit = null, dirty = null;
  try { commit = await command("git", ["-C", project, "rev-parse", "HEAD"]); dirty = Boolean(await command("git", ["-C", project, "status", "--porcelain"])); } catch {}
  const [chromeSha256, stupidSha256, appAsarSha256] = await Promise.all([fileHash(options.chrome), fileHash(options.stupid), fileHash(asar)]);
  const harnessFiles = ["scripts/benchmark-native.mjs", "scripts/bench/fixture.mjs", "scripts/bench/native-runtime.mjs", "scripts/bench/processes.ts", "scripts/bench/statistics.ts", "scripts/bench/machine.mjs"];
  const harnessSha256 = Object.fromEntries(await Promise.all(harnessFiles.map(async path => [path, await fileHash(join(project, path))])));
  return {
    platform: process.platform, architecture: process.arch, kernel: os.release(), hostnameRecorded: false,
    cpus: os.cpus().map(cpu => ({ model: cpu.model, speedMHz: cpu.speed })), logicalCpus: os.cpus().length,
    totalMemoryBytes: os.totalmem(), nodeVersion: process.version, codeCommit: commit, workingTreeDirty: dirty, harnessSha256,
    machineAtStart: await collectMachineContext(),
    display: process.env.DISPLAY ?? null, waylandDisplay: process.env.WAYLAND_DISPLAY ?? null,
    sessionType: process.env.XDG_SESSION_TYPE ?? null, displayKindDeclaredByOperator: options.displayKind, displayKindIndependentlyVerified: false,
    backgroundUserProcessesControlled: false, initialPasswordGate: "unconfigured; no human interaction",
    browsers: {
      chrome: { ...chrome, versionCommandOutput: chromeReportedVersion, authenticityEstablishedByVersionString: false, executable: options.chrome, sha256: chromeSha256 },
      stupid: { edition: manifest.productName, productVersionFromSourceManifest: manifest.version, executable: options.stupid, sha256: stupidSha256, appAsarSha256,
        electronVersionFromSourceManifest: manifest.devDependencies.electron,
        expectedChromiumVersionFromElectronRelease: manifest.devDependencies.electron === "44.5.1" ? "152.0.7977.130" : null },
    },
  };
}

async function runLaunch({ browser, tabs, profile, id, fixture, options, signal, prime = false }) {
  const registered = fixture.registerTrial(id, tabs);
  const binary = options[browser];
  const args = browser === "chrome" ? [`--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--window-size=1200,850", ...registered.urls] : registered.urls;
  const start = performance.now();
  const child = spawn(binary, args, { env: isolatedEnvironment(profile), detached: true, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "", spawnError = null, exited = null;
  child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString()).slice(-16384); });
  child.on("error", error => { spawnError = error; });
  child.on("exit", (code, signal_) => { exited = { code, signal: signal_ }; });
  const identities = new Map();
  const record = { browser, tabs, profileMode: prime ? "priming" : null, status: "running", launchToFirstVisibleFixtureReadyMs: null, launchToAllFixtureTabsLoadedMs: null,
    fixturePages: [], firstVisibleFixtureReady: null, processSamples: [], idleCpuIntervals: [], idleCpuPercent: null, sandbox: null, stderr: "" };
  const alive = () => {
    if (signal.aborted) throw new Error("Benchmark interrupted");
    if (spawnError) throw spawnError;
    if (exited) throw new Error(`Browser exited before trial completion (${exited.code ?? exited.signal})`);
  };
  const observe = sample => {
    record.processSamples.push(sample);
    mergeOwnedSample(identities, sample, child.pid);
  };
  try {
    const identityDeadline = performance.now() + 2000;
    while (!identities.has(child.pid)) {
      alive();
      try { identities.set(child.pid, await readIdentity(child.pid)); }
      catch { if (performance.now() >= identityDeadline) throw new Error("Owned browser PID identity unavailable"); await delay(10, undefined, { signal }); }
    }
    const deadline = start + timeoutMs;
    let snapshot;
    while (true) {
      alive();
      snapshot = registered.snapshot();
      if (snapshot.firstVisibleReady && snapshot.loaded.length === tabs) break;
      if (performance.now() >= deadline) throw new Error(`Fixture timeout: visible ready=${Boolean(snapshot.firstVisibleReady)}, loaded=${snapshot.loaded.length}/${tabs}`);
      await delay(25, undefined, { signal });
    }
    record.firstVisibleFixtureReady = snapshot.firstVisibleReady;
    record.fixturePages = snapshot.loaded;
    record.chromiumVersionsObservedInUserAgent = [...new Set(snapshot.loaded.map(page => /Chrome\/(\d+\.\d+\.\d+\.\d+)/.exec(page.userAgent)?.[1]).filter(Boolean))];
    record.electronVersionsObservedInUserAgent = [...new Set(snapshot.loaded.map(page => /Electron\/(\d+\.\d+\.\d+)/.exec(page.userAgent)?.[1]).filter(Boolean))];
    record.launchToFirstVisibleFixtureReadyMs = snapshot.firstVisibleReady.receivedAtMonotonicMs - start;
    record.launchToAllFixtureTabsLoadedMs = Math.max(...snapshot.loaded.map(value => value.receivedAtMonotonicMs)) - start;
    record.sandboxProofAttempts = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await delay(250, undefined, { signal });
      alive();
      const sample = await createProcessSampler(child.pid).sample();
      observe(sample);
      alive();
      record.sandbox = await rendererSandboxEvidence(sample);
      record.sandboxProofAttempts.push(record.sandbox);
      if (record.sandbox.verified || record.sandbox.status === "unsafe") break;
    }
    if (!record.sandbox.verified) throw new Error(`Renderer namespace/seccomp sandbox proof is ${record.sandbox.status}`);
    if (!prime) {
      await delay(options.settleMs, undefined, { signal });
      alive();
      const sampler = createProcessSampler(child.pid);
      const samples = [];
      for (let index = 0; index <= idleIntervals; index++) {
        if (index) await delay(options.sampleMs, undefined, { signal });
        alive();
        const sample = await sampler.sample();
        observe(sample);
        samples.push(sample);
        alive();
      }
      record.idleCpuIntervals = cpuIntervals(samples);
      if (record.idleCpuIntervals.every(interval => interval.complete)) {
        const elapsed = record.idleCpuIntervals.reduce((sum, interval) => sum + interval.elapsedMs, 0);
        const cpu = record.idleCpuIntervals.reduce((sum, interval) => sum + interval.deltaTicks / interval.clockTicksPerSecond, 0);
        record.idleCpuPercent = cpu / (elapsed / 1000) * 100;
      }
      record.idleCpuPercentDefinition = "Observed descendant-tree CPU seconds / elapsed wall seconds × 100; 100% is one logical CPU";
    }
    record.status = "passed";
  } catch (error) {
    record.status = "failed";
    record.error = sanitized(error.message, profile);
    const snapshot = registered.snapshot();
    record.firstVisibleFixtureReady ??= snapshot.firstVisibleReady;
    record.fixturePages = snapshot.loaded;
    if (snapshot.firstVisibleReady) record.launchToFirstVisibleFixtureReadyMs = snapshot.firstVisibleReady.receivedAtMonotonicMs - start;
  } finally {
    record.stderr = sanitized(stderr, profile);
    record.childExitBeforeCleanup = exited;
    try {
      if (child.pid && !identities.has(child.pid)) throw new Error("Spawned browser cleanup ownership is unknown: root identity was not recorded");
      if (child.pid) await stopOwnedProcesses(child, identities, profile);
    }
    catch (error) { record.status = "failed"; record.cleanupError = sanitized(error.message, profile); }
    registered.dispose();
    record.trialElapsedIncludingCleanupMs = performance.now() - start;
  }
  return record;
}

export async function runBenchmark(options) {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  const report = {
    schemaVersion: 1, startedAtUTC: new Date().toISOString(), status: "initializing", options: { ...options },
    methodology: {
      readiness: "Native spawn invocation to server receipt of first visible fixture beacon after DOM controls are installed and two requestAnimationFrame callbacks; includes beacon delivery overhead",
      allLoaded: "Native spawn invocation to server receipt of load-timeline beacons from every requested fixture tab; background tabs may be throttled",
      profileModes: { fresh: "Unique empty temporary profile", warm: "Unique temporary profile initialized by one separate one-tab priming launch, then reused once" },
      osColdMeasured: false, profileCaches: "Fixture HTML is no-store; browser initialization caches may differ between modes; OS file cache is neither flushed nor controlled",
      processScope: "Owned browser root plus observed descendants; pre-detached helpers may be omitted. Snapshots are non-atomic; missing or unstable accounting is null with partial totals and issues retained",
      memory: "RSS sums count shared mappings in each process; PSS apportions shared mappings. Protected smaps remains protected",
      shutdown: "SIGTERM then bounded SIGKILL only for processes with recorded PID/starttime ownership, owned session membership, or exact temporary-profile crashpad database argument; signal shutdown may retain unclean-exit profile metadata",
      sandbox: "Every launch must provide renderer PID/starttime identity, separate user UID map, nested PID namespace, Seccomp2, and NoNewPrivs1",
      fixtureVersion, timeoutMs, idleIntervals, ordering: trialOrderAlgorithm, summaryP95: "Nearest-rank; 5 trials make p95 equal the maximum",
      uncontrolledBackgroundUserProcesses: true,
    },
    unmeasured: ["True OS-cold startup", "Browser UI readiness", "Speedometer3.1", "Tab-switch latency", "GPU memory", "GPU utilization", "Real website/network load performance", "Authenticated/DRM compatibility"],
    environment: null, order: [], trials: [], summaries: [],
  };
  let fixture, profilesRoot;
  try {
    report.environment = await environment(options);
    await checkpoint(options.output, report);
    fixture = await createFixtureServer();
    profilesRoot = await fs.mkdtemp(join(os.tmpdir(), "sb-native-benchmark-"));
    const cases = ["chrome", "stupid"].flatMap(browser => ["fresh", "warm"].flatMap(profileMode => options.tabs.map(tabs => ({ browser, profileMode, tabs }))));
    report.order = createTrialOrder(cases, options.repetitions, options.seed);
    report.status = "running";
    await checkpoint(options.output, report);
    for (let index = 0; index < report.order.length; index++) {
      if (controller.signal.aborted) throw new Error("Benchmark interrupted");
      const planned = report.order[index];
      const profile = join(profilesRoot, `trial-${index}`);
      await fs.mkdir(profile, { mode: 0o700 });
      let priming = null;
      if (planned.case.profileMode === "warm") priming = await runLaunch({ ...planned.case, tabs: 1, profile, id: `prime-${index}`, fixture, options, signal: controller.signal, prime: true });
      const trial = priming?.status === "failed" ? { ...planned.case, status: "failed", error: "Warm profile priming failed", processSamples: [], idleCpuPercent: null } :
        await runLaunch({ ...planned.case, profile, id: `trial-${index}`, fixture, options, signal: controller.signal });
      Object.assign(trial, { id: index + 1, repetition: planned.repetition, profileMode: planned.case.profileMode, priming });
      report.trials.push(trial);
      report.summaries = summaries(report.trials);
      await checkpoint(options.output, report);
      console.log(`${index + 1}/${report.order.length} ${trial.browser} ${trial.profileMode} tabs=${trial.tabs} ${trial.status}${trial.error ? `: ${trial.error}` : ""}`);
      if (trial.cleanupError || priming?.cleanupError || trial.sandbox?.verified === false || priming?.sandbox?.verified === false) throw new Error("Stopping run after cleanup or sandbox evidence failure");
      await fs.rm(profile, { recursive: true, force: true });
    }
    report.status = report.trials.some(trial => trial.status === "failed") ? "failed" : "completed";
  } catch (error) {
    report.status = controller.signal.aborted ? "interrupted" : "failed";
    report.error = error.message;
  } finally {
    report.finalizationErrors = [];
    if (report.environment) {
      try { report.environment.machineAtEnd = await collectMachineContext(); }
      catch (error) { report.finalizationErrors.push(`Final machine context unavailable: ${error.code ?? "READ_FAILED"}`); }
    }
    if (fixture) {
      try { await fixture.close(); }
      catch (error) { report.finalizationErrors.push({ stage: "fixture", error: error.message }); }
    }
    report.ownedProcessCleanupIncomplete = report.trials.some(trial => trial.cleanupError || trial.priming?.cleanupError);
    report.temporaryProfilesRemoved = false;
    if (profilesRoot && !report.ownedProcessCleanupIncomplete) {
      try { await fs.rm(profilesRoot, { recursive: true, force: true }); report.temporaryProfilesRemoved = true; }
      catch (error) { report.finalizationErrors.push({ stage: "profiles", error: sanitized(error.message, profilesRoot) }); }
    }
    if (report.finalizationErrors.length || report.ownedProcessCleanupIncomplete) report.status = "failed";
    report.finishedAtUTC = new Date().toISOString();
    report.summaries = summaries(report.trials);
    try { await checkpoint(options.output, report); }
    catch (error) { throw new Error(`${report.error ?? `Benchmark ${report.status}`}; final checkpoint failed: ${error.message}`); }
    finally { process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt); }
  }
  console.log(`Native benchmark ${report.status}; raw observations: ${options.output}`);
  return report.status === "completed" ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.slice(2).includes("--help")) {
    console.log("node --import tsx scripts/benchmark-native.mjs --chrome PATH --stupid PATH [--repetitions 5] [--settle-ms 1000] [--sample-ms 1000] [--tabs 1,5,10,20] [--seed TEXT] [--display-kind xvfb|desktop|unknown] [--output PATH]");
  } else {
    try { process.exitCode = await runBenchmark(parseOptions(process.argv.slice(2))); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
