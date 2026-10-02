import { shell } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join, basename, extname } from "node:path";
import type { Store } from "../storage/store";
import type { DownloadState } from "../../shared/types";
import { isWebURL } from "../../shared/urls";
export class DownloadManager {
  private owners = new Map<string, number>();
  busy(tabId: string, webContentsId: number): boolean {
    if ([...this.owners.values()].includes(webContentsId)) return true;
    return [...this.store.downloads, ...this.privateRecords].some(
      (d) =>
        d.state === "progressing" &&
        (d.tabId === tabId || this.owners.get(d.id) === webContentsId),
    );
  }
  private items = new Map<string, Electron.DownloadItem>();
  private privateRecords: DownloadState[] = [];
  private attached = new WeakSet<Electron.Session>();
  private external = new Map<
    string,
    Partial<Record<"pause" | "resume" | "cancel", () => void>>
  >();
  constructor(
    private store: Store,
    private changed: () => void,
    private notify: (message: string) => void,
  ) {}
  attach(ses: Electron.Session, privateMode: boolean, temporary = false): void {
    if (this.attached.has(ses)) return;
    this.attached.add(ses);
    ses.on("will-download", (event, item, wc) => {
      const records = privateMode ? this.privateRecords : this.store.downloads;
      const name =
        basename(item.getFilename()).replace(/[\x00-\x1f]/g, "") || "download";
      try {
        mkdirSync(this.store.settings.downloadPath, { recursive: true });
      } catch (error) {
        event.preventDefault();
        this.notify(
          `Cannot create download directory: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
      let destination = join(this.store.settings.downloadPath, name);
      const extension = extname(name);
      const base = name.slice(0, name.length - extension.length);
      for (
        let n = 1;
        existsSync(destination) ||
        [...this.store.downloads, ...this.privateRecords].some(
          (d) => d.state === "progressing" && d.path === destination,
        );
        n++
      )
        destination = join(
          this.store.settings.downloadPath,
          `${base} (${n})${extension}`,
        );
      if (this.store.settings.askDownloadLocation)
        item.setSaveDialogOptions({ defaultPath: destination });
      else item.setSavePath(destination);
      const record: DownloadState = {
        id: randomUUID(),
        name,
        url: item.getURL(),
        path: destination,
        received: 0,
        total: item.getTotalBytes(),
        speed: 0,
        state: "progressing",
        paused: false,
        canResume: false,
        startedAt: Date.now(),
        private: privateMode,
        temporary,
      };
      records.unshift(record);
      this.items.set(record.id, item);
      if (wc) this.owners.set(record.id, wc.id);
      let lastTime = Date.now(),
        lastBytes = 0,
        lastEmit = 0;
      const update = () => {
        const now = Date.now();
        record.received = item.getReceivedBytes();
        record.total = item.getTotalBytes();
        if (now - lastTime > 200) {
          record.speed =
            ((record.received - lastBytes) * 1000) / (now - lastTime);
          lastTime = now;
          lastBytes = record.received;
        }
        record.paused = item.isPaused();
        record.canResume = item.canResume();
        record.path = item.getSavePath() || destination;
        if (now - lastEmit > 150) {
          lastEmit = now;
          this.persist(privateMode);
        }
      };
      item.on("updated", (_e, state) => {
        record.state = state;
        update();
      });
      item.once("done", (_e, state) => {
        record.state = state;
        record.received = item.getReceivedBytes();
        record.path = item.getSavePath() || destination;
        record.paused = false;
        record.canResume = false;
        record.speed = 0;
        this.items.delete(record.id);
        this.owners.delete(record.id);
        this.persist(privateMode);
        this.notify(
          state === "completed"
            ? `Downloaded ${name}`
            : `Download ${state}: ${name}`,
        );
      });
      this.persist(privateMode);
    });
  }
  private persist(privateMode: boolean): void {
    if (!privateMode) this.store.changed("downloads");
    this.changed();
  }
  list(privateMode: boolean): DownloadState[] {
    return privateMode
      ? this.privateRecords
      : [
          ...this.store.downloads,
          ...this.privateRecords.filter((d) => d.temporary),
        ];
  }
  addExternal(
    record: DownloadState,
    controls: Partial<Record<"pause" | "resume" | "cancel", () => void>>,
  ): void {
    (record.private ? this.privateRecords : this.store.downloads).unshift(
      record,
    );
    this.external.set(record.id, controls);
    this.updateExternal(record);
  }
  updateExternal(record: DownloadState): void {
    if (record.state !== "progressing") this.external.delete(record.id);
    this.persist(record.private);
  }
  async action(
    id: string,
    action: string,
    ses: Electron.Session,
    privateMode = false,
  ): Promise<void> {
    const record = this.list(privateMode).find((d) => d.id === id);
    if (!record) throw new Error("Download not found.");
    const item = this.items.get(id);
    const control =
      this.external.get(id)?.[action as "pause" | "resume" | "cancel"];
    if (control) {
      control();
      this.persist(privateMode);
      return;
    }
    if (action === "pause" && item) {
      item.pause();
      record.paused = true;
    } else if (action === "resume" && item && item.canResume()) {
      item.resume();
      record.paused = false;
    } else if (action === "cancel" && item) item.cancel();
    else if (action === "retry") {
      if (!isWebURL(record.url)) throw new Error("Cannot retry this protocol.");
      ses.downloadURL(record.url);
    } else if (action === "open" && record.state === "completed") {
      if (!existsSync(record.path))
        throw new Error("The downloaded file was moved or deleted.");
      const error = await shell.openPath(record.path);
      if (error) throw new Error(error);
    } else if (action === "reveal" && record.state === "completed") {
      if (!existsSync(record.path))
        throw new Error("The downloaded file was moved or deleted.");
      shell.showItemInFolder(record.path);
    } else throw new Error("This download action is unavailable.");
    this.persist(privateMode);
  }
  clear(privateMode: boolean): void {
    if (privateMode)
      this.privateRecords = this.privateRecords.filter(
        (d) => d.state === "progressing",
      );
    else
      this.store.downloads = this.store.downloads.filter(
        (d) => d.state === "progressing",
      );
    this.persist(privateMode);
  }
  forgetPrivate(): void {
    for (const record of this.privateRecords.filter((d) => !d.temporary)) {
      this.items.get(record.id)?.cancel();
      this.external.get(record.id)?.cancel?.();
    }
    this.privateRecords = this.privateRecords.filter((d) => d.temporary);
  }
}
