import { createHash } from "node:crypto";

export const filterLists = {
  easylist: { bit: 1, title: "EasyList", url: "https://easylist.to/easylist/easylist.txt" },
  easyprivacy: { bit: 2, title: "EasyPrivacy", url: "https://easylist.to/easylist/easyprivacy.txt" },
  annoyances: { bit: 4, title: "Fanboy's Annoyance List", url: "https://secure.fanboy.co.nz/fanboy-annoyance.txt" },
} as const;
export type FilterListId = keyof typeof filterLists;
export type FilterTexts = Record<FilterListId, string>;
export const maxListBytes = 8 * 1024 * 1024;
export const updateInterval = 24 * 60 * 60 * 1000;
export const cacheVersion = 1;
export const digest = (text: string | Uint8Array): string => createHash("sha256").update(text).digest("hex");

export function validateList(id: FilterListId, text: string): { version: string; modified: string; hash: string } {
  if (typeof text !== "string" || Buffer.byteLength(text) > maxListBytes || text.length < 1024 ||
      !/^\[Adblock Plus [\d.]+\]\r?\n/.test(text) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))
    throw new Error("Invalid filter list: " + id);
  const header = text.slice(0, 4096);
  const title = /^! Title: (.+)$/m.exec(header)?.[1].trim();
  if (title !== filterLists[id].title) throw new Error("Unexpected filter list: " + id);
  const lines = text.split("\n");
  if (lines.length < 100 || lines.length > 250000 || lines.some(line => line.length > 65536) ||
      lines.filter(line => line.trim() && !/^[!\[]/.test(line)).length < 50)
    throw new Error("Empty or oversized filter list: " + id);
  return { version: /^! Version: (.+)$/m.exec(header)?.[1].trim().slice(0, 80) || "unknown",
    modified: /^! Last modified: (.+)$/m.exec(header)?.[1].trim().slice(0, 80) || "unknown", hash: digest(text) };
}

export function selectionDigest(texts: FilterTexts, selection: number): string {
  return digest(Object.entries(filterLists).filter(([, list]) => selection & list.bit)
    .map(([id]) => digest(texts[id as FilterListId])).join(":"));
}

export async function downloadList(id: FilterListId, fetcher: typeof fetch = fetch): Promise<string> {
  const url = filterLists[id].url;
  const response = await fetcher(url, { redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(20000),
    headers: { "Accept": "text/plain", "User-Agent": "StupidBrowser-FilterUpdate/1" } });
  if (!response.ok || (response.url && response.url !== url) || !response.body ||
      Number(response.headers.get("content-length") || 0) > maxListBytes) throw new Error("Filter download failed: " + id);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxListBytes) throw new Error("Filter download too large: " + id);
      chunks.push(chunk.value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  validateList(id, text);
  return text;
}
