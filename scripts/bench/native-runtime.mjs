import fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";

export function parseOptions(arguments_) {
  const values = new Map();
  const allowed = new Set(["chrome", "stupid", "repetitions", "settle-ms", "sample-ms", "tabs", "output", "seed", "display-kind"]);
  for (let index = 0; index < arguments_.length; index += 2) {
    const name = arguments_[index]?.replace(/^--/, "");
    const value = arguments_[index + 1];
    if (!arguments_[index]?.startsWith("--") || !allowed.has(name) || value === undefined || value.startsWith("--") || values.has(name)) throw new Error("Invalid, missing, or duplicate operator option");
    values.set(name, value);
  }
  if (!values.get("chrome") || !values.get("stupid")) throw new Error("--chrome PATH and --stupid PATH are required");
  const number = (name, fallback, min, max) => {
    const value = values.get(name) ?? String(fallback);
    const parsed = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new Error(`--${name} must be an integer between ${min} and ${max}`);
    return parsed;
  };
  const tabs = (values.get("tabs") ?? "1,5,10,20").split(",").map(value => /^\d+$/.test(value) ? Number(value) : NaN);
  if (!tabs.length || new Set(tabs).size !== tabs.length || tabs.some(value => ![1, 5, 10, 20].includes(value))) throw new Error("--tabs must contain distinct values from 1,5,10,20");
  const seed = values.get("seed") ?? "stupid-browser-native-v1";
  if (!seed.length || seed.length > 200) throw new Error("--seed must be a nonempty string of at most 200 characters");
  if (values.has("output") && !values.get("output")) throw new Error("--output must be a nonempty path");
  const displayKind = values.get("display-kind") ?? "unknown";
  if (!["xvfb", "desktop", "unknown"].includes(displayKind)) throw new Error("--display-kind must be xvfb, desktop, or unknown");
  return {
    chrome: resolve(values.get("chrome")), stupid: resolve(values.get("stupid")),
    repetitions: number("repetitions", 5, 1, 100), settleMs: number("settle-ms", 1000, 0, 60000),
    sampleMs: number("sample-ms", 1000, 100, 60000), tabs, seed, displayKind,
    output: resolve(values.get("output") ?? `benchmarks/${new Date().toISOString().replace(/[:.]/g, "-")}-native-raw.json`),
  };
}

export function chromeIdentity(text) {
  const match = /^Google Chrome (for Testing )?(\d+\.\d+\.\d+\.\d+)\b/.exec(text);
  if (!match) throw new Error("--chrome must report Google Chrome or Google Chrome for Testing");
  return { edition: match[1] ? "Google Chrome for Testing" : "Google Chrome", reportedVersion: match[2] };
}

export async function readIdentity(pid, procRoot = "/proc") {
  const text = await fs.readFile(join(procRoot, String(pid), "stat"), "utf8");
  const fields = text.slice(text.lastIndexOf(")") + 1).trim().split(/\s+/);
  if (Number(text.slice(0, text.indexOf("("))) !== pid || fields.length < 20) throw new Error("Invalid owned process identity");
  return { pid, state: fields[0], parentPid: Number(fields[1]), processGroup: Number(fields[2]), session: Number(fields[3]), startTimeTicks: Number(fields[19]) };
}

export function mergeOwnedSample(identities, sample, rootPid) {
  const original = identities.get(rootPid);
  const measured = sample.processes.find(process_ => process_.pid === rootPid);
  if (!original || sample.rootPid !== rootPid || sample.rootStartTimeTicks !== original.startTimeTicks || measured?.startTimeTicks !== original.startTimeTicks) {
    throw new Error("Sample root identity differs from the originally owned browser");
  }
  for (const process_ of sample.processes) if (process_.pid !== rootPid) identities.set(process_.pid, process_);
}

export function isRendererCommandLine(command) {
  const args = command.split("\0").filter(Boolean);
  if (args.length > 1) return args.includes("--type=renderer");
  const firstSwitch = args[0]?.match(/^(.*?)\s+(--[^\s]+)(?:\s|$)/);
  return firstSwitch?.[2] === "--type=renderer" && !/\bhttps?:\/\//i.test(firstSwitch[1]);
}

