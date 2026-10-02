import { lstatSync, openSync, closeSync, fstatSync, unlinkSync } from "node:fs";
import { join, resolve, extname } from "node:path";

function shorten(value: string, maximum: number): string {
  let result = "", size = 0;
  for (const character of value) {
    size += Buffer.byteLength(character);
    if (size > maximum) break;
    result += character;
  }
  return result;
}
export function downloadName(value: string): string {
  const leaf = value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").split(/[\\/]/).pop() || "";
  let name = leaf.trim().replace(/^\.+/, "").replace(/[. ]+$/, "") || "download";
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = "download-" + name;
  const extension = shorten(extname(name), 24);
  return shorten(name.slice(0, name.length - extname(name).length), 190) + extension;
}
export function downloadDestination(directory: string, name: string, reserve: boolean, occupied: string[]): { path: string; discardEmpty: () => void } {
  const root = resolve(directory), leaf = downloadName(name), extension = extname(leaf), stem = leaf.slice(0, leaf.length - extension.length);
  for (let index = 0; index < 10000; index++) {
    const path = join(root, index ? `${stem} (${index})${extension}` : leaf);
    if (occupied.includes(path)) continue;
    try {
      if (!reserve) { lstatSync(path); continue; }
      const fd = openSync(path, "wx", 0o600);
      const stat = fstatSync(fd); closeSync(fd);
      return { path, discardEmpty: () => {
        try {
          const current = lstatSync(path);
          if (current.isFile() && !current.size && current.ino === stat.ino && current.dev === stat.dev) unlinkSync(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Empty download cleanup failed.");
        }
      } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      if (!reserve && (error as NodeJS.ErrnoException).code === "ENOENT") return {path, discardEmpty: () => {}};
      throw error;
    }
  }
  throw new Error("Too many files with this download name.");
}
