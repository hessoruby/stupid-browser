import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { NativeImage } from "electron";
import type { PixelWindow } from "../src/main/windows/browser-window";
import type { Tab } from "../src/main/tabs/tab";
import { TabRecorder } from "../src/main/recordings/tab-recorder";
import { validateAction } from "../src/shared/validation";

function fixture(local = false, capture?: () => Promise<NativeImage>) {
  const crops: unknown[] = [];
  const dimensions: unknown[] = [];
  const image = {
    isEmpty: () => false,
    getSize: () => ({ width: 900, height: 516 }),
    resize(size: unknown) { dimensions.push(size); return this; },
    toPNG: () => Buffer.from([137, 80, 78, 71]),
  } as unknown as NativeImage;
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    capturePage: async (rect?: unknown) => {
      crops.push(rect);
      return capture ? capture() : image;
    },
  });
  const tab = { state: { url: local ? "pixel://newtab" : "https://example.com/" }, contents } as unknown as Tab;
  const owner = {
    active: tab, top: 134, recording: { phase: "starting", id: "job" },
    recordingClosing: false, disposing: false, changed() {}, notify() {},
    window: Object.assign(new EventEmitter(), { id: 1, webContents: contents, isDestroyed: () => false, isFullScreen: () => false, getContentSize: () => [900, 650], close() {} }),
  } as unknown as PixelWindow;
  const recorder = new TabRecorder();
  let stopped = 0;
  recorder.reserveChromium(owner, tab, "job", "/unused.webm", async () => { stopped++; });
  return { owner, tab, recorder, image, crops, dimensions, stopped: () => stopped };
}

test("Chromium recording returns only the selected tab frame and throttles further requests", async () => {
  const f = fixture();
  const frame = await f.recorder.frame(f.owner, "job");
  assert.deepEqual(frame, { width: 900, height: 516, data: new Uint8Array([137, 80, 78, 71]) });
  assert.deepEqual(f.crops, [undefined]);
  assert.equal(await f.recorder.frame(f.owner, "job"), undefined);
  assert.equal(f.crops.length, 1);
  assert.equal(f.recorder.isRecordingTab(f.tab), true);
});

test("internal tab recording crops the trusted window beneath its existing toolbar", async () => {
  const f = fixture(true);
  await f.recorder.frame(f.owner, "job");
  assert.deepEqual(f.crops, [{ x: 0, y: 134, width: 900, height: 516 }]);
});

test("a Chromium recording frame cannot cross windows, reservations or selected tabs", async () => {
  const f = fixture();
  await assert.rejects(f.recorder.frame({ ...f.owner } as PixelWindow, "job"), /expired|window/);
  await assert.rejects(f.recorder.frame(f.owner, "another"), /expired/);
  Object.defineProperty(f.owner, "active", { value: {} as Tab, configurable: true });
  await assert.rejects(f.recorder.frame(f.owner, "job"), /expired|selected|changed/);
  assert.deepEqual(f.crops, []);
});

test("one pending Chromium capture prevents another and a changed tab discards its late frame", async () => {
  let resume!: (value: NativeImage) => void;
  const pending = new Promise<NativeImage>(resolve => { resume = resolve; });
  const f = fixture(false, () => pending);
  const capture = f.recorder.frame(f.owner, "job");
  await assert.rejects(f.recorder.frame(f.owner, "job"), /pending|captur/);
  Object.defineProperty(f.owner, "active", { value: {} as Tab, configurable: true });
  resume(f.image);
  await assert.rejects(capture, /expired|selected|changed/);
  assert.equal(f.crops.length, 1);
});

test("stopping a Chromium reservation blocks captures and requests renderer finalization", async () => {
  const f = fixture();
  await f.recorder.stopForTab(f.tab);
  assert.equal(f.stopped(), 1);
  assert.equal(f.owner.recording.phase, "saving");
  await assert.rejects(f.recorder.frame(f.owner, "job"), /expired|active/);
});

test("closing a Chromium recording window enters main-process finalization without a renderer reply", async () => {
  const f = fixture();
  f.owner.recordingClosing = true;
  f.owner.window.emit("close", { preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.stopped(), 1);
  assert.equal(f.owner.recording.phase, "saving");
  f.recorder.releaseChromium(f.owner, "job");
  assert.equal(f.owner.window.listenerCount("close"), 0);
});

test("large Chromium frames are bounded and later window resizes retain the original video dimensions", async () => {
  const f = fixture();
  f.image.getSize = () => ({ width: 3840, height: 2160 });
  const first = await f.recorder.frame(f.owner, "job");
  assert.equal(first?.width, 1920);
  assert.equal(first?.height, 1080);
  await new Promise(resolve => setTimeout(resolve, 70));
  f.image.getSize = () => ({ width: 1280, height: 720 });
  const second = await f.recorder.frame(f.owner, "job");
  assert.equal(second?.width, 1920);
  assert.equal(second?.height, 1080);
});

test("oversized Chromium frame bytes are never sent through IPC", async () => {
  const f = fixture();
  f.image.toPNG = () => Buffer.alloc(12 * 1024 * 1024 + 1);
  await assert.rejects(f.recorder.frame(f.owner, "job"), /exceeds|limit/);
});

test("a Chromium frame finishing after stop cannot expose its captured pixels", async () => {
  let resume!: (value: NativeImage) => void;
  const f = fixture(false, () => new Promise(resolve => { resume = resolve; }));
  const capture = f.recorder.frame(f.owner, "job");
  await f.recorder.stopForTab(f.tab);
  resume(f.image);
  await assert.rejects(capture, /expired|active/);
});

for (const state of ["saving", "closing", "disposing", "destroyed"] as const) {
  test(`Chromium frame capture refuses a window that is ${state}`, async () => {
    const f = fixture();
    if (state === "saving") f.owner.recording.phase = "saving";
    else if (state === "closing") f.owner.recordingClosing = true;
    else if (state === "disposing") f.owner.disposing = true;
    else f.owner.window.isDestroyed = () => true;
    await assert.rejects(f.recorder.frame(f.owner, "job"), /expired/);
    assert.deepEqual(f.crops, []);
  });
}

test("native encoder reservations cannot use the Chromium snapshot IPC", async () => {
  const f = fixture();
  f.recorder.reserve(f.owner, f.tab, "job", "/unused.webm");
  await assert.rejects(f.recorder.frame(f.owner, "job"), /expired/);
  assert.deepEqual(f.crops, []);
});

test("Chromium frame IPC accepts only a bounded id and never a target or path", () => {
  assert.doesNotThrow(() => validateAction("recording:frame", { id: "job" }));
  for (const payload of [{ id: "job", webContentsId: 123 }, { id: "job", path: "/etc/passwd" }, { id: "job", rect: { x: 0, y: 0 } }])
    assert.throws(() => validateAction("recording:frame", payload));
});
