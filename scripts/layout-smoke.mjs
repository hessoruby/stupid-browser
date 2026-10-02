import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const profile = await mkdtemp(join(tmpdir(), "sb-layout-")), findings = [];
await mkdir("test-results/layout", { recursive: true });
let app;
try {
  app = await electron.launch({ args: [resolve(".")], chromiumSandbox: true, env: { ...process.env, PIXEL_USER_DATA: profile } });
  const page = await app.firstWindow(); await page.waitForFunction(() => !!window.pixel);
  for (const width of [320, 390, 460, 650, 1200, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    for (const route of ["newtab", "settings", "history", "downloads", "profiles"]) {
      await page.evaluate(route => window.pixel.invoke("navigate", { input: "pixel://" + route }), route);
      await page.getByRole("heading", { name: route === "newtab" ? "STUPID BROWSER" : route.toUpperCase(), exact: true }).waitFor();
      await page.screenshot({ path: `test-results/layout/${route}-${width}.png` });
      const issues = await page.evaluate(() => {
        const toolbar = document.querySelector(".toolbar");
        const controls = [...toolbar.children];
        const overlaps = [];
        for (let i = 1; i < controls.length; i++) {
          const a = controls[i - 1].getBoundingClientRect(), b = controls[i].getBoundingClientRect();
          if (a.right > b.left + 1 && a.bottom > b.top && b.bottom > a.top) overlaps.push("toolbar-control-overlap");
        }
        if (toolbar.scrollWidth > toolbar.clientWidth + 1) overlaps.push("toolbar-overflow");
        if (document.documentElement.scrollWidth > innerWidth + 1) overlaps.push("page-overflow");
        for (const e of document.querySelectorAll(".shortcuts .shortcut, .blocker-settings input, .blocker-settings select")) {
          const r = e.getBoundingClientRect();
          if (r.left < -1 || r.right > innerWidth + 1) overlaps.push("content-overflow");
        }
        return [...new Set(overlaps)];
      });
      findings.push({ width, route, issues });
    }
    await page.getByRole("button", { name: "Ad and tracker blocker", exact: true }).click();
    const panel = page.getByRole("region", { name: "Ad blocker panel" });
    const box = await panel.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width + 1);
    await page.screenshot({ path: `test-results/layout/blocker-${width}.png` });
    await page.getByRole("button", { name: "CLOSE", exact: true }).click();
  }
  await writeFile("test-results/layout/results.json", JSON.stringify(findings, null, 2));
  console.log(JSON.stringify(findings));
  assert.deepEqual(findings.filter(f => f.issues.length), []);
  console.log("PASS 30 internal page layouts and blocker panel at six widths");
} finally { if (app) await app.close(); await rm(profile, { recursive: true, force: true }); }
