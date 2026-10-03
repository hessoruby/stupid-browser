import { mkdir as ensureResultsDirectory } from "node:fs/promises";
await ensureResultsDirectory("test-results/screenshots", { recursive: true });
import { _electron as electron } from "playwright";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const profile = await mkdtemp(join(tmpdir(), "sb-sites-"));
const results = [];
let application;
try {
  application = await electron.launch({
    args: [resolve(".")],
    chromiumSandbox: true,
    env: { ...process.env, PIXEL_USER_DATA: profile },
  });
  const page = await application.firstWindow();
  await page.waitForFunction(() => !!window.pixel);
  for (const url of [
    "https://www.google.com",
    "https://www.youtube.com",
    "https://github.com",
    "https://www.reddit.com",
    "https://en.wikipedia.org",
    "https://mail.google.com",
    "https://docs.google.com",
    "https://discord.com/app",
    "https://web.whatsapp.com",
    "https://open.spotify.com",
    "https://www.twitch.tv",
    "https://chatgpt.com",
    "https://vercel.com",
  ]) {
    await page.evaluate(
      (url) => window.pixel.invoke("navigate", { input: url }),
      url,
    );
    const deadline = Date.now() + 20000;
    let tab;
    do {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const state = await page.evaluate(() => window.pixel.invoke("state:get"));
      tab = state.tabs.find((t) => t.id === state.activeTabId);
    } while (tab.loading && Date.now() < deadline);
    const result = {
      requested: url,
      finalURL: tab.url,
      title: tab.title,
      error: tab.error || null,
      loadingAtDeadline: tab.loading,
      security: tab.security,
    };
    results.push(result);
    console.log(JSON.stringify(result));
  }
} finally {
  if (application) await application.close();
  await writeFile(
    "test-results/public-sites.json",
    JSON.stringify(
      {
        date: new Date().toISOString(),
        scope:
          "Public landing pages only; account sign-in and site-specific playback are not verified.",
        results,
      },
      null,
      2,
    ),
  );
  await rm(profile, { recursive: true, force: true });
}
