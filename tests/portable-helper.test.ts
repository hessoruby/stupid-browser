import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { SiteVideoManager } from "../src/main/downloads/site-video";
import type { DownloadManager } from "../src/main/downloads/manager";
import { resolveVideoTool, videoHelperPaths, videoToolArguments, videoToolCandidates } from "../src/main/downloads/helper-paths.mjs";

const run = promisify(execFile);
const scratch = tmpdir();

test("Windows helpers use LocalAppData and the Windows venv layout", () => {
  const paths = videoHelperPaths({ platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\Friend\\AppData\\Local" }, home: "C:\\Users\\Friend", resourcesPath: "C:\\Stupid Browser\\resources", arch: "x64" });
  assert.equal(paths.directory, "C:\\Users\\Friend\\AppData\\Local\\stupid-browser\\video-tools");
  assert.equal(paths.python, "C:\\Users\\Friend\\AppData\\Local\\stupid-browser\\video-tools\\Scripts\\python.exe");
  assert.equal(paths.helper, "C:\\Users\\Friend\\AppData\\Local\\stupid-browser\\video-tools\\Scripts\\yt-dlp.exe");
  assert.equal(paths.bundled, "C:\\Stupid Browser\\resources\\video-tools\\win32-x64");
});

test("helper storage ignores relative environment paths", () => {
  assert.equal(videoHelperPaths({ platform: "linux", env: { XDG_DATA_HOME: "relative" }, home: "/home/friend" }).directory, "/home/friend/.local/share/stupid-browser/video-tools");
  assert.equal(videoHelperPaths({ platform: "win32", env: { LOCALAPPDATA: "relative" }, home: "C:\\Users\\Friend" }).directory, "C:\\Users\\Friend\\AppData\\Local\\stupid-browser\\video-tools");
});

test("macOS uses Application Support and still discovers the previous XDG helper", () => {
  const paths = videoHelperPaths({ platform: "darwin", env: {}, home: "/Users/friend" });
  assert.equal(paths.directory, "/Users/friend/Library/Application Support/stupid-browser/video-tools");
  assert.ok(videoToolCandidates("yt-dlp", { platform: "darwin", env: {}, home: "/Users/friend" }).includes("/Users/friend/.local/share/stupid-browser/video-tools/bin/yt-dlp"));
});

test("Windows executable discovery reads Path without adding the working directory", () => {
  const candidates = videoToolCandidates("node", { platform: "win32", env: { Path: '"C:\\Program Files\\nodejs";;relative;C:\\Tools' }, home: "C:\\Users\\Friend" });
  assert.ok(candidates.includes("C:\\Program Files\\nodejs\\node.exe"));
  assert.ok(candidates.includes("C:\\Tools\\node.exe"));
  assert.ok(candidates.every((candidate) => candidate.startsWith("C:\\")));
});

test("bundled runtimes are supplied to yt-dlp as absolute paths", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX executable fixture");
  const root = await mkdtemp(join(scratch, "helper-bundle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, "video-tools", `${process.platform}-${process.arch}`);
  await mkdir(bin, { recursive: true });
  for (const name of ["node", "ffmpeg", "yt-dlp"])
    await writeFile(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const options = { resourcesPath: root, env: { PATH: "" }, home: join(root, "home") };
  assert.equal(resolveVideoTool("yt-dlp", options), join(bin, "yt-dlp"));
  assert.deepEqual(videoToolArguments(options), ["--js-runtimes", `node:${join(bin, "node")}`, "--ffmpeg-location", join(bin, "ffmpeg")]);
});

test("portable discovery ignores incomplete staging and markers that escape helper storage", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX executable fixture");
  const root = await mkdtemp(join(scratch, "helper-current-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, "data"), store = join(data, "stupid-browser", "video-tools", "portable"), version = "win32-x64-11111111-1111-4111-8111-111111111111";
  await mkdir(join(store, version), { recursive: true });
  await writeFile(join(store, version, "yt-dlp"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const options = { env: { XDG_DATA_HOME: data, PATH: "" }, home: join(root, "home"), resourcesPath: root };
  for (const marker of ["../outside", ".install-partial", "X".repeat(200)]) {
    await writeFile(join(store, "current"), marker);
    assert.equal(resolveVideoTool("yt-dlp", options), undefined);
  }
  await writeFile(join(store, "current"), version + "\n");
  assert.equal(resolveVideoTool("yt-dlp", options), join(store, version, "yt-dlp"));
});

test("helper setup accepts a working python installation when python3 is absent", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX executable fixture");
  const root = await mkdtemp(join(scratch, "helper-setup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "python"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo 'Python 3.12.0'; exit 0; fi
if [ "$1" = "-c" ]; then echo '3.12'; exit 0; fi
if [ "$2" = "venv" ]; then
  /bin/mkdir -p "$3/bin"
  /bin/cp "$0" "$3/bin/python"
  /bin/cp "${join(bin, "yt-dlp")}" "$3/bin/yt-dlp"
  exit 0
fi
if [ "$2" = "pip" ]; then exit 0; fi
exit 1
`, { mode: 0o700 });
  await writeFile(join(bin, "yt-dlp"), "#!/bin/sh\necho 2026.10.01\n", { mode: 0o700 });
  const result = await run(process.execPath, [resolve("scripts/install-video-tools.mjs")], {
    env: { ...process.env, PATH: bin, XDG_DATA_HOME: join(root, "data") },
  });
  assert.match(result.stdout, /2026\.10\.01/);
  assert.match(result.stdout, /Node.js 22/);
  assert.match(result.stdout, /FFmpeg/);
  assert.doesNotMatch(result.stdout, /Video helper ready/);
});

test("helper update does not report readiness when dependencies are not executable", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX executable fixture");
  const root = await mkdtemp(join(scratch, "helper-status-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "python3"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo 'Python 3.12.0'; exit 0; fi
if [ "$1" = "-c" ]; then echo '3.12'; exit 0; fi
if [ "$2" = "venv" ]; then
  /bin/mkdir -p "$3/bin"
  /bin/cp "$0" "$3/bin/python"
  /bin/cp "${join(bin, "yt-dlp")}" "$3/bin/yt-dlp"
  exit 0
fi
if [ "$2" = "pip" ]; then exit 0; fi
exit 1
`, { mode: 0o700 });
  await writeFile(join(bin, "yt-dlp"), "#!/bin/sh\necho 2026.10.01\n", { mode: 0o700 });
  for (const name of ["node", "ffmpeg", "ffprobe"])
    await writeFile(join(bin, name), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const previousPath = process.env.PATH, previousData = process.env.XDG_DATA_HOME;
  process.env.PATH = bin;
  process.env.XDG_DATA_HOME = join(root, "data");
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    if (previousData === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = previousData;
  });
  const manager = new SiteVideoManager({} as DownloadManager);
  await manager.updateHelper();
  assert.equal(manager.tools.updating, false);
  assert.match(manager.tools.message, /Node.js 22/);
  assert.match(manager.tools.message, /FFmpeg/);
  assert.doesNotMatch(manager.tools.message, /Video helper ready/);
});
