import { Worker } from "node:worker_threads";
import { readFile, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { readJSON, writeJSON, quarantine } from "../storage/files";
import { filterLists, digest, downloadList, validateList, cacheVersion, type FilterTexts, type FilterListId } from "./lists";
import { BlockerRules } from "./rules";
import type { CompiledRules } from "./compiler";

type SavedRules = Omit<CompiledRules, "data"> & { data: string; dataHash: string; updatedAt: number };
type Compiler = (texts: FilterTexts, selection: number) => Promise<CompiledRules>;
export function workerCompiler(path: string): Compiler {
  return (texts, selection) => new Promise((resolve, reject) => {
    let responded = false;
    const worker = new Worker(path, { workerData: { texts, selection }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const timer = setTimeout(() => { void worker.terminate(); reject(new Error("Filter compilation timed out.")); }, 30000);
    worker.once("message", (message: { compiled?: CompiledRules; error?: string }) => {
      responded = true;
      clearTimeout(timer);
      if (message.compiled) resolve(message.compiled); else reject(new Error("Filter compilation failed."));
      void worker.terminate();
    });
    worker.once("error", () => { clearTimeout(timer); reject(new Error("Filter worker failed.")); });
    worker.once("exit", () => { clearTimeout(timer); if (!responded) reject(new Error("Filter worker stopped.")); });
  });
}

export class FilterRepository {
  private engines = new Map<number, BlockerRules>();
  private pending = new Map<number, Promise<BlockerRules>>();
  private updatingPromise?: Promise<void>;
  lastUpdate = 0;
  updating = false;
  message = "";
  constructor(private directory: string, private bundled: string, private compile: Compiler,
    private changed: () => void = () => {}, private fetcher: typeof fetch = fetch) {}

  current(selection: number): BlockerRules | undefined { return this.engines.get(selection); }
  private saved(compiled: CompiledRules, updatedAt: number): SavedRules {
    return { ...compiled, data: Buffer.from(compiled.data).toString("base64"), dataHash: digest(compiled.data), updatedAt };
  }
  private restore(value: unknown, selection: number): BlockerRules {
    const v = value as SavedRules;
    if (!v || v.version !== cacheVersion || v.selection !== selection || typeof v.data !== "string" ||
        v.data.length > 24 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(v.data) ||
        !Array.isArray(v.trackers) || !Number.isFinite(v.updatedAt) || v.updatedAt < 0 || v.updatedAt > Date.now() + 86400000 ||
        typeof v.hash !== "string" || !/^[0-9a-f]{64}$/.test(v.hash)) throw new Error("Invalid filter cache.");
    const data = Buffer.from(v.data, "base64");
    if (digest(data) !== v.dataHash) throw new Error("Damaged filter cache.");
    const rules = new BlockerRules({ ...v, data });
    this.lastUpdate = Math.max(this.lastUpdate, v.updatedAt);
    return rules;
  }
  async get(selection: number): Promise<BlockerRules> {
    if (!Number.isInteger(selection) || selection < 0 || selection > 7) throw new Error("Invalid filter selection.");
    if (this.updatingPromise) await this.updatingPromise.catch(() => {});
    const cached = this.engines.get(selection);
    if (cached) return cached;
    const pending = this.pending.get(selection);
    if (pending) return pending;
    const loading = this.load(selection).then(rules => { this.engines.set(selection, rules); return rules; })
      .finally(() => this.pending.delete(selection));
    this.pending.set(selection, loading);
    return loading;
  }
  private async load(selection: number): Promise<BlockerRules> {
    const path = join(this.directory, `rules-${selection}.json`);
    try { return this.restore(readJSON(path, 24 * 1024 * 1024), selection); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") quarantine(path); }
    if (selection === 3 && !existsSync(join(this.directory, "lists.json"))) {
      try {
        const rules = this.restore(readJSON(join(this.bundled, "default.json"), 24 * 1024 * 1024), selection);
        this.persist(rules.compiled);
        return rules;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Bundled filter cache unavailable; recompiling locally."); }
    }
    const rules = new BlockerRules(await this.compile(await this.texts(), selection));
    this.persist(rules.compiled);
    return rules;
  }
  private persist(compiled: CompiledRules): void {
    try { writeJSON(join(this.directory, `rules-${compiled.selection}.json`), this.saved(compiled, this.lastUpdate), false); }
    catch { console.warn("Filter cache could not be saved. Current filters remain active."); }
  }
  private async texts(): Promise<FilterTexts> {
    const path = join(this.directory, "lists.json");
    try {
      const v = readJSON(path, 26 * 1024 * 1024) as { texts: FilterTexts; updatedAt: number };
      if (!v || !v.texts || !Number.isFinite(v.updatedAt) || v.updatedAt > Date.now() + 86400000 || v.updatedAt < 0) throw new Error("Invalid filter data.");
      for (const id of Object.keys(filterLists) as FilterListId[]) validateList(id, v.texts[id]);
      this.lastUpdate = Math.max(this.lastUpdate, v.updatedAt);
      return v.texts;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") quarantine(path); }
    const texts = {} as FilterTexts;
    for (const id of Object.keys(filterLists) as FilterListId[]) texts[id] = await readFile(join(this.bundled, id + ".txt"), "utf8");
    for (const id of Object.keys(filterLists) as FilterListId[]) validateList(id, texts[id]);
    return texts;
  }
  update(): Promise<void> {
    if (this.updatingPromise) return this.updatingPromise;
    this.updating = true; this.message = "Updating filter lists…"; this.changed();
    this.updatingPromise = this.performUpdate().catch(error => {
      this.message = "Filter update failed. Previous rules are still active.";
      throw error;
    }).finally(() => { this.updating = false; this.updatingPromise = undefined; this.changed(); });
    return this.updatingPromise;
  }
  private async performUpdate(): Promise<void> {
    await Promise.all(this.pending.values());
    const entries = await Promise.all((Object.keys(filterLists) as FilterListId[]).map(async id => [id, await downloadList(id, this.fetcher)] as const));
    const texts = Object.fromEntries(entries) as FilterTexts;
    if (Buffer.byteLength(JSON.stringify({ texts, updatedAt: Date.now() })) > 26 * 1024 * 1024)
      throw new Error("Filter cache is too large.");
    const selections = [...new Set([3, ...this.engines.keys(), ...this.pending.keys()])];
    const replacements = new Map<number, BlockerRules>();
    for (const selection of selections) {
      const compiled = await this.compile(texts, selection);
      const previous = this.engines.get(selection);
      if (previous && compiled.networkCount < previous.compiled.networkCount * 0.5)
        throw new Error("Unexpectedly small filter update.");
      replacements.set(selection, new BlockerRules(compiled));
    }
    const updatedAt = Date.now();
    writeJSON(join(this.directory, "lists.json"), { texts, updatedAt });
    for (const [selection, rules] of replacements)
      writeJSON(join(this.directory, `rules-${selection}.json`), this.saved(rules.compiled, updatedAt), false);
    this.engines = replacements;
    this.lastUpdate = updatedAt;
    this.message = "Filter lists updated.";
    try {
      const names = await readdir(this.directory);
      for (const name of names.filter(name => /^rules-[0-7]\.json$/.test(name)))
        if (!replacements.has(Number(name[6]))) await unlink(join(this.directory, name));
    } catch { console.warn("Old filter cache cleanup failed. Updated filters remain active."); }
  }
  retain(selections: Set<number>): void {
    for (const selection of this.engines.keys()) if (!selections.has(selection) && selection !== 3) this.engines.delete(selection);
  }
}
