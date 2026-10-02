import { test } from "node:test";
import assert from "node:assert/strict";
import { SiteVideoManager } from "../src/main/downloads/site-video";
import type { DownloadManager } from "../src/main/downloads/manager";
test("site-video rejects privileged URLs and unapproved format selectors before starting a process", () => {
  const manager = new SiteVideoManager({} as DownloadManager);
  for (const [url, format] of [
    ["file:///etc/passwd", "b"],
    ["https://example.com", "--exec touch /tmp/evil"],
    ["https://example.com", "all"],
  ]) {
    assert.throws(() =>
      manager.start(
        { id: "x", url, title: "x", detail: "", engine: "yt-dlp", format },
        "/tmp",
        false,
      ),
    );
  }
});
