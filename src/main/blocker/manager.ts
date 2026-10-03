import { join } from "node:path";
import type { Store } from "../storage/store";
import type { BlockerPreferences, BlockerState, ActionPayloads } from "../../shared/types";
import { FilterRepository, workerCompiler } from "./repository";
import { filterSelection, siteKey, siteExcepted, localDevelopment, validatePreferences } from "./policy";
import { updateInterval } from "./lists";
import { isWebURL } from "../../shared/urls";

interface PageEntry {
  contents: Electron.WebContents;
  url: () => string;
  changed: () => void;
  ads: number;
  trackers: number;
  cssKey?: string;
  generation: number;
  notifyTimer?: NodeJS.Timeout;
  ready: () => void;
}
export class BlockerManager {
  readonly repository: FilterRepository;
  readonly ready: Promise<void>;
  private contexts = new Map<Electron.Session, BlockerPreferences>();
  private pages = new Map<number, PageEntry>();
  private updateTimer?: NodeJS.Timeout;
  private configuration = new Map<Electron.Session, Promise<void>>();
  constructor(private store: Store, private normal: Electron.Session, directory: string, root: string, private changed: () => void) {
    this.repository = new FilterRepository(join(directory, "filters"), join(root, "assets/filters"),
      workerCompiler(join(root, "dist/main/filter-worker.js")), changed);
    this.ready = this.repository.get(filterSelection(store.blocker)).then(() => { this.scheduleUpdate(); }).catch(() => {
      this.repository.message = "Filters could not load. Browsing remains available; use UPDATE FILTER LISTS to retry.";
      this.changed(); this.scheduleUpdate();
    });
  }
  attachSession(session: Electron.Session): void {
    if (!this.contexts.has(session)) this.contexts.set(session, { ...this.store.blocker, exceptions: [...this.store.blocker.exceptions] });
  }
  forgetSession(session: Electron.Session): void { this.contexts.delete(session); this.retain(); }
  attachContents(contents: Electron.WebContents, url: () => string, changed: () => void): void {
    const entry: PageEntry = { contents, url, changed, ads: 0, trackers: 0, generation: 0, ready: () => {} };
    entry.ready = () => { void this.applyCosmetics(entry).catch(() => {}); };
    this.pages.set(contents.id, entry);
    contents.on("dom-ready", entry.ready);
    contents.once("destroyed", () => this.forgetContents(contents.id));
  }
  forgetContents(id: number): void {
    const entry = this.pages.get(id);
    if (!entry) return;
    entry.generation++;
    if (entry.notifyTimer) clearTimeout(entry.notifyTimer);
    if (!entry.contents.isDestroyed()) entry.contents.removeListener("dom-ready", entry.ready);
    this.pages.delete(id);
  }
  navigation(id: number): void {
    const entry = this.pages.get(id);
    if (!entry) return;
    entry.ads = 0; entry.trackers = 0; entry.generation++;
    if (entry.notifyTimer) clearTimeout(entry.notifyTimer);
    entry.notifyTimer = undefined;
    entry.changed();
  }
  state(session: Electron.Session, id: number | undefined, url: string): BlockerState {
    const preferences = this.preferences(session);
    const page = id === undefined ? undefined : this.pages.get(id);
    const selection = filterSelection(preferences), site = siteKey(url), local = localDevelopment(url);
    const disabled = siteExcepted(url, preferences.exceptions);
    return { ...preferences, exceptions: [...preferences.exceptions], site, siteDisabled: disabled, local,
      ready: !!this.repository.current(selection), active: !!site && !!selection && !local && !disabled && !!this.repository.current(selection),
      ads: page?.ads || 0, trackers: page?.trackers || 0, total: (page?.ads || 0) + (page?.trackers || 0),
      lastUpdate: this.repository.lastUpdate, updating: this.repository.updating, message: this.repository.message };
  }
  private preferences(session: Electron.Session): BlockerPreferences {
    return session === this.normal ? this.store.blocker : this.contexts.get(session) || { ...this.store.blocker, exceptions: [] };
  }
  block(session: Electron.Session, details: Electron.OnBeforeRequestListenerDetails): boolean {
    if (details.resourceType === "mainFrame") return false;
    const page = details.webContentsId === undefined ? undefined : this.pages.get(details.webContentsId);
    const top = page?.url() || details.initiatorOrigin || details.referrer;
    const source = isWebURL(details.initiatorOrigin || "") ? details.initiatorOrigin! :
      isWebURL(details.referrer) ? details.referrer : top;
    if (!isWebURL(source)) return false;
    return this.match(session, details.url, source, details.resourceType, page, top);
  }
  popup(contents: Electron.WebContents, url: string, source: string): boolean {
    if (!isWebURL(url) || !isWebURL(source)) return false;
    return this.match(contents.session, url, source, "subFrame", this.pages.get(contents.id));
  }
  private match(session: Electron.Session, url: string, source: string, type: Electron.OnBeforeRequestListenerDetails["resourceType"], page?: PageEntry, top = source): boolean {
    const preferences = this.preferences(session);
    if (localDevelopment(top) || siteExcepted(top, preferences.exceptions)) return false;
    const rules = this.repository.current(filterSelection(preferences));
    if (!rules) return false;
    try {
      const category = rules.match(url, source, type);
      if (!category) return false;
      if (page) {
        page[category] = Math.min(1000000, page[category] + 1);
        if (!page.notifyTimer) {
          page.notifyTimer = setTimeout(() => { page.notifyTimer = undefined; page.changed(); }, 250);
          page.notifyTimer.unref();
        }
      }
      return true;
    } catch {
      if (!this.repository.message) { this.repository.message = "A request could not be filtered. Other browser protections remain active."; this.changed(); }
      return false;
    }
  }
  configure(session: Electron.Session, patch: ActionPayloads["blocker:configure"]): Promise<void> {
    const pending = (this.configuration.get(session) || Promise.resolve()).catch(() => {}).then(() => this.applyConfiguration(session, patch));
    this.configuration.set(session, pending);
    void pending.finally(() => { if (this.configuration.get(session) === pending) this.configuration.delete(session); }).catch(() => {});
    return pending;
  }
  private async applyConfiguration(session: Electron.Session, patch: ActionPayloads["blocker:configure"]): Promise<void> {
    const selection = filterSelection(validatePreferences({ ...this.preferences(session), ...patch }));
    await this.repository.get(selection);
    if (!this.contexts.has(session)) throw new Error("This browsing session has closed.");
    const preferences = validatePreferences({ ...this.preferences(session), ...patch });
    if (session === this.normal) { this.store.blocker = preferences; this.store.changed("blocker"); }
    else this.contexts.set(session, preferences);
    for (const page of this.pages.values()) if (page.contents.session === session) await this.applyCosmetics(page);
    this.retain(); this.changed();
  }
  setSite(session: Electron.Session, url: string, disabled: boolean): void {
    const site = siteKey(url);
    if (!site) throw new Error("Site exceptions require an HTTP(S) website.");
    const preferences = this.preferences(session);
    const exceptions = disabled ? [...new Set([...preferences.exceptions, site])] : preferences.exceptions.filter(exception => exception !== site);
    const value = validatePreferences({ ...preferences, exceptions });
    if (session === this.normal) { this.store.blocker = value; this.store.changed("blocker"); }
    else if (this.contexts.has(session)) this.contexts.set(session, value);
    else throw new Error("This browsing session has closed.");
    for (const page of this.pages.values()) if (page.contents.session === session) void this.applyCosmetics(page).catch(() => {});
    this.changed();
  }
  removeException(session: Electron.Session, hostname: string): void {
    if (!this.preferences(session).exceptions.includes(hostname)) throw new Error("Unknown site exception.");
    this.setSite(session, "https://" + hostname + "/", false);
  }
  private async applyCosmetics(entry: PageEntry): Promise<void> {
    const contents = entry.contents;
    if (contents.isDestroyed()) return;
    const generation = ++entry.generation;
    if (entry.cssKey) {
      const previous = entry.cssKey; entry.cssKey = undefined;
      await contents.removeInsertedCSS(previous).catch(() => {});
    }
    if (generation !== entry.generation || this.pages.get(contents.id) !== entry || contents.isDestroyed()) return;
    const url = entry.url(), preferences = this.preferences(contents.session);
    if (!isWebURL(url) || localDevelopment(url) || siteExcepted(url, preferences.exceptions) || contents.getURL() !== url) return;
    const css = this.repository.current(filterSelection(preferences))?.cosmetics(url, preferences.mode);
    if (!css || contents.isDestroyed()) return;
    const key = await contents.insertCSS(css, { cssOrigin: "user" });
    if (generation === entry.generation && this.pages.get(contents.id) === entry) entry.cssKey = key;
    else if (!contents.isDestroyed()) await contents.removeInsertedCSS(key).catch(() => {});
  }
  private retain(): void { this.repository.retain(new Set([...this.contexts.keys()].map(session => filterSelection(this.preferences(session))))); }
  async update(): Promise<void> {
    try { await this.repository.update(); }
    finally { this.scheduleUpdate(); }
    for (const page of this.pages.values()) void this.applyCosmetics(page).catch(() => {});
  }
  private scheduleUpdate(): void {
    if (this.updateTimer) clearTimeout(this.updateTimer);
    const delay = this.repository.message.includes("failed") ? 3600000 : Math.max(300000, this.repository.lastUpdate + updateInterval - Date.now());
    this.updateTimer = setTimeout(() => { void this.update().catch(() => console.warn("Filter update unavailable; cached rules remain active.")); }, delay);
    this.updateTimer.unref();
  }
  close(): void {
    if (this.updateTimer) clearTimeout(this.updateTimer);
    for (const id of this.pages.keys()) this.forgetContents(id);
    this.contexts.clear();
    this.configuration.clear();
  }
}
