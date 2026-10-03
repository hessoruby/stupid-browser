import { mkdir as ensureResultsDirectory } from "node:fs/promises";
import { _electron as electron, type ElectronApplication } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import http from "node:http";
import { ProfileRegistry } from "../src/main/profiles/registry";
import { BrowserLock } from "../src/main/profiles/browser-lock";
async function main() {
  await ensureResultsDirectory("test-results/screenshots", { recursive: true });
  const root = await mkdtemp(join(tmpdir(), "sb-profiles-ui-"));
  const fixture = http.createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end("<title>Profile fixture</title><h1>Profile fixture</h1>");
  });
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(fixture.address() as { port: number }).port}/`;
  const apps: ElectronApplication[] = [];
  const launch = async (args: string[] = []) => {
    const app = await electron.launch({
      args: [resolve("."), ...args],
      chromiumSandbox: true,
      env: { ...process.env, PIXEL_USER_DATA: root },
    });
    apps.push(app);
    const gate = await app.firstWindow();
    await gate.waitForURL("pixel-app://lock/unlock.html");
    assert.equal(await gate.evaluate(() => typeof window.pixel), "undefined");
    assert.deepEqual(await app.evaluate(({ webContents }) => webContents.getAllWebContents().map(contents => contents.getURL())), ["pixel-app://lock/unlock.html"]);
    const opened = app.waitForEvent("window", { timeout: 15000 });
    await gate.getByLabel("Browser password", { exact: true }).fill("profile-browser-lock-password");
    await gate.getByLabel("Browser password", { exact: true }).press("Enter");
    const page = await opened;
    await page.waitForURL("pixel-app://ui/index.html");
    await page.waitForFunction(() => !!window.pixel);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].show(),
    );
    return {
      app,
      page,
      invoke: (action: string, payload?: unknown) =>
        page.evaluate(
          ({ action, payload }) =>
            window.pixel.invoke(action as never, payload as never),
          { action, payload },
        ),
    };
  };
  const logout = async (browser: Awaited<ReturnType<typeof launch>>) => {
    const exited = new Promise<void>(resolve => browser.app.process().once("exit", () => resolve()));
    await browser.page.evaluate(() => { void window.pixel.invoke("profiles:logout").catch(() => {}); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([exited, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Profile did not close on logout")), 15000);
    })]).finally(() => clearTimeout(timer));
    await browser.app.close().catch(() => {});
    apps.splice(apps.indexOf(browser.app), 1);
  };
  try {
    await new BrowserLock(root).configure("profile-browser-lock-password");
    const parent = await launch();
    await parent.invoke("navigate", { input: "pixel://profiles" });
    await parent.app.evaluate(() => {
      const childProcess = process.getBuiltinModule("child_process")!;
      const original = childProcess.spawn;
      childProcess.spawn = (
        command: string,
        args: string[],
        options: unknown,
      ) => {
        if (args.some((argument) => argument.startsWith("--sb-profile="))) {
          (globalThis as any).__profileLaunch = args;
          return original("/usr/bin/true", [], { stdio: "ignore" });
        }
        return original(command, args, options);
      };
    });
    await parent.page
      .getByLabel("New profile username", { exact: true })
      .fill("tester-one");
    await parent.page
      .getByLabel("New profile password", { exact: true })
      .fill("test-password-123");
    await parent.page
      .getByLabel("Repeat profile password", { exact: true })
      .fill("test-password-123");
    await parent.page
      .getByRole("button", { name: "CREATE PROFILE", exact: true })
      .click();
    await parent.page
      .getByText("Created. Opening the new profile…", { exact: true })
      .waitFor();
    const args = await parent.app.evaluate(
      () => (globalThis as any).__profileLaunch as string[],
    );
    assert.ok(args.some((argument) => argument.startsWith("--sb-ticket=")));
    await parent.page.screenshot({
      path: "test-results/screenshots/profiles.png",
    });
    await parent.app.close();
    apps.splice(apps.indexOf(parent.app), 1);
    let first = await launch(args.slice(1));
    const firstState = (await first.invoke("state:get")) as any;
    const firstId = firstState.profiles.currentId;
    assert.equal(firstState.profiles.currentName, "tester-one");
    await first.invoke("navigate", { input: origin });
    await first.page.waitForFunction(
      () => document.title === "Profile fixture / STUPID BROWSER",
    );
    await first.app.evaluate(
      ({ webContents }, url) =>
        webContents
          .getAllWebContents()
          .find((wc) => wc.getURL() === url)!
          .executeJavaScript(
            'document.cookie="onlyOne=yes; Max-Age=3600; Path=/";localStorage.setItem("one", "yes")',
          ),
      origin,
    );
    await first.invoke("bookmark:toggle");
    await first.invoke("settings:save", { startup: "restore" });
    await first.app.close();
    apps.splice(apps.indexOf(first.app), 1);
    first = await launch();
    const resumed = (await first.invoke("state:get")) as any;
    assert.equal(resumed.profiles.currentId, firstId);
    assert.ok(resumed.tabs.some((tab: any) => tab.url === origin));
    assert.ok(resumed.tabs.every((tab: any) => tab.url !== "pixel://profiles"));
    assert.equal(resumed.bookmarks.length, 1);
    await first.page.waitForFunction(() => document.title === "Profile fixture / STUPID BROWSER");
    assert.equal(await first.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(contents => contents.getURL() === url)!.executeJavaScript('document.cookie + "|" + localStorage.getItem("one")'), origin), "onlyOne=yes|yes");
    const invalid = await launch([`--sb-profile=${firstId}`]);
    assert.equal(((await invalid.invoke("state:get")) as any).profiles.currentId, "default");
    await invalid.page.getByRole("heading", { name: "PROFILES", exact: true }).waitFor();
    await invalid.app.close();
    apps.splice(apps.indexOf(invalid.app), 1);
    const registry = new ProfileRegistry(root);
    const secondProfile = await registry.create(
      "tester-two",
      "other-password-123",
    );
    let second = await launch([
      `--sb-profile=${secondProfile.id}`,
      `--sb-ticket=${registry.ticket(secondProfile.id)}`,
    ]);
    assert.equal(((await second.invoke("state:get")) as any).settings.startup, "newtab");
    await second.invoke("navigate", { input: origin });
    await second.page.waitForFunction(
      () => document.title === "Profile fixture / STUPID BROWSER",
    );
    const cookie = await second.app.evaluate(
      ({ webContents }, url) =>
        webContents
          .getAllWebContents()
          .find((wc) => wc.getURL() === url)!
          .executeJavaScript(
            'document.cookie + "|" + localStorage.getItem("one")',
          ),
      origin,
    );
    assert.equal(cookie, "|null");
    assert.equal(
      ((await second.invoke("state:get")) as any).bookmarks.length,
      0,
    );
    assert.equal(
      ((await first.invoke("state:get")) as any).bookmarks.length,
      1,
    );
    await logout(first);
    await second.app.close();
    apps.splice(apps.indexOf(second.app), 1);
    second = await launch();
    const secondRestart = (await second.invoke("state:get")) as any;
    assert.equal(secondRestart.profiles.currentId, secondProfile.id, "logout in an older profile must preserve the newer selected profile");
    assert.equal(secondRestart.settings.startup, "newtab");
    assert.equal(secondRestart.tabs.length, 1);
    assert.equal(secondRestart.tabs[0].url, "pixel://newtab", "default startup must open a new tab directly in the remembered profile");
    await logout(second);
    const locked = await launch();
    assert.ok(((await locked.invoke("state:get")) as any).profiles.available.some((profile: any) => profile.id === firstId && profile.protected));
    assert.equal(
      ((await locked.invoke("state:get")) as any).profiles.currentId,
      "default",
    );
    await locked.page
      .getByRole("heading", { name: "PROFILES", exact: true })
      .waitFor();
    await locked.page
      .getByLabel("Choose profile", { exact: true })
      .selectOption(firstId);
    await locked.page
      .getByLabel("Profile password", { exact: true })
      .fill("incorrect-password");
    const authenticating = await locked.page.evaluate(() => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>(".profile-form button")];
      buttons.find(button => button.textContent === "OPEN PROFILE")!.click();
      return {
        passwordLocked: document.querySelector<HTMLInputElement>('[aria-label="Profile password"]')!.disabled,
        deleteLocked: buttons.find(button => button.textContent === "DELETE PROFILE")!.disabled,
      };
    });
    assert.equal(authenticating.passwordLocked, true, "Password input must stay locked during authentication");
    assert.equal(authenticating.deleteLocked, true, "Deletion must not race profile authentication");
    await locked.page
      .getByText(/Incorrect password/)
      .first()
      .waitFor();
    assert.equal(
      ((await locked.invoke("state:get")) as any).profiles.currentId,
      "default",
    );
    await locked.page.getByLabel("Profile password", { exact: true }).fill("incorrect-password");
    await locked.page.getByRole("button", { name: "DELETE PROFILE", exact: true }).click();
    await locked.page.getByText(/Incorrect password/).first().waitFor();
    assert.ok(((await locked.invoke("state:get")) as any).profiles.available.some((profile: any) => profile.id === firstId));
    await locked.app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    });
    await locked.page.getByLabel("Profile password", { exact: true }).fill("test-password-123");
    await locked.page.getByRole("button", { name: "DELETE PROFILE", exact: true }).click();
    await locked.page.getByText("Profile list updated.", { exact: true }).waitFor().catch(async error => {
      console.error("Profile cancellation state", await locked.page.evaluate(() => ({
        statuses: [...document.querySelectorAll('[role="status"]')].map(node => node.textContent),
        buttons: [...document.querySelectorAll('.profile-form button')].map(node => ({ label: node.textContent, disabled: (node as HTMLButtonElement).disabled })),
        passwordLength: (document.querySelector('[aria-label="Profile password"]') as HTMLInputElement)?.value.length,
      })));
      throw error;
    });
    assert.ok(((await locked.invoke("state:get")) as any).profiles.available.some((profile: any) => profile.id === firstId));
    await locked.app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
    });
    await locked.page.getByLabel("Profile password", { exact: true }).fill("test-password-123");
    await locked.page.getByRole("button", { name: "DELETE PROFILE", exact: true }).click();
    await locked.page.getByLabel("Choose profile", { exact: true }).locator(`option[value="${firstId}"]`).waitFor({ state: "detached" });
    const profiles = ((await locked.invoke("state:get")) as any).profiles.available;
    assert.ok(!profiles.some((profile: any) => profile.id === firstId));
    assert.ok(profiles.some((profile: any) => profile.id === secondProfile.id));
    await writeFile(
      "test-results/profiles-results.json",
      JSON.stringify(
        {
          success: true,
          date: new Date().toISOString(),
          checked: [
            "UI creates unique username and password",
            "Controller launch arguments start a separate real Electron profile",
            "Cookies and localStorage isolated",
            "Bookmarks isolated",
            "Normal close and restart resumes the selected profile and its saved tab without the profile manager",
            "Default new-tab startup opens directly in the remembered profile without restoring old tabs or opening the profile manager",
            "Browser passcode gate still precedes all guest contents on every profile launch and restart",
            "Direct profile launch without a ticket stays outside protected data",
            "Wrong password rejected by UI",
            "Logout terminates the profile process, clears matching selection and requires profile authentication on return",
            "Logging out an older profile preserves a different profile's newer selection",
            "Opening and deletion cannot race each other's password input",
            "Hashed passwords and one-use tickets covered by unit tests",
            "Delete requires the profile password and explicit confirmation; cancellation keeps data",
            "Deleting a profile leaves another profile intact",
          ],
        },
        null,
        2,
      ),
    );
    console.log(
      "PASS profiles UI, authenticated launch, restart persistence, logout, global gate, isolation and confirmed deletion",
    );
  } finally {
    for (const app of apps) await app.close().catch(() => {});
    await new Promise<void>((resolve) => fixture.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
