import { test } from "node:test";
import assert from "node:assert/strict";
import { PixelApplication } from "../src/main/application";
import { Tab } from "../src/main/tabs/tab";

test("external URL batches respect tab capacity without throwing or accepting unsafe URLs", () => {
  const opened: string[] = [], notices: string[] = [];
  const window = {
    privateMode: false, disposing: false,
    tabs: Array.from({length:199}, () => ({})),
    newTab(url: string) {
      if (this.tabs.length >= 200) throw new Error("Tab limit");
      this.tabs.push({}); opened.push(url);
    },
    notify(message: string) { notices.push(message); },
    window: {isDestroyed:()=>false,show(){},focus(){}},
  };
  const app = {windows:[window],quitting:false,createWindow(){throw new Error("Unexpected new window");}} as unknown as PixelApplication;
  assert.doesNotThrow(() => PixelApplication.prototype.openExternalURLs.call(app, ["javascript:alert(1)", "https://one.example/", "https://two.example/"]));
  assert.deepEqual(opened, ["https://one.example/"]);
  assert.equal(window.tabs.length, 200);
  assert.ok(notices.length);
});

test("external URLs fail gracefully if a window closes or tab construction fails", () => {
  const notices: string[] = [];
  const window = {privateMode:false,disposing:false,tabs:[],newTab(){throw new Error("Renderer unavailable");},notify(message:string){notices.push(message);},window:{isDestroyed:()=>false,show(){},focus(){}}};
  const app = {windows:[window],quitting:false} as unknown as PixelApplication;
  assert.doesNotThrow(() => PixelApplication.prototype.openExternalURLs.call(app, ["https://one.example/"]));
  assert.ok(notices.length);
});

test("tab sleep rejects a snapshot if navigation commits while the document is being inspected", async () => {
  let resolveSnapshot!: (value: unknown) => void;
  let released = false;
  const wc = {id:1,isDestroyed:()=>false,isCurrentlyAudible:()=>false,isDevToolsOpened:()=>false,
    executeJavaScript:()=>new Promise(resolve=>{resolveSnapshot=resolve;}),getURL:()=>tab.state.url};
  const app = {downloads:{busy:()=>false},uploads:new Map(),permissions:{busy:()=>false,sharing:()=>false},recordings:{isRecordingTab:()=>false}};
  const tab = {destroyed:false,contents:wc,state:{url:"https://example.com/old",sleeping:false},navigationGeneration:0,
    owner:{disposing:false,active:null,tabs:[] as unknown[],app,notify(){},changed(){}},releaseContents(){released=true;}};
  tab.owner.tabs.push(tab);
  const result = Tab.prototype.sleep.call(tab as unknown as Tab);
  tab.state.url = "https://example.com/new";
  tab.navigationGeneration++;
  resolveSnapshot({dirty:false,playing:false,x:12,y:24});
  assert.equal(await result, false);
  assert.equal(released, false);
  assert.equal(tab.state.sleeping, false);
});

test("tab sleep rejects a stale snapshot after a same-URL document replacement", async () => {
  let resolveSnapshot!: (value: unknown) => void;
  let released = false;
  const wc = {id:2,isDestroyed:()=>false,isCurrentlyAudible:()=>false,isDevToolsOpened:()=>false,
    executeJavaScript:()=>new Promise(resolve=>{resolveSnapshot=resolve;}),getURL:()=>"https://example.com/"};
  const tab = {destroyed:false,contents:wc,state:{url:"https://example.com/",sleeping:false},navigationGeneration:0,
    owner:{disposing:false,active:null,tabs:[] as unknown[],app:{downloads:{busy:()=>false},uploads:new Map(),permissions:{busy:()=>false,sharing:()=>false},recordings:{isRecordingTab:()=>false}},notify(){},changed(){}},
    releaseContents(){released=true;}};
  tab.owner.tabs.push(tab);
  const result = Tab.prototype.sleep.call(tab as unknown as Tab);
  tab.navigationGeneration++;
  resolveSnapshot({dirty:false,playing:false,x:0,y:0});
  assert.equal(await result, false);
  assert.equal(released, false);
});
