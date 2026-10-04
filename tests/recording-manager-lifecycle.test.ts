import { test } from "node:test";
import assert from "node:assert/strict";
import { RecordingManager } from "../src/main/recordings/manager";
import type { PixelWindow } from "../src/main/windows/browser-window";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

function fixture() {
  const create = deferred<{id:string;path:string}>();
  const finish = deferred();
  const finishing = deferred();
  const reserved: string[] = [], finalized: string[] = [];
  let closes = 0;
  const owner = {
    active: {}, recording: {phase:"idle"}, recordingClosing:false, disposing:false,
    window:{id:1,isDestroyed:()=>false,close(){closes++;}},
    changed(){},event(){},notify(){},
  } as unknown as PixelWindow;
  const manager = Object.assign(Object.create(RecordingManager.prototype), {
    directory:"/unused", completed:new Map<number,()=>void>(), stopping:false,
    owners:()=>[owner],
    files:{create:()=>create.promise,finish:(_owner:number,id:string)=>{
      finalized.push(id); finishing.resolve(); return finish.promise;
    }},
    tab:{availableEncoder:()=>"ffmpeg",reserve:(_owner:unknown,_tab:unknown,id:string)=>reserved.push(id),has:()=>false},
  }) as RecordingManager;
  return {manager,owner,create,finish,finishing,reserved,finalized,closes:()=>closes};
}

for (const operation of ["create", "finish"] as const) {
  test(`closing during recording preparation's file ${operation} cancels the reservation`, async () => {
    const f = fixture();
    const preparing = f.manager.prepare(f.owner);
    const rejected = assert.rejects(preparing, /cancelled|expired|changed/);
    if (operation === "finish") {
      f.create.resolve({id:"old",path:"/unused/old.webm"});
      await f.finishing.promise;
    }
    f.owner.recordingClosing = true;
    f.create.resolve({id:"old",path:"/unused/old.webm"});
    f.finish.resolve();
    await rejected;
    assert.deepEqual(f.reserved, []);
    assert.deepEqual(f.finalized, ["old"]);
    assert.deepEqual(f.owner.recording, {phase:"idle"});
    assert.equal(f.closes(), 1);
  });
}

test("quit cancels a preparation without waiting for a renderer recording id", async (t) => {
  const f = fixture();
  t.after(() => {
    (f.manager as unknown as {completed:Map<number,()=>void>}).completed.get(1)?.();
  });
  const preparing = f.manager.prepare(f.owner).then(()=>true,()=>false);
  let stopped = false;
  const stopping = f.manager.stopAll().then(()=>{stopped=true;});
  f.create.resolve({id:"old",path:"/unused/old.webm"});
  f.finish.resolve();
  assert.equal(await preparing, false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(stopped, true);
  await stopping;
  assert.deepEqual(f.reserved, []);
  assert.deepEqual(f.owner.recording, {phase:"idle"});
});

test("preparation cannot begin after manager shutdown", async () => {
  const f = fixture();
  await f.manager.stopAll();
  f.create.resolve({id:"late",path:"/unused/late.webm"});
  f.finish.resolve();
  await assert.rejects(f.manager.prepare(f.owner), /closing|shutting|unavailable/);
  assert.deepEqual(f.reserved, []);
});

test("a stale preparation cannot reserve a recorder or reset newer recording state", async () => {
  const f = fixture();
  const preparing = f.manager.prepare(f.owner);
  const rejected = assert.rejects(preparing, /cancelled|expired|changed/);
  f.owner.recording = {phase:"starting",id:"new"};
  f.create.resolve({id:"old",path:"/unused/old.webm"});
  f.finish.resolve();
  await rejected;
  assert.deepEqual(f.reserved, []);
  assert.deepEqual(f.owner.recording, {phase:"starting",id:"new"});
});
