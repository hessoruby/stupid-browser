import { before, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

let machine: Record<string, any>;
before(async () => {
  machine = await import(pathToFileURL(join(__dirname, "../scripts/bench/machine.mjs")).href);
});

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(join(tmpdir(), "sb-benchmark-machine-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const options = {
    osReleasePaths: [join(root, "os-release"), join(root, "fallback-release")],
    cpuFrequencyRoot: join(root, "cpufreq"),
    powerSupplyRoot: join(root, "power_supply"),
    execute: (_file: string, _args: string[], _options: unknown, callback: (error: Error | null, stdout: string) => void) => {
      callback(Object.assign(new Error("Unavailable"), { code: "ENOENT" }), "");
    },
  };
  return { root, options };
}

test("machine context records only requested OS, frequency, power and GPU values", async (t) => {
  const { root, options } = await fixture(t);
  await fs.writeFile(options.osReleasePaths[0], 'ID=testlinux\nVERSION_ID="24.10"\nVERSION="24.10 (Release)"\nHOSTNAME=private-machine\nSERIAL=private-serial\n');
  await fs.mkdir(join(options.cpuFrequencyRoot, "policy4"), { recursive: true });
  for (const [name, value] of [["scaling_governor", "powersave"], ["scaling_driver", "intel_pstate"], ["energy_performance_preference", "balance_performance"]]) {
    await fs.writeFile(join(options.cpuFrequencyRoot, "policy4", name), `${value}\n`);
  }
  await fs.mkdir(join(options.powerSupplyRoot, "private-device-id"), { recursive: true });
  for (const [name, value] of [["type", "Battery"], ["status", "Discharging"], ["online", "0"], ["serial_number", "private-serial"]]) {
    await fs.writeFile(join(options.powerSupplyRoot, "private-device-id", name), `${value}\n`);
  }
  const calls: { file: string; args: string[]; options: any }[] = [];
  options.execute = (file, args, execution, callback) => {
    calls.push({ file, args, options: execution });
    callback(null, "00:02.0 VGA compatible controller [0300]: Example GPU [1234:5678]\n00:03.0 Ethernet controller [0200]: Private network hardware\n01:00.0 3D controller [0302]: Second GPU [4321:8765]\n");
  };
  const result = await machine.collectMachineContext(options);
  assert.equal(result.linuxRelease.id, "testlinux");
  assert.equal(result.linuxRelease.versionId, "24.10");
  assert.equal(result.linuxRelease.version, "24.10 (Release)");
  assert.equal(result.linuxRelease.status, "available");
  assert.deepEqual(result.cpuFrequency.policies.map((policy: any) => ({ policy: policy.policy, governor: policy.governor, driver: policy.driver, energyPerformancePreference: policy.energyPerformancePreference })), [
    { policy: "policy4", governor: "powersave", driver: "intel_pstate", energyPerformancePreference: "balance_performance" },
  ]);
  assert.deepEqual(result.powerSupply.supplies.map((supply: any) => ({ type: supply.type, status: supply.status, online: supply.online })), [
    { type: "Battery", status: "Discharging", online: false },
  ]);
  assert.deepEqual(result.gpuControllers.lines, ["00:02.0 VGA compatible controller [0300]: Example GPU [1234:5678]", "01:00.0 3D controller [0302]: Second GPU [4321:8765]"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, "lspci");
  assert.deepEqual(calls[0].args, ["-nn"]);
  assert.ok(calls[0].options.timeout > 0 && calls[0].options.timeout <= 5000);
  assert.ok(calls[0].options.maxBuffer > 0 && calls[0].options.maxBuffer <= 128 * 1024);
  assert.notEqual(calls[0].options.shell, true);
  const serialized = JSON.stringify(result);
  for (const secret of ["private-machine", "private-device-id", "private-serial", "Private network hardware"]) assert.equal(serialized.includes(secret), false);
  assert.ok(root);
});

test("unavailable machine sources remain null with explicit errors instead of inferred defaults", async (t) => {
  const { options } = await fixture(t);
  const result = await machine.collectMachineContext(options);
  assert.equal(result.linuxRelease.id, null);
  assert.equal(result.linuxRelease.versionId, null);
  assert.equal(result.linuxRelease.version, null);
  assert.equal(result.linuxRelease.status, "unavailable");
  assert.equal(result.cpuFrequency.policies, null);
  assert.equal(result.cpuFrequency.status, "unavailable");
  assert.equal(result.powerSupply.supplies, null);
  assert.equal(result.powerSupply.status, "unavailable");
  assert.equal(result.gpuControllers.lines, null);
  assert.equal(result.gpuControllers.status, "unavailable");
  assert.equal(result.gpuControllers.error, "ENOENT");
});

test("optional frequency and power attributes are nullable and release parsing never executes shell text", async (t) => {
  const { root, options } = await fixture(t);
  await fs.writeFile(options.osReleasePaths[1], `ID='fallback-linux'\nVERSION="release \\"quoted\\""\nVERSION_ID=$(touch ${join(root, "must-not-exist")})\n`);
  await fs.mkdir(join(options.cpuFrequencyRoot, "policy0"), { recursive: true });
  await fs.writeFile(join(options.cpuFrequencyRoot, "policy0/scaling_governor"), "performance\n");
  await fs.mkdir(join(options.powerSupplyRoot, "AC"), { recursive: true });
  await fs.writeFile(join(options.powerSupplyRoot, "AC/type"), "Mains\n");
  await fs.writeFile(join(options.powerSupplyRoot, "AC/online"), "2\n");
  const result = await machine.collectMachineContext(options);
  assert.equal(result.linuxRelease.id, "fallback-linux");
  assert.equal(result.linuxRelease.version, 'release "quoted"');
  assert.equal(result.linuxRelease.versionId, null);
  assert.equal(result.linuxRelease.status, "partial");
  assert.equal(result.cpuFrequency.policies[0].governor, "performance");
  assert.equal(result.cpuFrequency.policies[0].driver, null);
  assert.equal(result.cpuFrequency.policies[0].energyPerformancePreference, null);
  assert.equal(result.cpuFrequency.status, "partial");
  assert.equal(result.powerSupply.supplies[0].online, null);
  assert.equal(result.powerSupply.supplies[0].status, null);
  assert.equal(result.powerSupply.status, "partial");
  await assert.rejects(fs.access(join(root, "must-not-exist")));
});

test("a failed or oversized GPU command never publishes partial controller output", async (t) => {
  const { options } = await fixture(t);
  options.execute = (_file, _args, _execution, callback) => callback(Object.assign(new Error("Timed out"), { code: "ETIMEDOUT" }), "00:02.0 VGA compatible controller: partial GPU\n");
  const failed = await machine.collectMachineContext(options);
  assert.equal(failed.gpuControllers.lines, null);
  assert.equal(failed.gpuControllers.error, "ETIMEDOUT");
  options.execute = (_file, _args, _execution, callback) => callback(null, "00:02.0 VGA compatible controller: " + "x".repeat(128 * 1024));
  const oversized = await machine.collectMachineContext(options);
  assert.equal(oversized.gpuControllers.lines, null);
  assert.equal(oversized.gpuControllers.error, "OUTPUT_TOO_LARGE");
});
