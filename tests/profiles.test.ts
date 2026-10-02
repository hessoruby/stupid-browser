import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ProfileRegistry } from "../src/main/profiles/registry";
test("a saved profile can only be deleted with its own password", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-profile-delete-"));
  try {
    const registry = new ProfileRegistry(root);
    const saved = await registry.create("permanent", "profile-test-password");
    const restored = new ProfileRegistry(root);
    assert.ok(restored.list().some(profile => profile.id === saved.id));
    assert.equal(typeof restored.remove, "function", "Password-checked profile deletion is missing");
    await assert.rejects(restored.remove(saved.id, "wrong-password"));
    assert.ok(restored.list().some(profile => profile.id === saved.id));
    await restored.remove(saved.id, "profile-test-password");
    assert.ok(!new ProfileRegistry(root).list().some(profile => profile.id === saved.id));
    await assert.rejects(restored.remove("../escape", "profile-test-password"));
    await assert.rejects(restored.remove("default", "profile-test-password"));
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("profiles require unique usernames, hash passwords and authenticate before issuing one-use launch tickets", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-profiles-"));
  try {
    const registry = new ProfileRegistry(root);
    const profile = await registry.create("tester", "strong-pass-123");
    await assert.rejects(
      registry.create("TESTER", "another-password"),
      /already|unique/i,
    );
    await assert.rejects(
      registry.authenticate(profile.id, "wrong-pass"),
      /password/i,
    );
    await registry.authenticate(profile.id, "strong-pass-123");
    assert.ok(!JSON.stringify(registry.list()).includes("hash"));
    assert.ok(
      !(await readFile(join(root, "profiles.json"), "utf8")).includes(
        "strong-pass-123",
      ),
    );
    const token = registry.ticket(profile.id);
    const restored = new ProfileRegistry(root);
    assert.equal(restored.consumeTicket(profile.id, token), true);
    assert.equal(restored.consumeTicket(profile.id, token), false);
    assert.notEqual(
      registry.directory(profile.id),
      registry.directory("default"),
    );
    assert.throws(() => registry.directory("../escape"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("interrupted profile deletion preserves registered data and recovers an abandoned lock", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-profile-recovery-"));
  try {
    const registry = new ProfileRegistry(root);
    const saved = await registry.create("retained", "profile-test-password");
    const directory = registry.directory(saved.id);
    await writeFile(join(directory, "saved.txt"), "retained data");
    await rename(directory, directory + ".deleting");
    const restored = new ProfileRegistry(root);
    assert.equal(await readFile(join(restored.directory(saved.id), "saved.txt"), "utf8"), "retained data");
    await writeFile(join(root, "profiles.lock"), JSON.stringify({ pid: 2147483647 }));
    await restored.remove(saved.id, "profile-test-password");
    assert.ok(!new ProfileRegistry(root).list().some(profile => profile.id === saved.id));
  } finally { await rm(root, { recursive: true, force: true }); }
});
