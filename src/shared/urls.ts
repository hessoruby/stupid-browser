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
  const match = /^pixel:\/\/([a-z]+)\/?$/.exec(value);
  return match && pages.has(match[1]) ? (match[1] as InternalPage) : null;
}
export function isWebURL(value: string): boolean {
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
  return (
    isWebURL(value) ||
    value === "about:blank" ||
    (value.startsWith("view-source:") && isWebURL(value.slice(12))) ||
    /^blob:https?:\/\//.test(value)
  );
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
  if (internalPage(input)) return input.replace(/\/$/, "");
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
  try {
    const u = new URL(value);
    return (
      ["mailto:", "tel:", "steam:", "discord:"].includes(u.protocol) &&
      value.length < 4096 &&
      !/[\u0000-\u001f]/.test(value)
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
