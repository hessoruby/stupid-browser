import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import http from "node:http";
import https from "node:https";
const directory = await mkdtemp(join(tmpdir(), "sb-security-runtime-"));
const profile = join(directory, "profile");
const video = await readFile("tests/fixtures/video.mp4");
await mkdir(join(profile, "browser"), {recursive:true});
await writeFile(join(profile,"browser/shortcuts.json"),"[]");
await mkdir("test-results/security",{recursive:true});
const completed=[], errors=[];
let app, page, origin, childOrigin;
const server = http.createServer((request,response) => {
  response.setHeader("Content-Type","text/html");
  if (request.url === "/download") {response.setHeader("Content-Disposition",'attachment; filename="../security.txt"');response.end("security download");return;}
  if (request.url === "/video.mp4") {response.setHeader("Content-Type","video/mp4");response.end(video);return;}
  if (request.url === "/helper") {response.end(`<title>Helper fixture</title><meta property="og:video" content="${origin}/video.mp4"><meta property="og:video:type" content="video/mp4">`);return;}
  if (request.url === "/frame") {response.end('<title>Permission frame</title><h1>Frame</h1>');return;}
  if (request.url === "/oauth") {response.end(`<title>OAuth callback fixture</title><script>window.opener?.postMessage('oauth-complete',${JSON.stringify(origin)})</script>`);return;}
  response.setHeader("Permissions-Policy",`geolocation=(self "${childOrigin}"), camera=(self "${childOrigin}"), microphone=(self "${childOrigin}")`);
  response.end(`<title>Security fixture</title><h1>Security fixture</h1><iframe src="${childOrigin}/frame" allow="geolocation;camera;microphone"></iframe><input id="draft"><canvas id="canvas"></canvas>`);
});
const childServer = http.createServer((req,res)=>server.emit("request",req,res));
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
await new Promise(resolve=>childServer.listen(0,"127.0.0.1",resolve));
origin="http://127.0.0.1:"+server.address().port;
childOrigin="http://localhost:"+childServer.address().port;
let tls;
const state=()=>page.evaluate(()=>window.pixel.invoke("state:get"));
const invoke=(action,payload)=>page.evaluate(({action,payload})=>window.pixel.invoke(action,payload),{action,payload});
async function wait(predicate,timeout=15000) {const end=Date.now()+timeout;while(Date.now()<end){const result=await predicate();if(result)return result;await new Promise(resolve=>setTimeout(resolve,40));}throw new Error("Security check timed out.");}
async function check(name,run) {console.log("RUN",name);await run();completed.push(name);console.log("PASS",name);}
async function guest(url) {return wait(()=>app.evaluate(({webContents},url)=>webContents.getAllWebContents().find(w=>w.getURL()===url)?.id,url));}
const evaluateGuest=(id,code)=>app.evaluate(({webContents},{id,code})=>webContents.fromId(id).executeJavaScript(code,true),{id,code});
async function navigate(url) {await invoke("navigate",{input:url});await wait(async()=>{const s=await state(),tab=s.tabs.find(t=>t.id===s.activeTabId);return tab.url===new URL(url).href&&!tab.loading;});return guest(new URL(url).href);}
try {
 app=await electron.launch({args:[resolve("."),"--use-fake-device-for-media-stream"],chromiumSandbox:true,env:{...process.env,PIXEL_USER_DATA:profile}});
 app.on("console",message=>{if(message.type()==="error")errors.push(message.text());});
 page=await wait(()=>app.context().pages().find(p=>p.url()==="pixel-app://ui/index.html"));
 page.on("pageerror",error=>errors.push(error.message));
 await page.waitForFunction(()=>!!window.pixel);
 await page.setViewportSize({width:1000,height:700});
 await page.getByRole("heading",{name:"STUPID BROWSER",exact:true}).waitFor();
 await page.screenshot({path:"test-results/security/ui-after.png"});
 let normalId;
 await check("client identities are never automatically selected for TLS requests",async()=>{
  const result=await app.evaluate(({app,BrowserWindow})=>{
   let prevented=false,called=0,selected;
   const registered=app.emit("select-client-certificate",{preventDefault(){prevented=true;}},BrowserWindow.getAllWindows()[0].webContents,"https://untrusted.example/",[{data:"untrusted-placeholder"}],certificate=>{called++;selected=certificate;});
   return {registered,prevented,called,selected:selected!==undefined};
  });
  assert.deepEqual(result,{registered:true,prevented:true,called:1,selected:false});
 });
 await check("website, subframe and worker have no Node, Electron or browser bridge",async()=>{
  normalId=await navigate(origin+"/");
  const prefs=await app.evaluate(({webContents},id)=>webContents.fromId(id).getLastWebPreferences(),normalId);
  assert.equal(prefs.sandbox,true);assert.equal(prefs.webSecurity,true);assert.equal(prefs.nodeIntegration,false);assert.equal(prefs.contextIsolation,true);assert.ok(!prefs.preload);
  const result=await evaluateGuest(normalId,`(async()=>{const worker=new Worker(URL.createObjectURL(new Blob(["postMessage({node:typeof require,process:typeof process,bridge:typeof pixel})"],{type:"text/javascript"})));const child=await new Promise(resolve=>worker.onmessage=e=>resolve(e.data));worker.terminate();return {node:typeof require,process:typeof process,bridge:typeof pixel,worker:child};})()`);
  for(const scope of [result,result.worker]){assert.equal(scope.node,"undefined");assert.equal(scope.process,"undefined");assert.equal(scope.bridge,"undefined");}
  assert.equal(await app.evaluate(async({webContents},id)=>{const wc=webContents.fromId(id);for(let i=0;i<100;i++){const frame=wc.mainFrame.framesInSubtree.find(f=>f.url.includes("/frame"));if(frame)return frame.executeJavaScript("typeof window.pixel + ':' + typeof require");await new Promise(r=>setTimeout(r,30));}},normalId),"undefined:undefined");
 });
 await check("privileged IPC rejects website frames, unexpected local pages, stale senders and invalid actions",async()=>{
  const results=await app.evaluate(async({ipcMain,webContents,WebContentsView,BrowserWindow},id)=>{
   const handle=ipcMain._invokeHandlers.get("pixel:action"),guest=webContents.fromId(id),shell=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()==="pixel-app://ui/index.html").webContents;
   const other=new WebContentsView({webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}}).webContents;
   const frame=guest.mainFrame.framesInSubtree.find(f=>f.url.includes("/frame"));
   const events=[{sender:guest,senderFrame:guest.mainFrame},{sender:guest,senderFrame:frame},{sender:shell,senderFrame:guest.mainFrame},{sender:other,senderFrame:other.mainFrame}];
   const result=[];for(const event of events){const reply=await handle(event,"state:get");result.push(reply.ok===false);}
   other.close({waitForBeforeUnload:false});
   result.push((await handle({sender:other,senderFrame:null},"state:get")).ok===false);
   return result;
  },normalId);assert.ok(results.every(Boolean));
  for(const [action,payload]of[["fs:read",{}],["settings:save",{extra:1}],["tab:new",{preload:"evil"}],["navigate",{input:"javascript:alert(1)"}],["navigate",{input:"file:///etc/passwd"}]])await assert.rejects(()=>invoke(action,payload));
 });
 await check("internal protocol allows only application resources and rejects traversal or remote reads",async()=>{
  const result=await app.evaluate(async({BrowserWindow},paths)=>{const ses=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()==="pixel-app://ui/index.html").webContents.session;const values=[];for(const path of paths){try{const response=await ses.fetch(path);values.push(response.status);}catch{values.push(0);}}const response=await ses.fetch("pixel-app://ui/index.html");return {values,csp:response.headers.get("content-security-policy")};},["pixel-app://ui/../../etc/passwd","pixel-app://ui/%2e%2e%2fpackage.json","pixel-app://ui/%252e%252e%252fpackage.json","pixel-app://ui/%00","pixel-app://other/index.html","pixel-app://evil@ui/index.html","pixel-app://ui/index.html?untrusted=1"]);
  assert.ok(result.values.every(status=>status!==200));assert.ok(!result.csp.includes("unsafe-inline"));assert.ok(!result.csp.includes("unsafe-eval"));
  assert.equal(await evaluateGuest(normalId,"fetch('pixel-app://ui/index.html').then(()=>false,()=>true)"),true);
  assert.equal(await evaluateGuest(normalId,"fetch('file:///etc/passwd').then(()=>false,()=>true)"),true);
 });
 await check("popups inherit sandboxed preferences and preserve a cross-origin OAuth opener",async()=>{
  await evaluateGuest(normalId,`window.__oauth=[];addEventListener('message',e=>window.__oauth.push(e.data));window.open(${JSON.stringify(childOrigin+"/oauth")},'oauth-security','width=500,nodeIntegration=yes,contextIsolation=no,sandbox=no,webSecurity=no,preload=/tmp/evil.js');'requested'`);
  const popup=await guest(childOrigin+"/oauth");
  const prefs=await app.evaluate(({webContents},id)=>webContents.fromId(id).getLastWebPreferences(),popup);
  assert.equal(prefs.nodeIntegration,false);assert.equal(prefs.contextIsolation,true);assert.equal(prefs.sandbox,true);assert.equal(prefs.webSecurity,true);assert.ok(!prefs.preload);
  assert.equal(await evaluateGuest(popup,"typeof require+':'+typeof pixel"),"undefined:undefined");
  await wait(()=>evaluateGuest(normalId,"window.__oauth.includes('oauth-complete')"));
  const count=await app.evaluate(({webContents})=>webContents.getAllWebContents().length);
  for(const url of ["pixel-app://ui/index.html","pixel://settings","file:///etc/passwd","data:text/html,evil"])
   assert.equal(await evaluateGuest(normalId,`window.open(${JSON.stringify(url)})===null`),true,url);
  assert.equal(await app.evaluate(({webContents})=>webContents.getAllWebContents().length),count);
  await evaluateGuest(normalId,"window.open('javascript:window.__jsProbe=1');'requested'");
  const remaining=await app.evaluate(({webContents})=>webContents.getAllWebContents().filter(w=>w.getType()!=="remote"&&w.getURL()!=="pixel-app://ui/index.html").map(w=>({url:w.getURL(),node:w.getLastWebPreferences()?.nodeIntegration,sandbox:w.getLastWebPreferences()?.sandbox,preload:w.getLastWebPreferences()?.preload})));
  assert.ok(remaining.every(w=>!w.node&&w.sandbox&&!w.preload));
  await evaluateGuest(normalId,"location.href='pixel-app://ui/index.html';'attempted'");
  assert.equal(await evaluateGuest(normalId,"typeof window.pixel"),"undefined");
 });
 await check("external applications require confirmation and receive only validated URLs",async()=>{
  await app.evaluate(({dialog,shell})=>{globalThis.__dialogs=[];globalThis.__external=[];globalThis.__originalDialog=dialog.showMessageBox;globalThis.__originalExternal=shell.openExternal;dialog.showMessageBox=async(_win,options)=>{globalThis.__dialogs.push(options);return {response:globalThis.__allowExternal?1:0,checkboxChecked:false};};shell.openExternal=async url=>{globalThis.__external.push(url);};});
  await invoke("navigate",{input:"mailto:test@example.com?subject=Browser%20test"});
  assert.equal(await app.evaluate(()=>globalThis.__external.length),0);
  await app.evaluate(()=>globalThis.__allowExternal=true);
  await invoke("navigate",{input:"tel:+1234567"});
  assert.deepEqual(await app.evaluate(()=>globalThis.__external),["tel:+1234567"]);
  for(const url of ["steam://user:pass@run/123","mailto:","discord://\nopen"])await assert.rejects(()=>invoke("navigate",{input:url}));
  await app.evaluate(({dialog,shell})=>{dialog.showMessageBox=globalThis.__originalDialog;shell.openExternal=globalThis.__originalExternal;});
 });
 await check("hostile stored titles, bookmark names and shortcut names render as text",async()=>{
  const title='<img src=x onerror="window.__storedXss=1">';
  await evaluateGuest(normalId,`document.title=${JSON.stringify(title)}`);
  await invoke("bookmark:save",{title,url:origin+"/",folderId:null});
  await invoke("shortcut:save",{title,url:origin+"/"});
  await invoke("navigate",{input:"pixel://bookmarks"});
  await page.getByRole("button",{name:title,exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.__storedXss),undefined);
  assert.equal(await page.locator('img[src="x"]').count(),0);
  await invoke("navigate",{input:"pixel://newtab"});
  await page.locator(".shortcut-title").getByText(title,{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.__storedXss),undefined);
  assert.equal(await page.locator('img[src="x"]').count(),0);
  normalId=await navigate(origin+"/");
 });
 await check("cross-origin frame grants bind to that frame; microphone and camera remain independent",async()=>{
  await app.evaluate(async({webContents},id)=>{const wc=webContents.fromId(id);for(let i=0;i<100;i++){const frame=wc.mainFrame.framesInSubtree.find(f=>f.url.endsWith('/frame'));if(frame){await frame.executeJavaScript("navigator.geolocation.getCurrentPosition(()=>{},()=>{});'requested'",true);return;}await new Promise(r=>setTimeout(r,30));}},normalId);
  const s=await wait(async()=>{const s=await state();return s.permissionPrompt?s:undefined;});
  assert.equal(s.permissionPrompt.origin,childOrigin);
  await invoke("permission:reply",{id:s.permissionPrompt.id,allow:true,remember:true});
  const record=(await state()).permissions.find(p=>p.permission==="geolocation");assert.equal(record.origin,childOrigin);
  await evaluateGuest(normalId,"navigator.mediaDevices.getUserMedia({video:true}).then(s=>window.__capture=s,e=>window.__captureError=e.name);'requested'");
  const camera=await wait(async()=>{const s=await state();return s.permissionPrompt?s.permissionPrompt:undefined;});
  assert.equal(camera.permission,"camera");await invoke("permission:reply",{id:camera.id,allow:true,remember:true});
  await wait(()=>evaluateGuest(normalId,"!!window.__capture"));
  await evaluateGuest(normalId,"navigator.mediaDevices.getUserMedia({audio:true}).then(s=>s.getTracks().forEach(t=>t.stop()),()=>{});'requested'");
  const microphone=await wait(async()=>{const s=await state();return s.permissionPrompt?s.permissionPrompt:undefined;});
  assert.equal(microphone.permission,"microphone");await invoke("permission:reply",{id:microphone.id,allow:false,remember:true});
  await invoke("permission:remove",{origin,permission:"camera"});
  await wait(()=>evaluateGuest(normalId,"typeof window.__capture==='undefined'"));
 });
 await check("normal, private and temp cookies, localStorage and IndexedDB remain separate",async()=>{
  normalId=await guest(origin+"/");
  const put=value=>`(async()=>{document.cookie='scope=${value};SameSite=Lax';localStorage.setItem('scope','${value}');const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('scope',1);r.onupgradeneeded=()=>r.result.createObjectStore('values');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});await new Promise((resolve,reject)=>{const tx=db.transaction('values','readwrite');tx.objectStore('values').put('${value}','scope');tx.oncomplete=resolve;tx.onerror=reject});db.close();return true})()`;
  const get="(async()=>({cookie:document.cookie,storage:localStorage.getItem('scope'),databases:(await indexedDB.databases()).map(d=>d.name)}))()";
  await evaluateGuest(normalId,put("normal"));
  await invoke("window:new",{private:true,url:origin+"/?private"});
  const privatePage=await wait(async()=>{for(const candidate of app.context().pages()){if(candidate.url()==="pixel-app://ui/index.html"&&await candidate.evaluate(()=>!!window.pixel&&(window.pixel.invoke("state:get").then(s=>s.private))))return candidate;}});await privatePage.waitForFunction(()=>!!window.pixel);
  const privateId=await guest(origin+"/?private");
  assert.deepEqual(await evaluateGuest(privateId,get),{cookie:"",storage:null,databases:[]});await evaluateGuest(privateId,put("private"));
  await invoke("tab:new",{url:origin+"/?temp",temporary:true});
  const tempId=await guest(origin+"/?temp");
  assert.deepEqual(await evaluateGuest(tempId,get),{cookie:"",storage:null,databases:[]});await evaluateGuest(tempId,put("temp"));
  assert.equal((await evaluateGuest(normalId,get)).storage,"normal");assert.equal((await evaluateGuest(privateId,get)).storage,"private");
  await invoke("zoom",{direction:"in"});
  const persistedZoom=await app.evaluate(({app})=>{const fs=process.getBuiltinModule('fs'),path=process.getBuiltinModule('path').join(app.getPath('userData'),'browser/zoom.json');return fs.existsSync(path)?JSON.parse(fs.readFileSync(path,'utf8')):{};});assert.deepEqual(persistedZoom,{});
  await app.evaluate(({webContents},id)=>globalThis.__tempSession=webContents.fromId(id).session,tempId);
  const temp=(await state()).tabs.find(t=>t.url===origin+"/?temp");await invoke("tab:close",{id:temp.id});
  await wait(()=>app.evaluate(async()=>!(await globalThis.__tempSession.cookies.get({})).length));
  const empty=await app.evaluate(async({WebContentsView})=>{const wc=new WebContentsView({webPreferences:{session:globalThis.__tempSession,nodeIntegration:false,contextIsolation:true,sandbox:true}}).webContents;globalThis.__probe=wc;return wc.id;});
  await app.evaluate(async({webContents},{id,url})=>webContents.fromId(id).loadURL(url),{id:empty,url:origin+"/?empty"});
  assert.deepEqual(await evaluateGuest(empty,get),{cookie:"",storage:null,databases:[]});
  await app.evaluate(()=>globalThis.__probe.close({waitForBeforeUnload:false}));
  await privatePage.evaluate(()=>window.pixel.invoke('window:close')).catch(error=>{if(!error.message.includes('closed'))throw error;});
  assert.ok(!(await state()).history.some(h=>/\?private|\?temp/.test(h.url)));
 });
 await check("temp video-helper metadata remains ephemeral and downloads still reach disk",async()=>{
  await invoke("tab:new",{url:origin+"/helper",temporary:true});await guest(origin+"/helper");
  await invoke("settings:save",{downloadPath:directory});
  await invoke("video:inspect");
  const resource=(await state()).video.resources.find(r=>r.engine==="yt-dlp");assert.ok(resource,"Local video helper fixture must be extractable: "+(await state()).video.message);
  await invoke("video:download",{id:resource.id});
  const download=await wait(async()=>{const d=(await state()).downloads.find(d=>d.url===origin+"/helper");return d?.state==="completed"?d:undefined;},30000);
  assert.equal(download.private,true);assert.equal(download.temporary,true);assert.ok((await readFile(download.path)).length>0);
  await new Promise(r=>setTimeout(r,350));
  const saved=await readFile(join(profile,"browser/downloads.json"),"utf8").catch(()=>"[]");assert.ok(!saved.includes("/helper"));
 });
 await check("TLS errors fail closed without an HTTP fallback or secure state",async()=>{
  await promisify(execFile)("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",join(directory,"key.pem"),"-out",join(directory,"cert.pem"),"-days","1","-subj","/CN=wrong-host.example"],{timeout:10000});
  tls=https.createServer({key:await readFile(join(directory,"key.pem")),cert:await readFile(join(directory,"cert.pem"))},(_req,res)=>res.end("must not render"));await new Promise(r=>tls.listen(0,"127.0.0.1",r));
  await invoke("navigate",{input:"https://127.0.0.1:"+tls.address().port});
  const tab=await wait(async()=>{const s=await state(),t=s.tabs.find(t=>t.id===s.activeTabId);return t.error?t:undefined;});
  assert.equal(tab.security,"error");assert.match(tab.error.code,/CERT/);
 });
 await check("crashed and destroyed WebContents clear pending grants without killing the browser",async()=>{
  normalId=await navigate(origin+"/?crash");
  await evaluateGuest(normalId,"navigator.geolocation.getCurrentPosition(()=>{},()=>{});'requested'");
  const prompt=await wait(async()=>{const s=await state();return s.permissionPrompt;});
  await app.evaluate(({webContents},id)=>process.kill(webContents.fromId(id).getOSProcessId(), "SIGKILL"),normalId);
  await wait(async()=>{const s=await state();return !s.permissionPrompt&&s.tabs.find(t=>t.id===s.activeTabId).error?.code==="PAGE_CRASHED";});
  await assert.rejects(()=>invoke("permission:reply",{id:prompt.id,allow:true,remember:true}));
  const crashed=(await state()).activeTabId;await invoke("tab:new",{});await invoke("tab:close",{id:crashed});
  await invoke("tab:sleep",{id:crashed});await invoke("tab:wake",{id:crashed});assert.ok((await state()).tabs.length);
 });
 await writeFile("test-results/security/runtime-results.json",JSON.stringify({date:new Date().toISOString(),completed,errors,profileSafety:"All tests used disposable profiles; no default-browser settings changed."},null,2));
 console.log("PASS",completed.length,"security runtime groups");
} catch(error) {
 await writeFile("test-results/security/runtime-results.json",JSON.stringify({completed,errors,failure:String(error)},null,2));throw error;
} finally {
 if(app)await app.close();
 if(tls)await new Promise(r=>tls.close(r));
 await new Promise(r=>server.close(r));await new Promise(r=>childServer.close(r));
 await rm(directory,{recursive:true,force:true});
}
