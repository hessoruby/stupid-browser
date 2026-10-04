import { test } from "node:test";
import assert from "node:assert/strict";
import { validateAction } from "../src/shared/validation";
import { siteKey, siteExcepted, localDevelopment, validatePreferences } from "../src/main/blocker/policy";
import { compileRules, safeSelector } from "../src/main/blocker/compiler";
import { BlockerRules } from "../src/main/blocker/rules";
import { FilterRepository } from "../src/main/blocker/repository";
import { filterLists, validateList, downloadList, maxListBytes, type FilterTexts, type FilterListId } from "../src/main/blocker/lists";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

function fixtures(extra = ""): FilterTexts {
  return Object.fromEntries(Object.entries(filterLists).map(([id, list]) => [id,
    `[Adblock Plus 2.0]\n! Title: ${list.title}\n! Version: test-1\n` +
    Array.from({ length: 110 }, (_, i) => `||${id}-${i}.invalid^`).join("\n") + "\n" +
    (id === "easylist" ? "||ad.example^\n@@||ad.example/allowed.js$script\nnews.example##.sponsor\n##[data-ad-slot]\nnews.example##+js(alert, unsafe)\nnews.example##div:style(background:url(https://evil.example))\n/(a+)+/$script\n" + extra :
      id === "easyprivacy" ? "||tracker.example^$third-party\n||ad.example^\n" : "||nuisance.example^\n")
  ])) as FilterTexts;
}

test("indexed rules block ads and trackers while preserving ordinary, first-party and excepted resources", () => {
  const rules = new BlockerRules(compileRules(fixtures(), 3));
  assert.equal(rules.match("https://ad.example/banner.js", "https://news.example/", "script"), "trackers");
  assert.equal(rules.match("https://tracker.example/pixel.gif", "https://news.example/", "image"), "trackers");
  assert.equal(rules.match("https://ordinary.example/app.js", "https://news.example/", "script"), undefined);
  assert.equal(rules.match("https://tracker.example/app.js", "https://tracker.example/", "script"), undefined);
  assert.equal(rules.match("https://ad.example/allowed.js", "https://news.example/", "script"), undefined);
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "pixel-app://ui/index.html", "data:text/html,evil"])
    assert.equal(rules.match(url, "https://news.example/", "script"), undefined);
});

test("modes and list toggles select maintained subscriptions without heuristic blocking", () => {
  const off = new BlockerRules(compileRules(fixtures(), 0));
  assert.equal(off.match("https://ad.example/banner.js", "https://news.example/", "script"), undefined);
  const adsOnly = new BlockerRules(compileRules(fixtures(), 1));
  assert.equal(adsOnly.match("https://ad.example/banner.js", "https://news.example/", "script"), "ads");
  assert.equal(adsOnly.match("https://tracker.example/pixel", "https://news.example/", "image"), undefined);
  const balanced = new BlockerRules(compileRules(fixtures(), 3));
  const strict = new BlockerRules(compileRules(fixtures(), 7));
  assert.equal(balanced.match("https://nuisance.example/a.js", "https://news.example/", "script"), undefined);
  assert.equal(strict.match("https://nuisance.example/a.js", "https://news.example/", "script"), "ads");
});

