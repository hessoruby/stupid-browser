import { WebContentsView } from "electron";
import { faviconBytesAllowed, cachedFaviconAllowed } from "./image";

export class FaviconDecoder {
  private contents?: Electron.WebContents;
  private ready?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private idle?: NodeJS.Timeout;
  constructor(private session: Electron.Session) {}
  decode(bytes: Buffer): Promise<string> {
    const type = faviconBytesAllowed(bytes);
    if (!type) return Promise.resolve("");
    const task = this.queue.then(async () => {
      if (this.idle) clearTimeout(this.idle);
      if (!this.contents || this.contents.isDestroyed()) {
        this.contents = new WebContentsView({webPreferences:{session:this.session,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false}}).webContents;
        this.contents.setWindowOpenHandler(() => ({ action: "deny" }));
        this.contents.on("will-navigate", event => event.preventDefault());
        this.ready = this.contents.loadURL("data:text/html," + encodeURIComponent('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; script-src \'none\'; style-src \'none\'; base-uri \'none\'">')).then(() => {});
      }
      const wc = this.contents;
      let timer: NodeJS.Timeout | undefined;
      try {
        await this.ready;
        const source = `data:image/${type};base64,` + bytes.toString("base64");
        const image: unknown = await Promise.race([
          wc.executeJavaScriptInIsolatedWorld(1001, [{code:`(async () => { const image = new Image(); image.src = ${JSON.stringify(source)}; await image.decode(); if(!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 2048 || image.naturalHeight > 2048) return ''; const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32; canvas.getContext('2d').drawImage(image,0,0,32,32); return canvas.toDataURL('image/png'); })()`}]),
          new Promise<never>((_,reject) => {timer=setTimeout(() => reject(new Error("Favicon decoder timeout.")),2000);}),
        ]);
        return cachedFaviconAllowed(image) ? image : "";
      } catch {
        if (!wc.isDestroyed()) wc.close({waitForBeforeUnload:false});
        return "";
      } finally {
        if (timer) clearTimeout(timer);
        this.idle = setTimeout(() => this.close(), 3000);
        this.idle.unref();
      }
    });
    this.queue = task.catch(() => {});
    return task;
  }
  close(): void {
    if (this.idle) clearTimeout(this.idle);
    if (this.contents && !this.contents.isDestroyed()) this.contents.close({waitForBeforeUnload:false});
    this.contents = undefined;
    this.ready = undefined;
  }
}
