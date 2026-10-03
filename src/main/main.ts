import { app, protocol } from "electron";
import { join } from "node:path";
import { ProfileRegistry } from "./profiles/registry";
import { ProfileController } from "./profiles/controller";
import { PixelApplication } from "./application";
import { isWebURL } from "../shared/urls";
import { unsafeRuntimeOption, guardedSwitches } from "./security/runtime";
import { readJSON } from "./storage/files";
import { BrowserLock } from "./profiles/browser-lock";
import { unlockBrowser, LockClosed } from "./profiles/unlock-window";
const unsafeOption = unsafeRuntimeOption([
  ...process.argv,
  ...guardedSwitches
    .filter(name => name !== "allow-file-access-from-files" && app.commandLine.hasSwitch(name))
    .map(name => "--" + name + "=" + app.commandLine.getSwitchValue(name)),
], app.isPackaged);
if (unsafeOption) {
  console.error("Unsafe browser startup option rejected:", unsafeOption);
  app.exit(1);
}
app.commandLine.removeSwitch("allow-file-access-from-files");
const override = process.env.PIXEL_USER_DATA;
if (override) app.setPath("userData", override);
const registry = new ProfileRegistry(app.getPath("userData"));
const profileArgument = process.argv
  .find((argument) => argument.startsWith("--sb-profile="))
  ?.slice(13);
const ticketArgument =
  process.argv
    .find((argument) => argument.startsWith("--sb-ticket="))
    ?.slice(12) || "";
const authenticatedProfile =
  profileArgument &&
  registry.list().some((profile) => profile.id === profileArgument) &&
  registry.consumeTicket(profileArgument, ticketArgument)
    ? profileArgument
    : "default";
if (authenticatedProfile !== "default")
  app.setPath("userData", registry.directory(authenticatedProfile));
const needsProfileSelection =
  authenticatedProfile === "default" &&
  !ticketArgument &&
  (registry.damaged || registry.list().some((profile) => profile.protected));
try {
  const settings = readJSON(join(app.getPath("userData"), "browser/settings.json"), 128 * 1024) as {hardwareAcceleration?:unknown};
  if (settings.hardwareAcceleration === false)
    app.disableHardwareAcceleration();
} catch {}
protocol.registerSchemesAsPrivileged([
  {
    scheme: "pixel-app",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);
app.enableSandbox();
const owned = app.requestSingleInstanceLock();
let pixel: PixelApplication | undefined;
const pending: string[] = [];
const urlArgs = (args: string[]) => args.filter(isWebURL).slice(0, 50);
const queueURLs = (urls: string[]): void => { pending.push(...urls.slice(0, Math.max(0, 50 - pending.length))); };
if (!owned) app.quit();
else {
  app.on("select-client-certificate", (event, _contents, _url, _certificates, callback) => {
    event.preventDefault();
    callback();
  });
  app.on("second-instance", (_e, args) => {
    const urls = urlArgs(args);
    if (pixel) {
      if (urls.length) pixel.openExternalURLs(urls);
      else {
        const win = pixel.windows[0]?.window;
        win?.show();
        win?.focus();
      }
    } else queueURLs(urls);
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (isWebURL(url)) {
      if (pixel) pixel.openExternalURLs([url]);
      else queueURLs([url]);
    }
  });
  app.on(
    "certificate-error",
    (event, _wc, _url, _error, _certificate, callback) => {
      event.preventDefault();
      callback(false);
    },
  );
  app.whenReady().then(async () => {
    const root = join(__dirname, "../..");
    const dismissLock = await unlockBrowser(new BrowserLock(registry.root), root);
    pixel = new PixelApplication(
      root,
      new ProfileController(registry, authenticatedProfile, root),
    );
    await pixel.blocker.ready;
    pixel.store.warnings.push(...registry.warnings);
    const urls = [...urlArgs(process.argv), ...pending];
    if (
      needsProfileSelection ||
      (profileArgument &&
        authenticatedProfile === "default" &&
        profileArgument !== "default")
    ) {
      pixel.profiles.pendingURLs.push(...urls);
      pixel.createWindow(false, ["pixel://profiles"]);
    } else if (urls.length) pixel.createWindow(false, urls);
    else if (
      pixel.store.settings.startup === "restore" &&
      pixel.store.windows.length
    )
      pixel.store.windows
        .slice(0, 20)
        .forEach((saved) => pixel!.createWindow(false, [], saved));
    else
      pixel.createWindow(
        false,
        pixel.store.settings.startup === "specific"
          ? pixel.store.settings.startupPages
          : [],
      );
    dismissLock();
  }).catch((error: NodeJS.ErrnoException) => {
    if (error instanceof LockClosed) { app.exit(0); return; }
    console.error("Browser startup failed:", error.code || "STARTUP_ERROR");
    app.exit(1);
  });
  app.on("activate", () => {
    if (pixel && !pixel.windows.length) pixel.createWindow();
  });
  let finalizingRecordings = false;
  let recordingsFinalized = false;
  app.on("before-quit", (event) => {
    if (pixel?.recordings.active && !recordingsFinalized) {
      event.preventDefault();
      if (!finalizingRecordings) {
        finalizingRecordings = true;
        void pixel.recordings.stopAll().finally(() => {
          recordingsFinalized = true;
          app.quit();
        });
      }
      return;
    }
    pixel?.flush();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
