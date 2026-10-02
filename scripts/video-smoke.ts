import { mkdir as ensureResultsDirectory } from "node:fs/promises";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { SiteVideoManager } from "../src/main/downloads/site-video";
import type { DownloadManager } from "../src/main/downloads/manager";
import type { DownloadState } from "../src/shared/types";
async function main(): Promise<void> {
  await ensureResultsDirectory("test-results/screenshots", { recursive: true });
  const directory = await mkdtemp(join(tmpdir(), "sb-video-test-"));
  const sample = await readFile("tests/fixtures/video.mp4");
  const server = http.createServer((_req, response) => {
    response.setHeader("Content-Type", "video/mp4");
    response.setHeader("Content-Length", sample.length);
    response.end(sample);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let record: DownloadState | undefined;
  let controls: Partial<Record<"pause" | "resume" | "cancel", () => void>>;
  const bridge = {
    addExternal(value: DownloadState, actions: typeof controls) {
      record = value;
      controls = actions;
    },
    updateExternal() {},
  } as unknown as DownloadManager;
  const manager = new SiteVideoManager(bridge);
  const results: unknown[] = [];
  try {
    const address = server.address() as { port: number };
    const urls = [
      `http://127.0.0.1:${address.port}/sample.mp4`,
      ...(process.argv.includes("--youtube")
        ? ["https://www.youtube.com/watch?v=jNQXAC9IVRw"]
        : []),
    ];
    for (const url of urls) {
      const resources = await manager.inspect(url);
      assert.ok(resources.length);
      record = undefined;
      manager.start(resources[0], directory, false);
      if (process.platform === "linux") {
        controls.pause();
        assert.equal(record.paused, true);
        await new Promise((resolve) => setTimeout(resolve, 120));
        controls.resume();
        assert.equal(record.paused, false);
      }
      const deadline = Date.now() + 120000;
      while (
        (!record || record.state === "progressing") &&
        Date.now() < deadline
      )
        await new Promise((resolve) => setTimeout(resolve, 100));
      assert.ok(record);
      assert.equal(record.state, "completed", record.error);
      const output = await readFile(record.path);
      if (url.startsWith("http://127.0.0.1")) assert.deepEqual(output, sample);
      const { stdout } = await promisify(execFile)("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,width,height",
        "-of",
        "json",
        record.path,
      ]);
      const streams = JSON.parse(stdout).streams;
      assert.ok(
        streams.some(
          (stream: { codec_type: string }) => stream.codec_type === "video",
        ),
      );
      assert.ok(
        streams.some(
          (stream: { codec_type: string }) => stream.codec_type === "audio",
        ),
      );
      const result = {
        site: new URL(url).hostname,
        choices: resources.length,
        state: record.state,
        bytes: output.length,
        streams,
      };
      results.push(result);
      console.log(JSON.stringify(result));
    }
    const resources = await manager.inspect(urls[0]);
    manager.start(resources[0], directory, true);
    controls.cancel();
    assert.equal(record.state, "cancelled");
    assert.equal(record.private, true);
    await new Promise((resolve) => setTimeout(resolve, 250));
    results.push({
      test: "Linux pause/resume and private cancellation",
      passed: true,
    });
  } finally {
    manager.shutdown();
    server.close();
    await writeFile(
      "test-results/video-download-results.json",
      JSON.stringify(
        {
          date: new Date().toISOString(),
          scope:
            "Real extractor and downloads; a record bridge is used in place of the Electron download UI.",
          results,
        },
        null,
        2,
      ),
    );
    await rm(directory, { recursive: true, force: true });
  }
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
