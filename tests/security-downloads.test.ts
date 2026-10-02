import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, symlinkSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { DownloadManager } from "../src/main/downloads/manager";
import { Store } from "../src/main/storage/store";

class Item extends EventEmitter {
  path="";
  constructor(readonly name: string) { super(); }
  getFilename(){return this.name;}
  getURL(){return "https://example.com/file";}
  getTotalBytes(){return 1;}
  getReceivedBytes(){return 0;}
  isPaused(){return false;}
  canResume(){return false;}
  getSavePath(){return this.path;}
  setSavePath(path:string){this.path=path;}
  cancel(){this.emit("done",{},"cancelled");}
}

test("hostile download filenames remain safe leaves and never escape their directory", () => {
  const root=mkdtempSync(join(tmpdir(),"sb-download-security-"));
  try {
    const store=new Store(join(root,"browser"),join(root,"downloads"));
    const session=new EventEmitter() as unknown as Electron.Session;
    const manager=new DownloadManager(store,()=>{},()=>{}); manager.attach(session,false);
    for(const name of ["..", ".", "../escape.txt", "C:\\Windows\\escape.exe", "/etc/passwd", "\0../bad", "x".repeat(500)+".txt", "CON", "odd\u202Eexe.txt"]) {
      const item=new Item(name);
      session.emit("will-download",{preventDefault(){throw new Error("Unexpected denial");}},item,{id:1});
      assert.equal(dirname(item.path),store.settings.downloadPath,name);
      assert.ok(Buffer.byteLength(basename(item.path))<=240,name);
      assert.ok(!/[\\\u0000-\u001f\u202a-\u202e]/.test(basename(item.path)));
      assert.ok(existsSync(item.path));
      item.cancel();
    }
    store.flush();
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("broken symlinks and concurrent filename collisions cannot overwrite an existing destination", () => {
  const root=mkdtempSync(join(tmpdir(),"sb-download-security-"));
  try {
    const store=new Store(join(root,"browser"),root);
    const target=join(root,"does-not-exist"); symlinkSync(target,join(root,"same.txt"));
    const session=new EventEmitter() as unknown as Electron.Session;
    const manager=new DownloadManager(store,()=>{},()=>{}); manager.attach(session,false);
    const first=new Item("same.txt"), second=new Item("same.txt");
    session.emit("will-download",{preventDefault(){}},first,{id:1});
    session.emit("will-download",{preventDefault(){}},second,{id:1});
    assert.notEqual(first.path,join(root,"same.txt"));
    assert.notEqual(first.path,second.path);
    assert.equal(existsSync(target),false);
    assert.equal(readFileSync(first.path).length,0);
    first.cancel(); second.cancel(); store.flush();
  } finally { rmSync(root,{recursive:true,force:true}); }
});
