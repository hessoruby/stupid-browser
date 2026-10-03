import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { NativeImage } from "electron";
import type { PixelWindow } from "../src/main/windows/browser-window";
import type { Tab } from "../src/main/tabs/tab";
import { TabRecorder } from "../src/main/recordings/tab-recorder";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

function fixture(capture: () => Promise<NativeImage>) {
  const contents = Object.assign(new EventEmitter(), {
    capturePage: capture,
    isDestroyed: () => false,
    endFrameSubscription: () => {},
  });
  const tab = { state: { url: "https://example.com/" }, contents } as unknown as Tab;
  const owner = {
    active: tab,
    recording: { phase: "starting", id: "old" },
    changed: () => {},
    notify: () => {},
    window: { isDestroyed: () => false, close: () => {} },
  } as unknown as PixelWindow;
  return { owner, tab };
}

const image = {
  isEmpty: () => false,
  getSize: () => ({ width: 2, height: 2 }),
  resize() { return this; },
  toBitmap: () => Buffer.alloc(16),
} as unknown as NativeImage;

for (const operation of ["open", "close"] as const) {
  test(`stopping while the recording file ${operation} is pending never launches an encoder`, async (t) => {
    const directory = await fs.mkdtemp(join(tmpdir(), "sb-recorder-life-"));
    const originalOpen = fs.open;
    const waiting = deferred();
    const resume = deferred();
    let encoders = 0;
    mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
      if (operation === "open") {
        waiting.resolve();
        await resume.promise;
      }
      const file = await originalOpen(...args);
      if (operation === "close") {
        const originalClose = file.close.bind(file);
        file.close = async () => {
          waiting.resolve();
          await resume.promise;
          await originalClose();
        };
      }
      return file;
    });
    mock.method(childProcess, "spawn", () => {
      encoders++;
      throw new Error("A cancelled recording launched an encoder.");
    });
    syncBuiltinESMExports();
    t.after(async () => {
      resume.resolve();
      mock.restoreAll();
      syncBuiltinESMExports();
      await fs.rm(directory, { recursive: true, force: true });
    });
    const recorder = new TabRecorder();
    const { owner, tab } = fixture(async () => image);
    recorder.reserve(owner, tab, "old", join(directory, "old.webm"));
    const starting = recorder.start(owner, "old").catch(() => {});
    await waiting.promise;
    await recorder.stop(owner, "old");
    owner.recording = { phase: "starting", id: "new" };
    recorder.reserve(owner, tab, "new", join(directory, "new.webm"));
    resume.resolve();
    await starting;
    assert.equal(encoders, 0);
    assert.deepEqual(await fs.readdir(directory), []);
    assert.deepEqual(owner.recording, { phase: "starting", id: "new" });
    assert.equal(recorder.has("new"), true);
    assert.equal(recorder.has("old"), false);
  });
}

test("a cancelled capture completion cannot reset a newer recording", async () => {
  const capture = deferred<NativeImage>();
  const recorder = new TabRecorder();
  const { owner, tab } = fixture(() => capture.promise);
  recorder.reserve(owner, tab, "old", "/unused/old.webm");
  const starting = recorder.start(owner, "old").catch(() => {});
  await recorder.stop(owner, "old");
  owner.recording = { phase: "starting", id: "new" };
  recorder.reserve(owner, tab, "new", "/unused/new.webm");
  capture.resolve(image);
  await starting;
  assert.deepEqual(owner.recording, { phase: "starting", id: "new" });
  assert.equal(recorder.has("new"), true);
});

test("an encoder finishing after cancellation cannot reset a newer recording", async (t) => {
  const directory = await fs.mkdtemp(join(tmpdir(), "sb-recorder-child-"));
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => true,
  });
  child.stdin.once("finish", () => child.emit("close", 0));
  const spawned = deferred();
  mock.method(childProcess, "spawn", () => {
    spawned.resolve();
    return child;
  });
  syncBuiltinESMExports();
  t.after(async () => {
    mock.restoreAll();
    syncBuiltinESMExports();
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const recorder = new TabRecorder();
  const { owner, tab } = fixture(async () => image);
  recorder.reserve(owner, tab, "old", join(directory, "old.webm"));
  const starting = recorder.start(owner, "old").catch(() => {});
  await spawned.promise;
  const stopping = recorder.stop(owner, "old");
  owner.recording = { phase: "starting", id: "new" };
  recorder.reserve(owner, tab, "new", join(directory, "new.webm"));
  child.emit("spawn");
  await Promise.all([starting, stopping]);
  assert.deepEqual(owner.recording, { phase: "starting", id: "new" });
  assert.equal(recorder.has("new"), true);
  assert.equal(recorder.has("old"), false);
  assert.equal(child.stdin.writableEnded, true);
});

for (const state of ["closing", "disposing", "destroyed"] as const) {
  test(`a window becoming ${state} before its initial frame returns cannot launch an encoder`, async (t) => {
    const directory = await fs.mkdtemp(join(tmpdir(), "sb-recorder-close-"));
    let encoders = 0, closes = 0;
    mock.method(childProcess, "spawn", () => {
      encoders++;
      throw new Error("A closing window launched an encoder.");
    });
    syncBuiltinESMExports();
    t.after(async () => {
      mock.restoreAll();
      syncBuiltinESMExports();
      await fs.rm(directory, { recursive: true, force: true });
    });
    const capture = deferred<NativeImage>();
    const recorder = new TabRecorder();
    const { owner, tab } = fixture(() => capture.promise);
    owner.window.close = () => { closes++; };
    recorder.reserve(owner, tab, "old", join(directory, "old.webm"));
    const starting = recorder.start(owner, "old");
    const rejected = assert.rejects(starting, /could not start/);
    if (state === "closing") owner.recordingClosing = true;
    else if (state === "disposing") owner.disposing = true;
    else owner.window.isDestroyed = () => true;
    capture.resolve(image);
    await rejected;
    assert.equal(encoders, 0);
    assert.equal(recorder.has("old"), false);
    assert.deepEqual(owner.recording, {phase:"idle"});
    assert.equal(closes, state === "closing" ? 1 : 0);
  });
}

for (const state of ["closing", "disposing", "destroyed"] as const) {
  test(`a window already ${state} cannot request its initial recording capture`, async () => {
    let captures = 0, closes = 0;
    const recorder = new TabRecorder();
    const { owner, tab } = fixture(async () => {
      captures++;
      throw new Error("Capture was requested after closing.");
    });
    owner.window.close = () => { closes++; };
    if (state === "closing") owner.recordingClosing = true;
    else if (state === "disposing") owner.disposing = true;
    else owner.window.isDestroyed = () => true;
    recorder.reserve(owner, tab, "old", "/unused/old.webm");
    await assert.rejects(recorder.start(owner, "old"), /could not start/);
    assert.equal(captures, 0);
    assert.equal(recorder.has("old"), false);
    assert.deepEqual(owner.recording, {phase:"idle"});
    assert.equal(closes, state === "closing" ? 1 : 0);
  });
}
