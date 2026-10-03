import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, rename, writeFile, stat } from "node:fs/promises";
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

test("an authenticated profile survives normal restart until explicit logout", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-profile-session-"));
  try {
    const registry = new ProfileRegistry(root);
    assert.deepEqual(registry.startup(), { id: "default", needsSelection: false });
    const profile = await registry.create("remembered", "session-test-password");
    assert.deepEqual(new ProfileRegistry(root).startup(), { id: "default", needsSelection: true });
    const token = registry.ticket(profile.id);
    assert.deepEqual(new ProfileRegistry(root).startup(profile.id, token), { id: profile.id, needsSelection: false });
    assert.deepEqual(new ProfileRegistry(root).startup(), { id: profile.id, needsSelection: false });
    const session = join(root, "profile-session.json");
    const data = await readFile(session, "utf8");
    assert.deepEqual(JSON.parse(data), { version: 1, id: profile.id });
    assert.equal(await readFile(session + ".bak", "utf8"), data);
    assert.ok(!data.includes("session-test-password"));
    if (process.platform !== "win32") assert.equal((await stat(session)).mode & 0o777, 0o600);
    const outstanding = registry.ticket(profile.id);
    registry.logout(profile.id);
    assert.deepEqual(new ProfileRegistry(root).startup(), { id: "default", needsSelection: true });
    assert.equal(new ProfileRegistry(root).consumeTicket(profile.id, outstanding), false);
    assert.deepEqual(JSON.parse(await readFile(session, "utf8")), { version: 1, id: null });
    assert.equal(await readFile(session + ".bak", "utf8"), await readFile(session, "utf8"));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("explicit invalid profile launches never fall back to a remembered protected profile", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-profile-invalid-session-"));
  try {
    const registry = new ProfileRegistry(root);
    const profile = await registry.create("selected", "session-test-password");
    const token = registry.ticket(profile.id);
    registry.startup(profile.id, token);
    for (const [id, ticket] of [[profile.id, undefined], [profile.id, token], ["default", ""], ["../escape", "invalid"], ["", ""], [undefined, token]]) {
      assert.deepEqual(new ProfileRegistry(root).startup(id, ticket), { id: "default", needsSelection: true });
    }
    assert.deepEqual(new ProfileRegistry(root).startup(), { id: profile.id, needsSelection: false });
    registry.logout(profile.id);
    const defaultTicket = registry.ticket("default");
    assert.deepEqual(registry.startup("default", defaultTicket), { id: "default", needsSelection: false });
    assert.deepEqual(new ProfileRegistry(root).startup(), { id: "default", needsSelection: false });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("missing, damaged, stale or partially replaced profile sessions fail closed", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-profile-session-damaged-"));
  try {
    const registry = new ProfileRegistry(root);
    const profile = await registry.create("selected", "session-test-password");
    registry.startup(profile.id, registry.ticket(profile.id));
    const file = join(root, "profile-session.json");
    const valid = await readFile(file, "utf8");
    const invalid = ["{broken", "null", "[]", JSON.stringify({ version: 2, id: profile.id }), JSON.stringify({ version: 1, id: "../escape" }), JSON.stringify({ version: 1, id: profile.id, password: "forbidden" }), JSON.stringify({ version: 1, id: null })];
    for (const value of invalid) {
      await writeFile(file, value);
      assert.deepEqual(new ProfileRegistry(root).startup(), { id: "default", needsSelection: true });
    }
    await writeFile(file, valid);
    await writeFile(file + ".bak", JSON.stringify({ version: 1, id: null }));
    assert.deepEqual(new ProfileRegistry(root).startup(), { id: "default", needsSelection: true }, "an interrupted logout must not restore the stale primary selection");
    await writeFile(file + ".bak", valid);
    await rm(file);
    assert.deepEqual(new ProfileRegistry(root).startup(), { id: "default", needsSelection: true }, "a lone old backup must not authorize a profile");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("deleting the remembered profile clears selection without logging out another profile", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-profile-session-delete-"));
  try {
    const registry = new ProfileRegistry(root);
    const first = await registry.create("selected-one", "session-test-password");
    const second = await registry.create("selected-two", "other-test-password");
    registry.startup(first.id, registry.ticket(first.id));
    registry.startup(second.id, registry.ticket(second.id));
    registry.logout(first.id);
    assert.deepEqual(new ProfileRegistry(root).startup(), { id: second.id, needsSelection: false });
    await registry.remove(second.id, "other-test-password");
    assert.deepEqual(new ProfileRegistry(root).startup(), { id: "default", needsSelection: true });
    assert.deepEqual(JSON.parse(await readFile(join(root, "profile-session.json"), "utf8")), { version: 1, id: null });
    assert.ok(new ProfileRegistry(root).list().some(profile => profile.id === first.id));
  } finally { await rm(root, { recursive: true, force: true }); }
});
