import { BrowserWindow, dialog, shell, webContents } from "electron";
import { join } from "node:path";
import { Tab } from "../tabs/tab";
import { shortcut } from "../keyboard";
import { execute } from "../ipc/actions";
import type {
  BrowserState,
  SavedWindow,
  SavedTab,
  PermissionPrompt,
  Action,
} from "../../shared/types";
import type { PixelApplication } from "../application";
import {
  internalPage,
  resolveInput,
  externalURLAllowed,
  guestURLAllowed,
  restorableURL,
} from "../../shared/urls";
export class PixelWindow {
  readonly window: BrowserWindow;
  tabs: Tab[] = [];
  activeId = "";
  top = 134;
  disposing = false;
  permissionPrompt?: PermissionPrompt;
  notice?: string;
  defaultBrowser = false;
  find = { visible: false, query: "", active: 0, matches: 0 };
  private externalPending = false;
  private emitTimer?: NodeJS.Timeout;
  private siteFullscreen = false;
  private manualFullscreen = false;
  private closedTabs: SavedTab[] = [];
  recording: BrowserState["recording"] = { phase: "idle" };
  recordingClosing = false;
  video: BrowserState["video"] = { visible: false, resources: [], message: "" };
  constructor(
    readonly app: PixelApplication,
    readonly privateMode: boolean,
    readonly session: Electron.Session,
    urls: string[],
    saved?: SavedWindow,
  ) {
    this.window = new BrowserWindow({
      width: saved?.bounds?.width || 1200,
      height: saved?.bounds?.height || 850,
      x: saved?.bounds?.x,
      y: saved?.bounds?.y,
      minWidth: 460,
      minHeight: 350,
      frame: false,
      title: privateMode ? "STUPID BROWSER / PRIVATE" : "STUPID BROWSER",
      backgroundColor: "#ffffff",
      icon: join(app.root, "assets/icons/256x256.png"),
      show: true,
      webPreferences: {
        session: app.uiSession,
        preload: join(app.root, "dist/preload/preload.js"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        webSecurity: true,
      },
    });
    const wc = this.window.webContents;
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-attach-webview", (e) => e.preventDefault());
    wc.on("before-input-event", (e, input) => this.handleKey(e, input));
    wc.on("did-finish-load", () => this.changed());
    this.window.on("resize", () => this.layout());
    this.window.on("maximize", () => this.changed());
    this.window.on("unmaximize", () => this.changed());
    this.window.on("move", () => app.saveSession());
    this.window.on("enter-full-screen", () => {
      this.top = 0;
      this.layout();
      this.changed();
    });
    this.window.on("leave-full-screen", () => {
      this.siteFullscreen = false;
      this.manualFullscreen = false;
      this.top = 134;
      this.layout();
      this.changed();
    });
    this.window.on("close", (event) => {
      if (this.recording.phase !== "idle") {
        event.preventDefault();
        this.recordingClosing = true;
        this.event("stop-recording");
      } else if (!app.quitting) app.captureSession();
    });
    this.window.on("closed", () => {
      this.disposing = true;
      if (this.emitTimer) clearTimeout(this.emitTimer);
      for (const tab of [...this.tabs]) tab.destroy();
      this.tabs = [];
      app.windowClosed(this);
    });
    this.window.once("ready-to-show", () => {
      this.window.show();
      if (saved?.maximized) this.window.maximize();
    });
    const loadInterface = () => this.window.loadURL("pixel-app://ui/index.html").catch(() => console.error("Browser interface failed to load."));
    let recoveryCount = 0;
    wc.on("render-process-gone", () => {
      if (this.disposing || this.window.isDestroyed() || recoveryCount++ >= 3) return;
      if (this.active && this.app.recordings.isRecordingTab(this.active)) void this.app.recordings.tab.stopForTab(this.active).catch(() => {});
      void loadInterface();
    });
    void loadInterface();
    const tabSpecs = saved?.tabs?.length
      ? saved.tabs
      : (urls.length ? urls : ["pixel://newtab"]).map((url) => ({
          url,
          pinned: false,
        }));
    for (const spec of tabSpecs.slice(0, 200)) {
      try {
        this.newTab(resolveInput(spec.url, app.store.settings), true, spec);
      } catch {
        this.newTab("pixel://newtab", true);
      }
    }
    this.activate(
      this.tabs[Math.min(saved?.activeIndex || 0, this.tabs.length - 1)].state
        .id,
    );
  }
  get active(): Tab | undefined {
    return this.tabs.find((t) => t.state.id === this.activeId);
  }
  private ownsFocus(contents?: Electron.WebContents | null): contents is Electron.WebContents {
    return !!contents && !this.disposing && !this.window.isDestroyed() &&
      this.window.isFocused() && !contents.isDestroyed() &&
      (contents === this.window.webContents || this.tabs.some(tab =>
        tab.state.id === this.activeId && !tab.state.sleeping && tab.contents === contents &&
        this.window.contentView.children.includes(tab.view) && tab.view.getVisible()));
  }
  captureFocus(): Electron.WebContents | undefined {
    if (this.disposing || this.window.isDestroyed() || !this.window.isFocused()) return;
    const focused = webContents.getFocusedWebContents();
    return this.ownsFocus(focused) ? focused : undefined;
  }
  restoreFocus(contents?: Electron.WebContents): void {
    if (this.ownsFocus(contents)) contents.focus();
  }
  newTab(
    url = "pixel://newtab",
    background = false,
    saved?: SavedTab,
    options?: Electron.WebContentsViewConstructorOptions,
    popup = false,
    temporary = false,
  ): Tab {
    if (this.disposing || this.window.isDestroyed() || this.tabs.length >= 200) throw new Error("This window cannot open more tabs.");
    if (!guestURLAllowed(url) && !internalPage(url)) throw new Error("Navigation protocol blocked.");
    const focused = background && this.activeId ? this.captureFocus() : undefined;
    try {
      const tab = new Tab(this, url, saved, options, temporary);
      this.tabs.push(tab);
      this.window.contentView.addChildView(tab.view);
      if (saved?.pinned)
        this.tabs.sort((a, b) => Number(b.state.pinned) - Number(a.state.pinned));
      this.layout();
      if (!popup) tab.navigate(url);
      if (!background || !this.activeId) this.activate(tab.state.id);
      tab.scheduleSleep();
      this.changed();
      return tab;
    } finally {
      this.restoreFocus(focused);
    }
  }
  activate(id: string): void {
    if (!this.tabs.some((t) => t.state.id === id)) return;
    if (this.activeId !== id) {
      if (this.active && this.app.recordings.isRecordingTab(this.active))
        void this.app.recordings.tab.stopForTab(this.active).catch(() => this.notify("Recording could not be stopped."));
      if (this.active && !this.active.state.sleeping)
        this.active.contents.stopFindInPage("clearSelection");
      if (this.active) this.active.inactiveSince = Date.now();
      this.find = { visible: false, query: "", active: 0, matches: 0 };
    }
    this.video = { visible: false, resources: [], message: "" };
    this.activeId = id;
    this.active?.wake();
    this.tabs.forEach((t) => t.scheduleSleep());
    this.layout();
    if (
      !internalPage(this.active?.state.url || "") &&
      !this.active?.state.error
    )
      this.active?.contents.focus();
    else if (this.active?.state.url === "pixel://newtab")
      this.window.webContents.focus();
    this.changed();
  }
  removeTab(id: string, remember = true): void {
    const index = this.tabs.findIndex((t) => t.state.id === id);
    if (index < 0) return;
    const tab = this.tabs[index];
    if (remember && !tab.state.temporary && restorableURL(tab.state.url)) {
      const list = this.privateMode
        ? this.closedTabs
        : this.app.store.closedTabs;
      list.unshift({
        url: tab.state.url,
        pinned: tab.state.pinned,
        muted: tab.state.muted,
        neverSleep: tab.state.neverSleep,
      });
      list.length = Math.min(list.length, 50);
      if (!this.privateMode) this.app.store.changed("closedTabs");
    }
    this.tabs.splice(index, 1);
    tab.destroy();
    if (!this.tabs.length) {
      this.window.close();
      return;
    }
    if (this.activeId === id)
      this.activate(this.tabs[Math.min(index, this.tabs.length - 1)].state.id);
    this.changed();
  }
  makeTemporary(id: string): void {
    const index = this.tabs.findIndex((t) => t.state.id === id);
    const old = this.tabs[index];
    if (!old || old.state.temporary) return;
    if (this.app.recordings.isRecordingTab(old)) {
      this.notify("Stop recording before changing this tab's session.");
      return;
    }
    const focused = this.activeId !== id ? this.captureFocus() : undefined;
    try {
      const replacement = new Tab(
        this,
        old.state.url,
        old.state,
        undefined,
        true,
      );
      replacement.state.id = old.state.id;
      replacement.state.neverSleep = old.state.neverSleep;
      this.tabs[index] = replacement;
      old.destroy();
      this.window.contentView.addChildView(replacement.view);
      this.layout();
      replacement.navigate(old.state.url);
      if (this.activeId === id) this.activate(id);
      replacement.scheduleSleep();
      this.changed();
    } finally {
      this.restoreFocus(focused);
    }
  }
  reopen(): void {
    const list = this.privateMode ? this.closedTabs : this.app.store.closedTabs;
    const tab = list.shift();
    if (tab) {
      this.newTab(resolveInput(tab.url, this.app.store.settings), false, tab);
      if (!this.privateMode) this.app.store.changed("closedTabs");
    }
  }
  pin(id: string): void {
    const tab = this.tabs.find((t) => t.state.id === id);
    if (!tab) return;
    tab.state.pinned = !tab.state.pinned;
    tab.scheduleSleep();
    this.tabs.sort((a, b) => Number(b.state.pinned) - Number(a.state.pinned));
    this.changed();
  }
  mute(id: string): void {
    const tab = this.tabs.find((t) => t.state.id === id);
    if (!tab) return;
    tab.state.muted = !tab.state.muted;
    if (!tab.state.sleeping) tab.contents.setAudioMuted(tab.state.muted);
    this.changed();
  }
  move(id: string, index: number): void {
    const from = this.tabs.findIndex((t) => t.state.id === id);
    if (from < 0) return;
    const [tab] = this.tabs.splice(from, 1);
    this.tabs.splice(Math.min(index, this.tabs.length), 0, tab);
    this.tabs.sort((a, b) => Number(b.state.pinned) - Number(a.state.pinned));
    this.changed();
  }
  layout(): void {
    if (this.window.isDestroyed()) return;
    const [width, height] = this.window.getContentSize();
    const top = this.window.isFullScreen()
      ? this.top
      : Math.min(this.top, height - 80);
    const bounds = {
      x: 0,
      y: Math.max(0, Math.round(top)),
      width,
      height: Math.max(1, height - Math.round(top)),
    };
    for (const tab of this.tabs) {
      if (tab.state.sleeping || tab.contents.isDestroyed()) continue;
      const show =
        tab === this.active &&
        !internalPage(tab.state.url) &&
        !tab.state.error &&
        !tab.contents.isDestroyed();
      const current = tab.view.getBounds();
      if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height)
        tab.view.setBounds(bounds);
      tab.view.setVisible(show);
    }
  }
  changed(persist = true): void {
    if (this.disposing || this.window.isDestroyed()) return;
    if (persist) this.app.saveSession();
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined;
      if (!this.window.isDestroyed())
        this.window.webContents.send("pixel:state", this.state());
    }, 35);
  }
  state(): BrowserState {
    return {
      windowId: this.window.id,
      private: this.privateMode,
      tabs: this.tabs.map((t) => ({ ...t.state, favicon: this.app.faviconImage(t.session, t.state.url) })),
      activeTabId: this.activeId,
      fullscreen: this.window.isFullScreen(),
      maximized: this.window.isMaximized(),
      settings: this.app.store.settings,
      bookmarks: this.app.store.bookmarks,
      folders: this.app.store.folders,
      history: this.privateMode ? [] : this.app.store.history,
      shortcuts: this.app.store.shortcuts,
      downloads: this.app.downloads.list(this.privateMode),
      permissions: this.privateMode ? [] : this.app.store.permissions,
      permissionPrompt: this.permissionPrompt,
      find: this.find,
      defaultBrowser: this.defaultBrowser,
      version: this.app.version,
      electronVersion: process.versions.electron,
      chromiumVersion: process.versions.chrome,
      notice: this.notice,
      video: this.video,
      recording: this.recording,
      profiles: this.app.profiles.state(),
      videoTools: this.app.siteVideo.tools,
      favicons: this.app.favicons.snapshot(this.app.store.shortcuts),
      blocker: this.app.blocker.state(this.active?.session || this.session, this.active?.contents.id, this.active?.state.url || ""),
    };
  }
  notify(message: string): void {
    this.notice = message;
    this.event("notice", message);
    this.changed();
  }
  event(
    type: "focus-address" | "focus-find" | "notice" | "stop-recording",
    message?: string,
  ): void {
    if (!this.window.isDestroyed())
      this.window.webContents.send("pixel:event", { type, message });
  }
  handleKey(event: Electron.Event, input: Electron.Input): void {
    const hit = shortcut(input);
    if (!hit) return;
    event.preventDefault();
    const [action, payload] = hit;
    if (action === "focus-address") {
      this.window.webContents.focus();
      this.event("focus-address");
    } else if (action === "close-active" && this.active)
      this.removeTab(this.active.state.id);
    else if (action === "next-tab" || action === "previous-tab") {
      const index = this.tabs.findIndex((t) => t.state.id === this.activeId);
      this.activate(
        this.tabs[
          (index + (action === "next-tab" ? 1 : -1) + this.tabs.length) %
            this.tabs.length
        ].state.id,
      );
    } else if (action === "number-tab") {
      const n = Number(payload);
      const tab = this.tabs[n === 9 ? this.tabs.length - 1 : n - 1];
      if (tab) this.activate(tab.state.id);
    } else if (action === "escape") {
      if (this.find.visible) {
        this.find.visible = false;
        this.active?.contents.stopFindInPage("clearSelection");
        this.changed();
      } else if (this.window.isFullScreen()) this.window.setFullScreen(false);
      else this.active?.contents.stop();
    } else
      void execute(this, action as Action, payload).catch((e) =>
        this.notify(e.message),
      );
  }
  setWebsiteFullscreen(on: boolean): void {
    this.siteFullscreen = on;
    this.window.setFullScreen(on || this.manualFullscreen);
    this.changed();
  }
  toggleFullscreen(): void {
    this.manualFullscreen = !this.window.isFullScreen();
    this.window.setFullScreen(this.manualFullscreen);
  }
  async external(url: string): Promise<void> {
    if (!externalURLAllowed(url) || this.externalPending || this.disposing || this.window.isDestroyed()) return;
    this.externalPending = true;
    try {
    const result = await dialog.showMessageBox(this.window, {
      type: "question",
      title: "STUPID BROWSER / OPEN APPLICATION",
      message: "Open an external application?",
      detail: url,
      buttons: ["BLOCK", "OPEN"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (result.response === 1 && !this.disposing && !this.window.isDestroyed() && externalURLAllowed(url)) await shell.openExternal(url);
    } finally { this.externalPending = false; }
  }
  saved(): SavedWindow {
    return {
      tabs: this.tabs
        .filter((t) => !t.state.temporary && restorableURL(t.state.url))
        .map((t) => ({
          url: t.state.url,
          pinned: t.state.pinned,
          muted: t.state.muted,
          neverSleep: t.state.neverSleep,
        })),
      activeIndex: Math.max(
        0,
        this.tabs
          .filter((t) => !t.state.temporary && restorableURL(t.state.url))
          .findIndex((t) => t.state.id === this.activeId),
      ),
      bounds: this.window.getNormalBounds(),
      maximized: this.window.isMaximized(),
    };
  }
}
