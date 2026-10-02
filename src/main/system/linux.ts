import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
const run = promisify(execFile);
export async function isDefaultBrowser(): Promise<boolean> {
  if (process.platform !== "linux") return false;
  try {
    const { stdout } = await run(
      "xdg-settings",
      ["get", "default-web-browser"],
      { timeout: 5000 },
    );
    return stdout.trim() === "stupid-browser.desktop";
  } catch {
    return false;
  }
}
export async function setDefaultBrowser(): Promise<void> {
  if (process.platform !== "linux")
    throw new Error("Default registration is currently supported on Linux.");
  const paths = [
    join(
      process.env.XDG_DATA_HOME || join(homedir(), ".local/share"),
      "applications/stupid-browser.desktop",
    ),
    "/usr/share/applications/stupid-browser.desktop",
  ];
  if (!paths.some(existsSync))
    throw new Error(
      "Install STUPID BROWSER desktop integration first: npm run install:local",
    );
  await run(
    "xdg-settings",
    ["set", "default-web-browser", "stupid-browser.desktop"],
    { timeout: 10000 },
  );
  for (const mime of [
    "x-scheme-handler/http",
    "x-scheme-handler/https",
    "text/html",
  ])
    await run("xdg-mime", ["default", "stupid-browser.desktop", mime], {
      timeout: 5000,
    });
  if (!(await isDefaultBrowser()))
    throw new Error(
      "The desktop environment did not accept the default-browser change.",
    );
}
