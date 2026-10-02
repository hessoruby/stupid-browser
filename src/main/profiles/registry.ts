import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  existsSync,
  openSync,
  closeSync,
} from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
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
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.refresh();
  }
  refresh(): void {
    const file = join(this.root, "profiles.json");
    if (!existsSync(file)) {
      this.records = [];
      return;
    }
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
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
      )
    )
      throw new Error(
        "Invalid profile registry. Restore profiles.json from a backup before opening protected profiles.",
      );
    this.records = data;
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
      let fd: number;
      try {
        fd = openSync(lock, "wx", 0o600);
      } catch {
        throw new Error("Profile registry is busy. Try again shortly.");
      }
      try {
        this.refresh();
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
        this.records.push(record);
        const temp = join(this.root, "profiles.json.tmp");
        writeFileSync(temp, JSON.stringify(this.records, null, 2), {
          mode: 0o600,
        });
        renameSync(temp, join(this.root, "profiles.json"));
        mkdirSync(this.directory(record.id), { recursive: true, mode: 0o700 });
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
  ticket(id: string): string {
    this.directory(id);
    const directory = join(this.root, "profile-tickets");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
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
      const ticket = JSON.parse(readFileSync(file, "utf8"));
      unlinkSync(file);
      return (
        ticket.id === id &&
        typeof ticket.expires === "number" &&
        ticket.expires >= Date.now()
      );
    } catch {
      return false;
    }
  }
}
