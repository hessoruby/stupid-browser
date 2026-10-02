import type { StoreKey } from "./store";
import { isAbsolute } from "node:path";
import { isWebURL, restorableURL } from "../../shared/urls";
import { permissionOrigin, permissionNameAllowed } from "../permissions/policy";

export const storeLimits = { bookmarks: 10000, folders: 1000, history: 10000, shortcuts: 128, downloads: 2000, permissions: 2000, closedTabs: 50, windows: 20 } as const;
type RecordValue = Record<string, unknown>;
const object = (value: unknown): value is RecordValue => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = 8192): value is string => typeof value === "string" && value.length <= max && !value.includes("\0");
const id = (value: unknown): value is string => text(value, 149) && value.length > 0;
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
const optionalBool = (value: unknown) => value === undefined || typeof value === "boolean";
const keys = (value: RecordValue, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key));

function savedTab(value: unknown): RecordValue | undefined {
  if (!object(value) || !keys(value, ["url", "pinned", "muted", "neverSleep"]) ||
      !text(value.url) || !restorableURL(value.url) || typeof value.pinned !== "boolean" ||
      !optionalBool(value.muted) || !optionalBool(value.neverSleep)) return;
  return value;
}

function validRecord(key: keyof typeof storeLimits, value: unknown): RecordValue | undefined {
  if (!object(value)) return;
  if (key === "closedTabs") return savedTab(value);
  if (key === "windows") {
    if (!keys(value, ["tabs", "activeIndex", "bounds", "maximized"]) || !Array.isArray(value.tabs) || !number(value.activeIndex) || !Number.isInteger(value.activeIndex) || !optionalBool(value.maximized)) return;
    const tabs = value.tabs.slice(0, 200).map(savedTab).filter(tab => tab !== undefined);
    if (!tabs.length) return;
    const bounds = value.bounds;
    const validBounds = object(bounds) && keys(bounds, ["x", "y", "width", "height"]) &&
      ["x", "y", "width", "height"].every(key => typeof bounds[key] === "number" && Number.isInteger(bounds[key]) && Math.abs(bounds[key]) <= 32768) &&
      (bounds.width as number) >= 460 && (bounds.height as number) >= 350;
    return { tabs, activeIndex: Math.min(value.activeIndex, tabs.length - 1), ...(validBounds ? { bounds } : {}), ...(value.maximized !== undefined ? { maximized: value.maximized } : {}) };
  }
  if (key === "permissions")
    return keys(value, ["origin", "permission", "decision"]) && text(value.origin) &&
      permissionOrigin(value.origin) === value.origin && text(value.permission, 80) && permissionNameAllowed(value.permission) &&
      ["allow", "block"].includes(value.decision as string) ? value : undefined;
  if (!id(value.id)) return;
  if (key === "folders") return keys(value, ["id", "title"]) && text(value.title) && value.title.trim() ? value : undefined;
  if (!text(value.url) || !isWebURL(value.url)) return;
  if (key === "downloads") {
    if (!keys(value, ["id", "name", "url", "path", "received", "total", "speed", "state", "paused", "canResume", "startedAt", "private", "temporary", "tabId", "engine", "format", "error"]) ||
        !text(value.name) || !text(value.path) || !isAbsolute(value.path) || value.private !== false || value.temporary === true ||
        ![value.received, value.total, value.speed, value.startedAt].every(number) ||
        !["progressing", "completed", "cancelled", "interrupted"].includes(value.state as string) ||
        typeof value.paused !== "boolean" || typeof value.canResume !== "boolean" ||
        (value.tabId !== undefined && !id(value.tabId)) || (value.engine !== undefined && value.engine !== "yt-dlp") ||
        (value.format !== undefined && (!text(value.format, 100) || !/^(?:bv\*\+ba\/b|bv\*\[height<=\d{3,4}\]\+ba\/b\[height<=\d{3,4}\]|ba|b)$/.test(value.format))) ||
        (value.error !== undefined && !text(value.error))) return;
    return value.state === "progressing" ? { ...value, state: "interrupted", paused: false, canResume: false, speed: 0 } : value;
  }
  if (!text(value.title)) return;
  if (key === "shortcuts") return keys(value, ["id", "title", "url"]) && value.title.trim().length > 0 && value.title.length <= 80 ? value : undefined;
  if (key === "bookmarks") return keys(value, ["id", "title", "url", "folderId", "createdAt"]) && (value.folderId === null || id(value.folderId)) && number(value.createdAt) ? value : undefined;
  return keys(value, ["id", "title", "url", "timestamp", "visitCount", "typed"]) && number(value.timestamp) && number(value.visitCount) && Number.isInteger(value.visitCount) && optionalBool(value.typed)
    ? { ...value, typed: value.typed ?? false } : undefined;
}

export function loadCollection(key: StoreKey, value: unknown): { value: unknown; repaired: boolean } {
  if (!Object.hasOwn(storeLimits, key) || !Array.isArray(value) || value.length > 50000) throw new Error("Invalid browser collection.");
  const collectionKey = key as keyof typeof storeLimits;
  const result: RecordValue[] = [], seen = new Set<unknown>();
  let repaired = value.length > storeLimits[collectionKey];
  for (const original of value.slice(0, storeLimits[collectionKey])) {
    const record = validRecord(collectionKey, original);
    const identity = record && (collectionKey === "permissions" ? JSON.stringify([record.origin, record.permission]) : record.id);
    if (!record || (identity !== undefined && seen.has(identity))) { repaired = true; continue; }
    if (identity !== undefined) seen.add(identity);
    if (JSON.stringify(record) !== JSON.stringify(original) && collectionKey !== "downloads") repaired = true;
    result.push(record);
  }
  return { value: result, repaired };
}
