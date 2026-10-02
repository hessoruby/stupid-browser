import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ProfileRegistry } from "../src/main/profiles/registry";

test("corrupt profile registry recovers authenticated profiles from its durable copy", async () => {
  const root=mkdtempSync(join(tmpdir(),"sb-registry-safe-"));
  try {
    const registry=new ProfileRegistry(root);
    const profile=await registry.create("recovered", "test-password");
    writeFileSync(join(root,"profiles.json"),"{broken");
    const recovered=new ProfileRegistry(root);
    assert.equal(recovered.list()[1].id,profile.id);
    await recovered.authenticate(profile.id,"test-password");
    await assert.rejects(recovered.authenticate(profile.id,"wrong"));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test("an unrecoverable registry fails closed without crashing browser startup", async () => {
  const root=mkdtempSync(join(tmpdir(),"sb-registry-safe-"));
  try {
    writeFileSync(join(root,"profiles.json"),"{broken");
    const registry=new ProfileRegistry(root);
    assert.equal(registry.list().length,1);
    await assert.rejects(registry.authenticate("00000000-0000-0000-0000-000000000000","password"));
    await assert.rejects(registry.create("overwrite", "test-password"),/recover|damaged|registry/i);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test("dead profile lock recovery keeps usernames unique and never exposes passwords", async () => {
  const root=mkdtempSync(join(tmpdir(),"sb-registry-safe-"));
  try {
    const registry=new ProfileRegistry(root);
    writeFileSync(join(root,"profiles.lock"),JSON.stringify({pid:2147483647}));
    const profile=await registry.create("unique", "test-password");
    assert.ok(profile.id);
    await assert.rejects(registry.create("UNIQUE","another-password"),/unique|exists/);
    assert.ok(!readFileSync(join(root,"profiles.json"),"utf8").includes("test-password"));
  } finally {rmSync(root,{recursive:true,force:true});}
});