test("cosmetic rules can only hide elements and never inject scripts, URLs or custom properties", () => {
  const compiled = compileRules(fixtures(), 3), rules = new BlockerRules(compiled);
  const css = rules.cosmetics("https://news.example/", "balanced");
  assert.match(css, /\.sponsor/);
  assert.match(css, /display:\s*none/);
  for (const unsafe of [".a{color:red}", ".a; @import 'evil'", "#x\\7b", "div:style(color:red)", ".a\n{}"])
    assert.equal(safeSelector(unsafe), false);
  for (const unsafe of [/alert\(/, /background:/, /url\(/, /@import/]) assert.ok(!unsafe.test(css));
  assert.equal(rules.cosmetics("https://news.example/", "off"), "");
  assert.equal(rules.engine.config.loadCSPFilters, false);
  assert.equal(rules.engine.config.enableHtmlFiltering, false);
  assert.equal(rules.engine.config.loadExtendedSelectors, false);
  const damaged = new Uint8Array(compiled.data); damaged[damaged.length - 1] ^= 1;
  assert.throws(() => new BlockerRules({ ...compiled, data: damaged }));
});

test("STRICT hides indexed generic ad containers while respecting cosmetic and generichide exceptions", () => {
  const rules = new BlockerRules(compileRules(fixtures(
    "##.generic-ad\n###generic-slot\n##.generic-parent > .banner\n" +
    '##a[href*="ad-network.example/banner"]\n' +
    "##.allowed-ad\nnews.example#@#.allowed-ad\n" +
    "~excluded.example##.negated-ad\n@@||plain.example^$generichide\n" +
    "@@||news.example/clean$generichide\n"), 7));
  const strict = rules.cosmetics("https://news.example/", "strict");
  for (const selector of [".generic-ad", "#generic-slot", ".generic-parent > .banner",
    'a[href*="ad-network.example/banner"]', ".negated-ad"])
    assert.ok(strict.includes(selector), selector);
  assert.ok(!strict.includes(".allowed-ad"));
  assert.ok(!rules.cosmetics("https://excluded.example/", "strict").includes(".negated-ad"));
  assert.ok(!rules.cosmetics("https://plain.example/", "strict").includes(".generic-ad"));
  assert.ok(!rules.cosmetics("https://news.example/clean", "strict").includes(".generic-ad"));
  assert.ok(rules.cosmetics("https://news.example/", "strict").includes(".generic-ad"));
  assert.ok(!rules.cosmetics("https://news.example/", "balanced").includes(".generic-ad"));
});

test("list downloads are bounded, cookie-free, redirect-free and reject HTML or empty rules", async () => {
  const texts = fixtures();
  for (const bad of ["", "<html>blocked</html>", texts.easylist.replace("Title: EasyList", "Title: Other"), texts.easylist + "\0", texts.easylist + "a".repeat(65537)])
    assert.throws(() => validateList("easylist", bad));
  const fetcher = (async (url: unknown, options: RequestInit) => {
    assert.equal(url, filterLists.easylist.url); assert.equal(options.credentials, "omit"); assert.equal(options.redirect, "error");
    assert.ok(!JSON.stringify(options.headers).includes("Cookie"));
    return new Response(texts.easylist, { headers: { "content-type": "text/plain" } });
  }) as typeof fetch;
  assert.equal(await downloadList("easylist", fetcher), texts.easylist);
  await assert.rejects(downloadList("easylist", (async () => new Response("", { status: 502 })) as typeof fetch));
  await assert.rejects(downloadList("easylist", (async () => new Response(texts.easylist, { headers: { "content-length": String(maxListBytes + 1) } })) as typeof fetch));
});

test("valid subscriptions with long domain rules compile without unbounded individual parsing", async () => {
  const texts = fixtures();
  texts.annoyances += "! " + "a".repeat(14000) + "\n";
  assert.doesNotThrow(() => validateList("annoyances", texts.annoyances));
  const strict = new BlockerRules(compileRules(texts, 7));
  assert.equal(strict.match("https://nuisance.example/a.js", "https://news.example/", "script"), "ads");
});

test("updates atomically retain previous filters on network, validation or compilation failure and survive restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-filter-cache-")), bundled = join(root, "bundle"), cache = join(root, "cache");
  try {
    await mkdir(bundled);
    const original = fixtures();
    for (const [id, text] of Object.entries(original)) await writeFile(join(bundled, id + ".txt"), text);
    let updated = fixtures("||new-ad.example^\n"), fails = false, corrupt = false, failCompile = false, calls = 0;
    const fetcher = (async (url: string) => {
      calls++;
      if (fails) throw new Error("Offline");
      const id = (Object.keys(filterLists) as FilterListId[]).find(id => filterLists[id].url === url)!;
      return new Response(corrupt ? "<html>corrupt</html>" : updated[id]);
    }) as typeof fetch;
    const compiler = async (texts: FilterTexts, selection: number) => {
      if (failCompile) throw new Error("Compile failure");
      return compileRules(texts, selection);
    };
    const repo = new FilterRepository(cache, bundled, compiler, () => {}, fetcher);
    const initial = await repo.get(3);
    assert.equal(calls, 0);
    await Promise.all([repo.update(), repo.update()]);
    assert.equal(calls, 3);
    assert.ok(repo.lastUpdate > 0);
    assert.equal(repo.current(3)!.match("https://new-ad.example/ad.js", "https://news.example/", "script"), "ads");
    const valid = await readFile(join(cache, "rules-3.json"));
    const goodTimestamp = repo.lastUpdate;
    for (const failure of ["network", "corrupt", "compile"]) {
      fails = failure === "network"; corrupt = failure === "corrupt"; failCompile = failure === "compile";
      await assert.rejects(repo.update());
      assert.deepEqual(await readFile(join(cache, "rules-3.json")), valid);
      assert.equal(repo.lastUpdate, goodTimestamp);
      assert.ok(repo.current(3));
    }
    const restarted = new FilterRepository(cache, bundled, async () => { throw new Error("Should use compiled cache"); });
    assert.equal((await restarted.get(3)).match("https://new-ad.example/ad.js", "https://news.example/", "script"), "ads");
    assert.notEqual(repo.current(3), initial);
    assert.equal(restarted.lastUpdate, goodTimestamp);
    updated = original;
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("site exceptions respect label boundaries, public suffixes, private domains, IPs and IDNs", () => {
  assert.equal(siteKey("https://WWW.Example.com./"), "example.com");
  assert.equal(siteExcepted("https://deep.www.example.com/", ["example.com"]), true);
  assert.equal(siteExcepted("https://badexample.com/", ["example.com"]), false);
  assert.equal(siteExcepted("https://example.com.evil.org/", ["example.com"]), false);
  assert.equal(siteKey("https://shop.example.co.uk/"), "example.co.uk");
  assert.equal(siteKey("https://alice.github.io/"), "alice.github.io");
  assert.equal(siteExcepted("https://bob.github.io/", ["alice.github.io"]), false);
  assert.equal(siteKey("http://[::1]:3000/"), "[::1]");
  assert.equal(siteExcepted("http://127.0.0.2/", ["127.0.0.1"]), false);
  assert.equal(siteKey("https://bücher.de/"), "xn--bcher-kva.de");
  for (const invalid of ["com", "co.uk", "github.io", "../escape", "badexample.com/", "<script>"])
    assert.throws(() => validatePreferences({ mode: "balanced", easyList: true, easyPrivacy: true, exceptions: [invalid] }));
});

test("only actual localhost development sites are exempt", () => {
  for (const site of ["http://localhost:3000", "http://app.localhost", "http://127.0.0.2", "http://[::1]", "https://project.test"])
    assert.equal(localDevelopment(site), true, site);
  for (const site of ["https://localhost.evil.com", "https://notlocalhost.com", "https://127.0.0.1.evil.com", "https://google.com"])
    assert.equal(localDevelopment(site), false, site);
});

test("blocker IPC permits only explicit modes, list flags and bounded site exceptions", () => {
  assert.doesNotThrow(() => validateAction("blocker:configure", { mode: "balanced", easyList: true, easyPrivacy: true }));
  assert.doesNotThrow(() => validateAction("blocker:site", { disabled: true }));
  assert.doesNotThrow(() => validateAction("blocker:update", undefined));
  assert.doesNotThrow(() => validateAction("blocker:remove-exception", { hostname: "example.com" }));
  for (const payload of [{ mode: "unsafe" }, { easyList: 1 }, { script: "process.exit()" }, { url: "file:///etc/passwd" }])
    assert.throws(() => validateAction("blocker:configure", payload));
  for (const hostname of ["", "../escape", "example.com/", "user@example.com", "example.com\n", "<img>", "a".repeat(254)])
    assert.throws(() => validateAction("blocker:remove-exception", { hostname }));
});
