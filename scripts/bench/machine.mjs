import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { join } from "node:path";

const textLimit = 16384;
const gpuOutputLimit = 65536;

function code(error) {
  return typeof error?.code === "string" ? error.code : "READ_FAILED";
}

async function readText(path) {
  let file;
  try {
    file = await fs.open(path, "r");
    const buffer = Buffer.alloc(textLimit + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > textLimit) return { value: null, error: "OUTPUT_TOO_LARGE" };
    const value = buffer.subarray(0, bytesRead).toString("utf8").trim();
    return value ? { value, error: null } : { value: null, error: "EMPTY_VALUE" };
  } catch (error) { return { value: null, error: code(error) }; }
  finally { if (file) await file.close(); }
}

function releaseValue(raw) {
  if (raw.startsWith("'")) return /^'[^']*'$/.test(raw) ? raw.slice(1, -1) : null;
  if (!raw.startsWith('"')) return /^[^\s'"\\$`]+$/.test(raw) ? raw : null;
  if (!raw.endsWith('"')) return null;
  let value = "";
  for (let index = 1; index < raw.length - 1; index++) {
    const character = raw[index];
    if (character === "\\") {
      const next = raw[++index];
      if (index >= raw.length - 1 || !['"', "\\", "$", "`"].includes(next)) return null;
      value += next;
    } else if (['"', "$", "`"].includes(character)) return null;
    else value += character;
  }
  return value || null;
}

async function linuxRelease(paths) {
  const errors = [];
  for (const path of paths) {
    const result = await readText(path);
    if (result.value === null) { errors.push({ source: path, code: result.error }); continue; }
    const values = new Map();
    for (const line of result.value.split("\n")) {
      const matched = /^(ID|VERSION_ID|VERSION)=(.*)$/.exec(line);
      if (matched) values.set(matched[1], releaseValue(matched[2]));
    }
    const id = values.get("ID") ?? null;
    const versionId = values.get("VERSION_ID") ?? null;
    const version = values.get("VERSION") ?? null;
    return { id, versionId, version, source: path,
      status: id && versionId ? "available" : id || versionId || version ? "partial" : "unavailable", errors };
  }
  return { id: null, versionId: null, version: null, source: null, status: "unavailable", errors };
}

async function readAttributes(root, fields) {
  const attributes = await Promise.all(Object.entries(fields).map(async ([key, filename]) => [key, await readText(join(root, filename))]));
  return {
    values: Object.fromEntries(attributes.map(([key, result]) => [key, result.value])),
    errors: attributes.filter(([, result]) => result.error).map(([key, result]) => ({ field: key, code: result.error })),
  };
}

async function cpuFrequency(root) {
  try {
    const names = (await fs.readdir(root)).filter(name => /^policy\d+$/.test(name)).sort((left, right) => Number(left.slice(6)) - Number(right.slice(6)));
    const policies = await Promise.all(names.map(async policy => {
      const { values, errors } = await readAttributes(join(root, policy), {
        governor: "scaling_governor", driver: "scaling_driver", energyPerformancePreference: "energy_performance_preference",
      });
      return { policy, ...values, errors };
    }));
    const measured = policies.some(policy => policy.governor || policy.driver || policy.energyPerformancePreference);
    return { policies, status: !measured ? "unavailable" : policies.some(policy => policy.errors.length) ? "partial" : "available", error: null };
  } catch (error) { return { policies: null, status: "unavailable", error: code(error) }; }
}

async function powerSupply(root) {
  try {
    const names = (await fs.readdir(root)).sort();
    const supplies = await Promise.all(names.map(async name => {
      const { values, errors } = await readAttributes(join(root, name), { type: "type", status: "status", online: "online" });
      const online = values.online === "1" ? true : values.online === "0" ? false : null;
      if (values.online !== null && online === null) errors.push({ field: "online", code: "INVALID_VALUE" });
      return { type: values.type, status: values.status, online, errors };
    }));
    return { supplies, status: supplies.some(supply => supply.errors.length) ? "partial" : "available", error: null };
  } catch (error) { return { supplies: null, status: "unavailable", error: code(error) }; }
}

async function gpuControllers(execute) {
  return new Promise(resolve => {
    const unavailable = error => resolve({ lines: null, status: "unavailable", error });
    try {
      execute("lspci", ["-nn"], { encoding: "utf8", timeout: 3000, maxBuffer: gpuOutputLimit, env: { ...process.env, LC_ALL: "C" } }, (error, stdout) => {
        if (error) return unavailable(code(error));
        if (typeof stdout !== "string") return unavailable("INVALID_OUTPUT");
        if (Buffer.byteLength(stdout, "utf8") > gpuOutputLimit) return unavailable("OUTPUT_TOO_LARGE");
        const lines = stdout.split(/\r?\n/).filter(line => /\b(?:VGA compatible controller|3D controller|Display controller)\b/i.test(line));
        resolve({ lines, status: "available", error: null });
      });
    } catch (error) { unavailable(code(error)); }
  });
}

export async function collectMachineContext(options = {}) {
  const [release, frequency, power, gpu] = await Promise.all([
    linuxRelease(options.osReleasePaths ?? ["/etc/os-release", "/usr/lib/os-release"]),
    cpuFrequency(options.cpuFrequencyRoot ?? "/sys/devices/system/cpu/cpufreq"),
    powerSupply(options.powerSupplyRoot ?? "/sys/class/power_supply"),
    gpuControllers(options.execute ?? execFile),
  ]);
  return { linuxRelease: release, cpuFrequency: frequency, powerSupply: power, gpuControllers: gpu };
}
