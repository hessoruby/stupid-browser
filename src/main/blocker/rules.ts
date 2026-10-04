import { FiltersEngine, Request, ENGINE_VERSION, type RequestType } from "@ghostery/adblocker";
import { getDomain } from "tldts";
import { cacheVersion } from "./lists";
import type { CompiledRules } from "./compiler";
import type { BlockerMode } from "../../shared/types";
import { siteHostname } from "./policy";

export class BlockerRules {
  readonly engine: FiltersEngine;
  private trackers: Set<number>;
  private genericTokens?: { classes: string[]; ids: string[]; hrefs: string[] };
  private strictCosmetics = new Map<string, string>();
  private strictCosmeticSize = 0;
  constructor(readonly compiled: CompiledRules) {
    if (compiled.version !== cacheVersion || compiled.engineVersion !== ENGINE_VERSION ||
        !Number.isInteger(compiled.selection) || compiled.selection < 0 || compiled.selection > 7 ||
        !Number.isInteger(compiled.networkCount) || compiled.networkCount < 0 || compiled.networkCount > 750000 ||
        !Number.isInteger(compiled.cosmeticCount) || compiled.cosmeticCount < 0 || compiled.cosmeticCount > 750000 ||
        !(compiled.data instanceof Uint8Array) || compiled.data.byteLength > 16 * 1024 * 1024 ||
        compiled.trackers.length > 250000 || compiled.trackers.some(id => !Number.isInteger(id) || id < 0 || id > 0xffffffff))
      throw new Error("Invalid filter cache.");
    this.engine = FiltersEngine.deserialize(compiled.data);
    if (this.engine.config.loadCSPFilters || this.engine.config.enableHtmlFiltering || this.engine.config.loadExtendedSelectors)
      throw new Error("Unsafe filter cache configuration.");
    this.trackers = new Set(compiled.trackers);
  }
  match(url: string, sourceUrl: string, type: RequestType): "ads" | "trackers" | undefined {
    if (url.length > 8192 || sourceUrl.length > 8192) return;
    try {
      const target = new URL(url);
      if (!["http:", "https:", "ws:", "wss:"].includes(target.protocol) || target.username || target.password) return;
    } catch { return; }
    const response = this.engine.match(Request.fromRawDetails({ url, sourceUrl, type }));
    if (!response.match || !response.filter || response.rewrite || response.redirect) return;
    return this.trackers.has(response.filter.getId()) ? "trackers" : "ads";
  }
  cosmetics(url: string, mode: BlockerMode): string {
    const hostname = siteHostname(url);
    if (!hostname || mode === "off") return "";
    const strict = mode === "strict";
    const cached = strict ? this.strictCosmetics.get(url) : undefined;
    if (cached !== undefined) {
      this.strictCosmetics.delete(url); this.strictCosmetics.set(url, cached);
      return cached;
    }
    const result = this.engine.getCosmeticsFilters({ url, hostname, domain: getDomain(hostname, { allowPrivateDomains: true }),
      ...(strict ? this.genericCosmeticTokens() : {}),
      getBaseRules: strict, getRulesFromDOM: strict, getInjectionRules: false, getExtendedRules: false,
      getRulesFromHostname: true, hidingStyle: "display:none!important;" });
    const css = result.styles.length <= (strict ? 1024 : 512) * 1024 ? result.styles : "";
    if (strict) {
      while (this.strictCosmetics.size >= 32 || this.strictCosmeticSize + css.length > 4 * 1024 * 1024) {
        const first = this.strictCosmetics.keys().next().value!;
        this.strictCosmeticSize -= this.strictCosmetics.get(first)!.length;
        this.strictCosmetics.delete(first);
      }
      this.strictCosmetics.set(url, css); this.strictCosmeticSize += css.length;
    }
    return css;
  }
  private genericCosmeticTokens(): { classes: string[]; ids: string[]; hrefs: string[] } {
    if (this.genericTokens) return this.genericTokens;
    const classes = new Set<string>(), ids = new Set<string>(), hrefs = new Set<string>();
    for (const filter of this.engine.cosmetics.getFilters()) {
      if (!filter.isGenericHide() || filter.isUnhide()) continue;
      const selector = filter.getSelector();
      const identifier = /^[.#]([a-zA-Z0-9_-]+)/.exec(selector)?.[1];
      if (identifier) {
        if (filter.isClassSelector()) classes.add(identifier);
        else if (filter.isIdSelector()) ids.add(identifier);
      } else if (filter.isHrefSelector()) {
        const href = /href[\^*]?="([^"]*)"/.exec(selector)?.[1];
        if (href) hrefs.add(href);
      }
    }
    return this.genericTokens = { classes: [...classes], ids: [...ids], hrefs: [...hrefs] };
  }
}
