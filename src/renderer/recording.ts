import { invoke } from "./bridge";
import type { RecordingState } from "../shared/types";
export class ScreenRecorder {
  private id?: string;
  private busy = false;
  constructor() {
    window.pixel.onEvent((event) => {
      if (event.type === "stop-recording") void this.stop();
    });
  }
  async toggle(state: RecordingState): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (state.phase === "recording") await this.stop();
      else if (state.phase === "idle") {
        const job = (await invoke("recording:prepare")) as { id: string };
        this.id = job.id;
        await invoke("recording:native-start", { id: job.id });
      }
    } finally {
      this.busy = false;
    }
  }
  private async stop(): Promise<void> {
    if (!this.id) return;
    const id = this.id;
    await invoke("recording:native-stop", { id });
    this.id = undefined;
  }
}
