import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { open, rename, stat, unlink } from "node:fs/promises";
import type { NativeImage } from "electron";
import type { PixelWindow } from "../windows/browser-window";
import type { Tab } from "../tabs/tab";
import { internalPage } from "../../shared/urls";
import type { RecordingFrame } from "../../shared/types";
import { resolveVideoTool } from "../downloads/helper-paths.mjs";
interface Job {
  owner: PixelWindow;
  tab: Tab;
  id: string;
  path: string;
  child?: ChildProcessWithoutNullStreams;
  timer?: NodeJS.Timeout;
  wc?: Electron.WebContents;
  done?: Promise<void>;
  stopping: boolean;
  encoder?: string;
  chromiumStop?: () => Promise<void>;
  capturing?: boolean;
  capturedAt?: number;
  size?: { width: number; height: number };
  destroyed?: () => void;
  windowClose?: () => void;
}
export class TabRecorder {
  private jobs = new Map<string, Job>();
  availableEncoder(): string | undefined {
    return resolveVideoTool("ffmpeg");
  }
  reserve(owner: PixelWindow, tab: Tab, id: string, path: string, encoder = "ffmpeg"): void {
    this.jobs.set(id, { owner, tab, id, path, encoder, stopping: false });
  }
  reserveChromium(owner: PixelWindow, tab: Tab, id: string, path: string, stop: () => Promise<void>): void {
    const job: Job = { owner, tab, id, path, chromiumStop: stop, stopping: false };
    job.destroyed = () => { void this.stop(owner, id).catch(() => {}); };
    job.windowClose = job.destroyed;
    tab.contents.once("destroyed", job.destroyed);
    owner.window.on("close", job.windowClose);
    this.jobs.set(id, job);
  }
  isChromium(id: string): boolean {
    return !!this.jobs.get(id)?.chromiumStop;
  }
  releaseChromium(owner: PixelWindow, id: string): void {
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner || !job.chromiumStop) return;
    if (job.destroyed) job.tab.contents.removeListener("destroyed", job.destroyed);
    if (job.windowClose) owner.window.removeListener("close", job.windowClose);
    this.jobs.delete(id);
  }
  validateChromium(owner: PixelWindow, id: string): void {
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner || !job.chromiumStop || job.stopping ||
        owner.recording.id !== id || !["starting", "recording"].includes(owner.recording.phase) ||
        owner.active !== job.tab || owner.recordingClosing || owner.disposing ||
        owner.window.isDestroyed() || job.tab.contents.isDestroyed())
      throw new Error("Recording has expired or the selected tab changed.");
  }
  private crop(owner: PixelWindow): Electron.Rectangle {
    const [width, height] = owner.window.getContentSize();
    const top = owner.window.isFullScreen() ? owner.top : Math.min(owner.top, height - 80);
    return { x: 0, y: Math.max(0, Math.round(top)), width, height: Math.max(1, height - Math.round(top)) };
  }
  async frame(owner: PixelWindow, id: string): Promise<RecordingFrame | undefined> {
    this.validateChromium(owner, id);
    const job = this.jobs.get(id)!;
    if (job.capturing) throw new Error("A recording frame capture is already pending.");
    if (job.capturedAt !== undefined && Date.now() - job.capturedAt < 65) return;
    job.capturing = true;
    job.capturedAt = Date.now();
    try {
      const local = !!internalPage(job.tab.state.url);
      const wc = local ? owner.window.webContents : job.tab.contents;
      if (wc.isDestroyed()) throw new Error("Recording content is unavailable.");
      const image = await wc.capturePage(local ? this.crop(owner) : undefined);
      this.validateChromium(owner, id);
      if (local !== !!internalPage(job.tab.state.url)) throw new Error("The recorded tab changed before its frame arrived.");
      if (image.isEmpty()) throw new Error("The current tab has no visible frame to record.");
      if (!job.size) {
        const size = image.getSize();
        if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width < 1 || size.height < 1)
          throw new Error("The current tab has invalid frame dimensions.");
        const scale = Math.min(1, 1920 / size.width, 1080 / size.height);
        job.size = { width: Math.max(2, Math.floor(size.width * scale / 2) * 2), height: Math.max(2, Math.floor(size.height * scale / 2) * 2) };
      }
      const data = image.resize(job.size).toPNG({ scaleFactor: 1 });
      if (!data.byteLength || data.byteLength > 12 * 1024 * 1024)
        throw new Error("The captured tab frame exceeds the recording limit.");
      return { ...job.size, data: new Uint8Array(data) };
    } finally {
      job.capturing = false;
    }
  }
  has(id: string): boolean {
    return this.jobs.has(id);
  }
  isRecordingTab(tab: Tab): boolean {
    return [...this.jobs.values()].some((job) => job.tab === tab);
  }
  async stopForTab(tab: Tab): Promise<void> {
    await Promise.all(
      [...this.jobs.values()]
        .filter((job) => job.tab === tab)
        .map((job) => this.stop(job.owner, job.id)),
    );
  }
  async start(owner: PixelWindow, id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner || job.chromiumStop || owner.recording.phase !== "starting" || owner.recording.id !== id)
      throw new Error("Recording start has expired.");
    const local = !!internalPage(job.tab.state.url);
    const wc = (job.wc = local ? owner.window.webContents : job.tab.contents);
    const rect = () => {
      const [width, height] = owner.window.getContentSize();
      const top = owner.window.isFullScreen()
        ? owner.top
        : Math.min(owner.top, height - 80);
      return {
        x: 0,
        y: Math.max(0, Math.round(top)),
        width,
        height: Math.max(1, height - Math.round(top)),
      };
    };
    let reserved = false;
    const cancelled = () => job.stopping || this.jobs.get(id) !== job || owner.recording.id !== id || owner.active !== job.tab || owner.recordingClosing || owner.disposing || owner.window.isDestroyed();
    try {
      if (cancelled()) throw new Error("Recording start has expired.");
      const first = await wc.capturePage(local ? rect() : undefined);
      if (cancelled())
        throw new Error("The selected tab changed before recording started.");
      if (first.isEmpty())
        throw new Error("The current tab has no visible frame to record.");
      const size = first.getSize();
      const width = Math.max(2, Math.floor(size.width / 2) * 2),
        height = Math.max(2, Math.floor(size.height / 2) * 2);
      const frame = (image: NativeImage) =>
        image.resize({ width, height }).toBitmap({ scaleFactor: 1 });
      let latest = frame(first);
      const file = await open(job.path + ".part", "wx", 0o600);
      reserved = true;
      await file.close();
      if (cancelled())
        throw new Error("Recording start has expired.");
      const child = (job.child = spawn(
        job.encoder || "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-f",
          "rawvideo",
          "-pixel_format",
          "bgra",
          "-video_size",
          `${width}x${height}`,
          "-framerate",
          "15",
          "-i",
          "pipe:0",
          "-an",
          "-c:v",
          "libvpx-vp9",
          "-deadline",
          "realtime",
          "-cpu-used",
          "8",
          "-crf",
          "24",
          "-b:v",
          "0",
          "-pix_fmt",
          "yuv420p",
          "-f",
          "webm",
          job.path + ".part",
        ],
        { stdio: "pipe" },
      ));
      let failure = "",
        stderr = "";
      child.stdout.resume();
      child.stderr.on(
        "data",
        (chunk) => (stderr = (stderr + chunk.toString()).slice(-1500)),
      );
      child.on("error", (error) => (failure = error.message));
      child.stdin.on("error", () => {});
      const cleanup = () => {
        if (job.timer) clearInterval(job.timer);
        if (!wc.isDestroyed()) wc.endFrameSubscription();
        wc.removeListener("destroyed", stopped);
      };
      const stopped = () => {
        void this.stop(owner, id);
      };
      job.done = new Promise<void>((resolve) =>
        child.once("close", async (code) => {
          cleanup();
          try {
            const file = await stat(job.path + ".part");
            if (code === 0 && file.size > 0 && !failure) {
              await rename(job.path + ".part", job.path);
              owner.notify("Tab recording saved: " + job.path);
            } else {
              if (!file.size) await unlink(job.path + ".part");
              owner.notify(
                "Tab recording failed. Install FFmpeg if needed. " +
                  (failure || stderr).slice(-1200),
              );
            }
          } catch (error) {
            owner.notify("Recording could not be saved: " + String(error));
          } finally {
            this.finish(job);
            resolve();
          }
        }),
      );
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      if (cancelled()) {
        job.stopping = true;
        await this.stopChild(job);
        return;
      }
      let lastFrame = 0;
      wc.beginFrameSubscription(false, (image) => {
        if (Date.now() - lastFrame < 65 || image.isEmpty() || job.stopping)
          return;
        lastFrame = Date.now();
        if (local) {
          const region = rect(),
            extent = image.getSize();
          if (
            region.x + region.width > extent.width ||
            region.y + region.height > extent.height
          )
            return;
          image = image.crop(region);
        }
        latest = frame(image);
      });
      wc.once("destroyed", stopped);
      let blocked = false;
      child.stdin.on("drain", () => (blocked = false));
      job.timer = setInterval(() => {
        if (!blocked && !job.stopping) blocked = !child.stdin.write(latest);
      }, 1000 / 15);
      owner.recording = {
        ...owner.recording,
        phase: "recording",
        startedAt: Date.now(),
      };
      owner.changed();
    } catch (error) {
      if (job.child) {
        await this.stopChild(job);
      } else {
        if (reserved) await unlink(job.path + ".part").catch(() => {});
        this.finish(job);
      }
      throw new Error("Tab recording could not start: " + String(error));
    }
  }
  async stop(owner: PixelWindow, id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner) return;
    if (job.stopping) {
      await job.done;
      return;
    }
    job.stopping = true;
    if (job.timer) clearInterval(job.timer);
    if (job.wc && !job.wc.isDestroyed()) job.wc.endFrameSubscription();
    if (owner.recording.id === id) {
      owner.recording.phase = "saving";
      owner.changed();
    }
    if (job.chromiumStop) {
      job.done = job.chromiumStop();
      await job.done;
      return;
    }
    if (job.child) {
      await this.stopChild(job);
    } else this.finish(job);
  }
  private async stopChild(job: Job): Promise<void> {
    job.child?.stdin.end();
    const timeout = setTimeout(() => job.child?.kill("SIGTERM"), 10000);
    try { await job.done; }
    finally { clearTimeout(timeout); }
  }
  private finish(job: Job): void {
    if (this.jobs.get(job.id) !== job) return;
    this.jobs.delete(job.id);
    const owner = job.owner;
    if (owner.recording.id !== job.id) return;
    owner.recording = { phase: "idle" };
    owner.changed();
    if (owner.recordingClosing && !owner.window.isDestroyed())
      owner.window.close();
  }
}
