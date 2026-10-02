import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const profile = await mkdtemp(join(tmpdir(), "sb-site-icons-"));
let app;
try {
  app = await electron.launch({
    args: [resolve(".")],
    chromiumSandbox: true,
    env: { ...process.env, PIXEL_USER_DATA: profile },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.pixel);
  const invoke = (action, payload) =>
    page.evaluate(
      ({ action, payload }) => window.pixel.invoke(action, payload),
      { action, payload },
    );
  const sites = [
    ["GitHub", "https://github.com/"],
    ["YouTube", "https://www.youtube.com/"],
    ["Reddit", "https://www.reddit.com/"],
    ["itch.io", "https://itch.io/"],
    ["Wikipedia", "https://www.wikipedia.org/"],
  ];
  for (const [title, url] of sites.slice(2))
    await invoke("shortcut:save", { title, url });
  const deadline = Date.now() + 45000;
  let state;
  while (Date.now() < deadline) {
    state = await invoke("state:get");
    if (state.shortcuts.every((s) => state.favicons[s.id])) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  for (const [title, url] of sites) {
    state = await invoke("state:get");
    const shortcut = state.shortcuts.find((s) => s.url === url);
    if (!state.favicons[shortcut.id]) {
      await invoke("navigate", { input: url });
      const end = Date.now() + 20000;
      while (Date.now() < end) {
        state = await invoke("state:get");
        if (state.favicons[shortcut.id]) break;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    assert.ok(
      state.favicons[shortcut.id],
      title + " actual favicon unavailable",
    );
  }
  state = await invoke("state:get");
  assert.notEqual(state.favicons.github, state.favicons.youtube);
  await invoke("navigate", { input: "pixel://newtab" });
  await page.waitForFunction(
    () => document.querySelectorAll(".shortcut-favicon").length === 5,
  );
  for (const img of await page.locator(".shortcut-favicon").all()) {
    await img.evaluate((img) => img.decode());
    assert.equal(await img.evaluate((img) => img.naturalWidth > 0), true);
  }
  await mkdir("test-results/screenshots", { recursive: true });
  await page.screenshot({
    path: "test-results/screenshots/shortcut-real-favicons.png",
  });
  await new Promise((r) => setTimeout(r, 350));
  const cache = JSON.parse(
    await readFile(join(profile, "browser/favicons.json"), "utf8"),
  );
  assert.ok(cache.length <= 128);
  assert.ok(cache.every(([, e]) => e.image.length <= 64000));
  await writeFile(
    "test-results/favicons-results.json",
    JSON.stringify(
      {
        success: true,
        sites: sites.map(([title, url]) => ({ title, url })),
        cacheEntries: cache.length,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS actual GitHub, YouTube, Reddit, itch.io and Wikipedia favicons, distinct icons, safe decoding and bounded cache",
  );
} finally {
  if (app) await app.close();
  await rm(profile, { recursive: true, force: true });
}
