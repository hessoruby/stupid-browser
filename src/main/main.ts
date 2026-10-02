import { app, protocol } from "electron";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { ProfileRegistry } from "./profiles/registry";
import { ProfileController } from "./profiles/controller";
import { PixelApplication } from "./application";
import { isWebURL } from "../shared/urls";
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
  registry.list().some((profile) => profile.protected);
try {
  const settings = JSON.parse(
    readFileSync(
      join(app.getPath("userData"), "browser/settings.json"),
      "utf8",
    ),
  );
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
if (!owned) app.quit();
else {
  app.on("second-instance", (_e, args) => {
    const urls = urlArgs(args);
    if (pixel) {
      if (urls.length) pixel.openExternalURLs(urls);
      else {
        const win = pixel.windows[0]?.window;
        win?.show();
        win?.focus();
      }
    } else pending.push(...urls);
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (isWebURL(url)) {
      if (pixel) pixel.openExternalURLs([url]);
      else pending.push(url);
    }
  });
  app.on(
    "certificate-error",
    (event, _wc, _url, _error, _certificate, callback) => {
      event.preventDefault();
      callback(false);
    },
  );
  app.whenReady().then(() => {
    const root = join(__dirname, "../..");
    pixel = new PixelApplication(
      root,
      new ProfileController(registry, authenticatedProfile, root),
    );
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
