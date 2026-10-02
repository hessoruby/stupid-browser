import { test } from "node:test";
import assert from "node:assert/strict";
import { videoError } from "../src/main/downloads/errors";
test("video failures give actionable advice while retaining bounded redacted diagnostics", () => {
  assert.match(
    videoError({ code: "ENOENT", message: "spawn yt-dlp ENOENT" }),
    /UPDATE HELPER/,
  );
  assert.match(
    videoError({ stderr: "ERROR: ffmpeg not found" }),
    /pacman -S ffmpeg/,
  );
  const message = videoError({
    stderr: "HTTP Error 403 https://example.com/private?token=secret",
  });
  assert.match(message, /denied access/);
  assert.ok(!message.includes("token=secret"));
  assert.ok(videoError({ stderr: "X".repeat(10000) }).length <= 1800);
});
