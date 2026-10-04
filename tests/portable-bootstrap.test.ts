import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { deflateRawSync } from "node:zlib";
import https from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { execFile, fork } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { utimes } from "node:fs/promises";

async function fixture(t: import("node:test").TestContext) {
  const root = await mkdtemp(join(tmpdir(), "portable-zip-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function archive(entries: { name: string; text?: string; symlink?: boolean }[]) {
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name), text = Buffer.from(entry.text || "tool"), compressed = deflateRawSync(text);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(text.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, compressed);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(8, 10);
    record.writeUInt32LE(compressed.length, 20);
    record.writeUInt32LE(text.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(entry.symlink ? (0o120777 << 16) >>> 0 : 0, 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += header.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

test("portable bootstrap rejects unapproved origins and insecure downloads before requesting them", async () => {
  const { approvedVideoToolURL } = await import("../src/main/downloads/portable-bootstrap.mjs");
  for (const url of ["http://github.com/file", "file:///tmp/tool", "https://github.com.evil.test/tool", "https://nodejs.org@evil.test/tool", "https://example.com/tool"])
    assert.throws(() => approvedVideoToolURL(url));
  assert.equal(approvedVideoToolURL("https://nodejs.org/dist/v24.21.0/win-x64/node.exe").hostname, "nodejs.org");
});

test("verified downloads reject changed hashes, oversized streams and destination collisions", async (t) => {
  const { downloadPinnedVideoTool } = await import("../src/main/downloads/portable-bootstrap.mjs");
  const root = await fixture(t), destination = join(root, "node.exe"), approved = Buffer.from("approved tool");
  let body = approved;
  t.mock.method(https, "get", (_url: URL, _options: unknown, callback: (value: Readable) => void) => {
    const request = new EventEmitter() as EventEmitter & { setTimeout: () => void };
    request.setTimeout = () => {};
    queueMicrotask(() => callback(Object.assign(Readable.from([body]), { statusCode: 200, headers: {} })));
    return request;
  });
  const asset = { url: "https://nodejs.org/dist/v24.21.0/win-x64/node.exe", size: approved.length, sha256: createHash("sha256").update(approved).digest("hex") };
  await downloadPinnedVideoTool(asset, destination);
  assert.equal(await readFile(destination, "utf8"), "approved tool");
  await assert.rejects(downloadPinnedVideoTool(asset, destination), { code: "EEXIST" });
  assert.equal(await readFile(destination, "utf8"), "approved tool");
  await rm(destination);
  body = Buffer.from("changed! tool");
  await assert.rejects(downloadPinnedVideoTool(asset, destination), /checksum/);
  await assert.rejects(readFile(destination), { code: "ENOENT" });
  body = Buffer.from("oversized unapproved tool");
  await assert.rejects(downloadPinnedVideoTool(asset, destination), /size/);
  await assert.rejects(readFile(destination), { code: "ENOENT" });
});

test("portable activation preserves the previous tools when staged dependencies are incomplete", async (t) => {
  const { activatePortableVideoTools, ffmpegVideoToolMembers } = await import("../src/main/downloads/portable-bootstrap.mjs");
  const root = await fixture(t), store = join(root, "portable"), stage = join(store, ".install-test");
  const previous = "win32-x64-11111111-1111-4111-8111-111111111111", obsolete = "win32-x64-22222222-2222-4222-8222-222222222222";
  await mkdir(stage, { recursive: true });
  await mkdir(join(store, previous));
  await mkdir(join(store, obsolete));
  await mkdir(join(store, "user-created-folder"));
  await writeFile(join(store, "current"), previous + "\n");
  await writeFile(join(stage, "yt-dlp.exe"), "partial new tool");
  await assert.rejects(activatePortableVideoTools(root, stage));
  assert.equal(await readFile(join(store, "current"), "utf8"), previous + "\n");
  for (const name of ["node.exe", "NODE-LICENSE.txt", "YT-DLP-THIRD-PARTY-LICENSES.txt", ...Object.values(ffmpegVideoToolMembers)])
    await writeFile(join(stage, name), "approved vendor file");
  await activatePortableVideoTools(root, stage);
  const current = (await readFile(join(store, "current"), "utf8")).trim();
  assert.match(current, /^win32-x64-/);
  assert.equal(await readFile(join(store, current, "yt-dlp.exe"), "utf8"), "partial new tool");
  await assert.rejects(stat(join(store, ".install-test")), { code: "ENOENT" });
  assert.ok((await stat(join(store, previous))).isDirectory());
  assert.ok((await stat(join(store, "user-created-folder"))).isDirectory());
  await assert.rejects(stat(join(store, obsolete)), { code: "ENOENT" });
});

test("a second profile cannot install or prune tools while another profile owns the shared installer lock", async (t) => {
  const root = await fixture(t), worker = join(root, "profile-worker.mjs"), store = join(root, "portable");
  const moduleURL = pathToFileURL(resolve("src/main/downloads/portable-bootstrap.mjs")).href;
  await mkdir(store);
  await writeFile(join(store, "current"), "previous-version\n");
  await writeFile(worker, `import { withPortableVideoToolLock, installPortableVideoTools } from ${JSON.stringify(moduleURL)};
import https from "node:https";
const [directory, mode] = process.argv.slice(2);
try {
  if (mode === "hold") await withPortableVideoToolLock(directory, async () => {
    process.send({ status: "locked" });
    await new Promise(resolve => process.once("message", resolve));
  });
  else {
    https.get = () => { throw new Error("NETWORK_REACHED"); };
    await installPortableVideoTools(directory);
  }
  process.send({ status: "released" });
} catch (error) { process.send({ status: "failed", error: error.message }); }
process.disconnect();
`);
  const children: import("node:child_process").ChildProcess[] = [];
  const launch = (mode: string) => {
    const child = fork(worker, [root, mode], { execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"] });
    children.push(child);
    return child;
  };
  t.after(() => { for (const child of children) if (child.exitCode === null) child.kill(); });
  const result = (child: import("node:child_process").ChildProcess) => new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Profile worker did not reply")), 5000);
    child.once("message", (value) => { clearTimeout(timer); resolve(value); });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
  });
  const first = launch("hold");
  assert.equal((await result(first)).status, "locked");
  const busy = await result(launch("update"));
  assert.equal(busy.status, "failed");
  assert.match(busy.error, /another.*profile|already.*updat/i);
  assert.equal(await readFile(join(store, "current"), "utf8"), "previous-version\n");
  const released = result(first);
  first.send("finish");
  assert.equal((await released).status, "released");
  const afterRelease = await result(launch("update"));
  assert.equal(afterRelease.error, "NETWORK_REACHED");
  assert.equal(await readFile(join(store, "current"), "utf8"), "previous-version\n");
});

test("installer lock recovery requires an old valid owner record and an inactive PID", async (t) => {
  const { withPortableVideoToolLock } = await import("../src/main/downloads/portable-bootstrap.mjs");
  const root = await fixture(t), lock = join(root, "portable", "update.lock"), token = "11111111-1111-4111-8111-111111111111", old = Date.now() - 600000;
  await mkdir(lock, { recursive: true });
  let owner = join(lock, `owner-${process.pid}-${token}.json`);
  await writeFile(owner, JSON.stringify({ pid: process.pid, token, createdAt: old }));
  await utimes(owner, old / 1000, old / 1000);
  await assert.rejects(withPortableVideoToolLock(root, async () => {}), /another.*profile|already.*updat/i);
  assert.ok((await stat(owner)).isFile());
  await rm(owner);
  const exited = Number((await promisify(execFile)(process.execPath, ["-p", "process.pid"])).stdout.trim());
  owner = join(lock, `owner-${exited}-${token}.json`);
  await writeFile(owner, JSON.stringify({ pid: exited, token, createdAt: Date.now() }));
  await assert.rejects(withPortableVideoToolLock(root, async () => {}), /another.*profile|already.*updat/i);
  await writeFile(owner, JSON.stringify({ pid: exited, token, createdAt: old }));
  await utimes(owner, old / 1000, old / 1000);
  let ran = false;
  await withPortableVideoToolLock(root, async () => { ran = true; });
  assert.equal(ran, true);
  await assert.rejects(stat(lock), { code: "ENOENT" });
});

test("ZIP installation extracts only the selected executables and vendor notices", async (t) => {
  const { extractVideoToolZip } = await import("../src/main/downloads/portable-bootstrap.mjs");
  const root = await fixture(t), zip = join(root, "tools.zip"), output = join(root, "out");
  await writeFile(zip, archive([{ name: "vendor/bin/ffmpeg.exe", text: "ffmpeg fixture" }, { name: "vendor/LICENSE.txt", text: "vendor license" }, { name: "vendor/bin/unselected.exe", text: "unused" }]));
  await mkdir(output);
  await extractVideoToolZip(zip, output, { "vendor/bin/ffmpeg.exe": "ffmpeg.exe", "vendor/LICENSE.txt": "FFMPEG-LICENSE.txt" });
  assert.equal(await readFile(join(output, "ffmpeg.exe"), "utf8"), "ffmpeg fixture");
  assert.equal(await readFile(join(output, "FFMPEG-LICENSE.txt"), "utf8"), "vendor license");
  await assert.rejects(readFile(join(output, "unselected.exe")), { code: "ENOENT" });
});

test("ZIP installation rejects traversal, symlinks and case-colliding members", async (t) => {
  const { extractVideoToolZip } = await import("../src/main/downloads/portable-bootstrap.mjs");
  const root = await fixture(t), output = join(root, "out");
  await mkdir(output);
  for (const [index, entries] of [
    [{ name: "../ffmpeg.exe" }],
    [{ name: "vendor/bin/ffmpeg.exe", symlink: true }],
    [{ name: "vendor/bin/ffmpeg.exe" }, { name: "VENDOR/bin/ffmpeg.exe" }],
  ].entries()) {
    const zip = join(root, `bad-${index}.zip`);
    await writeFile(zip, archive(entries));
    await assert.rejects(extractVideoToolZip(zip, output, { "vendor/bin/ffmpeg.exe": "ffmpeg.exe" }));
  }
});

test("ZIP installation rejects missing approved members and invalid local headers", async (t) => {
  const { extractVideoToolZip } = await import("../src/main/downloads/portable-bootstrap.mjs");
  const root = await fixture(t), output = join(root, "out"), zip = join(root, "bad.zip");
  await mkdir(output);
  await writeFile(zip, archive([{ name: "vendor/bin/other.exe" }]));
  await assert.rejects(extractVideoToolZip(zip, output, { "vendor/bin/ffmpeg.exe": "ffmpeg.exe" }));
  const bad = archive([{ name: "vendor/bin/ffmpeg.exe" }]);
  bad.writeUInt32LE(0, 0);
  await writeFile(zip, bad);
  await assert.rejects(extractVideoToolZip(zip, output, { "vendor/bin/ffmpeg.exe": "ffmpeg.exe" }));
});
