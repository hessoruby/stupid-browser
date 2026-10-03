import { WebContentsView } from "electron";
import { randomUUID } from "node:crypto";
import type { TabState, SavedTab } from "../../shared/types";
import {
  guestURLAllowed,
  internalPage,
  externalURLAllowed,
} from "../../shared/urls";
import type { PixelWindow } from "../windows/browser-window";
import { sleepBlocker, sleepDelay } from "./sleep-policy";
import { pageContextMenu } from "./context-menu";
export class Tab {
  view!: WebContentsView;
  contents!: Electron.WebContents;
  readonly session: Electron.Session;
  private releasing = false;
  private destroyed = false;
  private popups = { since: 0, count: 0 };
  private sleepTimer?: NodeJS.Timeout;
  inactiveSince = Date.now();
  private mediaPlaying = false;
  private fullscreen = false;
  private navigationGeneration = 0;
  private skipVisit = false;
  private scroll = { x: 0, y: 0 };
  state: TabState;
  private visits = 0;
  private typed = false;
  private internalBack?: string;
  constructor(
    readonly owner: PixelWindow,
    url: string,
    saved?: SavedTab,
    options?: Electron.WebContentsViewConstructorOptions,
    temporary = false,
  ) {
    this.session = temporary
      ? options?.webContents?.session ||
        options?.webPreferences?.session ||
        owner.app.tempSession(owner.privateMode)
      : options?.webPreferences?.session || owner.session;
    this.state = {
      id: randomUUID(),
      url,
      title: "New tab",
      favicon: "",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      audible: false,
      muted: !!saved?.muted,
      pinned: !!saved?.pinned,
      zoom: 1,
      security: "internal",
      temporary,
      sleeping: false,
      neverSleep: !!saved?.neverSleep,
    };
    this.createContents(options);
  }
  private createContents(
    options?: Electron.WebContentsViewConstructorOptions,
  ): void {
    const owner = this.owner;
    this.view = new WebContentsView({
      ...(options?.webContents ? { webContents: options.webContents } : {}),
      webPreferences: {
        ...options?.webPreferences,
        session: this.session,
        preload: undefined,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        contextIsolation: true,
        sandbox: true,
        focusOnNavigation: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
      },
    });
    this.contents = this.view.webContents;
    const wc = this.contents;
    owner.app.blocker.attachContents(wc, () => this.state.url, () => { if (owner.active === this) owner.changed(false); });
    const current = () => !this.destroyed && !this.state.sleeping && wc === this.contents && !wc.isDestroyed();
    wc.setAudioMuted(this.state.muted);
    wc.setBackgroundThrottling(true);
    const refresh = () => {
      if (!current()) return;
      this.state.loading = wc.isLoading();
      this.state.canGoBack =
        wc.navigationHistory.canGoBack() || !!this.internalBack;
      this.state.canGoForward = wc.navigationHistory.canGoForward();
      this.state.audible = wc.isCurrentlyAudible();
      this.owner.changed();
    };
    wc.on("did-start-loading", () => {
      if (!current()) return;
      this.state.error = undefined;
      refresh();
    });
    wc.on("did-stop-loading", refresh);
    wc.on("did-start-navigation", (details) => {
      if (current() && details.isMainFrame) this.navigationGeneration++;
      if (
        !current() || !details.isMainFrame ||
        details.isSameDocument ||
        !guestURLAllowed(details.url)
      )
        return;
      if (internalPage(this.state.url) && details.url === "about:blank") return;
      owner.app.blocker.navigation(wc.id);
      owner.app.permissions.cancelFor(wc.id);
      owner.app.video.forget(wc.id);
      if (owner.active === this)
        owner.video = { visible: false, resources: [], message: "" };
      if (!(
        this.state.url.startsWith("view-source:") &&
        this.state.url.slice(12) === details.url
      ))
        this.state.url = details.url;
      this.state.security = "pending";
      this.state.favicon = "";
      owner.changed();
    });
    wc.on("page-title-updated", (_e, title) => {
      if (!current() || internalPage(this.state.url)) return;
      this.state.title = title.slice(0, 1000);
      owner.changed();
    });
    wc.on("page-favicon-updated", (_e, urls) => {
      if (!current() || internalPage(this.state.url)) return;
      this.state.favicon = urls.find((u) => guestURLAllowed(u) && !u.startsWith("blob:"))?.slice(0, 8192) || "";
      owner.app.observeFavicon(this.session, this.state.url, this.state.favicon);
      owner.changed();
    });
    wc.on("did-navigate", (_e, url) => {
      if (!current() || (internalPage(this.state.url) && url === "about:blank")) return;
      this.visits++;
      this.navigated(url);
    });
    wc.on("did-navigate-in-page", (_e, url, isMain) => {
      if (current() && isMain) {
        if (this.state.url.split("#")[0] !== url.split("#")[0]) owner.app.blocker.navigation(wc.id);
        this.navigated(url);
      }
    });
    wc.on("did-finish-load", () => {
      if (!current()) return;
      if (internalPage(this.state.url)) { refresh(); return; }
      if (
        !owner.privateMode &&
        !this.state.temporary &&
        !this.skipVisit &&
        this.visits > 0
      )
        owner.app.store.visit(wc.getURL(), this.state.title, this.typed);
      if (this.skipVisit) {
        this.skipVisit = false;
        wc.setZoomFactor(this.state.zoom);
        void wc
          .executeJavaScript(`scrollTo(${this.scroll.x},${this.scroll.y})`)
          .catch(() => {});
      }
      owner.app.observeFavicon(this.session, wc.getURL(), this.state.favicon);
      void wc
        .executeJavaScript(
          `(() => { window.__sbDirty = false; addEventListener('input', e => { if(e.isTrusted) window.__sbDirty = true; }, true); addEventListener('change', e => { if(e.isTrusted) window.__sbDirty = true; }, true); addEventListener('submit', () => { window.__sbDirty = false; }, true); })()`,
        )
        .catch(() => {});
      this.typed = false;
      refresh();
    });
    wc.on("media-started-playing", () => {
      if (!current()) return;
      this.mediaPlaying = true;
      refresh();
    });
    wc.on("media-paused", () => {
      if (!current()) return;
      this.mediaPlaying = false;
      refresh();
    });
    wc.on("did-fail-load", (_e, code, description, url, isMain) => {
      if (
        !current() || !isMain ||
        code === -3 ||
        url !== this.state.url ||
        !owner.tabs.includes(this)
      )
        return;
      this.state.url = url || this.state.url;
      this.state.error = {
        code: description || String(code),
        description: `Chromium error ${code}`,
      };
      this.state.security = "error";
      this.state.loading = false;
      owner.layout();
      owner.changed();
    });
    wc.on("render-process-gone", (_e, details) => {
      if (!current()) return;
      owner.app.permissions.cancelFor(wc.id);
      owner.app.uploads.delete(wc.id);
      owner.app.video.forget(wc.id);
      this.mediaPlaying = false;
      void owner.app.recordings.tab.stopForTab(this).catch(() => owner.notify("Recording could not be finalized after this tab crashed."));
      if (this.fullscreen) owner.setWebsiteFullscreen(false);
      this.fullscreen = false;
      this.state.error = {
        code: "PAGE_CRASHED",
        description: `Renderer stopped: ${details.reason}`,
      };
      this.state.loading = false;
      this.state.security = "error";
      owner.layout();
      owner.changed();
    });
    wc.on("will-frame-navigate", (details) => {
      if (!current()) { details.preventDefault(); return; }
      if (guestURLAllowed(details.url)) return;
      details.preventDefault();
      if (details.isMainFrame && externalURLAllowed(details.url))
        void owner.external(details.url).catch(() => owner.notify("External application could not open."));
    });
    wc.on("will-redirect", (event, url) => {
      if (!guestURLAllowed(url)) event.preventDefault();
    });
    wc.on("will-navigate", (_e) => owner.app.permissions.cancelFor(wc.id));
    wc.setWindowOpenHandler((details) => {
      if (!current() || owner.disposing || internalPage(this.state.url)) return {action:"deny"};
      if (!guestURLAllowed(details.url)) {
        if (externalURLAllowed(details.url)) void owner.external(details.url).catch(() => owner.notify("External application could not open."));
        return { action: "deny" };
      }
      if (owner.app.blocker.popup(wc, details.url, this.state.url)) return { action: "deny" };
      if (Date.now() - this.popups.since > 10000) this.popups = {since:Date.now(),count:0};
      if (++this.popups.count > 12 || owner.tabs.length >= 200 || owner.app.windows.length >= 20) return {action:"deny"};
      if (this.state.temporary) {
        owner.newTab(
          details.url,
          details.disposition === "background-tab",
          undefined,
          undefined,
          false,
          true,
        );
        return { action: "deny" };
      }
      const popupSession = this.session;
      return {
        action: "allow",
        outlivesOpener: true,
        overrideBrowserWindowOptions: {
          webPreferences: {
            session: popupSession,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            focusOnNavigation: false,
            preload: undefined,
          },
        },
        createWindow: (options) => {
          const viewOptions =
            options as Electron.WebContentsViewConstructorOptions;
          const target =
            details.disposition === "new-window" || details.features
              ? owner.app.createWindow(
                  owner.privateMode,
                  [],
                  undefined,
                  this.state.temporary ? owner.session : this.session,
                )
              : owner;
          const placeholder = target !== owner ? target.active : undefined;
          const tab = target.newTab(
            details.url,
            details.disposition === "background-tab",
            undefined,
            viewOptions,
            true,
            this.state.temporary,
          );
          if (!viewOptions.webContents) tab.navigate(details.url);
          if (placeholder) target.removeTab(placeholder.state.id, false);
          return tab.contents;
        },
      };
    });
    wc.on("context-menu", (_e, params) => pageContextMenu(owner, this, params));
    wc.on("before-input-event", (event, input) =>
      owner.handleKey(event, input),
    );
    wc.on("found-in-page", (_e, result) => {
      if (owner.active === this) {
        owner.find.active = result.activeMatchOrdinal;
        owner.find.matches = result.matches;
        owner.changed();
      }
    });
    wc.on("enter-html-full-screen", () => {
      if (!current() || internalPage(this.state.url)) return;
      this.fullscreen = true;
      owner.setWebsiteFullscreen(true);
    });
    wc.on("leave-html-full-screen", () => {
      if (!current()) return;
      this.fullscreen = false;
      owner.setWebsiteFullscreen(false);
    });
    wc.on("destroyed", () => {
      owner.app.permissions.cancelFor(wc.id);
      if (
        !this.destroyed && !this.releasing &&
        !this.state.sleeping &&
        wc === this.contents &&
        !owner.disposing &&
        owner.tabs.includes(this)
      )
        owner.removeTab(this.state.id, false);
    });
  }
  navigate(url: string, typed = false): void {
    if (this.destroyed || this.owner.disposing || (!guestURLAllowed(url) && !internalPage(url))) throw new Error("Navigation is unavailable or its protocol is blocked.");
    this.navigationGeneration++;
    if (this.state.sleeping) this.wake(false);
    this.owner.app.blocker.navigation(this.contents.id);
    this.mediaPlaying = false;
    this.skipVisit = false;
    this.owner.app.permissions.cancelFor(this.contents.id);
    this.owner.app.video.forget(this.contents.id);
    this.owner.video = { visible: false, resources: [], message: "" };
    this.state.error = undefined;
    this.state.favicon = "";
    this.typed = typed;
    if (internalPage(url)) {
      if (this.state.url !== url && !internalPage(this.state.url))
        this.internalBack = this.state.url;
      this.contents.stop();
      this.state.url = url;
      this.state.title =
        internalPage(url) === "newtab"
          ? "New tab"
          : `STUPID BROWSER / ${internalPage(url)}`;
      this.state.security = "internal";
      this.state.loading = false;
      this.state.canGoBack = !!this.internalBack;
      if (this.contents.getURL() && this.contents.getURL() !== "about:blank")
        void this.contents.loadURL("about:blank").catch(() => {});
      this.owner.layout();
      this.owner.changed();
      return;
    }
    if (!guestURLAllowed(url)) throw new Error("Navigation protocol blocked.");
    if (internalPage(this.state.url)) this.internalBack = this.state.url;
    this.state.url = url;
    this.state.security = "pending";
    this.owner.layout();
    this.owner.changed();
    void this.contents.loadURL(url).catch((error) => {
      if (
        error.code !== "ERR_ABORTED" &&
        !this.contents.isDestroyed() &&
        this.owner.tabs.includes(this) &&
        url === this.state.url
      )
        console.error("Navigation failed", error.code);
    });
  }
  private navigated(url: string): void {
    this.navigationGeneration++;
    this.state.url = url;
    this.state.error = undefined;
    this.state.security = url.startsWith("https:")
      ? "https"
      : url === "about:blank"
        ? "internal"
        : "http";
    this.state.title = this.contents.getTitle() || url;
    if (!this.skipVisit)
      this.state.zoom = this.owner.app.store.zoom[this.domain()] || 1;
    this.contents.setZoomFactor(this.state.zoom);
    this.owner.layout();
    this.owner.changed();
  }
  domain(): string {
    try {
      return new URL(this.state.url).hostname;
    } catch {
      return "";
    }
  }
  back(): void {
    if (
      this.contents.navigationHistory.canGoBack() &&
      !internalPage(this.state.url)
    )
      this.contents.navigationHistory.goBack();
    else if (this.internalBack) {
      const url = this.internalBack;
      this.internalBack = undefined;
      this.navigate(url);
    }
  }
  scheduleSleep(): void {
    if (this.sleepTimer) clearTimeout(this.sleepTimer);
    this.sleepTimer = undefined;
    const delay = sleepDelay(
      this.owner.app.store.settings.tabSleep,
      this.owner.app.store.settings.sleepMinutes,
    );
    if (
      this.destroyed || this.owner.disposing || !this.owner.tabs.includes(this) || !delay ||
      this.state.sleeping ||
      this.owner.active === this ||
      this.state.pinned ||
      this.state.neverSleep
    )
      return;
    const remaining = Math.max(1, this.inactiveSince + delay - Date.now());
    this.sleepTimer = setTimeout(() => {
      this.sleepTimer = undefined;
      void this.sleep(true).then((slept) => {
        if (!slept && !this.destroyed && this.owner.tabs.includes(this) && !this.state.sleeping && !this.owner.disposing) {
          this.inactiveSince = Date.now() - delay + 5 * 60000;
          this.scheduleSleep();
        }
      }).catch(() => { if (!this.destroyed && !this.owner.disposing) this.owner.notify("This tab could not safely be put to sleep."); });
    }, remaining);
    this.sleepTimer.unref();
  }
  async sleep(automatic = false): Promise<boolean> {
    if (this.destroyed || this.owner.disposing || this.contents.isDestroyed()) return false;
    if (this.state.sleeping) return true;
    const wc = this.contents;
    const app = this.owner.app;
    const generation = this.navigationGeneration;
    const url = this.state.url;
    const documentURL = wc.getURL();
    const conditions = () => ({
      active: this.owner.active === this,
      pinned: this.state.pinned,
      neverSleep: this.state.neverSleep,
      loading: this.state.loading,
      playing: this.mediaPlaying || wc.isCurrentlyAudible(),
      downloading: app.downloads.busy(this.state.id, wc.id),
      uploading: app.uploads.has(wc.id),
      permission: app.permissions.busy(wc.id),
      sharing: app.permissions.sharing(wc.id),
      devtools: wc.isDevToolsOpened() || !!wc.devToolsWebContents,
      fullscreen: this.fullscreen,
      recording: app.recordings.isRecordingTab(this),
      interaction: false,
    });
    let blocker = sleepBlocker(conditions(), automatic);
    if (!blocker && !internalPage(this.state.url)) {
      try {
        let deadline: NodeJS.Timeout | undefined;
        const snapshot = (await Promise.race([
          wc.executeJavaScript(
            `(() => ({ dirty: !!window.__sbDirty || [...document.querySelectorAll('input,textarea,[contenteditable="true"]')].some(e => e instanceof HTMLInputElement ? e.type === 'file' ? !!e.files?.length : e.value !== e.defaultValue : e instanceof HTMLTextAreaElement ? e.value !== e.defaultValue : e.innerText.trim().length > 0), playing: [...document.querySelectorAll('video,audio')].some(e => !e.paused && !e.ended), x: scrollX, y: scrollY }))()`,
          ),
          new Promise<never>(
            (_, reject) =>
              (deadline = setTimeout(
                () => reject(new Error("Page did not respond.")),
                2000,
              )),
          ),
        ]).finally(() => {
          if (deadline) clearTimeout(deadline);
        })) as { dirty: boolean; playing: boolean; x: number; y: number };
        if (snapshot.dirty || snapshot.playing)
          blocker = "This tab has active media or an unsaved interaction.";
        this.scroll = {
          x: Number.isFinite(snapshot.x) ? snapshot.x : 0,
          y: Number.isFinite(snapshot.y) ? snapshot.y : 0,
        };
      } catch {
        blocker = "This tab could not safely be put to sleep.";
      }
    }
    if (
      !this.owner.tabs.includes(this) ||
      this.destroyed || this.owner.disposing ||
      wc !== this.contents ||
      wc.isDestroyed() || this.navigationGeneration !== generation ||
      this.state.url !== url || wc.getURL() !== documentURL
    )
      return false;
    blocker ||= sleepBlocker(conditions(), automatic);
    if (blocker) {
      if (!automatic) this.owner.notify(blocker);
      return false;
    }
    this.state.sleeping = true;
    this.state.loading = false;
    this.releaseContents();
    this.owner.changed();
    return true;
  }
  wake(load = true): void {
    if (this.destroyed || this.owner.disposing || !this.state.sleeping) return;
    const focused = this.owner.activeId !== this.state.id ? this.owner.captureFocus() : undefined;
    try {
      this.state.sleeping = false;
      this.inactiveSince = Date.now();
      this.createContents();
      this.owner.window.contentView.addChildView(this.view);
      this.contents.setAudioMuted(this.state.muted);
      this.contents.setZoomFactor(this.state.zoom);
      this.owner.layout();
      if (load) {
        this.skipVisit = true;
        this.state.loading = !internalPage(this.state.url);
        if (!internalPage(this.state.url))
          void this.contents.loadURL(this.state.url).catch(() => {});
      }
      this.owner.changed();
    } finally {
      this.owner.restoreFocus(focused);
    }
  }
  private releaseContents(): void {
    this.owner.app.blocker.forgetContents(this.contents.id);
    if (this.sleepTimer) clearTimeout(this.sleepTimer);
    this.sleepTimer = undefined;
    if (this.fullscreen) this.owner.setWebsiteFullscreen(false);
    this.fullscreen = false;
    this.owner.app.video.forget(this.contents.id);
    this.owner.app.uploads.delete(this.contents.id);
    this.owner.app.permissions.cancelFor(this.contents.id);
    this.releasing = true;
    if (!this.owner.window.isDestroyed())
      this.owner.window.contentView.removeChildView(this.view);
    if (!this.contents.isDestroyed())
      this.contents.close({ waitForBeforeUnload: false });
    this.releasing = false;
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (!this.state.sleeping) this.releaseContents();
    if (this.state.temporary)
      void this.owner.app.disposeTempSession(this.session).catch(console.error);
  }
}
