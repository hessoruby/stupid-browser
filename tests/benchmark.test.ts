import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { summarize, createTrialOrder } from "../scripts/bench/statistics";
import { createProcessSampler } from "../scripts/bench/processes";

test("benchmark summaries use median and nearest-rank p95 without mutating observations", () => {
  const observations = [4, 1, 3, 2];
  assert.deepEqual(summarize(observations), {count:4,median:2.5,p95:4,min:1,max:4,mean:2.5});
  assert.deepEqual(observations, [4, 1, 3, 2]);
  assert.equal(summarize(Array.from({length:20}, (_,index)=>index+1)).p95, 19);
  assert.equal(summarize([20, 1, 4]).median, 4);
});

test("benchmark summaries reject missing and nonfinite observations instead of hiding failed trials", () => {
  assert.throws(()=>summarize([]), /sample/i);
  for (const invalid of [NaN, Infinity, -Infinity]) assert.throws(()=>summarize([1,invalid,2]), /finite/i);
  assert.throws(()=>summarize(new Array(2)), /finite/i);
  assert.equal(summarize([Number.MAX_VALUE, Number.MAX_VALUE]).median, Number.MAX_VALUE);
  assert.equal(summarize([Number.MAX_VALUE, Number.MAX_VALUE]).mean, Number.MAX_VALUE);
});

test("a recorded seed determines balanced trial ordering without global randomness", (t) => {
  t.mock.method(Math, "random", ()=>{throw new Error("Unrecorded randomness");});
  const cases = ["chrome", "stupid-off", "stupid-balanced", "case-d", "case-e"];
  const ordered = createTrialOrder(cases, 4, "recorded-seed");
  assert.deepEqual(ordered, createTrialOrder(cases, 4, "recorded-seed"));
  assert.notDeepEqual(ordered, createTrialOrder(cases, 4, "other-seed"));
  assert.equal(ordered.length, 20);
  for (let repetition=1;repetition<=4;repetition++) {
    assert.deepEqual(ordered.filter(trial=>trial.repetition===repetition).map(trial=>trial.case).sort(), [...cases].sort());
  }
  assert.deepEqual(cases, ["chrome", "stupid-off", "stupid-balanced", "case-d", "case-e"]);
  assert.throws(()=>createTrialOrder(cases, 0, "seed"), /repetition/i);
  assert.throws(()=>createTrialOrder(cases, 1.5, "seed"), /repetition/i);
  assert.throws(()=>createTrialOrder([], 2, "seed"), /case/i);
  assert.throws(()=>createTrialOrder(cases, 2, ""), /seed/i);
});

interface ProcFixture {
  pid:number;
  parent:number;
  start:number;
  user:number;
  system:number;
  rss:number;
  pss:number;
  name?:string;
}

function statText(process:ProcFixture):string {
  const fields = Array.from({length:52}, ()=>"0");
  fields[0] = String(process.pid);
  fields[1] = `(${process.name || "browser"})`;
  fields[2] = "S";
  fields[3] = String(process.parent);
  fields[13] = String(process.user);
  fields[14] = String(process.system);
  fields[15] = "9000";
  fields[16] = "8000";
  fields[21] = String(process.start);
  return fields.join(" ") + "\n";
}

async function writeProcess(procRoot:string, process:ProcFixture):Promise<void> {
  const directory = join(procRoot,String(process.pid));
  await fs.mkdir(directory,{recursive:true});
  await fs.writeFile(join(directory,"stat"),statText(process));
  await fs.writeFile(join(directory,"smaps_rollup"), `0000-ffff ---p 00000000 00:00 0 [rollup]\nRss: ${process.rss} kB\nPss: ${process.pss} kB\n`);
}

const rootProcess:ProcFixture = {pid:100,parent:1,start:100,user:10,system:5,rss:100,pss:70,name:"browser (helper) )\nworker"};
const child:ProcFixture = {pid:101,parent:100,start:110,user:3,system:2,rss:60,pss:20};

async function procFixture(t:TestContext, processes:ProcFixture[]):Promise<string> {
  const directory = await fs.mkdtemp(join(tmpdir(),"sb-benchmark-proc-"));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  for (const process of processes) await writeProcess(directory,process);
  return directory;
}

test("Linux process samples include the entire descendant tree with precise rollup totals and own CPU ticks", async (t) => {
  const procRoot = await procFixture(t,[rootProcess,child,
    {pid:102,parent:101,start:120,user:7,system:1,rss:40,pss:10},
    {pid:200,parent:1,start:50,user:100,system:100,rss:999,pss:999}]);
  const sample = await createProcessSampler(100,{procRoot,clockTicksPerSecond:100}).sample();
  assert.equal(sample.processCount,3);
  assert.equal(sample.rssBytes,200*1024);
  assert.equal(sample.pssBytes,100*1024);
  assert.equal(sample.cpuTicks,28);
  assert.equal(sample.cpuSeconds,0.28);
  assert.equal(sample.liveCpuTicks,28);
  assert.equal(sample.complete,true);
  assert.deepEqual(sample.processes.map(process=>[process.pid,process.startTimeTicks]),[[100,100],[101,110],[102,120]]);
});

