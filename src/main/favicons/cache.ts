import { session, nativeImage } from "electron";
import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { faviconOrigin } from "../../shared/favicons";
import type { Shortcut } from "../../shared/types";
interface Entry {
  image: string;
  source: string;
  updated: number;
}
export class FaviconCache {
  private entries = new Map<string, Entry>();
  private pending = new Map<string, Promise<void>>();
  private queue: (() => void)[] = [];
  private running = 0;
  private saveTimer?: NodeJS.Timeout;
  private readonly network = session.fromPartition("pixel-favicons", {
    cache: false,
  });
  constructor(
    private path: string,
    private changed: () => void,
  ) {
    this.network.setPermissionRequestHandler((_wc, _permission, callback) =>
      callback(false),
    );
    this.network.setPermissionCheckHandler(() => false);
    try {
      const entries = JSON.parse(readFileSync(path, "utf8")) as [
        string,
        Entry,
      ][];
      if (Array.isArray(entries))
        for (const [origin, entry] of entries.slice(-128))
          if (
            faviconOrigin(origin) === origin &&
            entry &&
            typeof entry.image === "string" &&
            entry.image.length <= 64000 &&
            (!entry.image ||
              /^data:image\/(?:png|x-icon);base64,[A-Za-z0-9+/=]+$/.test(
                entry.image,
              )) &&
            Number.isFinite(entry.updated) &&
            typeof entry.source === "string"
          )
            this.entries.set(origin, entry);
    } catch {}
  }
  snapshot(shortcuts: Shortcut[]): Record<string, string> {
    return Object.fromEntries(
      shortcuts.map((shortcut) => [
        shortcut.id,
        this.entries.get(faviconOrigin(shortcut.url) || "")?.image || "",
      ]),
    );
  }
  async ensureShortcuts(shortcuts: Shortcut[]): Promise<void> {
    await Promise.all(
      shortcuts.slice(0, 128).map((shortcut) => this.ensure(shortcut.url)),
    );
  }
  invalidate(url: string): void {
    const origin = faviconOrigin(url);
    if (origin) this.entries.delete(origin);
  }
  observe(url: string, source: string): Promise<void> {
    return this.ensure(url, source || undefined);
  }
  private async bytes(
    url: string,
    maximum: number,
  ): Promise<{ data: Buffer; type: string }> {
    if (!faviconOrigin(url)) throw new Error("Unsafe favicon URL.");
    const response = await this.network.fetch(url, {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(6000),
    });
    if (
      !response.ok ||
      Number(response.headers.get("content-length") || 0) > maximum
    )
      throw new Error("Favicon unavailable.");
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Empty favicon.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.length;
        if (size > maximum) throw new Error("Favicon is too large.");
        chunks.push(next.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return {
      data: Buffer.concat(chunks),
      type: response.headers.get("content-type") || "",
    };
  }
  ensure(url: string, supplied?: string): Promise<void> {
    const origin = faviconOrigin(url);
    if (!origin) return Promise.resolve();
    const cached = this.entries.get(origin);
    if (
      cached &&
      Date.now() - cached.updated < (cached.image ? 7 * 86400000 : 5 * 60000) &&
      (!supplied || supplied === cached.source)
    )
      return Promise.resolve();
    if (this.pending.has(origin)) {
      const pending = this.pending.get(origin)!;
      return supplied
        ? pending.then(() => this.ensure(url, supplied))
        : pending;
    }
    const task = new Promise<void>((resolve) => {
      this.queue.push(() => {
        this.running++;
        void this.load(origin, url, supplied).finally(() => {
          this.running--;
          this.pending.delete(origin);
          resolve();
          this.drain();
        });
      });
    });
    this.pending.set(origin, task);
    this.drain();
    return task;
  }
  private drain(): void {
    while (this.running < 3 && this.queue.length) this.queue.shift()!();
  }
  private async load(
    origin: string,
    page: string,
    supplied?: string,
  ): Promise<void> {
    const candidates: string[] = [];
    if (supplied && faviconOrigin(supplied)) {
      const target = new URL(supplied);
      if (
        target.origin === origin ||
        !/^(?:localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|\[)/i.test(
          target.hostname,
        )
      )
        candidates.push(supplied);
    }
    if (!candidates.length) {
      try {
        const response = await this.bytes(page, 256 * 1024);
        if (response.type.includes("text/html"))
          for (const tag of response.data.toString().match(/<link\b[^>]*>/gi) ||
            []) {
            const rel = tag.match(/\brel\s*=\s*["']([^"']+)["']/i)?.[1];
            const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
            if (rel?.split(/\s+/).includes("icon") && href) {
              const icon = new URL(href.replace(/&amp;/g, "&"), page);
              if (icon.origin === origin) candidates.push(icon.href);
            }
          }
      } catch {}
    }
    candidates.push(origin + "/favicon.ico");
    let image = "",
      source = "";
    for (const candidate of [...new Set(candidates)].slice(0, 4)) {
      try {
        const bytes = (await this.bytes(candidate, 512 * 1024)).data;
        const icon = nativeImage.createFromBuffer(bytes);
        if (icon.isEmpty()) {
          if (bytes.length < 45000 && bytes.readUInt32LE(0) === 65536) {
            image = "data:image/x-icon;base64," + bytes.toString("base64");
            source = candidate;
            break;
          }
          continue;
        }
        const size = icon.getSize();
        if (size.width > 2048 || size.height > 2048) continue;
        image = icon.resize({ width: 32, height: 32 }).toDataURL();
        source = candidate;
        break;
      } catch {}
    }
    if (!image && this.entries.get(origin)?.image) return;
    this.entries.delete(origin);
    this.entries.set(origin, { image, source, updated: Date.now() });
    while (this.entries.size > 128)
      this.entries.delete(this.entries.keys().next().value!);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try {
        mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
        writeFileSync(this.path + ".tmp", JSON.stringify([...this.entries]), {
          mode: 0o600,
        });
        renameSync(this.path + ".tmp", this.path);
      } catch (error) {
        console.error("Favicon cache could not be saved", error);
      }
    }, 200);
    this.saveTimer.unref();
    this.changed();
  }
}
