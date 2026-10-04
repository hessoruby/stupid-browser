import https from "node:https";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const versionName = /^win32-x64-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ownerName = /^owner-(\d+)-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.json$/;

async function recoverPortableInstallerLock(lock) {
  try {
    if (!(await lstat(lock)).isDirectory()) return false;
    const members = await readdir(lock);
    if (!members.length) { await rmdir(lock); return true; }
    const match = members.length === 1 && ownerName.exec(members[0]);
    if (!match) return false;
    const owner = join(lock, members[0]), metadata = await lstat(owner);
    if (!metadata.isFile() || metadata.size > 1024) return false;
    const value = JSON.parse(await readFile(owner, "utf8"));
    const now = Date.now();
    if (!Number.isSafeInteger(value.pid) || value.pid <= 0 || value.pid > 2147483647 || value.pid !== Number(match[1]) || value.token !== match[2] || !Number.isSafeInteger(value.createdAt) || value.createdAt <= 0 || now - Math.max(value.createdAt, metadata.mtimeMs) < 300000)
      return false;
    try { process.kill(value.pid, 0); return false; }
    catch (error) { if (error.code !== "ESRCH") return false; }
    await unlink(owner);
    await rmdir(lock);
    return true;
  } catch (error) { return error.code === "ENOENT"; }
}

export async function withPortableVideoToolLock(directory, action) {
  const root = join(directory, "portable"), lock = join(root, "update.lock");
  await mkdir(root, { recursive: true });
  const candidate = await mkdtemp(join(root, ".update-")), token = randomUUID();
  const owner = `owner-${process.pid}-${token}.json`;
  let acquired = false;
  try {
    await writeFile(join(candidate, owner), JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }), { flag: "wx", mode: 0o600 });
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await rename(candidate, lock); acquired = true; break; }
      catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(error.code)) throw error;
        if (!await recoverPortableInstallerLock(lock)) break;
      }
    }
    if (!acquired) throw new Error("Video tools are already being updated by another browser profile, or a recent update still holds the installer lock. Try again in a few minutes.");
    try { return await action(); }
    finally {
      await unlink(join(lock, owner)).catch(() => {});
      await rmdir(lock).catch(() => {});
    }
  } finally { await rm(candidate, { recursive: true, force: true }); }
}

const allowedHosts = new Set(["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "raw.githubusercontent.com", "nodejs.org"]);

export function approvedVideoToolURL(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || !allowedHosts.has(url.hostname))
    throw new Error("Video tools must come from an approved HTTPS vendor source.");
  return url;
}

function responseFor(value, signal, redirects = 0) {
  const url = approvedVideoToolURL(value);
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      signal,
      headers: { "User-Agent": "Stupid-Browser-video-tools", "Accept-Encoding": "identity" },
    }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        const location = response.headers.location;
        response.destroy();
        if (!location || redirects >= 4) return reject(new Error("Video tool download redirected too many times."));
        try { resolve(responseFor(new URL(location, url), signal, redirects + 1)); }
        catch (error) { reject(error); }
      } else if (response.statusCode === 200 && !response.headers["content-encoding"]) resolve(response);
      else {
        response.destroy();
        reject(new Error(`Video tool download failed (HTTP ${response.statusCode}).`));
      }
    });
    request.setTimeout(20000, () => request.destroy(new Error("Video tool download timed out.")));
    request.once("error", reject);
  });
}

export async function downloadPinnedVideoTool(asset, destination, signal) {
  if (!/^[a-f0-9]{64}$/.test(asset.sha256) || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 250 * 1024 * 1024)
    throw new Error("Invalid pinned video tool descriptor.");
  const response = await responseFor(asset.url, signal);
  const length = Number(response.headers["content-length"]);
  if (response.headers["content-length"] && length !== asset.size) {
    response.destroy();
    throw new Error("Video tool download size does not match the approved release.");
  }
  const hash = createHash("sha256");
  let bytes = 0;
  const bounded = new Transform({ transform(chunk, _encoding, callback) {
    bytes += chunk.length;
    if (bytes > asset.size) return callback(new Error("Video tool download exceeded its approved size."));
    hash.update(chunk);
    callback(null, chunk);
  } });
  let owned = false;
  try {
    const output = await open(destination, "wx", 0o700);
    owned = true;
    await pipeline(response, bounded, output.createWriteStream(), { signal });
    if (bytes !== asset.size || hash.digest("hex") !== asset.sha256)
      throw new Error("Video tool checksum does not match the approved release.");
  } catch (error) {
    response.destroy();
    if (owned) await rm(destination, { force: true });
    throw error;
  }
}

