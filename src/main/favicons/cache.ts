import { publicAddress } from "./network";
import { session } from "electron";
import { faviconOrigin } from "../../shared/favicons";
import type { Shortcut } from "../../shared/types";
import { readJSON, writeJSON, quarantine } from "../storage/files";
import { cachedFaviconAllowed } from "./image";
import { FaviconDecoder } from "./decoder";
interface Entry {
  image: string;
  source: string;
  updated: number;
}
export class FaviconCache {
  private entries = new Map<string, Entry>();
  private pending = new Map<string, Promise<void>>();
  private latestSources = new Map<string, string>();
  private queue: (() => void)[] = [];
  private running = 0;
  private saveTimer?: NodeJS.Timeout;
  private stopped = false;
  private requests = new Set<AbortController>();
  private readonly network = session.fromPartition("pixel-favicons", {
    cache: false,
  });
  private readonly decoder = new FaviconDecoder(this.network);
  constructor(
    private path: string | undefined,
    private changed: () => void,
  ) {
    this.network.setPermissionRequestHandler((_wc, _permission, callback) =>
      callback(false),
    );
    this.network.setPermissionCheckHandler(() => false);
    this.network.setDevicePermissionHandler(() => false);
    this.network.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    this.network.webRequest.onBeforeRequest((details,callback) => callback({cancel: details.webContentsId !== undefined && !details.url.startsWith("data:")}));
    if (!path) return;
    try {
      const entries = readJSON(path, 10 * 1024 * 1024) as [
        string,
        Entry,
      ][];
      if (Array.isArray(entries))
        for (const item of entries.slice(-128)) {
          if (!Array.isArray(item) || item.length !== 2) continue;
          const [origin, entry] = item;
          if (
            faviconOrigin(origin) === origin &&
            entry &&
            cachedFaviconAllowed(entry.image) &&
            Number.isFinite(entry.updated) &&
            typeof entry.source === "string" && entry.source.length <= 8192 && (!entry.source || !!faviconOrigin(entry.source))
          )
            this.entries.set(origin, entry);
        }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") quarantine(path); }
  }
  image(url: string): string { return this.entries.get(faviconOrigin(url) || "")?.image || ""; }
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
    if (this.stopped || !faviconOrigin(url)) throw new Error("Unsafe favicon URL.");
    const controller = new AbortController();
    this.requests.add(controller);
    try {
    const response = await this.network.fetch(url, {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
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
    } finally { this.requests.delete(controller); }
  }
  ensure(url: string, supplied?: string): Promise<void> {
    const origin = faviconOrigin(url);
    if (!origin || this.stopped) return Promise.resolve();
    const cached = this.entries.get(origin);
    if (
      cached &&
      Date.now() - cached.updated < (cached.image ? 7 * 86400000 : 5 * 60000) &&
      (!supplied || supplied === cached.source || Date.now() - cached.updated < 30000)
    )
      return Promise.resolve();
    if (this.pending.has(origin)) {
      if (supplied) this.latestSources.set(origin, supplied);
      return this.pending.get(origin)!;
    }
    if (this.pending.size >= 128) return Promise.resolve();
    const task = new Promise<void>((resolve) => {
      this.queue.push(() => {
        this.running++;
        void this.load(origin, url, supplied).catch(() => console.warn("Favicon cache update failed.")).finally(() => {
          this.running--;
          this.pending.delete(origin);
          const latest = this.latestSources.get(origin);
          this.latestSources.delete(origin);
          if (latest && latest !== supplied && !this.entries.get(origin)?.image) {
            this.entries.delete(origin);
            void this.ensure(url, latest);
          }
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
      if (target.origin === origin) candidates.push(supplied);
      else if (target.protocol === "https:") {
        try {
          const resolved = await this.network.resolveHost(target.hostname);
          if (resolved.endpoints.length && resolved.endpoints.every(endpoint => publicAddress(endpoint.address))) candidates.push(supplied);
        } catch {}
      }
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
        image = await this.decoder.decode(bytes);
        if (!image) continue;
        source = candidate;
        break;
      } catch {}
    }
    if (this.stopped) return;
    if (!image && this.entries.get(origin)?.image) return;
    this.entries.delete(origin);
    this.entries.set(origin, { image, source, updated: Date.now() });
    while (this.entries.size > 128)
      this.entries.delete(this.entries.keys().next().value!);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = this.path ? setTimeout(() => {
      try {
        writeJSON(this.path!, [...this.entries], false);
      } catch (error) {
        console.error("Favicon cache could not be saved", (error as NodeJS.ErrnoException).code || "IO_ERROR");
      }
    }, 200) : undefined;
    this.saveTimer?.unref();
    this.changed();
  }
  close(): void {
    this.stopped = true;
    for (const request of this.requests) request.abort();
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.entries.clear();
    this.decoder.close();
  }
}
