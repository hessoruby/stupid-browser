import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/main/storage/store";

test("late completion callbacks cannot rearm persistence after final shutdown", t => {
  const directory = mkdtempSync(join(tmpdir(), "sb-store-shutdown-"));
  const store = new Store(directory, directory);
  try {
    store.flush(false);
    const flush = t.mock.method(store, "flush");
    t.mock.timers.enable({apis:["setTimeout"]});
    store.visit("https://example.com/late", "Late completion");
    t.mock.timers.tick(60000);
    assert.equal(flush.mock.callCount(), 0);
  } finally {
    store.flush(false);
    rmSync(directory, {recursive:true,force:true});
  }
});

test("persistent write failure stops retrying after a bounded number of attempts", t => {
  const directory = mkdtempSync(join(tmpdir(), "sb-store-bounded-"));
  const store = new Store(directory, directory);
  try {
    mkdirSync(join(directory, "history.json"));
    t.mock.timers.enable({apis:["setTimeout"]});
    const flush = t.mock.method(store, "flush");
    store.visit("https://example.com/", "Unsaved visit");
    store.flush();
    for (const delay of [1000,2000,4000,8000,16000]) t.mock.timers.tick(delay);
    assert.equal(flush.mock.callCount(), 6);
    t.mock.timers.tick(600000);
    assert.equal(flush.mock.callCount(), 6);
    assert.equal(store.history[0].title, "Unsaved visit");
  } finally {
    rmSync(join(directory, "history.json"), {recursive:true});
    store.flush(false);
    rmSync(directory, {recursive:true,force:true});
  }
});

test("a failed durable save is reported once and retried after the write obstruction clears", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sb-store-retry-"));
  const notices: string[] = [];
  const store = new Store(directory, directory);
  Object.assign(store, { onSaveError: (message: string) => notices.push(message) });
  try {
    mkdirSync(join(directory, "history.json"));
    store.visit("https://example.com/", "Retained visit");
    store.flush();
    store.flush();
    assert.deepEqual(notices, ["Unable to save history data."]);
    rmSync(join(directory, "history.json"), {recursive:true});
    const deadline = Date.now() + 5000;
    let saved: {title:string}[] | undefined;
    while (Date.now() < deadline) {
      try { saved = JSON.parse(readFileSync(join(directory, "history.json"), "utf8")); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    assert.equal(saved?.[0].title, "Retained visit");
    assert.equal(store.warnings.includes("Unable to save history data."), false);
  } finally {
    store.flush(false);
    rmSync(directory, {recursive:true,force:true});
  }
});
