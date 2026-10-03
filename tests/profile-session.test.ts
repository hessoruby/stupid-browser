import { test } from "node:test";
import assert from "node:assert/strict";
import { ProfileController } from "../src/main/profiles/controller";
import type { ProfileRegistry } from "../src/main/profiles/registry";
import type { PixelWindow } from "../src/main/windows/browser-window";

function fixture() {
  let finish!: () => void;
  const authentication = new Promise<void>(resolve => { finish = resolve; });
  const selected: string[] = [];
  let navigated = 0;
  let loggedOut = 0;
  const registry = {
    authenticate: () => authentication,
    create: () => authentication.then(() => ({ id: "current" })),
    remember: (id: string) => { selected.push(id); },
    logout: () => { loggedOut++; },
  } as unknown as ProfileRegistry;
  const controller = new ProfileController(registry, "current", "unused");
  const owner = { disposing: false, window: { isDestroyed: () => false }, active: { navigate: () => { navigated++; } }, notify() {} } as unknown as PixelWindow;
  return { controller, owner, finish, selected, navigated: () => navigated, loggedOut: () => loggedOut };
}

test("logout prevents an in-flight profile authentication from launching or remembering a profile", async () => {
  for (const create of [false, true]) {
    const f = fixture();
    const pending = create ? f.controller.create(f.owner, "username", "password") : f.controller.open(f.owner, "current", "password");
    f.controller.logout();
    f.finish();
    await assert.rejects(pending, /closed|logged out/i);
    assert.equal(f.loggedOut(), 1);
    assert.equal(f.navigated(), 0);
    assert.deepEqual(f.selected, []);
  }
});

test("authentication completion cannot launch from a disposed or destroyed owner window", async () => {
  for (const destroyed of [false, true]) {
    const f = fixture();
    const pending = f.controller.open(f.owner, "current", "password");
    if (destroyed) f.owner.window.isDestroyed = () => true;
    else f.owner.disposing = true;
    f.finish();
    await assert.rejects(pending, /closed/i);
    assert.equal(f.navigated(), 0);
    assert.deepEqual(f.selected, []);
  }
});

test("opening the current profile remembers selection only after authentication succeeds", async () => {
  const f = fixture();
  const pending = f.controller.open(f.owner, "current", "password");
  assert.deepEqual(f.selected, []);
  f.finish();
  await pending;
  assert.deepEqual(f.selected, ["current"]);
  assert.equal(f.navigated(), 1);
});
