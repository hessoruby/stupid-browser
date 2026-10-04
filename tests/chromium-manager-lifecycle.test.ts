import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RecordingFiles } from "../src/main/recordings/files";
import { RecordingManager } from "../src/main/recordings/manager";
import { TabRecorder } from "../src/main/recordings/tab-recorder";
import type { PixelWindow } from "../src/main/windows/browser-window";
import type { Tab } from "../src/main/tabs/tab";

function fixture(directory: string) {
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const tab = { contents, state: { url: "https://example.com/" } } as unknown as Tab;
  let closes = 0, stops = 0;
  const owner = {
    active: tab, recording: { phase: "idle" }, recordingClosing: false, disposing: false,
    window: Object.assign(new EventEmitter(), { id: 1, webContents: contents, isDestroyed: () => false, close() { closes++; } }),
    changed() {}, notify() {}, event(type: string) { if (type === "stop-recording") stops++; },
  } as unknown as PixelWindow;
  const recorder = new TabRecorder();
  recorder.availableEncoder = () => undefined;
  const manager = Object.assign(Object.create(RecordingManager.prototype), {
    files: new RecordingFiles(), tab: recorder, directory, owners: () => [owner], stopping: false,
    completed: new Map(), chromiumStops: new Map(), finalizing: new Map(),
  }) as RecordingManager;
  return { manager, owner, tab, closes: () => closes, stops: () => stops };
}

test("Chromium final chunks remain writable after a tab switch requests stop", async () => {
  const directory = await mkdtemp(join(process.env.STUPID_BROWSER_TEST_ARTIFACTS || tmpdir(), "sb-chromium-manager-"));
  try {
    const f = fixture(directory);
    const job = await f.manager.prepare(f.owner);
    assert.equal(job.native, false);
    f.manager.begin(f.owner, job.id);
    await f.manager.append(f.owner, job.id, new Uint8Array([1]));
    const stopping = f.manager.tab.stopForTab(f.tab);
    assert.equal(f.owner.recording.phase, "saving");
    assert.equal(f.stops(), 1);
    await f.manager.append(f.owner, job.id, new Uint8Array([2]));
    await f.manager.finish(f.owner, job.id);
    await stopping;
    assert.equal(f.owner.recording.phase, "idle");
    assert.equal(f.manager.tab.has(job.id), false);
    const files = await readdir(directory);
    assert.equal(files.length, 1);
    assert.deepEqual([...(await readFile(join(directory, files[0])))], [1, 2]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("closing an unresponsive Chromium recording window preserves written video and releases its reservation", async t => {
  const directory = await mkdtemp(join(process.env.STUPID_BROWSER_TEST_ARTIFACTS || tmpdir(), "sb-chromium-watchdog-"));
  try {
    const f = fixture(directory);
    const job = await f.manager.prepare(f.owner);
    f.manager.begin(f.owner, job.id);
    await f.manager.append(f.owner, job.id, new Uint8Array([7, 8, 9]));
    let completed!: () => void;
    const idle = new Promise<void>(resolve => { completed = resolve; });
    f.owner.changed = () => { if (f.owner.recording.phase === "idle") completed(); };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    f.owner.recordingClosing = true;
    f.owner.window.emit("close", { preventDefault() {} });
    assert.equal(f.owner.recording.phase, "saving");
    assert.equal(f.stops(), 1);
    t.mock.timers.tick(6000);
    await idle;
    assert.equal(f.manager.tab.has(job.id), false);
    assert.equal(f.closes(), 1);
    const files = await readdir(directory);
    assert.equal(files.length, 1);
    assert.deepEqual([...(await readFile(join(directory, files[0])))], [7, 8, 9]);
    assert.equal(f.owner.window.listenerCount("close"), 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
