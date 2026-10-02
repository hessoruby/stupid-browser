import { copyFile, mkdir, writeFile, access } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
const root = resolve(".");
if (process.platform !== "linux")
  throw new Error("This installer supports Linux.");
const data = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
const bin = join(homedir(), ".local/bin");
const quoted = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const packaged = join(root, "release/linux-unpacked/stupid-browser");
let launch;
try {
  await access(packaged);
  launch = `exec ${quoted(packaged)} "$@"\n`;
} catch {
  await access(join(root, "dist/main/main.js"));
  const electron = join(root, "node_modules/electron/dist/electron");
  await access(electron);
  launch = `exec ${quoted(electron)} ${quoted(root)} "$@"\n`;
}
await mkdir(bin, { recursive: true });
await writeFile(
  join(bin, "stupid-browser"),
  "#!/bin/sh\nunset ELECTRON_RUN_AS_NODE\n" + launch,
  { mode: 0o755 },
);
await writeFile(
  join(bin, "sb"),
  "#!/bin/sh\nexec " + quoted(join(bin, "stupid-browser")) + ' "$@"\n',
  { mode: 0o755 },
);
await mkdir(join(data, "applications"), { recursive: true });
await mkdir(join(data, "icons/hicolor/256x256/apps"), { recursive: true });
await copyFile(
  join(root, "assets/icons/256x256.png"),
  join(data, "icons/hicolor/256x256/apps/stupid-browser.png"),
);
const execPath = join(bin, "stupid-browser")
  .replaceAll("\\", "\\\\")
  .replaceAll('"', '\\"')
  .replaceAll("`", "\\`")
  .replaceAll("$", "\\$")
  .replaceAll("%", "%%");
await writeFile(
  join(data, "applications/stupid-browser.desktop"),
  `[Desktop Entry]\nVersion=1.0\nType=Application\nName=Stupid Browser\nGenericName=Web Browser\nComment=An original monochrome Chromium browser\nExec="${execPath}" %U\nIcon=stupid-browser\nTerminal=false\nCategories=Network;WebBrowser;\nMimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;\nStartupWMClass=stupid-browser\nKeywords=Browser;Web;Internet;Pixel;\n`,
);
spawnSync("update-desktop-database", [join(data, "applications")], {
  stdio: "inherit",
});
const fishDirectory = join(
  process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
  "fish/functions",
);
await mkdir(fishDirectory, { recursive: true });
await writeFile(
  join(fishDirectory, "sb.fish"),
  "function sb --description 'Launch Stupid Browser'\n    ~/.local/bin/stupid-browser $argv\nend\n",
);
console.log(
  "Installed desktop entry, icon and launcher: " + join(bin, "stupid-browser"),
);
console.log("Fish command installed: sb [URL]");
console.log(
  "Add ~/.local/bin to PATH if needed. Default browser was not changed.",
);
