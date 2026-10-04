import { app, dialog } from "electron";
import { randomUUID } from "node:crypto";
import type { Action, ActionPayloads } from "../../shared/types";
import {
  resolveInput,
  shortcutURL,
  isWebURL,
  internalPage,
  externalURLAllowed,
} from "../../shared/urls";
import type { PixelWindow } from "../windows/browser-window";
import { savePage, tabContextMenu } from "../tabs/context-menu";
import { isDefaultBrowser, setDefaultBrowser } from "../system/linux";
export async function execute(
  owner: PixelWindow,
  action: Action,
  payload: unknown,
): Promise<unknown> {
  const store = owner.app.store;
  const tab = owner.active;
  const wc = tab?.contents;
  const data = <K extends Action>(_key: K): ActionPayloads[K] =>
    payload as ActionPayloads[K];
  const changed = () => owner.app.broadcast();
  switch (action) {
    case "state:get":
      return owner.state();
    case "tab:new": {
      const p = data(action);
      owner.newTab(
        p.url ? resolveInput(p.url, store.settings) : "pixel://newtab",
        p.background,
        undefined,
        undefined,
        false,
        !!p.temporary,
      );
      break;
    }
    case "tab:temp":
      owner.makeTemporary(data(action).id);
      break;
    case "tab:sleep":
      await owner.tabs.find((t) => t.state.id === data(action).id)?.sleep();
      break;
    case "tab:wake":
      owner.tabs.find((t) => t.state.id === data(action).id)?.wake();
      break;
    case "tab:never-sleep": {
      const target = owner.tabs.find((t) => t.state.id === data(action).id);
      if (target) {
        target.state.neverSleep = !target.state.neverSleep;
        target.scheduleSleep();
        owner.changed();
      }
      break;
    }
    case "tab:close":
      owner.removeTab(data(action).id);
      break;
    case "tab:activate":
      owner.activate(data(action).id);
      break;
    case "tab:duplicate": {
      const t = owner.tabs.find((t) => t.state.id === data(action).id);
      if (t)
        owner.newTab(
          t.state.url,
          false,
          t.state,
          undefined,
          false,
          t.state.temporary,
        );
      break;
    }
    case "tab:pin":
      owner.pin(data(action).id);
      break;
    case "tab:mute":
      owner.mute(data(action).id);
      break;
    case "tab:move":
      owner.move(data(action).id, data(action).index);
      break;
    case "tab:reopen":
      owner.reopen();
      break;
    case "navigate": {
      const p = data(action);
      if (externalURLAllowed(p.input)) await owner.external(p.input);
      else tab?.navigate(resolveInput(p.input, store.settings), true);
      break;
    }
    case "back":
      tab?.back();
      break;
    case "forward":
      if (wc?.navigationHistory.canGoForward())
        wc.navigationHistory.goForward();
      break;
    case "reload":
      if (tab) {
        if (tab.state.error) tab.navigate(tab.state.url);
        else if (!internalPage(tab.state.url)) {
          if (data(action)?.hard) wc?.reloadIgnoringCache();
          else wc?.reload();
        }
      }
      break;
    case "stop":
      wc?.stop();
      break;
    case "home":
      tab?.navigate(resolveInput(store.settings.homepage, store.settings));
      break;
    case "window:new": {
      const p = data(action);
      owner.app.createWindow(
        p.private ?? owner.privateMode,
        p.url ? [resolveInput(p.url, store.settings)] : [],
      );
      break;
    }
    case "window:minimize":
      owner.window.minimize();
      break;
    case "window:maximize":
      if (owner.window.isMaximized()) owner.window.unmaximize();
      else owner.window.maximize();
      break;
    case "window:close":
      owner.window.close();
      break;
    case "fullscreen":
      owner.toggleFullscreen();
      break;
    case "exit":
      app.quit();
      break;
    case "layout":
      owner.top = data(action).top;
      owner.layout();
      return;
    case "focus:page":
      wc?.focus();
      return;
    case "bookmark:toggle":
      if (tab && isWebURL(tab.state.url)) {
        const existing = store.bookmarks.find((b) => b.url === tab.state.url);
        if (!existing && store.bookmarks.length >= 10000) throw new Error("The bookmark limit is 10000.");
        if (existing)
          store.bookmarks = store.bookmarks.filter((b) => b.id !== existing.id);
        else
          store.bookmarks.push({
            id: randomUUID(),
            title: tab.state.title,
            url: tab.state.url,
            folderId: null,
            createdAt: Date.now(),
          });
        store.changed("bookmarks");
        changed();
      }
      break;
    case "bookmark:save": {
      const p = data(action);
      const url = resolveInput(p.url, store.settings);
      if (!isWebURL(url)) throw new Error("Bookmarks require an HTTP(S) URL.");
      if (!p.title.trim()) throw new Error("Enter a bookmark title.");
      if (p.folderId && !store.folders.some((f) => f.id === p.folderId))
        throw new Error("Folder not found.");
      const existing = store.bookmarks.find((b) => b.id === p.id);
      if (!existing && store.bookmarks.length >= 10000) throw new Error("The bookmark limit is 10000.");
      if (p.id && !existing) throw new Error("Bookmark not found.");
      if (existing)
        Object.assign(existing, {
          title: p.title.trim(),
          url,
          folderId: p.folderId,
        });
      else
        store.bookmarks.push({
          id: randomUUID(),
          title: p.title.trim(),
          url,
          folderId: p.folderId,
          createdAt: Date.now(),
        });
      store.changed("bookmarks");
      changed();
      break;
    }
    case "bookmark:remove":
      store.bookmarks = store.bookmarks.filter((b) => b.id !== data(action).id);
      store.changed("bookmarks");
      changed();
      break;
    case "folder:save": {
      const p = data(action);
      if (!p.title.trim()) throw new Error("Enter a folder name.");
      const existing = store.folders.find((f) => f.id === p.id);
      if (!existing && store.folders.length >= 1000) throw new Error("The folder limit is 1000.");
      if (existing) existing.title = p.title.trim();
      else store.folders.push({ id: randomUUID(), title: p.title.trim() });
      store.changed("folders");
      changed();
      break;
    }
    case "folder:remove": {
      const id = data(action).id;
      store.folders = store.folders.filter((f) => f.id !== id);
      store.bookmarks.forEach((b) => {
        if (b.folderId === id) b.folderId = null;
      });
      store.changed("folders", "bookmarks");
      changed();
      break;
    }
    case "folder:open":
      store.bookmarks
        .filter((b) => b.folderId === data(action).id)
        .slice(0, 100)
        .forEach((b) =>
          owner.newTab(resolveInput(b.url, store.settings), true),
        );
      break;
    case "history:remove":
      if (!owner.privateMode) {
        store.history = store.history.filter(
          (h) => !data(action).ids.includes(h.id),
        );
        store.changed("history");
        changed();
      }
      break;
    case "data:clear": {
      const p = data(action);
      if (p.history && !owner.privateMode) {
        store.clearHistory();
        store.closedTabs = [];
        store.windows = [];
        store.changed("closedTabs", "windows");
      }
      if (p.cookies) await owner.session.clearStorageData();
      if (p.cache) await owner.session.clearCache();
      if (p.permissions) {
        if (!owner.privateMode) {
          store.permissions = [];
          store.changed("permissions");
        }
        owner.app.permissions.reset(owner.session);
      }
      owner.notify("Selected browsing data cleared.");
      changed();
      break;
    }
    case "shortcut:save": {
      const p = data(action);
      const url = shortcutURL(p.url);
      if (
        !isWebURL(url) ||
        !p.title.trim() ||
        !p.url.trim() ||
        p.title.trim().length > 80
      )
        throw new Error("Enter a name and HTTP(S) shortcut URL.");
      if (!p.id && store.shortcuts.some((s) => s.url === url))
        throw new Error("That shortcut already exists.");
      const existing = store.shortcuts.find((s) => s.id === p.id);
      if (!existing && store.shortcuts.length >= 128) throw new Error("The shortcut limit is 128.");
      if (p.id && !existing) throw new Error("Shortcut not found.");
      if (existing) {
        if (existing.url !== url) owner.app.favicons.invalidate(url);
        Object.assign(existing, { title: p.title.trim(), url });
      } else
        store.shortcuts.push({ id: randomUUID(), title: p.title.trim(), url });
      store.changed("shortcuts");
      void owner.app.favicons.ensureShortcuts(store.shortcuts);
      changed();
      break;
    }
    case "shortcut:remove":
      store.shortcuts = store.shortcuts.filter((s) => s.id !== data(action).id);
      store.changed("shortcuts");
      changed();
      break;
    case "shortcut:move": {
      const p = data(action),
        index = store.shortcuts.findIndex((s) => s.id === p.id);
      if (index >= 0) {
        const [s] = store.shortcuts.splice(index, 1);
        store.shortcuts.splice(Math.min(p.index, store.shortcuts.length), 0, s);
        store.changed("shortcuts");
        changed();
      }
      break;
    }
    case "settings:save":
      store.updateSettings(data(action));
      owner.app.windows.forEach((w) =>
        w.tabs.forEach((t) => t.scheduleSleep()),
      );
      changed();
      break;
    case "downloads:choose-path": {
      const result = await dialog.showOpenDialog(owner.window, {
        properties: ["openDirectory", "createDirectory"],
        defaultPath: store.settings.downloadPath,
      });
      if (!result.canceled) {
        store.updateSettings({ downloadPath: result.filePaths[0] });
        changed();
      }
      return result.filePaths[0];
    }
    case "download:action":
      if (data(action).action === "retry") {
        const record = owner.app.downloads
          .list(owner.privateMode)
          .find((d) => d.id === data(action).id);
        if (record?.engine === "yt-dlp") {
          owner.app.siteVideo.start(
            {
              id: record.id,
              url: record.url,
              title: record.name,
              detail: "",
              engine: "yt-dlp",
              format: record.format,
            },
            store.settings.downloadPath,
            owner.privateMode,
            owner.tabs.some((t) => t.state.id === record.tabId)
              ? record.tabId
              : owner.activeId,
            !!record.temporary,
            owner.privateMode,
            owner.app.downloads.sourceSession(record.id, owner.session),
          );
          break;
        }
      }
      await owner.app.downloads.action(
        data(action).id,
        data(action).action,
        owner.session,
        owner.privateMode,
      );
      break;
    case "downloads:clear":
      owner.app.downloads.clear(owner.privateMode);
      break;
    case "permission:reply":
      owner.app.permissions.reply(
        owner.tabs.map((t) => t.contents.id),
        data(action),
      );
      changed();
      break;
    case "permission:remove": {
      const p = data(action);
      if (!owner.privateMode) {
        store.permissions = store.permissions.filter(
          (r) => r.origin !== p.origin || r.permission !== p.permission,
        );
        store.changed("permissions");
      }
      owner.app.permissions.reset(owner.session, p.origin);
      changed();
      break;
    }
    case "find:show":
      if (tab && !internalPage(tab.state.url)) {
        owner.find.visible = true;
        owner.window.webContents.focus();
        owner.event("focus-find");
      }
      break;
    case "find:query": {
      const p = data(action);
      owner.find.query = p.query;
      if (wc) {
        if (p.query)
          wc.findInPage(p.query, {
            forward: p.forward,
            findNext: !p.next,
            matchCase: p.matchCase,
          });
        else {
          wc.stopFindInPage("clearSelection");
          owner.find.active = 0;
          owner.find.matches = 0;
        }
      }
      break;
    }
    case "find:close":
      owner.find.visible = false;
      wc?.stopFindInPage("clearSelection");
      wc?.focus();
      break;
    case "zoom":
      if (tab && wc && !internalPage(tab.state.url)) {
        const direction = data(action).direction;
        const factor =
          direction === "reset"
            ? 1
            : Math.max(
                0.25,
                Math.min(
                  5,
                  Math.round(
                    (wc.getZoomFactor() + (direction === "in" ? 0.1 : -0.1)) *
                      100,
                  ) / 100,
                ),
              );
        wc.setZoomFactor(factor);
        tab.state.zoom = factor;
        if (!owner.privateMode && !tab.state.temporary && tab.domain()) {
          store.zoom[tab.domain()] = factor;
          store.zoom = Object.fromEntries(Object.entries(store.zoom).slice(-2000));
          store.changed("zoom");
        }
      }
      break;
    case "print":
      if (wc && !internalPage(tab?.state.url || ""))
        wc.print({}, (success, error) => {
          if (!success && error !== "cancelled")
            owner.notify("Print: " + error);
        });
      else owner.window.webContents.print({});
      break;
    case "devtools":
      if (wc && !internalPage(tab?.state.url || "")) {
        if (wc.isDevToolsOpened()) wc.closeDevTools();
        else wc.openDevTools({ mode: "detach" });
      } else owner.window.webContents.openDevTools({ mode: "detach" });
      break;
    case "source":
      if (tab && isWebURL(tab.state.url))
        owner.newTab(
          "view-source:" + tab.state.url,
          false,
          undefined,
          undefined,
          false,
          tab.state.temporary,
        );
      break;
    case "save-page":
      if (tab) await savePage(owner, tab);
      break;
    case "default:set":
      await setDefaultBrowser();
      owner.defaultBrowser = await isDefaultBrowser();
      owner.notify("STUPID BROWSER is now your default browser.");
      changed();
      break;
    case "default:check":
      owner.defaultBrowser = await isDefaultBrowser();
      break;
    case "tab:context":
      tabContextMenu(owner, data(action).id);
      break;
    case "profiles:refresh":
      owner.app.profiles.refresh();
      owner.app.broadcast();
      return;
    case "profiles:create":
      await owner.app.profiles.create(
        owner,
        data(action).username,
        data(action).password,
      );
      owner.app.broadcast();
      return;
    case "profiles:open":
      await owner.app.profiles.open(
        owner,
        data(action).id,
        data(action).password,
      );
      return;
    case "profiles:delete": {
      const { id, password } = data(action);
      if (id === owner.app.profiles.currentId) throw new Error("Close this profile before deleting it.");
      await owner.app.profiles.registry.authenticate(id, password);
      const profile = owner.app.profiles.registry.list().find(profile => profile.id === id);
      if (!profile || id === "default") throw new Error("This profile cannot be deleted here.");
      const confirmation = await dialog.showMessageBox(owner.window, {
        type: "warning", title: "Delete profile", message: `Delete ${profile.username} and its saved browser data?`,
        buttons: ["CANCEL", "DELETE PROFILE"], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (confirmation.response === 1) await owner.app.profiles.registry.remove(id, password);
      owner.app.broadcast();
      return;
    }
    case "blocker:configure":
      await owner.app.blocker.configure(tab?.session || owner.session, data(action));
      return;
    case "blocker:site":
      if (!tab || !isWebURL(tab.state.url) || tab.state.error || tab.state.sleeping) throw new Error("Open a website before changing its blocker exception.");
      owner.app.blocker.setSite(tab.session, tab.state.url, data(action).disabled);
      tab.contents.reload();
      return;
    case "blocker:remove-exception":
      owner.app.blocker.removeException(tab?.session || owner.session, data(action).hostname);
      return;
    case "blocker:update":
      await owner.app.blocker.update();
      return;
    case "profiles:logout":
      owner.app.profiles.logout();
      app.quit();
      return;
    case "recording:prepare":
      if (owner.app.siteVideo.tools.updating)
        throw new Error("Wait for the video helper update to finish before recording.");
      return owner.app.recordings.prepare(owner);
    case "recording:native-start":
      await owner.app.recordings.tab.start(owner, data(action).id);
      return;
    case "recording:native-stop":
      await owner.app.recordings.tab.stop(owner, data(action).id);
      return;
    case "recording:begin":
      owner.app.recordings.begin(owner, data(action).id);
      break;
    case "recording:frame":
      return owner.app.recordings.tab.frame(owner, data(action).id);
    case "recording:chunk":
      await owner.app.recordings.append(
        owner,
        data(action).id,
        data(action).data,
      );
      return;
    case "recording:finish":
      await owner.app.recordings.finish(
        owner,
        data(action).id,
        data(action).error,
      );
      return;
    case "recording:reveal":
      await owner.app.recordings.reveal();
      return;
    case "video:helper-update":
      if (owner.app.recordings.active)
        throw new Error("Stop recording before updating the video helper.");
      await owner.app.siteVideo.updateHelper();
      return;
    case "video:inspect":
      if (tab && wc && !internalPage(tab.state.url)) {
        const id = tab.state.id;
        const pageURL = wc.getURL();
        const scan = (owner.video = {
          visible: true,
          resources: [],
          message: "Checking this page for downloadable video…",
        });
        owner.changed();
        let resources: typeof owner.video.resources = [];
        let failure = "";
        try { resources = await owner.app.video.inspect(wc); } catch (error) { failure = error instanceof Error ? error.message : "Video scan failed."; }
        const hostname = new URL(pageURL).hostname;
        if (
          !resources.length ||
          /(^|\.)(youtube\.com|youtu\.be)$/.test(hostname)
        ) {
          try {
            resources = await owner.app.siteVideo.inspect(pageURL);
          } catch (error) {
            failure = error instanceof Error ? error.message : String(error);
          }
        }
        if (
          owner.activeId !== id ||
          wc.isDestroyed() ||
          wc.getURL() !== pageURL ||
          owner.video !== scan ||
          !scan.visible
        )
          return;
        owner.video = {
          visible: true,
          resources,
          message: resources.length
            ? "Choose a quality. Progress appears in Downloads."
            : failure || "No downloadable video found on this page.",
        };
      } else
        owner.video = {
          visible: true,
          resources: [],
          message:
            "Open a website containing a video, start playback, then press Download Video.",
        };
      break;
    case "video:close":
      owner.video.visible = false;
      break;
    case "video:download": {
      const resource = owner.video.resources.find(
        (v) => v.id === data(action).id,
      );
      if (!resource || !wc || !isWebURL(resource.url))
        throw new Error("Video source is unavailable. Scan this page again.");
      if (resource.engine === "yt-dlp") {
        let directory = store.settings.downloadPath;
        if (store.settings.askDownloadLocation) {
          const result = await dialog.showOpenDialog(owner.window, {
            title: "Save video in folder",
            defaultPath: directory,
            properties: ["openDirectory", "createDirectory"],
          });
          if (result.canceled) return;
          directory = result.filePaths[0];
        }
        owner.app.siteVideo.start(
          resource,
          directory,
          owner.privateMode,
          tab?.state.id,
          !!tab?.state.temporary,
          owner.privateMode,
          tab?.session,
        );
      } else wc.downloadURL(resource.url, { headers: { Referer: wc.getURL() } });
      owner.notify("Video download started. Open Downloads to track it.");
      break;
    }
  }
  owner.changed();
  return undefined;
}
