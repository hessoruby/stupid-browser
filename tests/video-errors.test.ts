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
    /FFmpeg.*ffmpeg.org\/download/,
  );
  const message = videoError({
    stderr: "HTTP Error 403 https://example.com/private?token=secret",
  });
  assert.match(message, /denied access/);
  assert.ok(!message.includes("token=secret"));
  assert.ok(videoError({ stderr: "X".repeat(10000) }).length <= 1800);
});
test("a missing Python installer is distinguished from a missing downloader", () => {
  const result = videoError({ code: "ENOENT", path: "python3", message: "spawn python3 ENOENT" });
  assert.match(result, /Python 3\.10/);
  assert.match(result, /python.org\/downloads/);
  assert.doesNotMatch(result, /Video helper is missing/);
});
test("missing JavaScript runtimes explain the external Node.js requirement", () => {
  assert.match(videoError({ stderr: "No supported JavaScript runtime could be found" }), /Node.js 22/);
});
test("Windows setup advice offers portable tools without requiring Python", () => {
  const result = videoError({ code: "ENOENT", message: "spawn yt-dlp.exe ENOENT" }, "win32");
  assert.match(result, /UPDATE HELPER/);
  assert.match(result, /portable/);
  assert.doesNotMatch(result, /Python/);
});
