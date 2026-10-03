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
    try {
      const job = await this.files.create(owner.window.id, this.directory);
      const native = true;
      if (native) {
        await this.files.finish(owner.window.id, job.id);
        if (this.stopping || owner.recordingClosing || owner.disposing || owner.window.isDestroyed() || owner.recording !== preparation || preparation.phase !== "starting")
          throw new Error("Recording preparation was cancelled.");
        if (owner.active !== target)
          throw new Error("The selected tab changed before recording started.");
        this.tab.reserve(owner, target, job.id, job.path);
      }
      owner.recording = { phase: "starting", ...job };
      owner.changed();
      return { id: job.id, native };
    } catch (error) {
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
    owner.recording = {
      ...owner.recording,
      phase: "recording",
      startedAt: Date.now(),
    };
    owner.changed();
  }
  append(owner: PixelWindow, id: string, data: Uint8Array): Promise<void> {
    if (owner.recording.id !== id || owner.recording.phase !== "recording")
      throw new Error("Recording is not active.");
    return this.files.append(owner.window.id, id, data);
  }
  async finish(owner: PixelWindow, id: string, error?: string): Promise<void> {
    if (this.tab.has(id)) {
      await this.tab.stop(owner, id);
      return;
    }
    if (owner.recording.id !== id || owner.recording.phase === "saving")
      throw new Error("Recording has expired.");
    owner.recording.phase = "saving";
    owner.changed();
    try {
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
      owner.recording = { phase: "idle" };
      this.completed.get(owner.window.id)?.();
      this.completed.delete(owner.window.id);
      owner.changed();
      if (owner.recordingClosing && !owner.window.isDestroyed())
        owner.window.close();
    }
  }
  async reveal(): Promise<void> {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(this.directory, { recursive: true });
    const error = await shell.openPath(this.directory);
    if (error) throw new Error(error);
  }
}
