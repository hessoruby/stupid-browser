import { spawn, execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import electron from 'electron';
const root = process.env.SB_NATIVE_ROOT || resolve('.');
const result = process.env.SB_NATIVE_RESULT || 'test-results/background-viewport/native-focus.json';
const profile=await mkdtemp(join(tmpdir(),'sb-native-focus-'));
const records = [];
let child, failure, summary;
const cleanup = { rootExited: false, forced: false, profileRemoved: false };
const server=http.createServer(async(req,res)=>{
 if(req.url==='/beacon'){let body='';for await(const chunk of req)body+=chunk;records.push(JSON.parse(body));res.writeHead(204).end();return;}
 const key=req.url==='/popup'?'popup':'original';
 res.setHeader('Content-Type','text/html');res.setHeader('Cache-Control','no-store');
 res.end(`<!doctype html><html><head><title>Native focus ${key}</title><script>
 const key=${JSON.stringify(key)}; let sequence=0; const initial={width:innerWidth,height:innerHeight,visibility:document.visibilityState};
 function report(event){fetch('/beacon',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key,event,sequence:++sequence,initial,width:innerWidth,height:innerHeight,visibility:document.visibilityState,focus:document.hasFocus(),active:document.activeElement?.id,draft:document.getElementById('draft')?.value})})}
 addEventListener('DOMContentLoaded',()=>{report('ready'); document.getElementById('draft').addEventListener('input',()=>report('input'));setInterval(()=>report('sample'),200)});
 addEventListener('focus',()=>report('focus'));addEventListener('blur',()=>report('blur'));document.addEventListener('visibilitychange',()=>report('visibility'));
 document.addEventListener('mousedown',e=>{if(e.button===1)e.preventDefault()});
 </script><style>body{margin:0;background:white}input{position:fixed;left:30px;top:30px;width:400px;height:40px}a{position:fixed;left:30px;top:100px;display:block;width:300px;height:40px}</style></head><body><input id="draft" autofocus><a id="popup" href="/popup" target="_blank">Open background tab</a></body></html>`);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const wait=async(fn)=>{const deadline=Date.now()+15000;while(Date.now()<deadline){if(fn())return;await new Promise(r=>setTimeout(r,50))}throw Error('Native control timeout')};
const x11=async(action,...args)=>new Promise((resolve_,reject)=>execFile('python3',['-c',`
import ctypes,sys,json,os
x=ctypes.CDLL('libX11.so.6');t=ctypes.CDLL('libXtst.so.6');W=ctypes.c_ulong
x.XOpenDisplay.argtypes=[ctypes.c_char_p];x.XOpenDisplay.restype=ctypes.c_void_p
x.XDefaultRootWindow.argtypes=[ctypes.c_void_p];x.XDefaultRootWindow.restype=W
x.XInternAtom.argtypes=[ctypes.c_void_p,ctypes.c_char_p,ctypes.c_int];x.XInternAtom.restype=W
x.XGetWindowProperty.argtypes=[ctypes.c_void_p,W,W,ctypes.c_long,ctypes.c_long,ctypes.c_int,W,ctypes.POINTER(W),ctypes.POINTER(ctypes.c_int),ctypes.POINTER(W),ctypes.POINTER(W),ctypes.POINTER(ctypes.POINTER(ctypes.c_ubyte))]
x.XQueryTree.argtypes=[ctypes.c_void_p,W,ctypes.POINTER(W),ctypes.POINTER(W),ctypes.POINTER(ctypes.POINTER(W)),ctypes.POINTER(ctypes.c_uint)]
x.XGetGeometry.argtypes=[ctypes.c_void_p,W,ctypes.POINTER(W),ctypes.POINTER(ctypes.c_int),ctypes.POINTER(ctypes.c_int),ctypes.POINTER(ctypes.c_uint),ctypes.POINTER(ctypes.c_uint),ctypes.POINTER(ctypes.c_uint),ctypes.POINTER(ctypes.c_uint)]
x.XFetchName.argtypes=[ctypes.c_void_p,W,ctypes.POINTER(ctypes.c_char_p)]
x.XTranslateCoordinates.argtypes=[ctypes.c_void_p,W,W,ctypes.c_int,ctypes.c_int,ctypes.POINTER(ctypes.c_int),ctypes.POINTER(ctypes.c_int),ctypes.POINTER(W)]
x.XSetInputFocus.argtypes=[ctypes.c_void_p,W,ctypes.c_int,W]
x.XGetInputFocus.argtypes=[ctypes.c_void_p,ctypes.POINTER(W),ctypes.POINTER(ctypes.c_int)]
x.XStringToKeysym.argtypes=[ctypes.c_char_p];x.XStringToKeysym.restype=W
x.XKeysymToKeycode.argtypes=[ctypes.c_void_p,W];x.XKeysymToKeycode.restype=ctypes.c_ubyte
x.XSync.argtypes=[ctypes.c_void_p,ctypes.c_int];x.XCloseDisplay.argtypes=[ctypes.c_void_p];x.XFree.argtypes=[ctypes.c_void_p]
t.XTestFakeKeyEvent.argtypes=[ctypes.c_void_p,ctypes.c_uint,ctypes.c_int,W]
t.XTestFakeMotionEvent.argtypes=[ctypes.c_void_p,ctypes.c_int,ctypes.c_int,ctypes.c_int,W]
t.XTestFakeButtonEvent.argtypes=[ctypes.c_void_p,ctypes.c_uint,ctypes.c_int,W]
d=x.XOpenDisplay(None)
if not d:raise Exception('Missing temporary display')
try:
 root=x.XDefaultRootWindow(d);children=ctypes.POINTER(W)();nr=ctypes.c_uint();rr=W();parent=W()
 x.XQueryTree(d,root,ctypes.byref(rr),ctypes.byref(parent),ctypes.byref(children),ctypes.byref(nr))
 windows=[];labels=[];pid_atom=x.XInternAtom(d,b'_NET_WM_PID',0)
 for i in range(nr.value):
  label=''
  gx=ctypes.c_int();gy=ctypes.c_int();gw=ctypes.c_uint();gh=ctypes.c_uint();gb=ctypes.c_uint();gd=ctypes.c_uint();gr=W()
  x.XGetGeometry(d,children[i],ctypes.byref(gr),ctypes.byref(gx),ctypes.byref(gy),ctypes.byref(gw),ctypes.byref(gh),ctypes.byref(gb),ctypes.byref(gd))
  actual=W();fmt=ctypes.c_int();items=W();remaining=W();data=ctypes.POINTER(ctypes.c_ubyte)()
  x.XGetWindowProperty(d,children[i],pid_atom,0,1,0,0,ctypes.byref(actual),ctypes.byref(fmt),ctypes.byref(items),ctypes.byref(remaining),ctypes.byref(data))
  pid=ctypes.cast(data,ctypes.POINTER(W))[0] if data and items.value==1 and fmt.value==32 else 0
  if data:x.XFree(data)
  labels.append((children[i],gw.value,gh.value,pid))
  if pid==int(os.environ['SB_NATIVE_PID']) and gw.value>=460 and gh.value>=350:windows.append((children[i],label))
 x.XFree(children)
 if len(windows)!=1:raise Exception('Expected one isolated browser window: '+str(labels))
 wid,label=windows[0];xx=ctypes.c_int();yy=ctypes.c_int();cc=W()
 x.XTranslateCoordinates(d,wid,root,0,0,ctypes.byref(xx),ctypes.byref(yy),ctypes.byref(cc))
 action=sys.argv[1]
 if action=='click':
  x.XSetInputFocus(d,wid,2,0)
  t.XTestFakeMotionEvent(d,-1,xx.value+int(sys.argv[2]),yy.value+int(sys.argv[3]),0)
  t.XTestFakeButtonEvent(d,int(sys.argv[4]),1,0);t.XTestFakeButtonEvent(d,int(sys.argv[4]),0,0)
 elif action=='type':
  current=W();revert=ctypes.c_int();x.XGetInputFocus(d,ctypes.byref(current),ctypes.byref(revert))
  if current.value!=wid:raise Exception('Owned browser no longer has X11 keyboard focus')
  for char in sys.argv[2]:
   code=x.XKeysymToKeycode(d,x.XStringToKeysym(char.encode()))
   if not code:raise Exception('Missing test key')
   t.XTestFakeKeyEvent(d,code,1,0);t.XTestFakeKeyEvent(d,code,0,0)
 x.XSync(d,0);focused=W();revert=ctypes.c_int();x.XGetInputFocus(d,ctypes.byref(focused),ctypes.byref(revert))
 print(json.dumps({'window':wid,'label':label,'x':xx.value,'y':yy.value,'focusedXWindow':focused.value}))
finally:x.XCloseDisplay(d)
`,action,...args.map(String)],{timeout:5000,env:{...process.env,SB_NATIVE_PID:String(child.pid)}},(e,out)=>e?reject(e):resolve_(JSON.parse(out))));
const native=[];
const latest = key => records.filter(record => record.key === key).sort((a, b) => a.sequence - b.sequence).at(-1);
try{
 const env={...process.env,PIXEL_USER_DATA:profile};delete env.ELECTRON_RUN_AS_NODE;
 child=spawn(electron,[root,origin+'/original'],{env,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',data=>process.stdout.write(data));child.stderr.on('data',data=>process.stderr.write(data));
 await wait(()=>records.some(r=>r.key==='original'&&r.event==='ready'));
 await new Promise(r=>setTimeout(r,1200));native.push(await x11('click',60,174,1));await wait(()=>latest('original')?.active==='draft');await new Promise(r=>setTimeout(r,200));await x11('type','keep');await wait(()=>latest('original')?.draft==='keep');
 const before=latest('original');
 native.push(await x11('click',60,244,2));await wait(()=>records.some(r=>r.key==='popup'&&r.event==='ready'));
 await new Promise(r=>setTimeout(r,500));
 const after=latest('original');
 native.push(await x11('type','x'));await new Promise(r=>setTimeout(r,700));
 const typed=latest('original');
 summary = { before, after, typed, popup: latest('popup'), native };
 assert.equal(before.active, 'draft');
 assert.equal(before.draft, 'keep');
 assert.equal(before.focus, true);
 assert.equal(before.visibility, 'visible');
 assert.equal(after.active, 'draft');
 assert.equal(after.focus, true, 'Background popup must preserve the original guest focus');
 assert.equal(typed.draft, 'keepx', 'Native keyboard input must append to the original draft');
 assert.ok(records.some(record=>record.key==='original'&&record.event==='input'&&record.draft==='keepx'));
 assert.equal(summary.popup.visibility, 'hidden');
 assert.equal(summary.popup.focus, false, 'Hidden popup must not retain document focus');
 assert.ok(summary.popup.initial.width>0&&summary.popup.initial.height>0);
 console.log('PASS native background popup preserves original input and initializes a hidden viewport without Playwright/CDP');
 console.log(JSON.stringify(summary,null,2));
}catch(e){failure={message:e.message,stack:e.stack};console.error(e);process.exitCode=1}
finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise(resolve_ => child.once('exit', resolve_)),
      new Promise(resolve_ => setTimeout(resolve_, 3000)),
    ]);
    if (child.exitCode === null && child.signalCode === null) {
      cleanup.forced = true;
      child.kill('SIGKILL');
      await Promise.race([
        new Promise(resolve_ => child.once('exit', resolve_)),
        new Promise(resolve_ => setTimeout(resolve_, 3000)),
      ]);
    }
  }
  cleanup.rootExited = !!child && (child.exitCode !== null || child.signalCode !== null);
  if (cleanup.rootExited && !cleanup.forced) {
    await rm(profile, { recursive: true, force: true });
    cleanup.profileRemoved = true;
  } else {
    cleanup.retainedProfile = profile;
    failure ||= { message: 'Native runtime exit was not cleanly verified; temporary profile retained.' };
    process.exitCode = 1;
  }
  await new Promise(resolve_ => server.close(resolve_));
  await mkdir(resolve(result, '..'), { recursive: true });
  await writeFile(result, JSON.stringify({ success: !failure, failure, summary, native, records, cleanup, playwright: false, cdp: false }, null, 2));
}
