import { FiltersEngine, Request, ENGINE_VERSION, type RequestType } from "@ghostery/adblocker";
import { getDomain } from "tldts";
import { cacheVersion } from "./lists";
import type { CompiledRules } from "./compiler";
import type { BlockerMode } from "../../shared/types";
import { siteHostname } from "./policy";

export class BlockerRules {
  readonly engine: FiltersEngine;
  private trackers: Set<number>;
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
    const result = this.engine.getCosmeticsFilters({ url, hostname, domain: getDomain(hostname, { allowPrivateDomains: true }),
      getBaseRules: mode === "strict", getRulesFromDOM: false, getInjectionRules: false, getExtendedRules: false,
      getRulesFromHostname: true, hidingStyle: "display:none!important;" });
    return result.styles.length <= 512 * 1024 ? result.styles : "";
  }
}
