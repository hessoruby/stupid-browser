import { existsSync, chmodSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  Bookmark,
  BookmarkFolder,
  HistoryEntry,
  Shortcut,
  DownloadState,
  PermissionRecord,
  SavedTab,
  SavedWindow,
  Settings,
  BlockerPreferences,
} from "../../shared/types";
import { defaultBlockerPreferences, validatePreferences } from "../blocker/policy";
import { isWebURL, resolveInput } from "../../shared/urls";
import { validateAction } from "../../shared/validation";
import { readJSON, writeJSON, privateDirectory, quarantine, removeRecoveryFiles } from "./files";
import { loadCollection, storeLimits } from "./records";
export type StoreKey =
  | "settings"
  | "bookmarks"
  | "folders"
  | "history"
  | "shortcuts"
  | "downloads"
  | "permissions"
  | "closedTabs"
  | "windows"
  | "zoom";
export type BlockerStoreKey = "blocker";
export class Store {
  blocker: BlockerPreferences = { ...defaultBlockerPreferences, exceptions: [] };
  settings: Settings;
  bookmarks: Bookmark[] = [];
  folders: BookmarkFolder[] = [];
  history: HistoryEntry[] = [];
  shortcuts: Shortcut[] = [
    { id: "github", title: "GitHub", url: "https://github.com/" },
    { id: "youtube", title: "YouTube", url: "https://www.youtube.com/" },
  ];
  downloads: DownloadState[] = [];
  permissions: PermissionRecord[] = [];
  closedTabs: SavedTab[] = [];
  windows: SavedWindow[] = [];
  zoom: Record<string, number> = {};
  warnings: string[] = [];
  onSaveError?: (message: string) => void;
  private dirty = new Set<StoreKey | BlockerStoreKey>();
  private failedSaves = new Set<StoreKey | BlockerStoreKey>();
  private retryAttempts = 0;
  private closed = false;
  private timer?: NodeJS.Timeout;
  constructor(
    private directory: string,
    defaultDownloadPath: string,
  ) {
    privateDirectory(directory);
    this.settings = {
      startup: "newtab",
      startupPages: [],
      homepage: "pixel://newtab",
      showBookmarksBar: true,
      uiScale: 1,
      compactTabs: false,
      beveledCorners: true,
      searchEngine: "google",
      customSearchUrl: "https://www.google.com/search?q=%s",
      downloadPath: defaultDownloadPath,
      askDownloadLocation: false,
      hardwareAcceleration: true,
      tabSleep: true,
      sleepMinutes: 30,
    };
    const keys: (StoreKey | BlockerStoreKey)[] = [
      "blocker",
      "settings",
      "bookmarks",
      "folders",
      "history",
      "shortcuts",
      "downloads",
      "permissions",
      "closedTabs",
      "windows",
      "zoom",
    ];
    for (const key of keys) {
      const path = join(directory, key + ".json");
      if (!existsSync(path) && !existsSync(path + ".bak")) continue;
      const load = (v: unknown): boolean => {
        if (key === "blocker") this.blocker = validatePreferences(v);
        else if (key === "settings") this.updateSettings(v as Partial<Settings>);
        else if (key === "zoom") {
          if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid zoom");
          this.zoom = Object.fromEntries(Object.entries(v).filter(([k, z]) =>
            k.length > 0 && k.length <= 253 && !/[\s\u0000-\u001f]/.test(k) &&
            !["__proto__", "constructor", "prototype"].includes(k) &&
            typeof z === "number" && Number.isFinite(z) && z >= 0.25 && z <= 5).slice(-2000));
          return JSON.stringify(this.zoom) !== JSON.stringify(v);
        } else {
          const loaded = loadCollection(key, v);
          (this[key] as unknown) = loaded.value;
          return loaded.repaired;
        }
        return false;
      };
      try {
        const repaired = load(readJSON(path));
        if (repaired) {
          quarantine(path);
          this.warnings.push("Recovered damaged " + key + " records; original saved as a .corrupt backup.");
          this.changed(key);
        } else chmodSync(path, 0o600);
      } catch {
        quarantine(path);
        let recovered = false;
        try {
          load(readJSON(path + ".bak"));
          recovered = true;
        } catch {
          quarantine(path + ".bak");
        }
        this.warnings.push(
          (recovered ? "Recovered " : "Recovered damaged ") + key + " data" +
          (recovered ? " from its last valid copy." : "; original saved as a .corrupt backup."),
        );
        this.changed(key);
      }
    }
    const folderIds = new Set(this.folders.map(folder => folder.id));
    for (const bookmark of this.bookmarks) if (bookmark.folderId && !folderIds.has(bookmark.folderId)) {
      bookmark.folderId = null;
      this.changed("bookmarks");
    }
    this.history = this.history
      .filter(
        (h) =>
          isWebURL(h.url) &&
          typeof h.title === "string" &&
          Number.isFinite(h.timestamp) &&
          Number.isFinite(h.visitCount),
      )
      .slice(0, 10000);
    this.downloads = this.downloads
      .filter(
        (d) => !d.private && typeof d.path === "string" && isWebURL(d.url),
      )
      .map((d) =>
        d.state === "progressing"
          ? {
              ...d,
              state: "interrupted",
              canResume: false,
              paused: false,
              speed: 0,
            }
          : d,
      );
  }
  changed(...keys: (StoreKey | BlockerStoreKey)[]): void {
    keys.forEach((k) => this.dirty.add(k));
    if (this.closed) return;
    this.retryAttempts = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
    this.timer.unref();
  }
  flush(retry = true): void {
    if (!retry) this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const key of this.dirty) {
      const path = join(this.directory, key + ".json");
      try {
        if (Object.hasOwn(storeLimits, key)) {
          const limit = storeLimits[key as keyof typeof storeLimits];
          if (key === "downloads") {
            const active = this.downloads.filter(download => download.state === "progressing" || download.canResume);
            this.downloads = [...active, ...this.downloads.filter(download => !active.includes(download)).slice(0, Math.max(0, limit - active.length))];
          } else (this[key] as unknown[]) = (this[key] as unknown[]).slice(0, limit);
        }
        writeJSON(path, this[key]);
        this.dirty.delete(key);
        if (this.failedSaves.delete(key)) this.warnings = this.warnings.filter(warning => warning !== "Unable to save " + key + " data.");
      } catch (e) {
        console.error("STUPID BROWSER data save failed", key, (e as NodeJS.ErrnoException).code || "IO_ERROR");
        const message = "Unable to save " + key + " data.";
        if (!this.warnings.includes(message)) this.warnings.push(message);
        if (!this.failedSaves.has(key)) {
          this.failedSaves.add(key);
          try { this.onSaveError?.(message); }
          catch { console.warn("The browser save warning could not be displayed."); }
        }
      }
    }
    if (!this.dirty.size) this.retryAttempts = 0;
    else if (retry && !this.closed && this.retryAttempts < 5) {
      this.timer = setTimeout(() => this.flush(), 1000 * 2 ** this.retryAttempts++);
      this.timer.unref();
    }
  }
  visit(url: string, title: string, typed = false): void {
    if (!isWebURL(url)) return;
    let entry = this.history.find((h) => h.url === url);
    if (entry) {
      entry.title = title.slice(0, 1000);
      entry.timestamp = Date.now();
      entry.visitCount = Math.min(Number.MAX_SAFE_INTEGER, entry.visitCount + 1);
      entry.typed ||= typed;
    } else
      this.history.unshift({
        id: randomUUID(),
        url,
        title: title.slice(0, 1000),
        timestamp: Date.now(),
        visitCount: 1,
        typed,
      });
    this.history.sort((a, b) => b.timestamp - a.timestamp);
    this.history.length = Math.min(10000, this.history.length);
    this.changed("history");
  }
  clearHistory(): void {
    for (const key of ["history", "closedTabs", "windows"])
      removeRecoveryFiles(join(this.directory, key + ".json"));
    this.history = [];
    this.changed("history");
  }
  updateSettings(patch: Partial<Settings>): void {
    validateAction("settings:save", patch);
    const next = { ...this.settings, ...patch };
    resolveInput(next.homepage, next);
    if (next.startupPages.length > 200) throw new Error("The startup limit is 200 pages.");
    next.startupPages.forEach((p) => resolveInput(p, next));
    if (!isAbsolute(next.downloadPath) || next.downloadPath.includes("\0"))
      throw new Error("Download location must be an absolute directory.");
    if (
      next.searchEngine === "custom" &&
      (!next.customSearchUrl.includes("%s") ||
        !isWebURL(next.customSearchUrl.replace("%s", "test")))
    )
      throw new Error("Custom search must be an HTTP(S) URL containing %s.");
    this.settings = next;
    this.changed("settings");
  }
}
