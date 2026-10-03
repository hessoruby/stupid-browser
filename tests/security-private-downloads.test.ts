import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadManager } from "../src/main/downloads/manager";
import type { DownloadState } from "../src/shared/types";
import type { Store } from "../src/main/storage/store";

class Item extends EventEmitter {
  path="";
  cancelled=false;
  constructor(readonly name: string) { super(); }
  getFilename(){return this.name;}
  getURL(){return "https://example.com/file";}
  getTotalBytes(){return 1;}
  getReceivedBytes(){return 0;}
  isPaused(){return false;}
  canResume(){return false;}
  getSavePath(){return this.path;}
  setSavePath(path:string){this.path=path;}
  cancel(){this.cancelled=true;this.emit("done",{},"cancelled");}
}

function fixture(directory: string) {
  const store={downloads:[],settings:{downloadPath:directory,askDownloadLocation:false},changed(){}} as unknown as Store;
  return new DownloadManager(store,()=>{},()=>{});
}

test("closing private browsing cancels its native downloads and retains normal Temp downloads", async () => {
  const root=mkdtempSync(join(tmpdir(),"sb-private-downloads-"));
  try {
    const manager=fixture(root);
    const sessions=[new EventEmitter(),new EventEmitter(),new EventEmitter()] as unknown as Electron.Session[];
    manager.attach(sessions[0],true);
    manager.attach(sessions[1],true,true,true);
    manager.attach(sessions[2],true,true,false);
    const items=[new Item("private.txt"),new Item("private-temp.txt"),new Item("normal-temp.txt")];
    sessions.forEach((session,index)=>session.emit("will-download",{preventDefault(){assert.fail("Download was rejected");}},items[index],{id:index+1}));
    manager.forgetPrivate();
    assert.equal(items[0].cancelled,true);
    assert.equal(items[1].cancelled,true);
    assert.equal(items[2].cancelled,false);
    assert.equal(manager.list(true).length,0);
    const retained=manager.list(false);
    assert.equal(retained.length,1);
    assert.equal(retained[0].name,"normal-temp.txt");
    await manager.action(retained[0].id,"cancel",sessions[2],false);
    assert.equal(items[2].cancelled,true);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("closing private browsing cancels external jobs before removing their controls", async () => {
  const manager=fixture(tmpdir());
  const session={} as Electron.Session;
  const records=["private","private-temp","normal-temp"].map((id,index)=>({
    id,name:id,url:"https://example.com/video",path:tmpdir(),received:0,total:0,speed:0,
    state:"progressing",paused:false,canResume:false,startedAt:1,private:true,temporary:index>0,
  }) as DownloadState);
  const visibleAtCancel: string[]=[];
  records.forEach((record,index)=>manager.addExternal(record,{cancel(){
    if(manager.list(true).some(download=>download.id===record.id)) visibleAtCancel.push(record.id);
    record.state="cancelled";
    manager.updateExternal(record);
  }},index<2,session));
  manager.forgetPrivate();
  assert.equal(records[0].state,"cancelled");
  assert.equal(records[1].state,"cancelled");
  assert.deepEqual(visibleAtCancel.sort(),["private","private-temp"]);
  assert.equal(manager.list(true).length,0);
  assert.equal(records[2].state,"progressing");
  assert.deepEqual(manager.list(false).map(record=>record.id),["normal-temp"]);
  await manager.action("normal-temp","cancel",session,false);
  assert.equal(records[2].state,"cancelled");
});
