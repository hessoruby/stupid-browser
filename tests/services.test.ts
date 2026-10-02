import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/main/storage/store";
import {
  permissionKeys,
  permissionOrigin,
} from "../src/main/permissions/policy";

function temporary(run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "pixel-store-"));
  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
test("browser data persists separately and history counts repeated visits", () =>
  temporary((directory) => {
    const store = new Store(directory, "/tmp/downloads");
    store.visit("https://example.com/", "Example", true);
    store.visit("https://example.com/", "New title");
    store.visit("pixel://newtab", "Internal");
    store.updateSettings({ searchEngine: "duckduckgo" });
    store.flush();
    const again = new Store(directory, "/tmp/downloads");
    assert.equal(again.history.length, 1);
    assert.equal(again.history[0].visitCount, 2);
    assert.equal(again.history[0].typed, true);
    assert.equal(again.settings.searchEngine, "duckduckgo");
    assert.ok(readdirSync(directory).includes("settings.json"));
    assert.ok(readdirSync(directory).includes("history.json"));
  }));
test("corrupt persistence is backed up and recovery is visible", () =>
  temporary((directory) => {
    writeFileSync(join(directory, "history.json"), "{broken");
    const store = new Store(directory, "/tmp/downloads");
    assert.deepEqual(store.history, []);
    assert.ok(store.warnings.some((message) => message.includes("history")));
    const backup = readdirSync(directory).find((name) =>
      name.includes(".corrupt-"),
    )!;
    assert.equal(readFileSync(join(directory, backup), "utf8"), "{broken");
  }));
test("settings reject unsafe URLs, invalid types and unknown keys atomically", () =>
  temporary((directory) => {
    const store = new Store(directory, "/tmp/downloads");
    assert.throws(() =>
      store.updateSettings({ homepage: "javascript:alert(1)" }),
    );
    assert.throws(() => store.updateSettings({ uiScale: Number.NaN }));
    assert.throws(() =>
      store.updateSettings({
        searchEngine: "custom",
        customSearchUrl: "file:///%s",
      }),
    );
    assert.throws(() => store.updateSettings({ extra: true } as never));
    assert.equal(store.settings.searchEngine, "google");
  }));
test("stored active downloads become interrupted after restart", () =>
  temporary((directory) => {
    const store = new Store(directory, "/tmp/downloads");
    store.downloads.push({
      id: "test",
      name: "hello.txt",
      url: "https://example.com/file",
      path: "/tmp/hello.txt",
      received: 2,
      total: 5,
      speed: 50,
      state: "progressing",
      paused: false,
      canResume: true,
      startedAt: 1,
      private: false,
    });
    store.changed("downloads");
    store.flush();
    const again = new Store(directory, "/tmp/downloads");
    assert.equal(again.downloads[0].state, "interrupted");
    assert.equal(again.downloads[0].canResume, false);
  }));
test("permission policy keeps camera and microphone decisions independent", () => {
  assert.deepEqual(permissionKeys("media", { mediaTypes: ["audio"] }), [
    "microphone",
  ]);
  assert.deepEqual(permissionKeys("media", { mediaTypes: ["video"] }), [
    "camera",
  ]);
  assert.deepEqual(permissionKeys("media", { mediaType: "audio" }), [
    "microphone",
  ]);
  assert.deepEqual(permissionKeys("media", { mediaType: "unknown" }), []);
  assert.deepEqual(permissionKeys("usb", {}), []);
});
test("permission origins reject opaque, malformed and privileged protocols", () => {
  assert.equal(
    permissionOrigin("https://example.com/page"),
    "https://example.com",
  );
  assert.equal(
    permissionOrigin("http://localhost:3000/x"),
    "http://localhost:3000",
  );
  assert.equal(permissionOrigin("pixel-app://ui/index.html"), null);
  assert.equal(permissionOrigin("data:text/html,hi"), null);
  assert.equal(permissionOrigin("file:///etc/passwd"), null);
  assert.equal(permissionOrigin("https://user:password@example.com"), null);
});
