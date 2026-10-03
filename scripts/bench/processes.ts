import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

export interface SamplerOptions {
  procRoot?: string;
  clockTicksPerSecond?: number;
}

export interface SamplingIssue {
  pid: number | null;
  stage: "discovery" | "identity" | "memory" | "cpu" | "clock";
  code: string;
}

interface ProcessStat {
  pid: number;
  parentPid: number;
  startTimeTicks: number;
  cpuTicks: number;
}

export interface ProcessSample extends ProcessStat {
  rssBytes: number | null;
  pssBytes: number | null;
}

export interface ProcessTreeSample {
  rootPid: number;
  rootStartTimeTicks: number | null;
  processCount: number;
  processes: ProcessSample[];
  rssBytes: number | null;
  pssBytes: number | null;
  knownRssBytes: number;
  knownPssBytes: number;
  cpuTicks: number;
  liveCpuTicks: number;
  cpuSeconds: number | null;
  clockTicksPerSecond: number | null;
  complete: boolean;
  completeness: {discovery: boolean; identity: boolean; memory: boolean; cpu: boolean};
  issues: SamplingIssue[];
  startedAtMonotonicMs: number;
  endedAtMonotonicMs: number;
  snapshotKind: "non-atomic";
  cpuAccounting: "observed-process-lifetime-lower-bound";
}

export interface ProcessSampler {
  sample(): Promise<ProcessTreeSample>;
}

function integer(value: string): number {
  if (!/^\d+$/.test(value)) throw Object.assign(new Error("Invalid process statistic"), {code: "INVALID_STAT"});
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw Object.assign(new Error("Unsafe process statistic"), {code: "INVALID_STAT"});
  return parsed;
}

function parseStat(text: string, expectedPid: number): ProcessStat {
  const opening = text.indexOf("(");
  const closing = text.lastIndexOf(")");
  if (opening < 1 || closing < opening) throw Object.assign(new Error("Malformed process statistic"), {code: "INVALID_STAT"});
  const pid = integer(text.slice(0, opening).trim());
  const fields = text.slice(closing + 1).trim().split(/\s+/);
  if (pid !== expectedPid || fields.length < 20) throw Object.assign(new Error("Mismatched process statistic"), {code: "INVALID_STAT"});
  const cpuTicks = integer(fields[11]) + integer(fields[12]);
  if (!Number.isSafeInteger(cpuTicks)) throw Object.assign(new Error("Unsafe CPU statistic"), {code: "INVALID_STAT"});
  return {pid, parentPid: integer(fields[1]), startTimeTicks: integer(fields[19]), cpuTicks};
}

function parseMemory(text: string): {rssBytes: number; pssBytes: number} {
  const read = (name: string) => {
    const matched = text.match(new RegExp(`^${name}:\\s+(\\d+)\\s+kB\\s*$`, "m"));
    if (!matched) throw Object.assign(new Error("Missing memory statistic"), {code: "INVALID_MEMORY"});
    const bytes = integer(matched[1]) * 1024;
    if (!Number.isSafeInteger(bytes)) throw Object.assign(new Error("Unsafe memory statistic"), {code: "INVALID_MEMORY"});
    return bytes;
  };
  return {rssBytes: read("Rss"), pssBytes: read("Pss")};
}

function errorCode(error: unknown): string {
  return error && typeof error === "object" && "code" in error ? String(error.code) : "READ_FAILED";
}

async function clockTickrate(): Promise<number> {
  return new Promise((resolve, reject) => {
    execFile("getconf", ["CLK_TCK"], {encoding: "utf8", timeout: 5000, maxBuffer: 1024}, (error, stdout) => {
      if (error) return reject(error);
      const ticks = Number(stdout.trim());
      if (!Number.isSafeInteger(ticks) || ticks < 1) return reject(Object.assign(new Error("Invalid clock tickrate"), {code: "INVALID_TICKRATE"}));
      resolve(ticks);
    });
  });
}

async function mapBounded<T, U>(values: readonly T[], fn: (value: T) => Promise<U>): Promise<U[]> {
  const results: U[] = new Array(values.length);
  let next = 0;
  await Promise.all(Array.from({length: Math.min(values.length, 16)}, async () => {
    while (next < values.length) {
      const index = next++;
      results[index] = await fn(values[index]);
    }
  }));
  return results;
}