test("missing memory measurements produce nullable totals and explicit partial sums", async (t) => {
  const procRoot = await procFixture(t,[rootProcess,child]);
  await fs.unlink(join(procRoot,"101/smaps_rollup"));
  const sample = await createProcessSampler(100,{procRoot,clockTicksPerSecond:100}).sample();
  assert.equal(sample.processCount,2);
  assert.equal(sample.rssBytes,null);
  assert.equal(sample.pssBytes,null);
  assert.equal(sample.knownRssBytes,100*1024);
  assert.equal(sample.knownPssBytes,70*1024);
  assert.equal(sample.completeness.memory,false);
  assert.equal(sample.completeness.cpu,true);
  assert.equal(sample.complete,false);
  assert.ok(sample.issues.some(issue=>issue.pid===101 && issue.stage==="memory"));
});

test("unknown process ancestry makes discovery incomplete instead of claiming complete tree totals", async (t) => {
  const procRoot = await procFixture(t,[rootProcess]);
  await fs.mkdir(join(procRoot,"999"));
  await fs.writeFile(join(procRoot,"999/stat"),"invalid stat");
  const sample = await createProcessSampler(100,{procRoot,clockTicksPerSecond:100}).sample();
  assert.equal(sample.rssBytes,null);
  assert.equal(sample.pssBytes,null);
  assert.equal(sample.knownRssBytes,100*1024);
  assert.equal(sample.completeness.discovery,false);
  assert.equal(sample.complete,false);
  assert.ok(sample.issues.some(issue=>issue.pid===999 && issue.stage==="discovery"));
});

test("process disappearance during sampling excludes stale memory and reports an incomplete tree", async (t) => {
  const procRoot = await procFixture(t,[rootProcess,child]);
  const originalRead = fs.readFile;
  t.mock.method(fs,"readFile",async (...args:Parameters<typeof fs.readFile>)=>{
    if (String(args[0])===join(procRoot,"101/smaps_rollup")) {
      await fs.rm(join(procRoot,"101"),{recursive:true});
      throw Object.assign(new Error("Process disappeared"),{code:"ENOENT"});
    }
    return originalRead(...args);
  });
  syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  const sample = await createProcessSampler(100,{procRoot,clockTicksPerSecond:100}).sample();
  assert.equal(sample.processCount,1);
  assert.equal(sample.knownRssBytes,100*1024);
  assert.equal(sample.rssBytes,null);
  assert.equal(sample.complete,false);
  assert.ok(sample.issues.some(issue=>issue.pid===101 && issue.stage==="identity"));
});

test("PID reuse between stat and memory reads cannot attribute the replacement process", async (t) => {
  const procRoot = await procFixture(t,[rootProcess,child]);
  const originalRead = fs.readFile;
  t.mock.method(fs,"readFile",async (...args:Parameters<typeof fs.readFile>)=>{
    const value = await originalRead(...args);
    if (String(args[0])===join(procRoot,"101/smaps_rollup")) {
      await fs.writeFile(join(procRoot,"101/stat"),statText({...child,start:999,user:400,system:200}));
    }
    return value;
  });
  syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  const sample = await createProcessSampler(100,{procRoot,clockTicksPerSecond:100}).sample();
  assert.equal(sample.processCount,1);
  assert.equal(sample.cpuTicks,15);
  assert.equal(sample.knownRssBytes,100*1024);
  assert.equal(sample.complete,false);
  assert.ok(sample.issues.some(issue=>issue.pid===101 && issue.code==="PID_REUSED"));
});

test("observed cumulative CPU retains exited processes and separates reused descendant PIDs", async (t) => {
  const procRoot = await procFixture(t,[rootProcess,child]);
  const sampler = createProcessSampler(100,{procRoot,clockTicksPerSecond:100});
  assert.equal((await sampler.sample()).cpuTicks,20);
  await writeProcess(procRoot,{...rootProcess,user:12});
  await writeProcess(procRoot,{...child,start:130,user:1,system:1});
  const reused = await sampler.sample();
  assert.equal(reused.cpuTicks,24);
  assert.equal(reused.liveCpuTicks,19);
  assert.equal(reused.completeness.cpu,false);
  assert.ok(reused.issues.some(issue=>issue.pid===101 && issue.code==="PID_REUSED"));
  await fs.rm(join(procRoot,"101"),{recursive:true});
  const exited = await sampler.sample();
  assert.equal(exited.cpuTicks,24);
  assert.equal(exited.liveCpuTicks,17);
  assert.equal(exited.processCount,1);
  assert.equal(exited.completeness.cpu,false);
});

