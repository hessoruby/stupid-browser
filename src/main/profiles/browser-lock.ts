import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { privateDirectory, quarantine, readJSON, writeJSON } from "../storage/files";

interface LockRecord { version: 1; salt: string; hash: string }
const derive = (password: string, salt: string): Promise<Buffer> => new Promise((resolve, reject) =>
  scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
    (error, result) => error ? reject(error) : resolve(result)));

export class BrowserLock {
  private record?: LockRecord;
  private busy = false;
  private failures = 0;
  damaged = false;
  constructor(readonly directory: string) {
    privateDirectory(directory);
    const file = join(directory, "browser-lock.json");
    const load = (path: string): LockRecord => {
      const value = readJSON(path, 1024) as LockRecord;
      if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== 1 ||
          Object.keys(value).some(key => !["version", "salt", "hash"].includes(key)) ||
          !/^[0-9a-f]{32}$/.test(value.salt) || !/^[0-9a-f]{64}$/.test(value.hash))
        throw new Error("Invalid browser lock.");
      return value;
    };
    if (!existsSync(file) && !existsSync(file + ".bak")) {
      this.damaged = readdirSync(directory).some(name => name.startsWith("browser-lock.json.corrupt-"));
      return;
    }
    try { this.record = load(file); }
    catch {
      quarantine(file);
      try { this.record = load(file + ".bak"); writeJSON(file, this.record); }
      catch { quarantine(file + ".bak"); this.damaged = true; }
    }
  }
  get enabled(): boolean { return !!this.record || this.damaged; }
  get exhausted(): boolean { return this.failures >= 3; }
  async configure(password: string): Promise<void> {
    if (this.damaged || this.busy || this.enabled) throw new Error("Browser lock is already configured or unavailable.");
    if (typeof password !== "string" || password.length < 5 || password.length > 256 || password.includes("\0"))
      throw new Error("Passcode must contain 5–256 characters.");
    this.busy = true;
    try {
      const salt = randomBytes(16).toString("hex");
      const record: LockRecord = { version: 1, salt, hash: (await derive(password, salt)).toString("hex") };
      writeJSON(join(this.directory, "browser-lock.json"), record);
      this.record = record;
    } finally { this.busy = false; }
  }
  async authenticate(password: string): Promise<boolean> {
    if (this.busy || this.exhausted) return false;
    this.busy = true;
    try {
      let accepted = !this.enabled;
      if (this.record && typeof password === "string" && password.length <= 256 && !password.includes("\0"))
        accepted = timingSafeEqual(await derive(password, this.record.salt), Buffer.from(this.record.hash, "hex"));
      if (!accepted) this.failures++;
      return accepted;
    } finally { this.busy = false; }
  }
}
