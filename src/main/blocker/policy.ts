import { getDomain, parse } from "tldts";
import { isIP } from "node:net";
import type { BlockerPreferences } from "../../shared/types";
import { isWebURL } from "../../shared/urls";

export const defaultBlockerPreferences: BlockerPreferences = {
  mode: "balanced", easyList: true, easyPrivacy: true, exceptions: [],
};

export function siteHostname(url: string): string {
  if (!isWebURL(url)) return "";
  return new URL(url).hostname.toLowerCase().replace(/\.$/, "");
}

export function siteKey(url: string): string {
  const hostname = siteHostname(url);
  return hostname ? getDomain(hostname, { allowPrivateDomains: true }) || hostname : "";
}

export function validException(hostname: unknown): hostname is string {
  if (typeof hostname !== "string" || !hostname || hostname.length > 253 ||
      !/^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:]+\])$/.test(hostname)) return false;
  try {
    const parsed = parse(hostname, { allowPrivateDomains: true });
    if (!parsed.domain && (parsed.isIcann || parsed.isPrivate)) return false;
    return siteKey("https://" + hostname + "/") === hostname;
  }
  catch { return false; }
}

export function siteExcepted(url: string, exceptions: readonly string[]): boolean {
  const hostname = siteHostname(url);
  if (!hostname) return false;
  return exceptions.some(site => hostname === site ||
    (!isIP(site.replace(/^\[|\]$/g, "")) && hostname.endsWith("." + site)));
}

export function localDevelopment(url: string): boolean {
  const hostname = siteHostname(url);
  return hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".test") ||
    hostname === "[::1]" || hostname === "0.0.0.0" ||
    (isIP(hostname) === 4 && hostname.split(".")[0] === "127");
}

export function filterSelection(preferences: BlockerPreferences): number {
  if (preferences.mode === "off") return 0;
  return (preferences.easyList ? 1 : 0) | (preferences.easyPrivacy ? 2 : 0) | (preferences.mode === "strict" ? 4 : 0);
}

export function validatePreferences(value: unknown): BlockerPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid blocker preferences.");
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(key => !["mode", "easyList", "easyPrivacy", "exceptions"].includes(key)) ||
      !["off", "balanced", "strict"].includes(v.mode as string) ||
      typeof v.easyList !== "boolean" || typeof v.easyPrivacy !== "boolean" ||
      !Array.isArray(v.exceptions) || v.exceptions.length > 1000 || !v.exceptions.every(validException))
    throw new Error("Invalid blocker preferences.");
  return { mode: v.mode as BlockerPreferences["mode"], easyList: v.easyList, easyPrivacy: v.easyPrivacy, exceptions: [...new Set(v.exceptions)] };
}
