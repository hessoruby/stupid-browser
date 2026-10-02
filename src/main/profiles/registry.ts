import {
  writeFileSync,
  unlinkSync,
  existsSync,
  openSync,
  closeSync,
  statSync,
  readdirSync,
  rmSync,
  readlinkSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { readJSON, writeJSON, privateDirectory, quarantine } from "../storage/files";
interface ProfileRecord {
  id: string;
  username: string;
  salt: string;
  hash: string;
}
export interface ProfileSummary {
  id: string;
  username: string;
  protected: boolean;
}
const key = (password: string, salt: string): Promise<Buffer> =>
  new Promise((resolve, reject) =>
    scrypt(
      password,
      salt,
      32,
      { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, result) => (error ? reject(error) : resolve(result)),
    ),
  );
export class ProfileRegistry {
  private records: ProfileRecord[] = [];
  private attempts = new Map<string, { count: number; until: number }>();
  private pending = 0;
  damaged = false;
  readonly warnings: string[] = [];
  constructor(readonly root: string) {
    privateDirectory(root);
    this.refresh();
  }
  refresh(): void {
    const file = join(this.root, "profiles.json");
    if (!existsSync(file) && !existsSync(file + ".bak")) {
      this.records = [];
      if (readdirSync(this.root).some(name => name.startsWith("profiles.json.corrupt-"))) {
        this.damaged = true;
        if (!this.warnings.length) this.warnings.push("Profile registry is damaged. Protected profiles stay locked; restore the registry from a backup.");
      }
      return;
    }
    const load = (path: string): ProfileRecord[] => {
    const data: unknown = readJSON(path, 128 * 1024);
    if (
      !Array.isArray(data) ||
      data.length > 50 ||
      !data.every(
        (record) =>
          record &&
          typeof record === "object" &&
          /^[0-9a-f-]{36}$/.test(record.id) &&
          /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/.test(record.username) &&
          /^[0-9a-f]{32}$/.test(record.salt) &&
          /^[0-9a-f]{64}$/.test(record.hash),
      ) || new Set(data.map(record => record.id)).size !== data.length ||
      new Set(data.map(record => record.username.toLowerCase())).size !== data.length ||
      data.some(record => record.username.toLowerCase() === "default")
    )
      throw new Error(
        "Invalid profile registry. Restore profiles.json from a backup before opening protected profiles.",
      );
    return data;
    };
    try {
      this.records = load(file);
      this.damaged = false;
    } catch {
      quarantine(file);
      try {
        this.records = load(file + ".bak");
        writeJSON(file, this.records);
        this.damaged = false;
        if (!this.warnings.includes("Profile registry recovered from its last valid copy.")) this.warnings.push("Profile registry recovered from its last valid copy.");
      } catch {
        quarantine(file + ".bak");
        this.records = [];
        this.damaged = true;
        if (!this.warnings.length) this.warnings.push("Profile registry is damaged. Protected profiles stay locked; restore the registry from a backup.");
      }
    }
    const lock = join(this.root, "profiles.lock");
    let canRecover = !existsSync(lock);
    if (!canRecover) {
      try {
        const owner = readJSON(lock, 1024) as { pid?: unknown };
        if (typeof owner.pid === "number" && Number.isInteger(owner.pid) && owner.pid > 0) {
          try { process.kill(owner.pid, 0); }
          catch (error) { canRecover = (error as NodeJS.ErrnoException).code === "ESRCH"; }
        }
      } catch { canRecover = existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 30000; }
    }
    for (const record of canRecover ? this.records : []) {
      const directory = join(this.root, "profiles", record.id);
      if (!existsSync(directory) && existsSync(directory + ".deleting")) {
        try { renameSync(directory + ".deleting", directory); }
        catch { throw new Error("Interrupted profile deletion could not be recovered."); }
      }
    }
  }
  list(): ProfileSummary[] {
    return [
      { id: "default", username: "Default", protected: false },
      ...this.records.map((record) => ({
        id: record.id,
        username: record.username,
        protected: true,
      })),
    ];
  }
  directory(id: string): string {
    if (id === "default") return this.root;
    if (!this.records.some((record) => record.id === id))
      throw new Error("Unknown profile.");
    return join(this.root, "profiles", id);
  }
  async create(username: string, password: string): Promise<ProfileSummary> {
    if (this.damaged) throw new Error("Recover the damaged profile registry before creating profiles.");
    username = username.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/.test(username))
      throw new Error(
        "Username must be 3–32 letters, numbers, dots, underscores or dashes.",
      );
    if (password.length < 6 || password.length > 256)
      throw new Error("Password must contain 6–256 characters.");
    if (this.pending >= 2)
      throw new Error(
        "Another profile operation is running. Try again shortly.",
      );
    this.pending++;
    try {
      const salt = randomBytes(16).toString("hex");
      const hash = (await key(password, salt)).toString("hex");
      const lock = join(this.root, "profiles.lock");
      const fd = this.acquireLock(lock);
      try {
        this.refresh();
        if (this.damaged) throw new Error("Recover the damaged profile registry first.");
        if (
          this.list().some(
            (profile) =>
              profile.username.toLowerCase() === username.toLowerCase(),
          )
        )
          throw new Error(
            "That username already exists. Choose a unique username.",
          );
        if (this.records.length >= 50)
          throw new Error("The profile limit is 50.");
        const record = { id: randomUUID(), username, salt, hash };
        privateDirectory(join(this.root, "profiles", record.id));
        writeJSON(join(this.root, "profiles.json"), [...this.records, record]);
        this.records.push(record);
        return { id: record.id, username, protected: true };
      } finally {
        closeSync(fd);
        unlinkSync(lock);
      }
    } finally {
      this.pending--;
    }
  }
  async authenticate(id: string, password: string): Promise<void> {
    this.refresh();
    if (id === "default") return;
    const record = this.records.find((profile) => profile.id === id);
    if (!record) throw new Error("Unknown profile.");
    const attempt = this.attempts.get(id);
    if (attempt && attempt.until > Date.now())
      throw new Error("Too many password attempts. Wait 30 seconds.");
    if (password.length > 256 || this.pending >= 2)
      throw new Error(
        "Invalid password or another profile operation is running.",
      );
    this.pending++;
    try {
      const hash = await key(password, record.salt);
      if (!timingSafeEqual(hash, Buffer.from(record.hash, "hex"))) {
        const count = (attempt?.count || 0) + 1;
        this.attempts.set(id, {
          count,
          until: count >= 5 ? Date.now() + 30000 : 0,
        });
        throw new Error("Incorrect password.");
      }
      this.attempts.delete(id);
    } finally {
      this.pending--;
    }
  }
  async remove(id: string, password: string): Promise<void> {
    if (id === "default") throw new Error("The existing-data profile cannot be deleted here.");
    await this.authenticate(id, password);
    const directory = this.directory(id);
    try {
      const singleton = readlinkSync(join(directory, "SingletonLock"));
      const pid = Number(singleton.split("-").at(-1));
      if (Number.isInteger(pid) && pid > 0) {
        let running = true;
        try { process.kill(pid, 0); } catch (error) { running = (error as NodeJS.ErrnoException).code !== "ESRCH"; }
        if (running) throw new Error("Close this profile before deleting it.");
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT" && (error as NodeJS.ErrnoException).code !== "EINVAL") throw error; }
    const lock = join(this.root, "profiles.lock");
    const fd = this.acquireLock(lock);
    try {
      this.refresh();
      if (this.damaged || !this.records.some(record => record.id === id)) throw new Error("Profile is unavailable.");
      const remaining = this.records.filter(record => record.id !== id);
      const staged = directory + ".deleting";
      if (existsSync(staged)) throw new Error("Profile deletion needs recovery before it can continue.");
      renameSync(directory, staged);
      try { writeJSON(join(this.root, "profiles.json"), remaining); }
      catch (error) { renameSync(staged, directory); throw error; }
      this.records = remaining;
      try { rmSync(staged, { recursive: true, force: true }); }
      catch { throw new Error("Profile was removed, but some files could not be erased. Check filesystem permissions."); }
      const tickets = join(this.root, "profile-tickets");
      if (existsSync(tickets)) for (const name of readdirSync(tickets).filter(name => /^[0-9a-f]{64}\.json$/.test(name))) {
        try {
          const ticket = readJSON(join(tickets, name), 1024) as { id?: unknown };
          if (ticket.id === id) unlinkSync(join(tickets, name));
        } catch { quarantine(join(tickets, name)); }
      }
    } finally { closeSync(fd); unlinkSync(lock); }
  }
  private acquireLock(lock: string): number {
    if (existsSync(lock)) {
      try {
        const owner = readJSON(lock, 1024) as { pid?: unknown };
        if (typeof owner.pid === "number" && Number.isInteger(owner.pid) && owner.pid > 0) {
          try { process.kill(owner.pid, 0); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") unlinkSync(lock); }
        }
      } catch { if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 30000) unlinkSync(lock); }
    }
    let fd: number | undefined;
    try {
      fd = openSync(lock, "wx", 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid }));
      return fd;
    } catch {
      if (fd !== undefined) { closeSync(fd); unlinkSync(lock); }
      throw new Error("Profile registry is busy. Try again shortly.");
    }
  }
  ticket(id: string): string {
    this.directory(id);
    const directory = join(this.root, "profile-tickets");
    privateDirectory(directory);
    for (const name of readdirSync(directory).filter(name => /^[0-9a-f]{64}\.json$/.test(name))) {
      try {
        const ticket = readJSON(join(directory,name),1024) as {expires?:unknown};
        if (typeof ticket.expires !== "number" || ticket.expires < Date.now()) unlinkSync(join(directory,name));
      } catch { quarantine(join(directory,name)); }
    }
    const token = randomBytes(32).toString("hex");
    writeFileSync(
      join(directory, token + ".json"),
      JSON.stringify({ id, expires: Date.now() + 30000 }),
      { flag: "wx", mode: 0o600 },
    );
    return token;
  }
  consumeTicket(id: string, token: string): boolean {
    if (!/^[0-9a-f]{64}$/.test(token)) return false;
    const file = join(this.root, "profile-tickets", token + ".json");
    try {
      const ticket = readJSON(file, 1024) as {id?:unknown; expires?:unknown};
      unlinkSync(file);
      return (
        ticket.id === id &&
        typeof ticket.expires === "number" &&
        ticket.expires >= Date.now() && ticket.expires <= Date.now() + 30000
      );
    } catch {
      return false;
    }
  }
}