export async function rendererSandboxEvidence(sample, procRoot = "/proc") {
  const renderers = [];
  const issues = [];
  let rootMap, rootNamespacePidDepth;
  try {
    const [map, status] = await Promise.all([
      fs.readFile(join(procRoot, String(sample.rootPid), "uid_map"), "utf8"),
      fs.readFile(join(procRoot, String(sample.rootPid), "status"), "utf8"),
    ]);
    rootMap = map.trim();
    rootNamespacePidDepth = (status.match(/^NSpid:\s*(.+)$/m)?.[1] ?? "").trim().split(/\s+/).filter(Boolean).length;
  } catch (error) { return { verified: false, status: "unavailable", renderers, issues: [{ code: error.code ?? "ROOT_NAMESPACE_UNAVAILABLE" }] }; }
  for (const process of sample.processes) {
    try {
      const command = await fs.readFile(join(procRoot, String(process.pid), "cmdline"), "utf8");
      if (!isRendererCommandLine(command)) continue;
      const before = await readIdentity(process.pid, procRoot);
      const [status, map] = await Promise.all([
        fs.readFile(join(procRoot, String(process.pid), "status"), "utf8"),
        fs.readFile(join(procRoot, String(process.pid), "uid_map"), "utf8"),
      ]);
      const after = await readIdentity(process.pid, procRoot);
      const field = name => status.match(new RegExp(`^${name}:\\s*(.+)$`, "m"))?.[1].trim();
      const seccompMode = Number(field("Seccomp"));
      const noNewPrivileges = Number(field("NoNewPrivs"));
      const namespacePidDepth = (field("NSpid") ?? "").split(/\s+/).filter(Boolean).length;
      const userNamespaceSeparated = map.trim() !== rootMap && map.trim().length > 0;
      const identityVerified = before.startTimeTicks === process.startTimeTicks && after.startTimeTicks === before.startTimeTicks;
      const metadataAvailable = Number.isFinite(seccompMode) && Number.isFinite(noNewPrivileges) && rootNamespacePidDepth > 0 && namespacePidDepth > 0 && map.trim().length > 0;
      const safeValues = seccompMode === 2 && noNewPrivileges === 1 && namespacePidDepth > rootNamespacePidDepth && userNamespaceSeparated;
      renderers.push({ pid: process.pid, startTimeTicks: process.startTimeTicks, seccompMode, noNewPrivileges, namespacePidDepth, rootNamespacePidDepth, userNamespaceSeparated, identityVerified, metadataAvailable,
        unsafe: identityVerified && metadataAvailable && !safeValues, verified: identityVerified && metadataAvailable && safeValues });
    } catch (error) { issues.push({ pid: process.pid, code: error.code ?? "SANDBOX_READ_FAILED" }); }
  }
  const coverageComplete = sample.completeness.discovery === true && sample.completeness.identity === true;
  const verified = coverageComplete && renderers.length > 0 && issues.length === 0 && renderers.every(renderer => renderer.verified);
  const status = renderers.some(renderer => renderer.unsafe) ? "unsafe" : verified ? "verified" : !coverageComplete ? "incomplete" : "unavailable";
  return { verified, status, renderers, issues, processDiscoveryComplete: sample.completeness.discovery, processIdentityComplete: sample.completeness.identity };
}

export function cpuIntervals(samples) {
  return samples.slice(1).map((after, index) => {
    const before = samples[index];
    const elapsedMs = (after.startedAtMonotonicMs + after.endedAtMonotonicMs - before.startedAtMonotonicMs - before.endedAtMonotonicMs) / 2;
    const deltaTicks = after.cpuTicks - before.cpuTicks;
    const tickrate = after.clockTicksPerSecond;
    const valid = Number.isFinite(elapsedMs) && elapsedMs > 0 && Number.isFinite(deltaTicks) && deltaTicks >= 0 && Number.isFinite(tickrate) && tickrate > 0 && before.clockTicksPerSecond === tickrate;
    const observed = valid ? deltaTicks / tickrate / (elapsedMs / 1000) * 100 : null;
    const complete = valid && before.completeness.cpu && after.completeness.cpu;
    return { elapsedMs, deltaTicks, clockTicksPerSecond: tickrate, complete, cpuPercent: complete ? observed : null, observedCpuPercentLowerBound: observed };
  });
}

export function isolatedEnvironment(profile) {
  const env = { ...process.env, PIXEL_USER_DATA: profile, XDG_CONFIG_HOME: join(profile, "xdg-config"), XDG_CACHE_HOME: join(profile, "xdg-cache"), XDG_DATA_HOME: join(profile, "xdg-data") };
  for (const name of ["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE", "ELECTRON_DISABLE_SANDBOX", "CHROME_DEVEL_SANDBOX"]) delete env[name];
  return env;
}

export async function stopOwnedProcesses(child, identities, profile) {
  const discovered = new Map(identities);
  const rootIdentity = discovered.get(child.pid);
  if (!rootIdentity) throw new Error("Cannot stop browser without its recorded process identity");
  const live = async identity => {
    try { const current = await readIdentity(identity.pid); return current.state !== "Z" && current.startTimeTicks === identity.startTimeTicks ? current : null; }
    catch (error) { if (["ENOENT", "ESRCH"].includes(error.code)) return null; throw error; }
  };
  const discover = async () => {
    const anchor = await live(rootIdentity) || (await Promise.all([...discovered.values()].map(live))).find(identity => identity?.session === child.pid);
    if (!anchor && !profile) return;
    const names = await fs.readdir("/proc");
    const sessionCandidates = [], profileCandidates = [];
    for (const name of names) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const identity = await readIdentity(Number(name));
        if (identity.pid === child.pid) continue;
        if (anchor && identity.session === child.pid && identity.processGroup === child.pid) sessionCandidates.push(identity);
        else if (profile) {
          const args = (await fs.readFile(join("/proc", name, "cmdline"), "utf8")).split("\0");
          if (args.some(argument => argument.startsWith(`--database=${profile}/`))) profileCandidates.push(identity);
        }
      } catch {}
    }
    const anchorStillOwned = anchor && await live(anchor);
    for (const identity of [...profileCandidates, ...(anchorStillOwned ? sessionCandidates : [])]) discovered.set(identity.pid, identity);
  };
  await discover();
  const signal = async name => {
    for (const identity of [...discovered.values()].sort((left, right) => left.pid === child.pid ? -1 : right.pid === child.pid ? 1 : left.pid - right.pid)) {
      if (!await live(identity)) continue;
      try { process.kill(identity.pid, name); } catch (error) { if (error.code !== "ESRCH") throw error; }
    }
  };
  await signal("SIGTERM");
  const deadline = performance.now() + 2000;
  while (performance.now() < deadline) {
    if (!(await Promise.all([...discovered.values()].map(live))).some(Boolean)) return;
    await delay(50);
  }
  await discover();
  await signal("SIGKILL");
  await delay(50);
  const survivors = (await Promise.all([...discovered.values()].map(live))).filter(Boolean);
  if (survivors.length) throw new Error(`Owned processes still present after cleanup: ${survivors.map(value => value.pid).join(",")}`);
}
