import { invoke } from "./bridge";
import type { RecordingFrame, RecordingState } from "../shared/types";
export class ScreenRecorder {
  private id?: string;
  private busy = false;
  private native = false;
  private stopRequested = false;
  private starting?: Promise<void>;
  private stopping?: Promise<void>;
  private recorder?: MediaRecorder;
  private recorderStarted = false;
  private stream?: MediaStream;
  private stopped?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private queue = Promise.resolve();
  private pending = 0;
  private failure?: string;
  constructor() {
    window.pixel.onEvent((event) => {
      if (event.type === "stop-recording") void this.stop().catch(() => {});
    });
  }
  async toggle(state: RecordingState): Promise<void> {
    if (this.busy || this.stopping) return;
    this.busy = true;
    try {
      if (state.phase === "recording") await this.stop();
      else if (state.phase === "idle") {
        this.stopRequested = false;
        this.failure = undefined;
        this.queue = Promise.resolve();
        this.pending = 0;
        const job = (await invoke("recording:prepare")) as { id: string; native: boolean };
        this.id = job.id;
        this.native = job.native;
        if (!this.stopRequested) {
          this.starting = job.native
            ? invoke("recording:native-start", { id: job.id }).then(() => {})
            : this.startChromium(job.id);
          try { await this.starting; }
          finally { this.starting = undefined; }
        }
        if (this.stopRequested) await this.stop();
      }
    } catch (error) {
      if (this.id) await this.stop(String(error));
      throw error;
    } finally {
      this.busy = false;
    }
  }
  private async draw(id: string, canvas: HTMLCanvasElement, context: CanvasRenderingContext2D): Promise<boolean> {
    const frame = await invoke("recording:frame", { id }) as RecordingFrame | undefined;
    if (this.stopRequested || this.id !== id) return false;
    if (!frame) return true;
    if (!(frame.data instanceof Uint8Array) || !frame.data.byteLength || frame.data.byteLength > 12 * 1024 * 1024 ||
        !Number.isInteger(frame.width) || frame.width < 2 || frame.width > 1920 ||
        !Number.isInteger(frame.height) || frame.height < 2 || frame.height > 1080)
      throw new Error("Invalid captured tab frame.");
    if (!canvas.width || !canvas.height) {
      canvas.width = frame.width;
      canvas.height = frame.height;
    }
    if (canvas.width !== frame.width || canvas.height !== frame.height)
      throw new Error("The recording frame dimensions changed.");
    const bitmap = await createImageBitmap(new Blob([frame.data.slice().buffer], { type: "image/png" }));
    try {
      if (this.stopRequested || this.id !== id) return false;
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return true;
    } finally { bitmap.close(); }
  }
  private async startChromium(id: string): Promise<void> {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("This browser cannot capture tab video.");
    if (!await this.draw(id, canvas, context)) return;
    if (!canvas.width || !canvas.height) throw new Error("The tab has no recordable frame.");
    this.stream = canvas.captureStream(15);
    const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find(type => MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw new Error("This browser cannot encode tab video.");
    const recorder = this.recorder = new MediaRecorder(this.stream, { mimeType, videoBitsPerSecond: 5_000_000 });
    this.recorderStarted = false;
    this.stopped = new Promise<void>(resolve => recorder.addEventListener("stop", () => resolve(), { once: true }));
    recorder.addEventListener("dataavailable", event => this.append(id, event.data));
    recorder.addEventListener("error", () => { void this.stop("The browser video encoder stopped unexpectedly.").catch(() => {}); });
    await invoke("recording:begin", { id });
    if (this.stopRequested || this.id !== id) return;
    recorder.start(500);
    this.recorderStarted = true;
    const capture = async () => {
      const started = performance.now();
      try {
        if (!await this.draw(id, canvas, context)) return;
      } catch (error) {
        if (this.id === id && !this.stopRequested) void this.stop(String(error)).catch(() => {});
        return;
      }
      if (!this.stopRequested && this.id === id)
        this.timer = setTimeout(() => { void capture(); }, Math.max(0, 1000 / 15 - (performance.now() - started)));
    };
    this.timer = setTimeout(() => { void capture(); }, 1000 / 15);
  }
  private append(id: string, blob: Blob): void {
    if (!blob.size || this.id !== id) return;
    if (blob.size > 16 * 1024 * 1024 || this.pending >= 4) {
      void this.stop("Recording data exceeded the streaming limit.").catch(() => {});
      return;
    }
    this.pending++;
    this.queue = this.queue.then(async () => {
      const data = new Uint8Array(await blob.arrayBuffer());
      await invoke("recording:chunk", { id, data });
    }).catch(error => {
      this.failure ||= String(error);
      void this.stop(this.failure).catch(() => {});
    }).finally(() => { this.pending--; });
  }
  private async stop(error?: string): Promise<void> {
    this.stopRequested = true;
    if (error) this.failure ||= error;
    if (this.stopping) return this.stopping;
    if (!this.id) return;
    const id = this.id;
    this.stopping = (async () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = undefined;
      await this.starting?.catch(() => {});
      try {
        if (this.native) await invoke("recording:native-stop", { id });
        else {
          if (this.recorder && this.recorderStarted) {
            if (this.recorder.state !== "inactive") this.recorder.stop();
            await this.stopped;
          }
          await this.queue;
          await invoke("recording:finish", { id, ...(this.failure ? { error: this.failure.slice(0, 500) } : {}) });
        }
      } finally {
        this.stream?.getTracks().forEach(track => track.stop());
        this.stream = undefined;
        this.recorder = undefined;
        this.recorderStarted = false;
        this.stopped = undefined;
        if (this.id === id) this.id = undefined;
      }
    })();
    try { await this.stopping; }
    finally { this.stopping = undefined; }
  }
}