async function bytesAt(file, offset, length) {
  const bytes = Buffer.alloc(length);
  const { bytesRead } = await file.read(bytes, 0, length, offset);
  if (bytesRead !== length) throw new Error("Video tool ZIP is truncated.");
  return bytes;
}

function safeArchiveName(name) {
  if (!name || /[\\:\x00-\x1f\x7f]/.test(name) || name.startsWith("/") || name.split("/").some((part, index, parts) => part === "." || part === ".." || (!part && index !== parts.length - 1)))
    throw new Error("Video tool ZIP contains an unsafe filename.");
}

export async function extractVideoToolZip(archive, destination, selected, signal) {
  const size = (await stat(archive)).size;
  if (size < 22 || size > 250 * 1024 * 1024) throw new Error("Video tool ZIP size is invalid.");
  const file = await open(archive, "r");
  const entries = new Map();
  const names = new Set();
  try {
    const tailSize = Math.min(size, 65557), tail = await bytesAt(file, size - tailSize, tailSize);
    let end = -1;
    for (let offset = tail.length - 22; offset >= 0; offset--)
      if (tail.readUInt32LE(offset) === 0x06054b50 && offset + 22 + tail.readUInt16LE(offset + 20) === tail.length) { end = offset; break; }
    if (end < 0 || tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6)) throw new Error("Unsupported video tool ZIP layout.");
    const count = tail.readUInt16LE(end + 10), directorySize = tail.readUInt32LE(end + 12), directoryOffset = tail.readUInt32LE(end + 16);
    if (!count || count > 4096 || count !== tail.readUInt16LE(end + 8) || directorySize > 4 * 1024 * 1024 || directoryOffset + directorySize > size - tailSize + end)
      throw new Error("Video tool ZIP directory is invalid.");
    const directory = await bytesAt(file, directoryOffset, directorySize);
    let position = 0;
    for (let index = 0; index < count; index++) {
      if (position + 46 > directory.length || directory.readUInt32LE(position) !== 0x02014b50)
        throw new Error("Video tool ZIP directory is malformed.");
      const flags = directory.readUInt16LE(position + 8), method = directory.readUInt16LE(position + 10);
      const compressed = directory.readUInt32LE(position + 20), uncompressed = directory.readUInt32LE(position + 24);
      const nameLength = directory.readUInt16LE(position + 28), extraLength = directory.readUInt16LE(position + 30), commentLength = directory.readUInt16LE(position + 32);
      const attributes = directory.readUInt32LE(position + 38), offset = directory.readUInt32LE(position + 42);
      const next = position + 46 + nameLength + extraLength + commentLength;
      if (next > directory.length || directory.readUInt16LE(position + 34) || flags & 1 || ![0, 8].includes(method) || compressed === 0xffffffff || uncompressed === 0xffffffff || offset === 0xffffffff || ((attributes >>> 16) & 0o170000) === 0o120000)
        throw new Error("Unsupported or unsafe video tool ZIP member.");
      const rawName = directory.subarray(position + 46, position + 46 + nameLength);
      const name = new TextDecoder("utf-8", { fatal: true }).decode(rawName);
      safeArchiveName(name);
      if (names.has(name.toLowerCase())) throw new Error("Video tool ZIP contains colliding filenames.");
      names.add(name.toLowerCase());
      entries.set(name, { rawName, flags, method, compressed, uncompressed, offset });
      position = next;
    }
    if (position !== directory.length) throw new Error("Video tool ZIP directory has unexpected data.");
    let total = 0;
    const outputs = new Set();
    const approved = [];
    for (const [member, target] of Object.entries(selected)) {
      const entry = entries.get(member);
      if (!entry || !/^[A-Za-z0-9._-]+$/.test(target) || target === "." || target === ".." || outputs.has(target.toLowerCase()) || entry.uncompressed > 150 * 1024 * 1024 || (total += entry.uncompressed) > 300 * 1024 * 1024)
        throw new Error("Video tool ZIP is missing an approved member or exceeds extraction limits.");
      outputs.add(target.toLowerCase());
      const local = await bytesAt(file, entry.offset, 30);
      if (local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(6) !== entry.flags || local.readUInt16LE(8) !== entry.method)
        throw new Error("Video tool ZIP local header is invalid.");
      const localNameLength = local.readUInt16LE(26), localExtraLength = local.readUInt16LE(28);
      if (localNameLength !== entry.rawName.length || !(await bytesAt(file, entry.offset + 30, localNameLength)).equals(entry.rawName))
        throw new Error("Video tool ZIP member names disagree.");
      const start = entry.offset + 30 + localNameLength + localExtraLength;
      if (start + entry.compressed > directoryOffset || !entry.compressed || !entry.uncompressed)
        throw new Error("Video tool ZIP member data is invalid.");
      approved.push({ ...entry, start, target });
    }
    for (const entry of approved) {
      let written = 0;
      const limit = new Transform({ transform(chunk, _encoding, callback) {
        written += chunk.length;
        if (written > entry.uncompressed) return callback(new Error("Video tool ZIP member exceeded its declared size."));
        callback(null, chunk);
      } });
      const source = createReadStream(archive, { start: entry.start, end: entry.start + entry.compressed - 1 });
      const streams = [source];
      if (entry.method === 8) streams.push(createInflateRaw());
      streams.push(limit, createWriteStream(join(destination, entry.target), { flags: "wx", mode: 0o700 }));
      await pipeline(streams, { signal });
      if (written !== entry.uncompressed) throw new Error("Video tool ZIP member is truncated.");
    }
  } finally { await file.close(); }
}

