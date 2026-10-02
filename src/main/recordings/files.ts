import { mkdir, open, rename, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
interface Job {
  id: string;
  owner: number;
  path: string;
  handle: FileHandle;
  queue: Promise<void>;
  bytes: number;
  pending: number;
  finishing: boolean;
}
export class RecordingFiles {
  private jobs = new Map<string, Job>();
  async create(
    owner: number,
    directory: string,
  ): Promise<{ id: string; path: string }> {
    if ([...this.jobs.values()].some((job) => job.owner === owner))
      throw new Error("This window is already recording.");
    await mkdir(directory, { recursive: true });
    const id = randomUUID();
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const path = join(
      directory,
      `sb-recording-${timestamp}-${id.slice(0, 8)}.webm`,
    );
    const handle = await open(path + ".part", "wx", 0o600);
    this.jobs.set(id, {
      id,
      owner,
      path,
      handle,
      queue: Promise.resolve(),
      bytes: 0,
      pending: 0,
      finishing: false,
    });
    return { id, path };
  }
  private get(owner: number, id: string): Job {
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner)
      throw new Error("Recording has expired or belongs to another window.");
    return job;
  }
  async append(owner: number, id: string, data: Uint8Array): Promise<void> {
    const job = this.get(owner, id);
    if (
      !(data instanceof Uint8Array) ||
      data.byteLength === 0 ||
      data.byteLength > 16 * 1024 * 1024
    )
      throw new Error("Invalid recording chunk.");
    if (job.finishing || job.pending >= 4)
      throw new Error("Recording cannot accept more data.");
    job.pending++;
    job.queue = job.queue.then(async () => {
      let offset = 0;
      while (offset < data.byteLength) {
        const { bytesWritten } = await job.handle.write(
          data,
          offset,
          data.byteLength - offset,
        );
        if (!bytesWritten) throw new Error("Could not write recording data.");
        offset += bytesWritten;
        job.bytes += bytesWritten;
      }
    });
    try {
      await job.queue;
    } finally {
      job.pending--;
    }
  }
  async finish(owner: number, id: string): Promise<string | undefined> {
    const job = this.get(owner, id);
    if (job.finishing) throw new Error("Recording is already being saved.");
    job.finishing = true;
    try {
      await job.queue;
      await job.handle.sync();
      await job.handle.close();
      if (!job.bytes) {
        await unlink(job.path + ".part");
        return;
      }
      await rename(job.path + ".part", job.path);
      return job.path;
    } finally {
      await job.handle.close().catch(() => {});
      this.jobs.delete(id);
    }
  }
}
