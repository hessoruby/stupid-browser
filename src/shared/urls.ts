import type { InternalPage, Settings } from "./types";
const pages = new Set([
  "newtab",
  "settings",
  "history",
  "downloads",
  "bookmarks",
  "about",
  "profiles",
]);
export function internalPage(value: string): InternalPage | null {
  if (!validURLText(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "pixel:" && pages.has(url.hostname) &&
      !url.username && !url.password && !url.port && !url.search && !url.hash &&
      ["", "/"].includes(url.pathname)
      ? url.hostname as InternalPage : null;
  } catch { return null; }
}
export function validURLText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 8192 &&
    value.trim() === value && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value);
}
export function isWebURL(value: string): boolean {
  if (!validURLText(value)) return false;
  try {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !!url.hostname &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
export function guestURLAllowed(value: string): boolean {
  if (!validURLText(value)) return false;
  if (restorableURL(value)) return !internalPage(value);
  try {
    const url = new URL(value);
    return url.protocol === "blob:" && isWebURL(url.pathname) &&
      new URL(url.pathname).origin === url.origin;
  } catch { return false; }
}
export function restorableURL(value: string): boolean {
  return validURLText(value) && (isWebURL(value) || value === "about:blank" ||
    !!internalPage(value) || (value.startsWith("view-source:") && isWebURL(value.slice(12))));
}
export function websiteRequestAllowed(value: string): boolean {
  if (!validURLText(value)) return false;
  try {
    return ["http:", "https:", "ws:", "wss:", "data:", "blob:", "about:"].includes(new URL(value).protocol);
  } catch { return false; }
}
export function resolveInput(
  value: string,
  settings: Pick<Settings, "searchEngine" | "customSearchUrl"> = {
    searchEngine: "google",
    customSearchUrl: "",
  },
): string {
  const input = value.trim();
  if (!input || input.length > 8192 || /[\u0000-\u001f]/.test(input))
    throw new Error("Enter a valid URL or search query.");
  if (internalPage(input)) return "pixel://" + internalPage(input);
  if (input.startsWith("view-source:") && isWebURL(input.slice(12)))
    return "view-source:" + new URL(input.slice(12)).href;
  if (isWebURL(input)) return new URL(input).href;
  if (
    /^(localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\])(?::\d+)?(?:[/?#]|$)/i.test(
      input,
    )
  )
    return new URL("http://" + input).href;
  if (
    /^(?:[\p{L}\d-]+\.)+[\p{L}\d-]+(?::\d+)?(?:[/?#]|$)/u.test(input) &&
    !/\s/.test(input)
  )
    return new URL("https://" + input).href;
  if (/^[a-z][a-z\d+.-]*:/i.test(input))
    throw new Error("This URL protocol is not allowed in the address bar.");
  const query = new URLSearchParams({ q: input }).toString().slice(2);
  const templates = {
    google: "https://www.google.com/search?q=%s",
    duckduckgo: "https://duckduckgo.com/?q=%s",
    bing: "https://www.bing.com/search?q=%s",
    custom: settings.customSearchUrl,
  };
  const template = templates[settings.searchEngine];
  if (!template?.includes("%s") || !isWebURL(template.replace("%s", "test")))
    throw new Error("Custom search must be an HTTP(S) URL containing %s.");
  return template.replace("%s", query);
}
export function externalURLAllowed(value: string): boolean {
  if (!validURLText(value) || value.length >= 4096) return false;
  try {
    const u = new URL(value);
    return (
      ["mailto:", "tel:", "steam:", "discord:"].includes(u.protocol) &&
      !u.username && !u.password && !!(u.hostname || u.pathname) &&
      !decodeURIComponent(value).includes("\0")
    );
  } catch {
    return false;
  }
}

export function shortcutURL(value: string): string {
  try {
    const url = resolveInput(value, {
      searchEngine: "custom",
      customSearchUrl: "",
    });
    if (isWebURL(url)) return url;
  } catch {}
  throw new Error("Enter a valid HTTP(S) URL or domain.");
}