const basicAssets = [
  { name: "yt-dlp.exe", url: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.08.19/yt-dlp.exe", size: 17840399, sha256: "66674953fe251b89f4d08c5f0e35e0728679bd67ab3d7d05c0562af101dd3e7a" },
  { name: "node.exe", url: "https://nodejs.org/dist/v24.21.0/win-x64/node.exe", size: 93580104, sha256: "ba4e6d110e8c1592a1ecd390f6b05f3da124b13871a5be62b341a07a853c6c32" },
  { name: "NODE-LICENSE.txt", url: "https://raw.githubusercontent.com/nodejs/node/v24.21.0/LICENSE", size: 157609, sha256: "5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace" },
  { name: "YT-DLP-THIRD-PARTY-LICENSES.txt", url: "https://raw.githubusercontent.com/yt-dlp/yt-dlp/2026.08.19/THIRD_PARTY_LICENSES.txt", size: 243550, sha256: "472aefe951c7db35e1657c1d13fd337140511ed6f2b329205105ad441c5a02b7" },
];

const ffmpegRoot = "ffmpeg-n8.1.3-9-g29e619e767-win64-lgpl-shared-8.1";
export const ffmpegVideoToolAsset = Object.freeze({
  name: "ffmpeg.zip",
  url: `https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-09-30-13-08/${ffmpegRoot}.zip`,
  size: 80733362,
  sha256: "3e47bda1607740550141e37c0e49d1e5182b34699f15adfd137ee266d346811a",
});
export const ffmpegVideoToolMembers = Object.freeze({
  ...Object.fromEntries(["ffmpeg.exe", "ffprobe.exe", "avcodec-62.dll", "avdevice-62.dll", "avfilter-11.dll", "avformat-62.dll", "avutil-60.dll", "swresample-6.dll", "swscale-9.dll"].map((name) => [`${ffmpegRoot}/bin/${name}`, name])),
  [`${ffmpegRoot}/LICENSE.txt`]: "FFMPEG-LICENSE.txt",
});

export async function activatePortableVideoTools(directory, staging) {
  const root = join(directory, "portable");
  if (dirname(staging) !== root || !basename(staging).startsWith(".install-"))
    throw new Error("Portable video tool staging directory is invalid.");
  for (const name of ["yt-dlp.exe", "node.exe", "NODE-LICENSE.txt", "YT-DLP-THIRD-PARTY-LICENSES.txt", ...Object.values(ffmpegVideoToolMembers)]) {
    const metadata = await stat(join(staging, name));
    if (!metadata.isFile() || !metadata.size)
      throw new Error("Portable video tool setup is incomplete.");
  }
  const version = `win32-x64-${randomUUID()}`, target = join(root, version), marker = join(root, `.current-${randomUUID()}`);
  let previous;
  try {
    if ((await stat(join(root, "current"))).size <= 128) {
      const value = (await readFile(join(root, "current"), "utf8")).trim();
      if (versionName.test(value)) previous = value;
    }
  } catch {}
  let activated = false;
  try {
    await rename(staging, target);
    await writeFile(marker, version + "\n", { flag: "wx", mode: 0o600 });
    await rename(marker, join(root, "current"));
    activated = true;
  } finally {
    if (!activated) await rm(target, { recursive: true, force: true });
    await rm(marker, { force: true });
  }
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && versionName.test(entry.name) && entry.name !== version && entry.name !== previous)
      await rm(join(root, entry.name), { recursive: true, force: true }).catch(() => {});
  }
}

