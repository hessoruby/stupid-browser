import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
} from "node:fs";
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
} from "../../shared/types";
import { isWebURL, resolveInput } from "../../shared/urls";
import { validateAction } from "../../shared/validation";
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
export class Store {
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
  private dirty = new Set<StoreKey>();
  private timer?: NodeJS.Timeout;
  constructor(
    private directory: string,
    defaultDownloadPath: string,
  ) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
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
    const keys: StoreKey[] = [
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
      if (!existsSync(path)) continue;
      try {
        const v: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (key === "settings") this.updateSettings(v as Partial<Settings>);
        else if (key === "zoom") {
          if (!v || typeof v !== "object" || Array.isArray(v))
            throw new Error("Invalid zoom");
          this.zoom = Object.fromEntries(
            Object.entries(v).filter(
              ([k, z]) =>
                !["__proto__", "constructor", "prototype"].includes(k) &&
                typeof z === "number" &&
                z >= 0.25 &&
                z <= 5,
            ),
          );
        } else {
          if (
            !Array.isArray(v) ||
            v.length > 50000 ||
            v.some((x) => !x || typeof x !== "object")
          )
            throw new Error("Invalid collection");
          (this[key] as unknown) = v;
        }
      } catch {
        renameSync(path, path + ".corrupt-" + Date.now());
        this.warnings.push(
          "Recovered damaged " +
            key +
            " data; original saved as a .corrupt backup.",
        );
      }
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
  changed(...keys: StoreKey[]): void {
    keys.forEach((k) => this.dirty.add(k));
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
    this.timer.unref();
  }
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    for (const key of this.dirty) {
      const path = join(this.directory, key + ".json");
      try {
        writeFileSync(path + ".tmp", JSON.stringify(this[key]), {
          mode: 0o600,
        });
        renameSync(path + ".tmp", path);
        this.dirty.delete(key);
      } catch (e) {
        console.error("STUPID BROWSER data save failed", key, e);
        this.warnings.push("Unable to save " + key + " data.");
      }
    }
  }
  visit(url: string, title: string, typed = false): void {
    if (!isWebURL(url)) return;
    let entry = this.history.find((h) => h.url === url);
    if (entry) {
      entry.title = title;
      entry.timestamp = Date.now();
      entry.visitCount++;
      entry.typed ||= typed;
    } else
      this.history.unshift({
        id: randomUUID(),
        url,
        title,
        timestamp: Date.now(),
        visitCount: 1,
        typed,
      });
    this.history.sort((a, b) => b.timestamp - a.timestamp);
    this.history.length = Math.min(10000, this.history.length);
    this.changed("history");
  }
  clearHistory(): void {
    this.history = [];
    this.changed("history");
  }
  updateSettings(patch: Partial<Settings>): void {
    validateAction("settings:save", patch);
    const next = { ...this.settings, ...patch };
    resolveInput(next.homepage, next);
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
