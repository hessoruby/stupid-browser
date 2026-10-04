import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { accessSync, constants, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { installPortableVideoTools } from "./portable-bootstrap.mjs";

const run = promisify(execFile);

function context(options = {}) {
  const platform = options.platform || process.platform;
  return {
    platform,
    arch: options.arch || process.arch,
    env: options.env || process.env,
    home: options.home || homedir(),
    resourcesPath: options.resourcesPath ?? process.resourcesPath,
    path: platform === "win32" ? win32 : posix,
  };
}

export function videoHelperPaths(options = {}) {
  const { platform, env, home, resourcesPath, arch, path } = context(options);
  const xdg = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME)
    ? env.XDG_DATA_HOME : path.join(home, ".local", "share");
  const data = platform === "win32"
    ? env.LOCALAPPDATA && path.isAbsolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : path.join(home, "AppData", "Local")
    : platform === "darwin" ? path.join(home, "Library", "Application Support") : xdg;
  const directory = path.join(data, "stupid-browser", "video-tools");
  const binaries = path.join(directory, platform === "win32" ? "Scripts" : "bin");
  let portable;
  try {
    const marker = path.join(directory, "portable", "current");
    if (statSync(marker).size <= 128) {
      const version = readFileSync(marker, "utf8").trim();
      if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(version)) portable = path.join(directory, "portable", version);
    }
  } catch {}
  return {
    directory,
    python: path.join(binaries, platform === "win32" ? "python.exe" : "python"),
    helper: path.join(binaries, platform === "win32" ? "yt-dlp.exe" : "yt-dlp"),
    legacyHelper: path.join(xdg, "stupid-browser", "video-tools", "bin", "yt-dlp"),
    portable,
    bundled: resourcesPath ? path.join(resourcesPath, "video-tools", `${platform}-${arch}`) : undefined,
  };
}

export function videoToolCandidates(name, options = {}) {
  const ctx = context(options);
  const { platform, env, home, path } = ctx;
  const paths = videoHelperPaths(options);
  const file = platform === "win32" ? `${name}.exe` : name;
  const candidates = [];
  if (paths.portable) candidates.push(path.join(paths.portable, file));
  if (name === "yt-dlp") candidates.push(paths.helper, paths.legacyHelper);
  if (paths.bundled) candidates.push(path.join(paths.bundled, file));
  const pathValue = Object.entries(env).find(([key]) => platform === "win32" ? key.toLowerCase() === "path" : key === "PATH")?.[1] || "";
  for (const raw of pathValue.split(platform === "win32" ? ";" : ":")) {
    const directory = raw.replace(/^"|"$/g, "");
    if (path.isAbsolute(directory)) candidates.push(path.join(directory, file));
  }
  if (platform === "darwin") {
    for (const directory of ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", path.join(home, ".local", "bin")])
      candidates.push(path.join(directory, file));
  } else if (platform === "win32") {
    const local = env.LOCALAPPDATA && path.isAbsolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : path.join(home, "AppData", "Local");
    candidates.push(path.join(local, "Microsoft", "WinGet", "Links", file));
    if (name === "node") {
      if (env.ProgramFiles) candidates.push(path.join(env.ProgramFiles, "nodejs", file));
      candidates.push(path.join(local, "Programs", "nodejs", file));
    }
    if (name === "ffmpeg" || name === "ffprobe") {
      if (env.ProgramFiles) candidates.push(path.join(env.ProgramFiles, "ffmpeg", "bin", file));
    }
    if (name === "python" || name === "python3") {
      const root = path.join(local, "Programs", "Python");
      try {
        for (const entry of readdirSync(root).filter((entry) => /^Python\d+$/.test(entry)).sort().reverse())
          candidates.push(path.join(root, entry, "python.exe"));
      } catch {}
    }
  } else candidates.push(path.join(home, ".local", "bin", file));
  return [...new Set(candidates)];
}

export function resolveVideoTool(name, options = {}) {
  return videoToolCandidates(name, options).find((file) => {
    try {
      if (!statSync(file).isFile()) return false;
      accessSync(file, process.platform === "win32" ? constants.F_OK : constants.X_OK);
      return true;
    } catch { return false; }
  });
}

export function videoToolArguments(options = {}) {
  const args = [];
  const node = resolveVideoTool("node", options);
  const ffmpeg = resolveVideoTool("ffmpeg", options);
  if (node) args.push("--js-runtimes", `node:${node}`);
  if (ffmpeg) args.push("--ffmpeg-location", ffmpeg);
  return args;
}

async function pythonInstallation(options) {
  const { platform, env } = context(options);
  const names = platform === "win32" ? ["py", "python", "python3"] : ["python3", "python"];
  for (const name of names) {
    for (const command of videoToolCandidates(name, options)) {
      const args = name === "py" ? ["-3"] : [];
      try {
        const { stdout, stderr } = await run(command, [...args, "--version"], { env, timeout: 10000, windowsHide: true });
        const version = (stdout + stderr).match(/Python (\d+)\.(\d+)/);
        if (version && Number(version[1]) === 3 && Number(version[2]) >= 10)
          return { command, args };
      } catch {}
    }
  }
  throw new Error("Python 3.10 or newer is needed to update the video helper. Install it from https://www.python.org/downloads/ and restart the browser, then click UPDATE HELPER.");
}

export async function videoHelperStatus(version, options = {}) {
  const { env } = context(options);
  const missing = [];
  for (const [name, label, args] of [
    ["node", "Node.js 22 or newer", ["--version"]],
    ["ffmpeg", "FFmpeg", ["-version"]],
    ["ffprobe", "FFprobe", ["-version"]],
  ]) {
    const command = resolveVideoTool(name, options);
    try {
      if (!command) throw new Error("Missing executable");
      const { stdout } = await run(command, args, { env, timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true });
      if (name === "node" && Number(stdout.trim().match(/^v(\d+)\./)?.[1] || 0) < 22)
        throw new Error("Unsupported Node.js version");
    } catch { missing.push(label); }
  }
  return missing.length
    ? `yt-dlp ${version} installed. Still needed: ${missing.join(", ")}. Install Node.js from nodejs.org and FFmpeg with FFprobe from ffmpeg.org/download.html or your package manager; restart the browser afterward.`
    : `Video helper ready: yt-dlp ${version}; Node.js, FFmpeg and FFprobe detected.`;
}

export async function installVideoHelper(options = {}) {
  const { env, platform, arch } = context(options);
  const paths = videoHelperPaths(options);
  if (platform === "win32" && arch === "x64") {
    const version = await installPortableVideoTools(paths.directory, options.progress);
    return videoHelperStatus(version, options);
  }
  const python = await pythonInstallation(options);
  mkdirSync(paths.directory, { recursive: true });
  await run(python.command, [...python.args, "-m", "venv", paths.directory], { env, timeout: 45000, maxBuffer: 1024 * 1024, windowsHide: true });
  await run(paths.python, ["-m", "pip", "install", "--upgrade", "yt-dlp[default]"], { env, timeout: 180000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  const { stdout } = await run(paths.helper, ["--version"], { env, timeout: 10000, windowsHide: true });
  return videoHelperStatus(stdout.trim(), options);
}