test("a reused root PID never redirects sampling to another browser tree", async (t) => {
  const procRoot = await procFixture(t,[rootProcess,child]);
  const sampler = createProcessSampler(100,{procRoot,clockTicksPerSecond:100});
  assert.equal((await sampler.sample()).cpuTicks,20);
  await writeProcess(procRoot,{...rootProcess,start:999,user:500,system:500});
  const reused = await sampler.sample();
  assert.equal(reused.processCount,0);
  assert.equal(reused.cpuTicks,20);
  assert.equal(reused.rssBytes,null);
  assert.equal(reused.pssBytes,null);
  assert.equal(reused.rootStartTimeTicks,100);
  assert.ok(reused.issues.some(issue=>issue.pid===100 && issue.code==="ROOT_PID_REUSED"));
});

test("default CPU normalization queries the actual getconf tickrate without a shell", async (t) => {
  const procRoot = await procFixture(t,[rootProcess]);
  const calls:{file:string;args:string[]}[] = [];
  const execute = ((file:string,args:string[],_options:unknown,callback:(error:Error|null,stdout:string,stderr:string)=>void)=>{
    calls.push({file,args}); callback(null,"250\n",""); return {} as childProcess.ChildProcess;
  }) as typeof childProcess.execFile;
  t.mock.method(childProcess,"execFile",execute);
  syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  const sampler = createProcessSampler(100,{procRoot});
  const sample = await sampler.sample();
  assert.deepEqual(calls,[{file:"getconf",args:["CLK_TCK"]}]);
  assert.equal(sample.clockTicksPerSecond,250);
  assert.equal(sample.cpuSeconds,0.06);
  await sampler.sample();
  assert.equal(calls.length,1);
});

test("a descendant created during measurement makes tree totals incomplete", async (t) => {
  const procRoot = await procFixture(t,[rootProcess]);
  const originalRead = fs.readFile;
  t.mock.method(fs,"readFile",async (...args:Parameters<typeof fs.readFile>)=>{
    const value = await originalRead(...args);
    if (String(args[0])===join(procRoot,"100/smaps_rollup")) await writeProcess(procRoot,child);
    return value;
  });
  syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  const sample = await createProcessSampler(100,{procRoot,clockTicksPerSecond:100}).sample();
  assert.equal(sample.processCount,1);
  assert.equal(sample.rssBytes,null);
  assert.equal(sample.completeness.discovery,false);
  assert.equal(sample.completeness.cpu,false);
  assert.equal(sample.snapshotKind,"non-atomic");
  assert.equal(sample.cpuAccounting,"observed-process-lifetime-lower-bound");
  assert.ok(sample.issues.some(issue=>issue.pid===101 && issue.code==="TREE_CHANGED"));
});

test("root identity changes during measurement invalidate all memory and CPU attribution", async (t) => {
  const procRoot = await procFixture(t,[rootProcess,child]);
  const originalRead = fs.readFile;
  t.mock.method(fs,"readFile",async (...args:Parameters<typeof fs.readFile>)=>{
    const value = await originalRead(...args);
    if (String(args[0])===join(procRoot,"100/smaps_rollup")) {
      await fs.writeFile(join(procRoot,"100/stat"),statText({...rootProcess,start:999,user:500,system:500}));
    }
    return value;
  });
  syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  const sample = await createProcessSampler(100,{procRoot,clockTicksPerSecond:100}).sample();
  assert.equal(sample.processCount,0);
  assert.equal(sample.cpuTicks,0);
  assert.equal(sample.knownRssBytes,0);
  assert.equal(sample.rssBytes,null);
  assert.equal(sample.completeness.identity,false);
  assert.ok(sample.issues.some(issue=>issue.pid===100 && issue.code==="ROOT_PID_REUSED"));
});

test("failed clock discovery leaves CPU ticks usable without inventing a tickrate", async (t) => {
  const procRoot = await procFixture(t,[rootProcess]);
  const execute = ((_file:string,_args:string[],_options:unknown,callback:(error:Error|null,stdout:string,stderr:string)=>void)=>{
    callback(Object.assign(new Error("getconf missing"),{code:"ENOENT"}),"","");
    return {} as childProcess.ChildProcess;
  }) as typeof childProcess.execFile;
  t.mock.method(childProcess,"execFile",execute);
  syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  const sample = await createProcessSampler(100,{procRoot}).sample();
  assert.equal(sample.cpuTicks,15);
  assert.equal(sample.cpuSeconds,null);
  assert.equal(sample.clockTicksPerSecond,null);
  assert.equal(sample.completeness.cpu,false);
  assert.equal(sample.rssBytes,100*1024);
  assert.ok(sample.issues.some(issue=>issue.stage==="clock" && issue.code==="ENOENT"));
});

test("process sampler rejects invalid roots and explicit clock tickrates", () => {
  for (const value of [0,-1,1.5,NaN,Infinity]) {
    assert.throws(()=>createProcessSampler(value), /pid/i);
    assert.throws(()=>createProcessSampler(100,{clockTicksPerSecond:value}), /clock/i);
  }
});
