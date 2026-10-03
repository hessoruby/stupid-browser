import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { BlockerManager } from "../src/main/blocker/manager";
import { FilterRepository } from "../src/main/blocker/repository";
import { BlockerRules } from "../src/main/blocker/rules";
import { compileRules } from "../src/main/blocker/compiler";
import { filterLists, type FilterTexts } from "../src/main/blocker/lists";
import { Store } from "../src/main/storage/store";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const texts = Object.fromEntries(Object.entries(filterLists).map(([id, list]) => [id,
  `[Adblock Plus 2.0]\n! Title: ${list.title}\n` +
  Array.from({ length: 110 }, (_, i) => `||${id}-${i}.invalid^`).join("\n") +
  "\nnews.example##.sponsor\n||ad.example^\n",
])) as FilterTexts;
const rules = new Map([0, 1, 3, 7].map(selection => [selection, new BlockerRules(compileRules(texts, selection))]));

class Page extends EventEmitter {
  readonly id = 1;
  readonly styles = new Map<string, string>();
  url = "https://news.example/article";
  private nextKey = 0;
  insertion?: (key: string) => Promise<void>;
  removal?: (key: string) => Promise<void>;
  constructor(readonly session: Electron.Session) { super(); }
  isDestroyed(): boolean { return false; }
  getURL(): string { return this.url; }
  async insertCSS(css: string, options: Electron.InsertCSSOptions): Promise<string> {
    assert.equal(options.cssOrigin, "user");
    const key = `style-${++this.nextKey}`;
    this.styles.set(key, css);
    await this.insertion?.(key);
    return key;
  }
  async removeInsertedCSS(key: string): Promise<void> {
    await this.removal?.(key);
    this.styles.delete(key);
  }
}

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "sb-blocker-lifecycle-"));
  const store = new Store(directory, join(directory, "downloads"));
  const loaded = new Map<number, BlockerRules>([[3, rules.get(3)!]]);
  t.mock.method(FilterRepository.prototype, "get", async (selection: number) => {
    const value = rules.get(selection)!;
    loaded.set(selection, value);
    return value;
  });
  t.mock.method(FilterRepository.prototype, "current", (selection: number) => loaded.get(selection));
  const normal = {} as Electron.Session;
  const manager = new BlockerManager(store, normal, directory, directory, () => {});
  manager.attachSession(normal);
  await manager.ready;
  t.after(() => { manager.close(); store.flush(); rmSync(directory, { recursive: true, force: true }); });
  return { manager, store, normal, loaded };
}

test("compiling a mode or list change preserves newer site exceptions", async t => {
  for (const privateMode of [false, true]) for (const patch of [{ mode: "strict" as const }, { easyPrivacy: false }]) {
    await t.test(`${privateMode ? "private" : "normal"} ${"mode" in patch ? "mode" : "list"}`, async t => {
      const { manager, normal, loaded } = await fixture(t);
      const session = privateMode ? {} as Electron.Session : normal;
      manager.attachSession(session);
      manager.setSite(session, "https://previous.example/", true);
      const started = deferred<void>(), release = deferred<void>();
      t.mock.method(manager.repository, "get", async (selection: number) => {
        started.resolve();
        await release.promise;
        const value = rules.get(selection)!;
        loaded.set(selection, value);
        return value;
      });
      const configuring = manager.configure(session, patch);
      await started.promise;
      manager.removeException(session, "previous.example");
      manager.setSite(session, "https://newer.example/", true);
      release.resolve();
      await configuring;
      const state = manager.state(session, undefined, "https://newer.example/");
      assert.deepEqual(state.exceptions, ["newer.example"]);
      assert.equal(state.siteDisabled, true);
      assert.equal(state.mode, "mode" in patch ? "strict" : "balanced");
      assert.equal(state.easyPrivacy, "mode" in patch);
    });
  }
});

test("same-document navigation resets counts while OFF removes the existing cosmetic sheet", async t => {
  const { manager, normal } = await fixture(t);
  const page = new Page(normal);
  manager.attachContents(page as unknown as Electron.WebContents, () => page.url, () => {});
  page.emit("dom-ready");
  await setImmediate();
  assert.equal(page.styles.size, 1);
  assert.equal(manager.popup(page as unknown as Electron.WebContents, "https://ad.example/popup", page.url), true);
  assert.equal(manager.state(normal, page.id, page.url).total, 1);
  page.url = "https://news.example/next-article";
  manager.navigation(page.id);
  assert.equal(manager.state(normal, page.id, page.url).total, 0);
  await manager.configure(normal, { mode: "off" });
  assert.equal(page.styles.size, 0);
});

test("an older cosmetic insertion cannot replace a newer sheet or survive OFF", async t => {
  const { manager, normal } = await fixture(t);
  const page = new Page(normal);
  const started = deferred<void>(), release = deferred<void>();
  page.insertion = async key => {
    if (key === "style-1") { started.resolve(); await release.promise; }
  };
  manager.attachContents(page as unknown as Electron.WebContents, () => page.url, () => {});
  page.emit("dom-ready");
  await started.promise;
  await manager.configure(normal, { mode: "strict" });
  release.resolve();
  await setImmediate();
  assert.deepEqual([...page.styles.keys()], ["style-2"]);
  await manager.configure(normal, { mode: "off" });
  assert.equal(page.styles.size, 0);
});

test("a superseded cosmetic removal does not insert another active sheet", async t => {
  const { manager, normal } = await fixture(t);
  const page = new Page(normal);
  manager.attachContents(page as unknown as Electron.WebContents, () => page.url, () => {});
  page.emit("dom-ready");
  await setImmediate();
  const started = deferred<void>(), release = deferred<void>(), inserted = deferred<void>();
  page.removal = async key => {
    if (key === "style-1") { started.resolve(); await release.promise; }
  };
  page.insertion = async key => { if (key === "style-3") await inserted.promise; };
  page.emit("dom-ready");
  await started.promise;
  await manager.configure(normal, { mode: "strict" });
  release.resolve();
  await setImmediate();
  const active = [...page.styles.keys()];
  inserted.resolve();
  await setImmediate();
  assert.deepEqual(active, ["style-2"]);
});
