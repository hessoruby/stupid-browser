import { BrowserWindow, ipcMain, session, app } from "electron";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { BrowserLock } from "./browser-lock";

export class LockClosed extends Error {}

export async function unlockBrowser(lock: BrowserLock, root: string): Promise<() => void> {
  if (!lock.enabled) return () => {};
  const isolated = session.fromPartition("pixel-unlock-" + randomUUID(), { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
  await isolated.protocol.handle("pixel-app", async request => {
    const files: Record<string, string> = { "/unlock.html": "text/html", "/unlock.js": "text/javascript", "/unlock.css": "text/css" };
    const url = new URL(request.url);
    if (url.host !== "lock" || url.username || url.password || url.search || url.hash || request.method !== "GET" || !Object.hasOwn(files, url.pathname))
      return new Response("Not found", { status: 404 });
    try {
      return new Response(await readFile(join(root, "dist/renderer", url.pathname.slice(1))), {
        headers: { "Content-Type": files[url.pathname], "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "X-Content-Type-Options": "nosniff" },
      });
    } catch { return new Response("Lock resource unavailable", { status: 503 }); }
  });
  const window = new BrowserWindow({
    width: 1200, height: 800, minWidth: 320, minHeight: 300, backgroundColor: "#ffffff", frame: false, show: false,
    webPreferences: { session: isolated, preload: join(root, "dist/preload/unlock.js"), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.webContents.on("will-redirect", event => event.preventDefault());
  window.webContents.on("render-process-gone", () => app.quit());
  return new Promise<() => void>((resolve, reject) => {
    let unlocked = false;
    const handler = async (event: Electron.IpcMainInvokeEvent, password: unknown) => {
      if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
          event.senderFrame?.url !== "pixel-app://lock/unlock.html" || typeof password !== "string" || password.length > 256 || password.includes("\0"))
        return false;
      const accepted = await lock.authenticate(password);
      if (accepted && !unlocked) {
        unlocked = true;
        window.hide();
        ipcMain.removeHandler("pixel:unlock");
        resolve(() => { if (!window.isDestroyed()) window.destroy(); });
      } else if (lock.exhausted) app.quit();
      return accepted;
    };
    ipcMain.handle("pixel:unlock", handler);
    window.once("closed", () => {
      ipcMain.removeHandler("pixel:unlock");
      if (!unlocked) { reject(new LockClosed("Browser remained locked.")); app.quit(); }
    });
    window.once("ready-to-show", () => { window.show(); window.focus(); });
    void window.loadURL("pixel-app://lock/unlock.html").catch(() => {
      reject(new Error("Browser lock could not load.")); app.quit();
    });
  });
}
