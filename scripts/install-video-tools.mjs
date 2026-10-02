import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
const directory = join(
  process.env.XDG_DATA_HOME || join(homedir(), ".local/share"),
  "stupid-browser/video-tools",
);
await mkdir(directory, { recursive: true });
for (const [command, args] of [
  ["python3", ["-m", "venv", directory]],
  [
    join(directory, "bin/python"),
    ["-m", "pip", "install", "--upgrade", "yt-dlp[default]"],
  ],
]) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error || result.status !== 0)
    throw result.error || new Error(`${command} failed`);
}
console.log(
  `Installed video helper in ${directory}. ffmpeg and Node.js must be available on PATH.`,
);
