import type { Action } from "./types";
type Rule = (value: unknown) => boolean;
const string: Rule = (v) =>
  typeof v === "string" && v.length <= 8192 && !v.includes("\0");
const id: Rule = (v) => typeof v === "string" && v.length > 0 && v.length < 150;
const bool: Rule = (v) => typeof v === "boolean";
const integer: Rule = (v) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 10000;
const list: Rule = (v) =>
  Array.isArray(v) && v.length <= 10000 && v.every(string);
const one =
  (...items: unknown[]): Rule =>
  (v) =>
    items.includes(v);
const optional =
  (rule: Rule): Rule =>
  (v) =>
    v === undefined || rule(v);
const settingsRules: Record<string, Rule> = {
  startup: one("newtab", "restore", "specific"),
  startupPages: list,
  homepage: string,
  showBookmarksBar: bool,
  uiScale: (v) =>
    typeof v === "number" && [0.85, 1, 1.15, 1.3, 1.5].includes(v),
  compactTabs: bool,
  beveledCorners: bool,
  searchEngine: one("google", "duckduckgo", "bing", "custom"),
  customSearchUrl: string,
  downloadPath: string,
  askDownloadLocation: bool,
  hardwareAcceleration: bool,
  tabSleep: bool,
  sleepMinutes: one(0, 15, 30, 60),
};
const schemas: Record<Action, Record<string, Rule> | null> = {
  "state:get": null,
  "tab:new": {
    url: optional(string),
    background: optional(bool),
    temporary: optional(bool),
  },
  "tab:temp": { id },
  "tab:sleep": { id },
  "tab:wake": { id },
  "tab:never-sleep": { id },
  "tab:close": { id },
  "tab:activate": { id },
  "tab:duplicate": { id },
  "tab:pin": { id },
  "tab:mute": { id },
  "tab:move": { id, index: integer },
  "tab:reopen": null,
  navigate: { input: string },
  back: null,
  forward: null,
  reload: { hard: optional(bool) },
  stop: null,
  home: null,
  "window:new": { private: optional(bool), url: optional(string) },
  "window:minimize": null,
  "window:maximize": null,
  "window:close": null,
  fullscreen: null,
  exit: null,
  layout: {
    top: (v) =>
      typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 3000,
  },
  "focus:page": null,
  "bookmark:toggle": null,
  "bookmark:save": {
    id: optional(id),
    title: string,
    url: string,
    folderId: (v) => v === null || id(v),
  },
  "bookmark:remove": { id },
  "folder:save": { id: optional(id), title: string },
  "folder:remove": { id },
  "folder:open": { id },
  "history:remove": { ids: list },
  "data:clear": {
    history: bool,
    cookies: bool,
    cache: bool,
    permissions: bool,
  },
  "shortcut:save": { id: optional(id), title: string, url: string },
  "shortcut:remove": { id },
  "shortcut:move": { id, index: integer },
  "settings:save": Object.fromEntries(
    Object.entries(settingsRules).map(([k, r]) => [k, optional(r)]),
  ),
  "downloads:choose-path": null,
  "download:action": {
    id,
    action: one("pause", "resume", "cancel", "retry", "open", "reveal"),
  },
  "downloads:clear": null,
  "permission:reply": {
    id,
    allow: bool,
    remember: bool,
    sourceId: optional(string),
  },
  "permission:remove": { origin: string, permission: string },
  "find:show": null,
  "find:query": { query: string, forward: bool, next: bool, matchCase: bool },
  "find:close": null,
  zoom: { direction: one("in", "out", "reset") },
  print: null,
  devtools: null,
  source: null,
  "save-page": null,
  "default:set": null,
  "default:check": null,
  "tab:context": { id },
  "profiles:refresh": null,
  "profiles:create": {
    username: (v) => typeof v === "string" && v.length <= 32,
    password: (v) => typeof v === "string" && v.length >= 6 && v.length <= 256,
  },
  "profiles:open": {
    id,
    password: (v) => typeof v === "string" && v.length <= 256,
  },
  "profiles:logout": null,
  "profiles:delete": { id, password: v => typeof v === "string" && v.length <= 256 && !v.includes("\0") },
  "recording:prepare": null,
  "recording:native-start": { id },
  "recording:native-stop": { id },
  "recording:begin": { id },
  "recording:frame": { id },
  "recording:chunk": {
    id,
    data: (v) =>
      v instanceof Uint8Array &&
      v.byteLength > 0 &&
      v.byteLength <= 16 * 1024 * 1024,
  },
  "recording:finish": { id, error: optional(string) },
  "recording:reveal": null,
  "video:helper-update": null,
  "video:inspect": null,
  "video:close": null,
  "video:download": { id },
  "blocker:configure": { mode: optional(one("off", "balanced", "strict")), easyList: optional(bool), easyPrivacy: optional(bool) },
  "blocker:site": { disabled: bool },
  "blocker:remove-exception": {
    hostname: v => typeof v === "string" && v.length > 0 && v.length <= 253 &&
      /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:]+\])$/.test(v),
  },
  "blocker:update": null,
};
export function validateAction(
  action: unknown,
  payload: unknown,
): asserts action is Action {
  if (typeof action !== "string" || !Object.hasOwn(schemas, action))
    throw new Error("Unknown browser action.");
  const schema = schemas[action as Action];
  if (schema === null) {
    if (payload !== undefined && payload !== null)
      throw new Error("Unexpected action payload.");
    return;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(payload)))
    throw new Error("Invalid action payload.");
  const obj = payload as Record<string, unknown>;
  if (
    Object.keys(obj).some((k) => !Object.hasOwn(schema, k)) ||
    Object.entries(schema).some(([k, rule]) => !rule(obj[k]))
  )
    throw new Error("Invalid action fields.");
}
