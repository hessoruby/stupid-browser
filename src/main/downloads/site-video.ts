import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, basename, relative, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import type { VideoResource, DownloadState } from "../../shared/types";
import { videoError as message } from "./errors";
import { isWebURL } from "../../shared/urls";
import type { DownloadManager } from "./manager";
const run = promisify(execFile);
const common = [
  "--ignore-config",
  "--no-plugin-dirs",
  "--no-playlist",
  "--no-cache-dir",
  "--socket-timeout",
  "15",
  "--retries",
  "1",
  "--js-runtimes",
  "node",
];
const allowedFormat =
  /^(?:bv\*\+ba\/b|bv\*\[height<=\d{3,4}\]\+ba\/b\[height<=\d{3,4}\]|ba|b)$/;
function helperDirectory(): string {
  return join(
    process.env.XDG_DATA_HOME || join(homedir(), ".local/share"),
    "stupid-browser/video-tools",
  );
}
function executable(): string {
  const local = join(
    process.env.XDG_DATA_HOME || join(homedir(), ".local/share"),
    "stupid-browser/video-tools/bin/yt-dlp",
  );
  return existsSync(local) ? local : "yt-dlp";
}
export class SiteVideoManager {
  private jobs = new Map<
    string,
    { process: ChildProcess; record: DownloadState }
  >();
  private inspecting = 0;
  readonly tools = { updating: false, message: "" };
  constructor(
    private downloads: DownloadManager,
    private changed: () => void = () => {},
  ) {}
  async updateHelper(): Promise<void> {
    if (this.tools.updating)
      throw new Error("Video helper update is already running.");
    if (this.jobs.size || this.inspecting)
      throw new Error(
        "Finish or cancel video downloads and scans before updating the helper.",
      );
    this.tools.updating = true;
    this.tools.message = "Updating video helper…";
    this.changed();
    try {
      const directory = helperDirectory();
      mkdirSync(directory, { recursive: true });
      await run("python3", ["-m", "venv", directory], {
        timeout: 45000,
        maxBuffer: 1024 * 1024,
      });
      await run(
        join(directory, "bin/python"),
        ["-m", "pip", "install", "--upgrade", "yt-dlp[default]"],
        { timeout: 180000, maxBuffer: 2 * 1024 * 1024 },
      );
      const { stdout } = await run(executable(), ["--version"], {
        timeout: 10000,
      });
      this.tools.message = `Video helper ready: yt-dlp ${stdout.trim()}. FFmpeg and Node.js must be installed.`;
    } catch (error) {
      this.tools.message = "Video helper update failed. " + message(error);
    } finally {
      this.tools.updating = false;
      this.changed();
    }
  }
  async inspect(url: string): Promise<VideoResource[]> {
    if (this.tools.updating)
      throw new Error("Wait for the video helper update to finish.");
    if (!isWebURL(url)) throw new Error("Video page must use HTTP or HTTPS.");
    if (this.inspecting >= 2)
      throw new Error(
        "Video scans are already running. Wait a moment and try again.",
      );
    this.inspecting++;
    let info: any;
    try {
      const { stdout } = await run(
        executable(),
        [...common, "--dump-single-json", "--skip-download", "--", url],
        { timeout: 45000, maxBuffer: 12 * 1024 * 1024 },
      );
      info = JSON.parse(stdout);
    } catch (error) {
      throw new Error(message(error));
    } finally {
      this.inspecting--;
    }
    if (!info || typeof info !== "object") throw new Error("Video helper returned invalid metadata.");
    if (info.is_live)
      throw new Error("Live streams are not supported by this downloader.");
    const formats = Array.isArray(info.formats)
      ? info.formats.filter((f: any) => f && typeof f === "object" && !f.has_drm && f.vcodec !== "none")
      : isWebURL(info.url) && ["mp4", "webm", "mov", "mkv", "flv", "avi", "m4v", "ogv"].includes(info.ext) && !info.has_drm && !info._has_drm && info.vcodec !== "none" ? [info] : [];
    if (!formats.length)
      throw new Error(
        "No accessible video formats found. This page may require sign-in or use protected media.",
      );
    const heights: number[] = [
      ...new Set<number>(
        formats
          .map((f: any) => f.height)
          .filter(
            (h: unknown): h is number =>
              typeof h === "number" &&
              Number.isFinite(h) &&
              h >= 144 &&
              h <= 8640,
          ),
      ),
    ]
      .sort((a, b) => b - a)
      .slice(0, 8);
    const title =
      typeof info.title === "string" ? info.title.slice(0, 160) : "Page video";
    const resources: VideoResource[] = [0, ...heights].map((height) => ({
      id: randomUUID(),
      url,
      title: height ? `${height}p / ${title}` : `BEST AVAILABLE / ${title}`,
      detail:
        "Video + audio, merged without re-encoding. Availability depends on the site.",
      engine: "yt-dlp",
      format: height
        ? `bv*[height<=${height}]+ba/b[height<=${height}]`
        : "bv*+ba/b",
    }));
    if (
      Array.isArray(info.formats) &&
      info.formats.some(
        (format: { has_drm?: boolean; vcodec?: string; acodec?: string }) =>
          format && !format.has_drm &&
          format.vcodec === "none" &&
          format.acodec &&
          format.acodec !== "none",
      )
    ) {
      resources.push({
        id: randomUUID(),
        url,
        title: `AUDIO ONLY / ${title}`,
        detail: "Best accessible audio stream, saved without re-encoding.",
        engine: "yt-dlp",
        format: "ba",
      });
    }
    return resources;
  }
  start(
    resource: VideoResource,
    directory: string,
    privateMode: boolean,
    tabId?: string,
    temporary = false,
    visibleInPrivate = privateMode,
    session?: Electron.Session,
  ): void {
    if (this.tools.updating)
      throw new Error("Wait for the video helper update to finish.");
    if (
      !isWebURL(resource.url) ||
      !resource.format ||
      !allowedFormat.test(resource.format)
    )
      throw new Error("Invalid video download selection.");
    if (!isAbsolute(directory) || directory.includes("\0")) throw new Error("Invalid download directory.");
    if (this.jobs.size >= 3)
      throw new Error(
        "Three video downloads are already running. Wait or cancel one first.",
      );
    mkdirSync(directory, { recursive: true });
    const id = randomUUID();
    const record: DownloadState = {
      id,
      name: resource.title.slice(0, 1000),
      url: resource.url,
      path: directory,
      received: 0,
      total: 0,
      speed: 0,
      state: "progressing",
      paused: false,
      canResume: process.platform === "linux",
      startedAt: Date.now(),
      private: privateMode || temporary,
      temporary,
      tabId,
      engine: "yt-dlp",
      format: resource.format,
    };
    const args = [
      ...common,
      "--newline",
      "--progress",
      "--no-simulate",
      "--restrict-filenames",
      "--no-overwrites",
      "--merge-output-format",
      "mkv",
      "-f",
      resource.format,
      "-P",
      directory,
      "-o",
      `%(title).120s-${id}.%(ext)s`,
      "--progress-template",
      "download:SB_PROGRESS:%(progress)j",
      "--print",
      "after_move:SB_FILE:%(filepath)j",
      "--",
      resource.url,
    ];
    const child = spawn(executable(), args, {
      detached: process.platform === "linux",
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.jobs.set(id, { process: child, record });
    const signal = (value: NodeJS.Signals) => {
      if (!child.pid) return;
      try {
        process.kill(
          process.platform === "linux" ? -child.pid : child.pid,
          value,
        );
      } catch {}
    };
    this.downloads.addExternal(record, {
      ...(process.platform === "linux"
        ? {
            pause: () => {
              signal("SIGSTOP");
              record.paused = true;
            },
            resume: () => {
              signal("SIGCONT");
              record.paused = false;
            },
          }
        : {}),
      cancel: () => {
        record.state = "cancelled";
        record.paused = false;
        signal("SIGCONT");
        signal("SIGTERM");
        this.downloads.updateExternal(record);
      },
    }, visibleInPrivate, session);
    let pending = "",
      stderr = "",
      lastEmit = 0;
    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.stdout?.on("data", (chunk) => {
      pending += chunk.toString();
      if (pending.length > 100000) pending = pending.slice(-100000);
      const lines = pending.split("\n");
      pending = lines.pop() || "";
      for (const line of lines)
        try {
          if (line.startsWith("SB_PROGRESS:")) {
            const progress = JSON.parse(line.slice(12));
            record.received = Number(progress.downloaded_bytes) || 0;
            record.total =
              Number(progress.total_bytes || progress.total_bytes_estimate) ||
              0;
            record.speed = Number(progress.speed) || 0;
          } else if (line.startsWith("SB_FILE:")) {
            const file = JSON.parse(line.slice(8));
            if (
              typeof file === "string" &&
              relative(resolve(directory), resolve(file)).length > 0 &&
              !relative(resolve(directory), resolve(file)).startsWith("..") &&
              !isAbsolute(relative(resolve(directory), resolve(file)))
            )
              record.path = file;
          }
        } catch {}
      if (Date.now() - lastEmit > 200) {
        lastEmit = Date.now();
        this.downloads.updateExternal(record);
      }
    });
    child.once("error", (error) => {
      record.error = message(error);
    });
    child.once("close", (code) => {
      this.jobs.delete(id);
      if (record.state === "progressing") {
        let output: ReturnType<typeof statSync> | undefined;
        try { output = statSync(record.path); } catch { record.error ||= "The downloaded file is no longer available."; }
        if (code === 0 && output?.isFile()) {
          record.state = "completed";
          record.name = basename(record.path);
          record.received = record.total = Number(output.size);
        } else {
          record.state = "interrupted";
          record.error ||= message({
            stderr,
            message: `Video download failed (exit ${code}).`,
          });
        }
      }
      record.paused = false;
      record.canResume = false;
      record.speed = 0;
      this.downloads.updateExternal(record);
    });
  }
  shutdown(): void {
    for (const { process: child, record } of this.jobs.values()) {
      record.state = "interrupted";
      record.paused = false;
      record.canResume = false;
      if (child.pid)
        try {
          process.kill(
            process.platform === "linux" ? -child.pid : child.pid,
            "SIGCONT",
          );
          process.kill(
            process.platform === "linux" ? -child.pid : child.pid,
            "SIGTERM",
          );
        } catch {}
      this.downloads.updateExternal(record);
    }
  }
}
