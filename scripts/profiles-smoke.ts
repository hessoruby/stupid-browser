import { mkdir as ensureResultsDirectory } from "node:fs/promises";
import { _electron as electron, type ElectronApplication } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import http from "node:http";
import { ProfileRegistry } from "../src/main/profiles/registry";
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
    const page = await app.firstWindow();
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
  try {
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
    const first = await launch(args.slice(1));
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
            'document.cookie="onlyOne=yes";localStorage.setItem("one", "yes")',
          ),
      origin,
    );
    await first.invoke("bookmark:toggle");
    const registry = new ProfileRegistry(root);
    const secondProfile = await registry.create(
      "tester-two",
      "other-password-123",
    );
    const second = await launch([
      `--sb-profile=${secondProfile.id}`,
      `--sb-ticket=${registry.ticket(secondProfile.id)}`,
    ]);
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
    await first.app.close();
    apps.splice(apps.indexOf(first.app), 1);
    await second.app.close();
    apps.splice(apps.indexOf(second.app), 1);
    const locked = await launch([`--sb-profile=${firstId}`]);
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
    await locked.page
      .getByRole("button", { name: "OPEN PROFILE", exact: true })
      .click();
    await locked.page
      .getByText(/Incorrect password/)
      .first()
      .waitFor();
    assert.equal(
      ((await locked.invoke("state:get")) as any).profiles.currentId,
      "default",
    );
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
            "Direct profile launch without a ticket stays outside protected data",
            "Wrong password rejected by UI",
            "Hashed passwords and one-use tickets covered by unit tests",
          ],
        },
        null,
        2,
      ),
    );
    console.log(
      "PASS profiles UI, authenticated launch, cookies/storage/bookmarks isolation and password rejection",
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
