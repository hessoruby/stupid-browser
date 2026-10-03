import { app, session, ipcMain, protocol, webContents } from "electron";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { ProfileController } from "./profiles/controller";
import { FaviconCache } from "./favicons/cache";
import { RecordingManager } from "./recordings/manager";
import { Store } from "./storage/store";
import { DownloadManager } from "./downloads/manager";
import { VideoManager } from "./downloads/video";
import { SiteVideoManager } from "./downloads/site-video";
import { PermissionManager } from "./permissions/manager";
import { PixelWindow } from "./windows/browser-window";
import { execute } from "./ipc/actions";
import { validateAction } from "../shared/validation";
import { isDefaultBrowser } from "./system/linux";
import type { SavedWindow } from "../shared/types";
import { internalPage, isWebURL, websiteRequestAllowed } from "../shared/urls";
import { BlockerManager } from "./blocker/manager";
export class PixelApplication {
  readonly store: Store;
  readonly downloads: DownloadManager;
  readonly video = new VideoManager();
  readonly siteVideo: SiteVideoManager;
  readonly recordings: RecordingManager;
  readonly favicons: FaviconCache;
  private readonly isolatedFavicons = new WeakMap<Electron.Session, FaviconCache>();
  readonly uploads = new Map<number, Set<number>>();
  readonly permissions: PermissionManager;
  readonly blocker: BlockerManager;
  readonly uiSession: Electron.Session;
  readonly normalSession: Electron.Session;
  readonly version = app.getVersion();
  windows: PixelWindow[] = [];
  private privateSession?: Electron.Session;
  private saveTimer?: NodeJS.Timeout;
  quitting = false;
  constructor(
    readonly root: string,
    readonly profiles: ProfileController,
  ) {
    this.store = new Store(
      join(app.getPath("userData"), "browser"),
      app.getPath("downloads") === app.getPath("home")
        ? join(app.getPath("home"), "Downloads")
        : app.getPath("downloads"),
    );
    this.store.onSaveError = message => this.windows.filter(window => !window.disposing && !window.window.isDestroyed()).forEach(window => window.notify(message));
    this.uiSession = session.fromPartition("pixel-ui");
    this.normalSession = session.fromPartition("persist:pixel-web");
    this.blocker = new BlockerManager(this.store, this.normalSession, join(app.getPath("userData"), "browser"), root, () => this.broadcast(false));
    const ua = this.normalSession
      .getUserAgent()
      .replace(/\sElectron\/\S+/, "")
      .replace(/\spixel-browser\/\S+/i, "");
    this.normalSession.setUserAgent(ua);
    this.downloads = new DownloadManager(
      this.store,
      () => this.broadcast(),
      (message, privateMode) => this.windows.filter(w => w.privateMode === privateMode).forEach((w) => w.notify(message)),
    );
    this.siteVideo = new SiteVideoManager(this.downloads, () =>
      this.broadcast(),
    );
    this.recordings = new RecordingManager(() => this.windows);
    this.favicons = new FaviconCache(
      join(app.getPath("userData"), "browser/favicons.json"),
      () => this.broadcast(),
    );
    void this.favicons.ensureShortcuts(this.store.shortcuts);
    this.permissions = new PermissionManager(this.store, (wc, prompt) => {
      const owner = this.windows.find((w) =>
        w.tabs.some((t) => t.contents.id === wc.id),
      );
      if (owner) {
        owner.permissionPrompt = prompt;
        owner.changed();
      }
    }, wc => this.windows.some(w => !w.disposing && w.tabs.some(t => t.contents === wc && !t.state.sleeping && !t.state.error && !internalPage(t.state.url))));
    this.configureSession(this.normalSession, false);
    this.recordings.attach(this.uiSession);
    this.uiSession.protocol.handle("pixel-app", async (request) => {
      const url = new URL(request.url);
      const files: Record<string, string> = {
        "/index.html": "text/html; charset=utf-8",
        "/browser.js": "text/javascript; charset=utf-8",
        "/browser.css": "text/css; charset=utf-8",
        "/stupid-browser-newtab.png": "image/png",
      };
      if (
        url.protocol !== "pixel-app:" || url.host !== "ui" || url.username || url.password || url.search || url.hash ||
        !Object.hasOwn(files, url.pathname) ||
        request.method !== "GET"
      )
        return new Response("Not found", { status: 404 });
      try { return new Response(
        await readFile(join(root, "dist/renderer", url.pathname.slice(1))),
        {
          headers: {
            "Content-Type": files[url.pathname],
            "Content-Security-Policy":
              "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'none'; img-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          },
        },
      ); } catch { console.error("Browser interface resource unavailable."); return new Response("Resource unavailable", {status:503}); }
    });
    ipcMain.handle(
      "pixel:action",
      async (event, action: unknown, payload: unknown) => {
        try {
        const owner = this.windows.find(
          (w) => w.window.webContents === event.sender,
        );
        if (
          !owner || owner.disposing || owner.window.isDestroyed() || event.sender.isDestroyed() ||
          !event.senderFrame || event.senderFrame.isDestroyed() ||
          event.senderFrame !== event.sender.mainFrame ||
          event.senderFrame.url !== "pixel-app://ui/index.html"
        )
          throw new Error("Untrusted browser IPC sender.");
        validateAction(action, payload);
        return { ok: true, value: await execute(owner, action, payload) };
        } catch (error) {
          return {ok:false,error: error instanceof Error ? error.message.slice(0, 8192) : "Browser action failed."};
        }
      },
    );
  }
  configureSession(
    ses: Electron.Session,
    privateMode: boolean,
    temporary = false,
    visibleInPrivate = privateMode,
  ): void {
    this.blocker.attachSession(ses);
    this.downloads.attach(ses, privateMode, temporary, visibleInPrivate);
    this.permissions.attach(ses, privateMode);
    ses.setUserAgent(this.normalSession.getUserAgent());
    ses.webRequest.onBeforeRequest((details, callback) => {
      if (details.webContentsId !== undefined && details.uploadData?.length) {
        const pending =
          this.uploads.get(details.webContentsId) || new Set<number>();
        pending.add(details.id);
        this.uploads.set(details.webContentsId, pending);
      }
      let allowed = websiteRequestAllowed(details.url);
      if (!allowed) {
        const tools = details.webContentsId !== undefined && this.windows.some(window =>
          !window.window.isDestroyed() && (window.window.webContents.devToolsWebContents?.id === details.webContentsId ||
          window.tabs.some(tab => !tab.contents.isDestroyed() && tab.contents.devToolsWebContents?.id === details.webContentsId)));
        const frontend = details.webContentsId !== undefined && webContents.fromId(details.webContentsId)?.getType() === "remote" && new URL(details.url).protocol === "devtools:";
        allowed = !!tools || frontend;
      }
      callback({ cancel: !allowed || this.blocker.block(ses, details) });
    });
    const completed = (
      details:
        | Electron.OnCompletedListenerDetails
        | Electron.OnErrorOccurredListenerDetails,
    ) => {
      if (details.webContentsId === undefined) return;
      const pending = this.uploads.get(details.webContentsId);
      pending?.delete(details.id);
      if (!pending?.size) this.uploads.delete(details.webContentsId);
    };
    ses.webRequest.onCompleted(completed);
    ses.webRequest.onErrorOccurred(completed);
    ses.webRequest.onHeadersReceived((details, callback) => {
      this.video.record(details);
      callback({});
    });
  }
  tempSession(privateWindow = false): Electron.Session {
    const ses = session.fromPartition("pixel-temp-" + randomUUID(), {
      cache: false,
    });
    this.configureSession(ses, true, true, privateWindow);
    return ses;
  }
  async disposeTempSession(ses: Electron.Session): Promise<void> {
    this.blocker.forgetSession(ses);
    this.isolatedFavicons.get(ses)?.close();
    this.isolatedFavicons.delete(ses);
    this.permissions.forgetPrivate(ses);
    this.downloads.forgetTemporary(ses);
    await ses.clearStorageData();
    await ses.clearCache();
    await ses.closeAllConnections();
  }
  observeFavicon(ses: Electron.Session, url: string, source: string): void {
    let cache = this.favicons;
    if (ses !== this.normalSession) {
      cache = this.isolatedFavicons.get(ses)!;
      if (!cache) { cache = new FaviconCache(undefined, () => this.broadcast()); this.isolatedFavicons.set(ses, cache); }
    }
    void cache.observe(url, source).catch(() => console.warn("Favicon update unavailable."));
  }
  faviconImage(ses: Electron.Session, url: string): string {
    return (ses === this.normalSession ? this.favicons : this.isolatedFavicons.get(ses))?.image(url) || "";
  }
  createWindow(
    privateMode = false,
    urls: string[] = [],
    saved?: SavedWindow,
    inheritedSession?: Electron.Session,
  ): PixelWindow {
    if (this.quitting || this.windows.length >= 20) throw new Error("This browser cannot open more windows.");
    let ses = this.normalSession;
    if (privateMode) {
      if (!this.privateSession) {
        this.privateSession = session.fromPartition(
          "pixel-private-" + randomUUID(),
          { cache: false },
        );
        this.configureSession(this.privateSession, true);
      }
      ses = inheritedSession || this.privateSession;
    }
    const window = new PixelWindow(this, privateMode, ses, urls, saved);
    this.windows.push(window);
    void isDefaultBrowser().then((result) => {
      if (window.disposing || window.window.isDestroyed()) return;
      window.defaultBrowser = result;
      window.changed();
    });
    for (const warning of this.store.warnings) window.notify(warning);
    return window;
  }
  broadcast(persist = true): void {
    this.windows.forEach((w) => w.changed(persist));
  }
  saveSession(): void {
    if (this.quitting) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.captureSession();
    }, 150);
    this.saveTimer.unref();
  }
  captureSession(): void {
    const windows = this.windows
      .filter((w) => !w.privateMode && !w.window.isDestroyed())
      .map((w) => w.saved())
      .filter((w) => w.tabs.length > 0);
    if (windows.length || this.windows.some((w) => !w.privateMode))
      this.store.windows = windows;
    this.store.changed("windows");
  }
  windowClosed(window: PixelWindow): void {
    this.windows = this.windows.filter((w) => w !== window);
    if (!this.windows.some((w) => w.privateMode) && this.privateSession) {
      this.downloads.forgetPrivate();
      this.permissions.forgetPrivate(this.privateSession);
      const ses = this.privateSession;
      this.blocker.forgetSession(ses);
      this.isolatedFavicons.get(ses)?.close();
      this.isolatedFavicons.delete(ses);
      this.privateSession = undefined;
      void ses
        .clearStorageData()
        .then(() => ses.clearCache())
        .then(() => ses.closeAllConnections())
        .catch(console.error);
    }
    if (this.windows.length) this.saveSession();
  }
  openExternalURLs(urls: string[]): void {
    if (this.quitting) return;
    urls = urls.filter(isWebURL).slice(0, 50);
    if (!urls.length) return;
    const target = this.windows.find((w) => !w.privateMode && !w.disposing && !w.window.isDestroyed());
    if (target) {
      const capacity = Math.max(0, 200 - target.tabs.length);
      try {
        for (const url of urls.slice(0, capacity)) target.newTab(url);
        if (urls.length > capacity) target.notify("Some links could not open because this window has reached its tab limit.");
        if (!target.window.isDestroyed()) {
          target.window.show();
          target.window.focus();
        }
      } catch {
        if (!target.disposing && !target.window.isDestroyed()) target.notify("External links could not all be opened. Try again in another window.");
      }
    } else {
      try { this.createWindow(false, urls); }
      catch { console.warn("External links could not open a browser window."); }
    }
  }
  flush(): void {
    this.blocker.close();
    this.siteVideo.shutdown();
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.captureSession();
    this.quitting = true;
    this.store.flush(false);
  }
}