export function createProcessSampler(rootPid: number, options: SamplerOptions = {}): ProcessSampler {
  if (!Number.isSafeInteger(rootPid) || rootPid < 1) throw new Error("Root PID must be a positive integer");
  if (options.clockTicksPerSecond !== undefined && (!Number.isSafeInteger(options.clockTicksPerSecond) || options.clockTicksPerSecond < 1)) {
    throw new Error("Clock ticks per second must be a positive integer");
  }
  const procRoot = options.procRoot ?? "/proc";
  const readStat = async (pid: number) => parseStat(await fs.readFile(join(procRoot, String(pid), "stat"), "utf8"), pid);
  const observedCpu = new Map<string, number>();
  let previous = new Map<number, number>();
  let rootStartTimeTicks: number | null = null;
  let cpuComplete = true;
  let tickrate: Promise<{value: number | null; error?: string}> | undefined;
  let pending = Promise.resolve();

  const sample = async (): Promise<ProcessTreeSample> => {
    const startedAtMonotonicMs = performance.now();
    const issues: SamplingIssue[] = [];
    const completeness = {discovery: true, identity: true, memory: true, cpu: cpuComplete};
    const issue = (pid: number | null, stage: SamplingIssue["stage"], code: string) => issues.push({pid, stage, code});
    tickrate ??= options.clockTicksPerSecond !== undefined ? Promise.resolve({value: options.clockTicksPerSecond})
      : clockTickrate().then(value => ({value}), error => ({value: null, error: errorCode(error)}));
    const clock = await tickrate;
    if (clock.error) {
      issue(null, "clock", clock.error);
      completeness.cpu = false;
    }

    const discovered = new Map<number, ProcessStat>();
    let enumeratedPids = new Set<number>();
    try {
      const pids = (await fs.readdir(procRoot)).filter(name => /^[1-9]\d*$/.test(name)).map(Number).sort((left, right) => left - right);
      enumeratedPids = new Set(pids);
      await mapBounded(pids, async pid => {
        try { discovered.set(pid, await readStat(pid)); }
        catch (error) { completeness.discovery = false; issue(pid, "discovery", errorCode(error)); }
      });
    } catch (error) {
      completeness.discovery = false;
      issue(null, "discovery", errorCode(error));
    }
    const root = discovered.get(rootPid);
    const rootValid = root && (rootStartTimeTicks === null || root.startTimeTicks === rootStartTimeTicks);
    if (rootValid) rootStartTimeTicks ??= root.startTimeTicks;
    else {
      completeness.identity = false;
      issue(rootPid, "identity", root ? "ROOT_PID_REUSED" : "ROOT_UNAVAILABLE");
    }
    const selected = new Map<number, ProcessStat>();
    if (rootValid) {
      selected.set(rootPid, root);
      const children = new Map<number, ProcessStat[]>();
      for (const process of discovered.values()) {
        const siblings = children.get(process.parentPid) ?? [];
        siblings.push(process);
        children.set(process.parentPid, siblings);
      }
      const queue = [rootPid];
      for (let index = 0; index < queue.length; index++) {
        for (const child of children.get(queue[index]) ?? []) {
          if (!selected.has(child.pid)) { selected.set(child.pid, child); queue.push(child.pid); }
        }
      }
    }

    const measured = await mapBounded([...selected.values()], async expected => {
      let before: ProcessStat;
      try { before = await readStat(expected.pid); }
      catch (error) { completeness.identity = false; issue(expected.pid, "identity", errorCode(error)); return null; }
      if (before.startTimeTicks !== expected.startTimeTicks || before.parentPid !== expected.parentPid) {
        completeness.identity = false;
        issue(expected.pid, "identity", before.startTimeTicks !== expected.startTimeTicks ? "PID_REUSED" : "PARENT_CHANGED");
        return null;
      }
      let memory: {rssBytes: number; pssBytes: number} | null = null;
      try { memory = parseMemory(await fs.readFile(join(procRoot, String(expected.pid), "smaps_rollup"), "utf8")); }
      catch (error) { completeness.memory = false; issue(expected.pid, "memory", errorCode(error)); }
      let after: ProcessStat;
      try { after = await readStat(expected.pid); }
      catch (error) { completeness.identity = false; issue(expected.pid, "identity", errorCode(error)); return null; }
      if (after.startTimeTicks !== before.startTimeTicks || after.parentPid !== before.parentPid) {
        completeness.identity = false;
        issue(expected.pid, "identity", after.startTimeTicks !== before.startTimeTicks ? "PID_REUSED" : "PARENT_CHANGED");
        return null;
      }
      return {...after, rssBytes: memory?.rssBytes ?? null, pssBytes: memory?.pssBytes ?? null};
    });
    const candidates = new Map(measured.filter((process): process is ProcessSample => process !== null).map(process => [process.pid, process]));
    try {
      const finalPids = new Set((await fs.readdir(procRoot)).filter(name => /^[1-9]\d*$/.test(name)).map(Number));
      for (const pid of candidates.keys()) {
        if (!finalPids.has(pid)) {
          candidates.delete(pid);
          completeness.identity = false;
          issue(pid, "identity", "PROCESS_DISAPPEARED");
        }
      }
      const newcomers = await mapBounded([...finalPids].filter(pid => !enumeratedPids.has(pid)), async pid => {
        try { return await readStat(pid); }
        catch (error) { completeness.discovery = false; issue(pid, "discovery", errorCode(error)); return null; }
      });
      const ancestry = new Map(discovered);
      for (const newcomer of newcomers) if (newcomer) ancestry.set(newcomer.pid, newcomer);
      for (const newcomer of newcomers) {
        const visited = new Set<number>();
        let current: ProcessStat | undefined = newcomer ?? undefined;
        while (current && !visited.has(current.pid)) {
          if (current.pid === rootPid) {
            completeness.discovery = false;
            issue(newcomer!.pid, "discovery", "TREE_CHANGED");
            break;
          }
          visited.add(current.pid);
          current = ancestry.get(current.parentPid);
        }
      }
    } catch (error) {
      completeness.discovery = false;
      issue(null, "discovery", errorCode(error));
    }
    if (rootValid) {
      try {
        const finalRoot = await readStat(rootPid);
        if (finalRoot.startTimeTicks !== rootStartTimeTicks) {
          completeness.identity = false; issue(rootPid, "identity", "ROOT_PID_REUSED"); candidates.clear();
        } else if (candidates.has(rootPid)) candidates.get(rootPid)!.cpuTicks = finalRoot.cpuTicks;
      } catch (error) {
        completeness.identity = false; issue(rootPid, "identity", errorCode(error)); candidates.clear();
      }
    }
    const belongs = (process: ProcessSample): boolean => {
      const visited = new Set<number>();
      let current: ProcessSample | undefined = process;
      while (current && !visited.has(current.pid)) {
        if (current.pid === rootPid) return true;
        visited.add(current.pid);
        current = candidates.get(current.parentPid);
      }
      return false;
    };
    const processes = [...candidates.values()].filter(belongs).sort((left, right) => left.pid - right.pid);
    const current = new Map(processes.map(process => [process.pid, process.startTimeTicks]));
    for (const [pid, start] of previous) {
      if (current.get(pid) !== start) {
        completeness.cpu = false;
        issue(pid, "cpu", current.has(pid) ? "PID_REUSED" : "PROCESS_NO_LONGER_OBSERVED");
      }
    }
    for (const process of processes) {
      const key = `${process.pid}:${process.startTimeTicks}`;
      const earlier = observedCpu.get(key) ?? 0;
      if (process.cpuTicks < earlier) { completeness.cpu = false; issue(process.pid, "cpu", "CPU_COUNTER_REGRESSED"); }
      observedCpu.set(key, Math.max(earlier, process.cpuTicks));
    }
    previous = current;
    completeness.cpu &&= completeness.discovery && completeness.identity;
    cpuComplete = completeness.cpu;
    completeness.memory &&= completeness.discovery && completeness.identity && current.has(rootPid);
    const cpuTicks = [...observedCpu.values()].reduce((total, value) => total + value, 0);
    const knownRssBytes = processes.reduce((total, process) => total + (process.rssBytes ?? 0), 0);
    const knownPssBytes = processes.reduce((total, process) => total + (process.pssBytes ?? 0), 0);
    return {
      rootPid, rootStartTimeTicks, processes, processCount: processes.length,
      rssBytes: completeness.memory ? knownRssBytes : null,
      pssBytes: completeness.memory ? knownPssBytes : null,
      knownRssBytes, knownPssBytes, cpuTicks,
      liveCpuTicks: processes.reduce((total, process) => total + process.cpuTicks, 0),
      cpuSeconds: clock.value === null ? null : cpuTicks / clock.value,
      clockTicksPerSecond: clock.value,
      complete: Object.values(completeness).every(Boolean), completeness,
      issues: issues.sort((left, right) => (left.pid ?? -1) - (right.pid ?? -1) || left.stage.localeCompare(right.stage) || left.code.localeCompare(right.code)),
      startedAtMonotonicMs, endedAtMonotonicMs: performance.now(),
      snapshotKind: "non-atomic", cpuAccounting: "observed-process-lifetime-lower-bound",
    };
  };
  return {sample: () => {
    const result = pending.then(sample);
    pending = result.then(() => undefined, () => undefined);
    return result;
  }};
}
