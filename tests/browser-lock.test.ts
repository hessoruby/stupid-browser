import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BrowserLock } from "../src/main/profiles/browser-lock";

test("browser passcode is salted, persistent and exhausted after three incorrect attempts", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-lock-"));
  try {
    const lock = new BrowserLock(root);
    assert.equal(lock.enabled, false);
    await lock.configure("84310");
    assert.equal(await lock.authenticate("84310"), true);
    const stored = await readFile(join(root, "browser-lock.json"), "utf8");
    assert.ok(!stored.includes("84310"));
    assert.equal((await stat(join(root, "browser-lock.json"))).mode & 0o777, 0o600);
    const reopened = new BrowserLock(root);
    assert.equal(reopened.enabled, true);
    for (let i = 0; i < 3; i++) assert.equal(await reopened.authenticate("wrong"), false);
    assert.equal(reopened.exhausted, true);
    assert.equal(await reopened.authenticate("84310"), false);
    assert.equal(await new BrowserLock(root).authenticate("84310"), true);
    await assert.rejects(lock.configure("another-password"));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a corrupt browser lock fails closed or recovers its valid backup", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-lock-corrupt-"));
  try {
    await new BrowserLock(root).configure("lock-test-password");
    await writeFile(join(root, "browser-lock.json"), "broken");
    assert.equal(await new BrowserLock(root).authenticate("lock-test-password"), true);
    await writeFile(join(root, "browser-lock.json"), "broken");
    await writeFile(join(root, "browser-lock.json.bak"), "broken");
    const lock = new BrowserLock(root);
    assert.equal(lock.enabled, true);
    assert.equal(lock.damaged, true);
    assert.equal(await lock.authenticate("anything"), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
