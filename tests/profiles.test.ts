import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ProfileRegistry } from "../src/main/profiles/registry";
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
