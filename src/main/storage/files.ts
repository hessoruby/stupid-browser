import { constants, openSync, closeSync, fstatSync, fsyncSync, readFileSync, writeFileSync, renameSync, mkdirSync, chmodSync, lstatSync, unlinkSync, readdirSync } from "node:fs";
import { dirname, basename, join } from "node:path";
import { randomUUID } from "node:crypto";

export function readJSON(path: string, maximum = 128 * 1024 * 1024): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maximum) throw new Error("Invalid or oversized data file.");
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally { closeSync(fd); }
}

export function privateDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) throw new Error("Invalid data directory.");
  chmodSync(path, 0o700);
}

function replace(path: string, data: string): void {
  const temp = path + ".tmp-" + randomUUID();
  const fd = openSync(temp, "wx", 0o600);
  try {
    try { writeFileSync(fd, data); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(temp, path);
  }
  finally {
    try { unlinkSync(temp); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export function writeJSON(path: string, value: unknown, backup = true): void {
  const data = JSON.stringify(value);
  if (data === undefined || Buffer.byteLength(data) > 128 * 1024 * 1024)
    throw new Error("Invalid or oversized browser data.");
  privateDirectory(dirname(path));
  if (backup) replace(path + ".bak", data);
  replace(path, data);
  if (process.platform !== "win32") {
    const directory = openSync(dirname(path), constants.O_RDONLY);
    try { fsyncSync(directory); } finally { closeSync(directory); }
  }
}

export function quarantine(path: string): void {
  try {
    const stat = lstatSync(path);
    if (stat.isFile()) chmodSync(path, 0o600);
    renameSync(path, path + ".corrupt-" + Date.now() + "-" + randomUUID().slice(0, 8));
    const prefix = basename(path) + ".corrupt-";
    const older = readdirSync(dirname(path)).filter(name => name.startsWith(prefix)).sort().slice(0, -3);
    for (const name of older) unlinkSync(join(dirname(path), name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Browser data backup failed", (error as NodeJS.ErrnoException).code || "IO_ERROR");
  }
}

export function removeRecoveryFiles(path: string): void {
  const name = basename(path);
  for (const file of readdirSync(dirname(path)))
    if (file === name + ".bak" || file === name + ".tmp" || file.startsWith(name + ".tmp-") || file.startsWith(name + ".corrupt-"))
      unlinkSync(join(dirname(path), file));
}
