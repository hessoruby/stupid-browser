import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { open, rename, stat, unlink } from "node:fs/promises";
import type { NativeImage } from "electron";
import type { PixelWindow } from "../windows/browser-window";
import type { Tab } from "../tabs/tab";
import { internalPage } from "../../shared/urls";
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
}
export class TabRecorder {
  private jobs = new Map<string, Job>();
  reserve(owner: PixelWindow, tab: Tab, id: string, path: string): void {
    this.jobs.set(id, { owner, tab, id, path, stopping: false });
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
    if (!job || job.owner !== owner || owner.recording.phase !== "starting" || owner.recording.id !== id)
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
        "ffmpeg",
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
