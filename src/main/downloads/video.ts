import { randomUUID } from "node:crypto";
import { isWebURL } from "../../shared/urls";
import type { VideoResource } from "../../shared/types";
export class VideoManager {
  private observed = new Map<number, Map<string, string>>();
  record(details: Electron.OnHeadersReceivedListenerDetails): void {
    if (!details.webContentsId || !isWebURL(details.url)) return;
    const headers = details.responseHeaders || {};
    const type =
      Object.entries(headers).find(
        ([k]) => k.toLowerCase() === "content-type",
      )?.[1]?.[0] || "";
    if (
      !/^video\/(mp4|webm|ogg|quicktime)/i.test(type) ||
      /\.(m4s|ts)(?:\?|$)|\/(segment|chunk)\//i.test(details.url)
    )
      return;
    let map = this.observed.get(details.webContentsId);
    if (!map) {
      map = new Map();
      this.observed.set(details.webContentsId, map);
    }
    if (map.size < 40) map.set(details.url, type);
  }
  forget(id: number): void {
    this.observed.delete(id);
  }
  async inspect(wc: Electron.WebContents): Promise<VideoResource[]> {
    const pageURL = wc.getURL();
    let timer: NodeJS.Timeout | undefined;
    let data: unknown;
    try {
      data = await Promise.race([
        wc.executeJavaScriptInIsolatedWorld(999, [
          {
            code: `(()=>Array.from(document.querySelectorAll('video')).slice(0,20).flatMap((video,index)=>{if(video.mediaKeys)return [];return [video.currentSrc,video.src,...Array.from(video.querySelectorAll('source')).slice(0,20).map(s=>s.src)].filter(Boolean).map(url=>({url,title:'Video '+(index+1)+(video.videoHeight?' / '+video.videoWidth+' × '+video.videoHeight:''),detail:'Page-provided source; saved without re-encoding.'}));}))()`,
          },
        ]),
        new Promise((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  "Video scan timed out. Reload the page and try again.",
                ),
              ),
            5000,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (wc.isDestroyed() || wc.getURL() !== pageURL) return [];
    const byURL = new Map<string, VideoResource>();
    if (Array.isArray(data))
      for (const value of data) {
        if (value && typeof value.url === "string" && isWebURL(value.url))
          byURL.set(value.url, {
            id: randomUUID(),
            url: value.url,
            title:
              typeof value.title === "string"
                ? value.title.slice(0, 200)
                : "Video file",
            detail: "Page-provided source; saved without re-encoding.",
          });
      }
    for (const [url, type] of this.observed.get(wc.id) || []) {
      if (!byURL.has(url))
        byURL.set(url, {
          id: randomUUID(),
          url,
          title: "Available " + type.split(";")[0] + " stream",
          detail:
            "Network video source. Separate audio tracks may not be included.",
        });
    }
    return [...byURL.values()];
  }
}
