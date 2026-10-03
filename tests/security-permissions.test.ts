import { test } from "node:test";
import assert from "node:assert/strict";
import { PermissionManager } from "../src/main/permissions/manager";
import type { Store } from "../src/main/storage/store";

interface FrameFixture {
  url: string;
  framesInSubtree: FrameFixture[];
  detached: boolean;
  isDestroyed: () => boolean;
}

function fixture(privateMode = false) {
  const store = { permissions: [], changed() {} } as unknown as Store;
  let request: (...args: any[]) => void, check: (...args: any[]) => boolean;
  const session = { setPermissionRequestHandler(handler: typeof request) { request = handler; }, setPermissionCheckHandler(handler: typeof check) { check = handler; }, setDisplayMediaRequestHandler() {}, setDevicePermissionHandler() {} } as unknown as Electron.Session;
  let prompt: any;
  const manager = new PermissionManager(store, (_wc, value) => { prompt = value; });
  const frame: FrameFixture = {url:"https://child.example/request",framesInSubtree:[],detached:false,isDestroyed:()=>false};
  const main: FrameFixture = {url:"https://parent.example/",framesInSubtree:[frame],detached:false,isDestroyed:()=>false};
  main.framesInSubtree.unshift(main);
  const wc = { id:1, session, mainFrame: main, getURL: () => main.url, isDestroyed:()=>false, reload() {} } as unknown as Electron.WebContents;
  manager.attach(session, privateMode);
  return {manager,store,wc,frame,main,session,request: (...args:any[])=>request!(...args),check:(...args:any[])=>check!(...args),prompt:()=>prompt};
}

test("cross-origin permission replies bind the requesting frame and embedding document", () => {
  const f=fixture(); let result: boolean | undefined;
  f.request(f.wc,"geolocation",(allow:boolean)=>{result=allow;},{isMainFrame:false,requestingUrl:f.frame.url});
  assert.equal(f.prompt().origin,"https://child.example");
  f.manager.reply([1],{id:f.prompt().id,allow:true,remember:true});
  assert.equal(result,true);
  assert.equal(f.store.permissions[0].origin,"https://child.example");
  assert.equal(f.check(f.wc,"geolocation","https://parent.example",{isMainFrame:false,requestingUrl:f.frame.url}),true);
  assert.equal(f.check(f.wc,"geolocation","https://evil.example",{isMainFrame:false,requestingUrl:"https://evil.example/"}),false);
});

test("navigation invalidates pending grants; private decisions never reach the store", () => {
  const f=fixture(true); let result: boolean | undefined;
  f.request(f.wc,"media",(allow:boolean)=>{result=allow;},{isMainFrame:true,requestingUrl:f.main.url,mediaTypes:["video"]});
  const prompt=f.prompt(); f.main.url="https://changed.example/";
  f.manager.reply([1],{id:prompt.id,allow:true,remember:true});
  assert.equal(result,false); assert.equal(f.store.permissions.length,0);
  f.request(f.wc,"media",(allow:boolean)=>{result=allow;},{isMainFrame:true,requestingUrl:f.main.url,mediaTypes:["audio"]});
  f.manager.reply([1],{id:f.prompt().id,allow:true,remember:true});
  assert.equal(result,true); assert.equal(f.store.permissions.length,0);
  assert.equal(f.check(f.wc,"media","https://changed.example",{isMainFrame:true,mediaType:"video"}),false);
  assert.equal(f.check(f.wc,"media","https://changed.example",{isMainFrame:true,mediaType:"audio"}),true);
  f.manager.cancelFor(1); assert.equal(f.manager.sharing(1),false);
});

test("duplicate iframe URLs cannot create a remembered permission grant", () => {
  const f=fixture(); let result: boolean | undefined;
  const duplicate={...f.frame,framesInSubtree:[]};
  f.main.framesInSubtree.push(duplicate);
  f.request(f.wc,"geolocation",(allow:boolean)=>{result=allow;},{isMainFrame:false,requestingUrl:f.frame.url});
  const prompt=f.prompt();
  duplicate.detached=true;
  f.main.framesInSubtree=[f.main,f.frame];
  if(prompt) f.manager.reply([1],{id:prompt.id,allow:true,remember:true});
  assert.equal(result,false);
  assert.equal(prompt,undefined);
  assert.equal(f.store.permissions.length,0);
});

test("a child sharing its parent URL stays bound to the child frame", () => {
  const f=fixture(); let result: boolean | undefined;
  f.frame.url=f.main.url;
  f.request(f.wc,"geolocation",(allow:boolean)=>{result=allow;},{isMainFrame:false,requestingUrl:f.frame.url});
  const prompt=f.prompt();
  assert.ok(prompt);
  f.frame.detached=true;
  f.main.framesInSubtree=[f.main];
  f.manager.reply([1],{id:prompt.id,allow:true,remember:true});
  assert.equal(result,false);
  assert.equal(f.store.permissions.length,0);
});

test("removing the requesting frame from the tab invalidates a pending grant", () => {
  const f=fixture(); let result: boolean | undefined;
  f.request(f.wc,"geolocation",(allow:boolean)=>{result=allow;},{isMainFrame:false,requestingUrl:f.frame.url});
  const prompt=f.prompt();
  f.main.framesInSubtree=[f.main];
  f.manager.reply([1],{id:prompt.id,allow:true,remember:true});
  assert.equal(result,false);
  assert.equal(f.store.permissions.length,0);
});

test("an exact capture frame stays bound to that frame when sibling URLs match", () => {
  const f=fixture();
  const requester: FrameFixture={...f.frame,framesInSubtree:[]};
  f.main.framesInSubtree.push(requester);
  const valid=f.manager["context"](f.wc,requester.url,false,requester as unknown as Electron.WebFrameMain);
  assert.ok(valid);
  assert.equal(valid(),true);
  requester.detached=true;
  f.main.framesInSubtree=[f.main,f.frame];
  assert.equal(valid(),false);
});
