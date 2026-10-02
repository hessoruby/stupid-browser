import { shell } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { downloadName, downloadDestination } from "./paths";
import type { Store } from "../storage/store";
import type { DownloadState } from "../../shared/types";
import { isWebURL } from "../../shared/urls";
export class DownloadManager {
  private owners = new Map<string, number>();
  private sessions = new Map<string, Electron.Session>();
  private visiblePrivate = new Set<string>();
  private closedSessions = new WeakSet<Electron.Session>();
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
    private notify: (message: string, privateMode: boolean) => void,
  ) {}
  attach(ses: Electron.Session, privateMode: boolean, temporary = false, visibleInPrivate = privateMode): void {
    if (this.attached.has(ses)) return;
    this.attached.add(ses);
    ses.on("will-download", (event, item, wc) => {
      const records = privateMode ? this.privateRecords : this.store.downloads;
      const name = downloadName(item.getFilename());
      if (this.items.size + this.external.size >= 50 || this.closedSessions.has(ses)) {
        event.preventDefault();
        this.notify("Download limit reached or its temporary session has closed.", visibleInPrivate);
        return;
      }
      let selected: ReturnType<typeof downloadDestination> | undefined;
      try {
        mkdirSync(this.store.settings.downloadPath, { recursive: true });
        selected = downloadDestination(this.store.settings.downloadPath, name, !this.store.settings.askDownloadLocation,
          [...this.store.downloads, ...this.privateRecords].filter(d => d.state === "progressing").map(d => d.path));
        if (this.store.settings.askDownloadLocation) item.setSaveDialogOptions({ defaultPath: selected.path });
        else item.setSavePath(selected.path);
      } catch (error) {
        selected?.discardEmpty();
        event.preventDefault();
        this.notify("Download destination is unavailable. Check its location and permissions.", visibleInPrivate);
        return;
      }
      const destination = selected.path;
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
      this.sessions.set(record.id, ses);
      if (visibleInPrivate) this.visiblePrivate.add(record.id);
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
        if (state === "interrupted") record.error = "The server stopped or rejected this download. The source may have expired or require the original page session. Scan again and retry.";
        record.received = item.getReceivedBytes();
        record.path = item.getSavePath() || destination;
        record.paused = false;
        record.canResume = false;
        record.speed = 0;
        this.items.delete(record.id);
        this.owners.delete(record.id);
        if (state !== "completed") selected.discardEmpty();
        if (this.closedSessions.has(ses)) this.removeRecord(record.id);
        this.persist(privateMode);
        this.notify(
          state === "completed"
            ? `Downloaded ${name}`
            : `Download ${state}: ${name}`,
          visibleInPrivate,
        );
      });
      this.persist(privateMode);
    });
  }
  private persist(privateMode: boolean): void {
    const prune = (records: DownloadState[]) => {
      const active = new Set(records.filter(record => this.items.has(record.id) || this.external.has(record.id)));
      const history = new Set(records.filter(record => !active.has(record)).slice(0, 2000 - active.size));
      return records.filter(record => active.has(record) || history.has(record));
    };
    this.store.downloads = prune(this.store.downloads);
    this.privateRecords = prune(this.privateRecords);
    const retained = new Set([...this.store.downloads, ...this.privateRecords].map(record => record.id));
    for (const id of this.sessions.keys()) if (!retained.has(id)) this.removeRecord(id);
    for (const id of this.visiblePrivate) if (!retained.has(id)) this.visiblePrivate.delete(id);
    if (!privateMode) this.store.changed("downloads");
    this.changed();
  }
  list(privateMode: boolean): DownloadState[] {
    return privateMode
      ? this.privateRecords.filter(d => this.visiblePrivate.has(d.id))
      : [
          ...this.store.downloads,
          ...this.privateRecords.filter((d) => d.temporary && !this.visiblePrivate.has(d.id)),
        ];
  }
  addExternal(
    record: DownloadState,
    controls: Partial<Record<"pause" | "resume" | "cancel", () => void>>,
    visibleInPrivate = record.private,
    session?: Electron.Session,
  ): void {
    (record.private ? this.privateRecords : this.store.downloads).unshift(
      record,
    );
    this.external.set(record.id, controls);
    if (session) this.sessions.set(record.id, session);
    if (visibleInPrivate) this.visiblePrivate.add(record.id);
    this.updateExternal(record);
  }
  updateExternal(record: DownloadState): void {
    if (record.state !== "progressing") this.external.delete(record.id);
    const session = this.sessions.get(record.id);
    if (session && this.closedSessions.has(session) && record.state !== "progressing") this.removeRecord(record.id);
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
      const source = this.sessions.get(id) || ses;
      if (record.temporary && !this.sessions.has(id)) throw new Error("This temporary download session has closed.");
      source.downloadURL(record.url);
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
        (d) => d.state === "progressing" || !this.visiblePrivate.has(d.id),
      );
    else
      this.store.downloads = this.store.downloads.filter(
        (d) => d.state === "progressing",
      );
    if (!privateMode) this.privateRecords = this.privateRecords.filter(d => d.state === "progressing" || this.visiblePrivate.has(d.id));
    this.persist(privateMode);
  }
  forgetPrivate(): void {
    for (const record of this.privateRecords.filter((d) => !d.temporary)) {
      this.items.get(record.id)?.cancel();
      this.external.get(record.id)?.cancel?.();
    }
    for (const record of this.privateRecords.filter(d => this.visiblePrivate.has(d.id))) this.removeRecord(record.id);
  }
  forgetTemporary(ses: Electron.Session): void {
    this.closedSessions.add(ses);
    for (const [id, session] of this.sessions)
      if (session === ses && !this.items.has(id) && !this.external.has(id)) this.removeRecord(id);
    this.changed();
  }
  private removeRecord(id: string): void {
    this.privateRecords = this.privateRecords.filter(record => record.id !== id);
    this.sessions.delete(id);
    this.visiblePrivate.delete(id);
  }
  sourceSession(id: string, fallback: Electron.Session): Electron.Session {
    const record = [...this.store.downloads, ...this.privateRecords].find(record => record.id === id);
    const session = this.sessions.get(id);
    if (record?.temporary && (!session || this.closedSessions.has(session))) throw new Error("This temporary download session has closed.");
    return session || fallback;
  }
}
