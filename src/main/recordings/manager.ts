import { app, shell } from "electron";
import { join } from "node:path";
import type { PixelWindow } from "../windows/browser-window";
import { TabRecorder } from "./tab-recorder";
import type { Tab } from "../tabs/tab";
import { RecordingFiles } from "./files";
export class RecordingManager {
  private files = new RecordingFiles();
  readonly tab = new TabRecorder();
  isRecordingTab(tab: Tab): boolean {
    return this.tab.isRecordingTab(tab);
  }
  private completed = new Map<number, () => void>();
  private stopping = false;
  private chromiumStops = new Map<string, () => void>();
  private finalizing = new Map<string, Promise<void>>();
  get active(): boolean {
    return this.owners().some((owner) => owner.recording.phase !== "idle");
  }
  async stopAll(): Promise<void> {
    this.stopping = true;
    await Promise.all(
      this.owners()
        .filter((owner) => owner.recording.phase !== "idle")
        .map(
          (owner) =>
            new Promise<void>((resolve) => {
              const timer = setTimeout(() => {
                this.completed.delete(owner.window.id);
                resolve();
              }, 12000);
              this.completed.set(owner.window.id, () => {
                clearTimeout(timer);
                resolve();
              });
              if (owner.recording.id && this.tab.has(owner.recording.id)) {
                void this.tab.stop(owner, owner.recording.id).catch(() => console.warn("A recording could not be finalized during browser shutdown.")).finally(() => {
                  clearTimeout(timer);
                  this.completed.delete(owner.window.id);
                  resolve();
                });
              } else if (owner.recording.phase === "starting" && !owner.recording.id) {
                owner.recording.phase = "saving";
                owner.changed();
              } else owner.event("stop-recording");
            }),
        ),
    );
  }
  readonly directory = join(app.getPath("home"), "Recordings");
  constructor(private owners: () => PixelWindow[]) {}
  attach(session: Electron.Session): void {
    session.setPermissionCheckHandler(() => false);
    session.setPermissionRequestHandler((_wc, _permission, callback) =>
      callback(false),
    );
  }
  async prepare(owner: PixelWindow): Promise<{ id: string; native: boolean }> {
    if (this.stopping || owner.recordingClosing || owner.disposing || owner.window.isDestroyed())
      throw new Error("Recording is unavailable while the browser is closing.");
    if (owner.recording.phase !== "idle")
      throw new Error("This window is already recording or saving.");
    const target = owner.active;
    if (!target) throw new Error("Open a tab to record.");
    const preparation: PixelWindow["recording"] = { phase: "starting" };
    owner.recording = preparation;
    owner.changed();
    let created: { id: string; path: string } | undefined;
    let fileOpen = false;
    try {
      const job = created = await this.files.create(owner.window.id, this.directory);
      fileOpen = true;
      const encoder = this.tab.availableEncoder();
      const native = !!encoder;
      if (native) {
        try { await this.files.finish(owner.window.id, job.id); }
        finally { fileOpen = false; }
      }
      if (this.stopping || owner.recordingClosing || owner.disposing || owner.window.isDestroyed() || owner.recording !== preparation || preparation.phase !== "starting")
        throw new Error("Recording preparation was cancelled.");
      if (owner.active !== target)
        throw new Error("The selected tab changed before recording started.");
      if (native) this.tab.reserve(owner, target, job.id, job.path, encoder);
      else this.tab.reserveChromium(owner, target, job.id, job.path, () => this.stopChromium(owner, job.id));
      owner.recording = { phase: "starting", ...job };
      owner.changed();
      return { id: job.id, native };
    } catch (error) {
      if (fileOpen && created) await this.files.finish(owner.window.id, created.id).catch(() => {});
      if (owner.recording === preparation) {
        owner.recording = { phase: "idle" };
        this.completed.get(owner.window.id)?.();
        this.completed.delete(owner.window.id);
        owner.changed();
        if (owner.recordingClosing && !owner.window.isDestroyed()) owner.window.close();
      }
      throw error;
    }
  }
  begin(owner: PixelWindow, id: string): void {
    if (owner.recording.phase !== "starting" || owner.recording.id !== id)
      throw new Error("Recording start has expired.");
    this.tab.validateChromium(owner, id);
    owner.recording = {
      ...owner.recording,
      phase: "recording",
      startedAt: Date.now(),
    };
    owner.changed();
  }
  append(owner: PixelWindow, id: string, data: Uint8Array): Promise<void> {
    if (owner.recording.id !== id || !this.tab.isChromium(id) ||
        !["recording", "saving"].includes(owner.recording.phase))
      throw new Error("Recording is not active.");
    return this.files.append(owner.window.id, id, data);
  }
  async finish(owner: PixelWindow, id: string, error?: string): Promise<void> {
    if (this.tab.has(id) && !this.tab.isChromium(id)) {
      await this.tab.stop(owner, id);
      return;
    }
    if (owner.recording.id !== id || !this.tab.isChromium(id))
      throw new Error("Recording has expired.");
    const pending = this.finalizing.get(id);
    if (pending) return pending;
    owner.recording.phase = "saving";
    owner.changed();
    const finishing = (async () => { try {
      const path = await this.files.finish(owner.window.id, id);
      if (path)
        owner.notify(
          `${error ? "Recording stopped with an error. Available video saved" : "Recording saved"}: ${path}${error ? ". " + error.slice(0, 400) : ""}`,
        );
      else if (error) owner.notify(error.slice(0, 500));
      else owner.notify("No video frames were captured from this tab.");
    } catch (error) {
      owner.notify(
        "Recording could not be finalized. Check the .part file in Recordings. " +
          String(error),
      );
    } finally {
      this.tab.releaseChromium(owner, id);
      this.chromiumStops.get(id)?.();
      this.chromiumStops.delete(id);
      if (owner.recording.id !== id) return;
      owner.recording = { phase: "idle" };
      this.completed.get(owner.window.id)?.();
      this.completed.delete(owner.window.id);
      owner.changed();
      if (owner.recordingClosing && !owner.window.isDestroyed())
        owner.window.close();
    } })();
    this.finalizing.set(id, finishing);
    try { await finishing; }
    finally { this.finalizing.delete(id); }
  }
  private stopChromium(owner: PixelWindow, id: string): Promise<void> {
    return new Promise<void>(resolve => {
      const timeout = setTimeout(() => {
        void this.finish(owner, id, "The recording interface stopped responding; available video was preserved.").catch(() => {
          this.tab.releaseChromium(owner, id);
          this.chromiumStops.get(id)?.();
          this.chromiumStops.delete(id);
        });
      }, 6000);
      this.chromiumStops.set(id, () => { clearTimeout(timeout); resolve(); });
      owner.event("stop-recording");
    });
  }
  async reveal(): Promise<void> {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(this.directory, { recursive: true });
    const error = await shell.openPath(this.directory);
    if (error) throw new Error(error);
  }
}
