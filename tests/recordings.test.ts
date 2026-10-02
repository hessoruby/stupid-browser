import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RecordingFiles } from "../src/main/recordings/files";

test("recordings stream ordered chunks to a unique file and reject other windows", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sb-record-test-"));
  try {
    const files = new RecordingFiles();
    const job = await files.create(1, directory);
    await assert.rejects(
      files.append(2, job.id, new Uint8Array([9])),
      /expired|window/,
    );
    await Promise.all([
      files.append(1, job.id, new Uint8Array([1, 2])),
      files.append(1, job.id, new Uint8Array([3, 4])),
    ]);
    const path = await files.finish(1, job.id);
    assert.ok(path?.endsWith(".webm"));
    assert.deepEqual([...(await readFile(path!))], [1, 2, 3, 4]);
    await assert.rejects(
      files.append(1, job.id, new Uint8Array([5])),
      /expired|window/,
    );
    assert.equal((await readdir(directory)).length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("cancelled empty recordings leave no file and oversized chunks are rejected", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sb-record-test-"));
  try {
    const files = new RecordingFiles();
    const job = await files.create(1, directory);
    await assert.rejects(
      files.append(1, job.id, new Uint8Array(16 * 1024 * 1024 + 1)),
      /chunk/,
    );
    assert.equal(await files.finish(1, job.id), undefined);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("recording IPC accepts bounded binary chunks and rejects paths or extra fields", async () => {
  const { validateAction } = await import("../src/shared/validation");
  assert.doesNotThrow(() =>
    validateAction("recording:chunk", { id: "job", data: new Uint8Array([1]) }),
  );
  assert.throws(() =>
    validateAction("recording:chunk", {
      id: "job",
      data: "file:///etc/passwd",
    }),
  );
  assert.throws(() =>
    validateAction("recording:chunk", {
      id: "job",
      data: new Uint8Array(16 * 1024 * 1024 + 1),
    }),
  );
  assert.throws(() =>
    validateAction("recording:prepare", { path: "/etc/passwd" }),
  );
  assert.throws(() =>
    validateAction("video:helper-update", { executable: "sh" }),
  );
});
