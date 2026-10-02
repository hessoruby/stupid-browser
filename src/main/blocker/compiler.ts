import { FiltersEngine, parseFilters, ENGINE_VERSION, type NetworkFilter, type CosmeticFilter } from "@ghostery/adblocker";
import { cacheVersion, filterLists, selectionDigest, validateList, type FilterTexts, type FilterListId } from "./lists";

export interface CompiledRules {
  version: number;
  engineVersion: number;
  selection: number;
  hash: string;
  data: Uint8Array;
  trackers: number[];
  networkCount: number;
  cosmeticCount: number;
}

export function safeSelector(selector: string): boolean {
  return !!selector && selector.length <= 1024 && !/[{};@\\\u0000-\u001f]/.test(selector) &&
    !/:(?:has-text|matches-css|xpath|remove|style)\s*\(/i.test(selector);
}

export function compileRules(texts: FilterTexts, selection: number): CompiledRules {
  if (!Number.isInteger(selection) || selection < 0 || selection > 7) throw new Error("Invalid filter selection.");
  const config = { loadCSPFilters: false, enableHtmlFiltering: false, loadExtendedSelectors: false,
    loadPreprocessors: true, enableCompression: true, debug: false, integrityCheck: true };
  const network = new Map<number, NetworkFilter>(), cosmetics = new Map<number, CosmeticFilter>();
  const trackers = new Set<number>();
  const preprocessors: ReturnType<typeof parseFilters>["preprocessors"] = [];
  for (const [name, list] of Object.entries(filterLists)) {
    if (!(selection & list.bit)) continue;
    const id = name as FilterListId;
    validateList(id, texts[id]);
    const supported = texts[id].split("\n").filter(line => line.length <= 8192).join("\n");
    const parsed = parseFilters(supported, config);
    for (const filter of parsed.networkFilters) {
      if (filter.isFullRegex() || filter.isCSP() || filter.isHtmlFilteringRule() || filter.isRemoveParam() ||
          filter.isRedirect() || filter.isRedirectRule() || (filter.filter?.length || 0) > 4096 ||
          (filter.filter?.match(/\*/g)?.length || 0) > 16) continue;
      network.set(filter.getId(), filter);
      if (id === "easyprivacy") trackers.add(filter.getId());
    }
    for (const filter of parsed.cosmeticFilters) {
      if (filter.isScriptInject() || filter.isExtended() || filter.isHtmlFiltering() || filter.hasCustomStyle() || !safeSelector(filter.getSelector())) continue;
      cosmetics.set(filter.getId(), filter);
    }
    preprocessors.push(...parsed.preprocessors);
  }
  const engine = new FiltersEngine({ config, networkFilters: [...network.values()], cosmeticFilters: [...cosmetics.values()], preprocessors });
  engine.updateEnv(new Map([["env_chromium", true], ["ext_ghostery", true], ["cap_user_stylesheet", true]]));
  const data = engine.serialize();
  return { version: cacheVersion, engineVersion: ENGINE_VERSION, selection, hash: selectionDigest(texts, selection), data,
    trackers: [...trackers], networkCount: network.size, cosmeticCount: cosmetics.size };
}