export async function installPortableVideoTools(directory, progress = () => {}) {
  return withPortableVideoToolLock(directory, () => installPortableVideoToolsLocked(directory, progress));
}

async function installPortableVideoToolsLocked(directory, progress) {
  const root = join(directory, "portable");
  await mkdir(root, { recursive: true });
  const staging = await mkdtemp(join(root, ".install-"));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error("Video tool setup timed out. Try UPDATE HELPER again.")), 180000);
  try {
    for (const asset of basicAssets) {
      progress(`Downloading verified ${asset.name}…`);
      await downloadPinnedVideoTool(asset, join(staging, asset.name), controller.signal);
    }
    progress("Downloading verified FFmpeg video tools…");
    const archive = join(staging, ffmpegVideoToolAsset.name);
    await downloadPinnedVideoTool(ffmpegVideoToolAsset, archive, controller.signal);
    progress("Installing verified video tools…");
    await extractVideoToolZip(archive, staging, ffmpegVideoToolMembers, controller.signal);
    await rm(archive);
    await writeFile(join(staging, "VIDEO-TOOLS-SOURCES.txt"), [
      "Portable video tools downloaded on your request by Stupid Browser.",
      "yt-dlp 2026.08.19: official standalone Windows executable; GPLv3+ combined executable. See YT-DLP-THIRD-PARTY-LICENSES.txt.",
      "yt-dlp source: https://github.com/yt-dlp/yt-dlp/tree/2026.08.19",
      "Node.js v24.21.0: see NODE-LICENSE.txt. Source: https://github.com/nodejs/node/tree/v24.21.0",
      "FFmpeg 8.1 LGPL shared build: see FFMPEG-LICENSE.txt. Shared FFmpeg libraries remain separate DLLs.",
      "FFmpeg build/source/configuration: https://github.com/BtbN/FFmpeg-Builds/tree/autobuild-2026-09-30-13-08",
      "FFmpeg upstream source: https://github.com/FFmpeg/FFmpeg/tree/29e619e767",
      "Vendor downloads with pinned SHA256:",
      ...[...basicAssets, ffmpegVideoToolAsset].map((asset) => `${asset.sha256}  ${asset.url}`),
      "These versions are pinned by this browser release. A newer browser release may provide newer approved helper versions.",
    ].join("\n") + "\n", { flag: "wx", mode: 0o600 });
    let version = "2026.08.19";
    if (process.platform === "win32") {
      for (const [name, args] of [["yt-dlp.exe", ["--version"]], ["node.exe", ["--version"]], ["ffmpeg.exe", ["-version"]], ["ffprobe.exe", ["-version"]]]) {
        const { stdout } = await run(join(staging, name), args, { timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true, signal: controller.signal });
        if (name === "yt-dlp.exe") version = stdout.trim();
      }
    }
    await activatePortableVideoTools(directory, staging);
    return version;
  } finally {
    clearTimeout(timeout);
    await rm(staging, { recursive: true, force: true });
  }
}
