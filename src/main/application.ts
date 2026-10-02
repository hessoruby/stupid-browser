import { app, session, ipcMain, protocol } from "electron";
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
export class PixelApplication {
  readonly store: Store;
  readonly downloads: DownloadManager;
  readonly video = new VideoManager();
  readonly siteVideo: SiteVideoManager;
  readonly recordings: RecordingManager;
  readonly favicons: FaviconCache;
  readonly uploads = new Map<number, Set<number>>();
  readonly permissions: PermissionManager;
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
    this.uiSession = session.fromPartition("pixel-ui");
    this.normalSession = session.fromPartition("persist:pixel-web");
    const ua = this.normalSession
      .getUserAgent()
      .replace(/\sElectron\/\S+/, "")
      .replace(/\spixel-browser\/\S+/i, "");
    this.normalSession.setUserAgent(ua);
    this.downloads = new DownloadManager(
      this.store,
      () => this.broadcast(),
      (message) => this.windows.forEach((w) => w.notify(message)),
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
    });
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
        url.host !== "ui" ||
        !Object.hasOwn(files, url.pathname) ||
        request.method !== "GET"
      )
        return new Response("Not found", { status: 404 });
      return new Response(
        await readFile(join(root, "dist/renderer", url.pathname.slice(1))),
        {
          headers: {
            "Content-Type": files[url.pathname],
            "Content-Security-Policy":
              "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          },
        },
      );
    });
    ipcMain.handle(
      "pixel:action",
      async (event, action: unknown, payload: unknown) => {
        const owner = this.windows.find(
          (w) => w.window.webContents === event.sender,
        );
        if (
          !owner ||
          event.senderFrame !== event.sender.mainFrame ||
          event.senderFrame.url !== "pixel-app://ui/index.html"
        )
          throw new Error("Untrusted browser IPC sender.");
        validateAction(action, payload);
        return execute(owner, action, payload);
      },
    );
  }
  configureSession(
    ses: Electron.Session,
    privateMode: boolean,
    temporary = false,
  ): void {
    this.downloads.attach(ses, privateMode, temporary);
    this.permissions.attach(ses, privateMode);
    ses.setUserAgent(this.normalSession.getUserAgent());
    ses.webRequest.onBeforeRequest((details, callback) => {
      if (details.webContentsId !== undefined && details.uploadData?.length) {
        const pending =
          this.uploads.get(details.webContentsId) || new Set<number>();
        pending.add(details.id);
        this.uploads.set(details.webContentsId, pending);
      }
      callback({ cancel: /^(?:pixel-app|file):/.test(details.url) });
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
  tempSession(): Electron.Session {
    const ses = session.fromPartition("pixel-temp-" + randomUUID(), {
      cache: false,
    });
    this.configureSession(ses, true, true);
    return ses;
  }
  async disposeTempSession(ses: Electron.Session): Promise<void> {
    await ses.clearStorageData();
    await ses.clearCache();
    await ses.closeAllConnections();
  }
  createWindow(
    privateMode = false,
    urls: string[] = [],
    saved?: SavedWindow,
    inheritedSession?: Electron.Session,
  ): PixelWindow {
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
      window.defaultBrowser = result;
      window.changed();
    });
    for (const warning of this.store.warnings) window.notify(warning);
    return window;
  }
  broadcast(): void {
    this.windows.forEach((w) => w.changed());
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
      this.privateSession = undefined;
      void ses
        .clearStorageData()
        .then(() => ses.clearCache())
        .catch(console.error);
    }
    if (this.windows.length) this.saveSession();
  }
  openExternalURLs(urls: string[]): void {
    const target = this.windows.find((w) => !w.privateMode);
    if (target) {
      urls.forEach((url) => target.newTab(url));
      target.window.show();
      target.window.focus();
    } else this.createWindow(false, urls);
  }
  flush(): void {
    this.siteVideo.shutdown();
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.captureSession();
    this.quitting = true;
    this.store.flush();
  }
}
