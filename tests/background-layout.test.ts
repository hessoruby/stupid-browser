import { test } from "node:test";
import assert from "node:assert/strict";
import { PixelWindow } from "../src/main/windows/browser-window";
import { Tab } from "../src/main/tabs/tab";

function view() {
  return {
    bounds: { x: 0, y: 0, width: 0, height: 0 }, visible: true, calls: 0,
    getBounds() { return this.bounds; },
    getVisible() { return this.visible; },
    setBounds(bounds: Electron.Rectangle) { this.bounds = bounds; this.calls++; },
    setVisible(visible: boolean) { this.visible = visible; this.calls++; },
  };
}

function fixture() {
  const tab = (id: string, url = "https://example.test/") => ({ state: { id, url, sleeping: false }, contents: { isDestroyed: () => false }, view: view() });
  const active = tab("active"), hidden = tab("hidden");
  Object.assign(active.contents, { focus() {} });
  let size = [1200, 850], fullscreen = false;
  const owner = Object.assign(Object.create(PixelWindow.prototype), {
    tabs: [active, hidden], activeId: active.state.id, top: 134, disposing: false,
    captureFocus: () => active.contents,
    session: {}, app: { store: { settings: { tabSleep: false } } }, changed() {},
    window: { isDestroyed: () => false, isFocused: () => true, isFullScreen: () => fullscreen, getContentSize: () => size, webContents: { isDestroyed: () => false, focus() {} }, contentView: { children: [active.view, hidden.view], addChildView(value: ReturnType<typeof view>) { this.children.push(value); } } },
  }) as PixelWindow;
  return { owner, active, hidden, size: (width: number, height: number) => { size = [width, height]; }, fullscreen: (value: boolean) => { fullscreen = value; } };
}

test("hidden live views receive the content rectangle without becoming active or visible", () => {
  const f = fixture();
  f.owner.layout();
  const bounds = { x: 0, y: 134, width: 1200, height: 716 };
  assert.deepEqual(f.active.view.bounds, bounds);
  assert.deepEqual(f.hidden.view.bounds, bounds);
  assert.equal(f.active.view.visible, true);
  assert.equal(f.hidden.view.visible, false);
  assert.equal(f.owner.activeId, "active");
});

test("resize and fullscreen keep hidden bounds current while preserving visibility rules", () => {
  const f = fixture();
  f.size(650, 350);
  f.owner.top = 400;
  f.owner.layout();
  assert.deepEqual(f.hidden.view.bounds, { x: 0, y: 270, width: 650, height: 80 });
  f.fullscreen(true);
  f.owner.top = 0;
  f.owner.layout();
  assert.deepEqual(f.hidden.view.bounds, { x: 0, y: 0, width: 650, height: 350 });
  assert.equal(f.hidden.view.visible, false);
  f.active.state.url = "pixel://newtab";
  f.owner.layout();
  assert.equal(f.active.view.visible, false);
  f.active.state.url = "https://example.test/";
  Object.assign(f.active.state, { error: { code: "PAGE_CRASHED" } });
  f.owner.layout();
  assert.equal(f.active.view.visible, false);
});

test("layout does not touch sleeping or destroyed guests or a destroyed window", () => {
  const f = fixture();
  f.hidden.state.sleeping = true;
  f.hidden.contents.isDestroyed = () => { assert.fail("Sleeping guest must not be inspected"); };
  f.active.contents.isDestroyed = () => true;
  f.owner.layout();
  assert.equal(f.hidden.view.calls, 0);
  assert.equal(f.active.view.calls, 0);
  f.owner.window.isDestroyed = () => true;
  f.owner.window.getContentSize = () => { assert.fail("Destroyed window must not be inspected"); };
  f.owner.layout();
});

test("layout does not reassign a content rectangle that is already current", () => {
  const f = fixture();
  let assignments = 0;
  const native = f.hidden.view.setBounds.bind(f.hidden.view);
  f.hidden.view.setBounds = bounds => { assignments++; native(bounds); };
  f.owner.layout();
  f.owner.layout();
  assert.equal(assignments, 1);
  f.size(900, 700);
  f.owner.layout();
  assert.equal(assignments, 2);
});

test("an adopted background popup receives bounds after attachment before newTab returns", (t) => {
  const f = fixture();
  const prototype = Tab.prototype as unknown as { createContents(): void };
  t.mock.method(prototype, "createContents", function(this: Tab) {
    this.view = view() as unknown as Electron.WebContentsView;
    this.contents = { isDestroyed: () => false } as Electron.WebContents;
  });
  const attached = new Set<Electron.View>();
  f.owner.window.contentView.addChildView = value => { attached.add(value); };
  const popup = f.owner.newTab("https://example.test/popup", true, undefined, undefined, true);
  assert.ok(attached.has(popup.view));
  assert.deepEqual((popup.view as unknown as ReturnType<typeof view>).bounds, { x: 0, y: 134, width: 1200, height: 716 });
  assert.equal((popup.view as unknown as ReturnType<typeof view>).visible, false);
  assert.equal(f.owner.activeId, "active");
});

test("a background wake sizes its attached replacement before loadURL", () => {
  const f = fixture();
  const events: string[] = [];
  f.owner.captureFocus = () => { events.push("capture"); return f.active.contents as Electron.WebContents; };
  Object.assign(f.active.contents, { focus: () => { events.push("restore"); } });
  const replacement = view();
  const nativeBounds = replacement.setBounds.bind(replacement);
  const nativeVisibility = replacement.setVisible.bind(replacement);
  let loadedBounds: Electron.Rectangle | undefined, loadedVisible: boolean | undefined;
  replacement.setBounds = bounds => { events.push("bounds"); nativeBounds(bounds); };
  replacement.setVisible = visible => { if (!visible) events.push("hide"); nativeVisibility(visible); };
  const sleeping = {
    destroyed: false, state: { id: "sleeping", url: "https://example.test/wake", sleeping: true, muted: true, zoom: 1 }, owner: f.owner,
    createContents() {
      events.push("construct");
      this.view = replacement;
      this.contents = {
        isDestroyed: () => false, setAudioMuted() {}, setZoomFactor() {},
        loadURL: async () => {
          events.push("load");
          loadedBounds = { ...replacement.bounds };
          loadedVisible = replacement.visible;
        },
      } as unknown as Electron.WebContents;
    }, view: replacement, contents: {} as Electron.WebContents,
  };
  f.owner.tabs.push(sleeping as unknown as Tab);
  f.owner.window.contentView.addChildView = () => { events.push("attach"); };
  Tab.prototype.wake.call(sleeping as unknown as Tab);
  assert.ok(events.indexOf("attach") < events.indexOf("bounds"));
  assert.ok(events.indexOf("bounds") < events.indexOf("hide"));
  assert.ok(events.indexOf("bounds") < events.indexOf("load"));
  assert.ok(events.indexOf("capture") < events.indexOf("construct"));
  assert.ok(events.indexOf("load") < events.indexOf("restore"));
  assert.deepEqual(loadedBounds, { x: 0, y: 134, width: 1200, height: 716 });
  assert.equal(loadedVisible, false);
  assert.equal(f.owner.activeId, "active");
});

test("focus restoration accepts only this live owner's UI or attached live tabs", () => {
  const f = fixture();
  let ui = 0, active = 0, foreign = 0;
  f.owner.window.webContents.focus = () => { ui++; };
  Object.assign(f.active.contents, { focus: () => { active++; } });
  f.owner.restoreFocus(f.owner.window.webContents);
  f.owner.restoreFocus(f.active.contents as Electron.WebContents);
  assert.equal(ui, 1);
  assert.equal(active, 1);
  const outsider = { isDestroyed: () => false, focus: () => { foreign++; } } as Electron.WebContents;
  f.owner.restoreFocus(outsider);
  f.owner.restoreFocus(f.hidden.contents as Electron.WebContents);
  f.active.view.visible = false;
  f.owner.restoreFocus(f.active.contents as Electron.WebContents);
  f.active.view.visible = true;
  f.active.state.sleeping = true;
  f.owner.restoreFocus(f.active.contents as Electron.WebContents);
  f.active.state.sleeping = false;
  f.owner.window.contentView.removeChildView = value => {
    const children = f.owner.window.contentView.children;
    const index = children.indexOf(value);
    if (index >= 0) children.splice(index, 1);
  };
  f.owner.window.contentView.removeChildView(f.active.view as unknown as Electron.View);
  f.owner.restoreFocus(f.active.contents as Electron.WebContents);
  f.owner.tabs = f.owner.tabs.filter(tab => tab.state.id !== "active");
  f.owner.restoreFocus(f.active.contents as Electron.WebContents);
  f.owner.window.webContents.isDestroyed = () => true;
  f.owner.restoreFocus(f.owner.window.webContents);
  assert.equal(ui, 1);
  assert.equal(active, 1);
  assert.equal(foreign, 0);
});

test("focus restoration skips closed, disposing or unfocused owners and destroyed guests", () => {
  const f = fixture();
  let restored = 0;
  f.owner.window.webContents.focus = () => { restored++; };
  Object.assign(f.active.contents, { focus: () => { restored++; } });
  f.owner.window.isFocused = () => false;
  f.owner.restoreFocus(f.owner.window.webContents);
  assert.equal(PixelWindow.prototype.captureFocus.call(f.owner), undefined);
  f.owner.window.isFocused = () => true;
  f.active.contents.isDestroyed = () => true;
  f.owner.restoreFocus(f.active.contents as Electron.WebContents);
  f.owner.disposing = true;
  f.owner.restoreFocus(f.owner.window.webContents);
  assert.equal(PixelWindow.prototype.captureFocus.call(f.owner), undefined);
  f.owner.disposing = false;
  f.owner.window.isDestroyed = () => true;
  f.owner.restoreFocus(f.owner.window.webContents);
  assert.equal(PixelWindow.prototype.captureFocus.call(f.owner), undefined);
  assert.equal(restored, 0);
});

test("background creation sizes before navigation and restores the original focus afterward", (t) => {
  const f = fixture(), events: string[] = [];
  f.owner.captureFocus = () => { events.push("capture"); return f.active.contents as Electron.WebContents; };
  Object.assign(f.active.contents, { focus: () => { events.push("restore"); } });
  t.mock.method(Tab.prototype as unknown as { createContents(): void }, "createContents", function(this: Tab) {
    events.push("construct");
    this.view = view() as unknown as Electron.WebContentsView;
    this.contents = { isDestroyed: () => false } as Electron.WebContents;
  });
  t.mock.method(Tab.prototype, "navigate", function(this: Tab) {
    events.push("load");
    assert.deepEqual(this.view.getBounds(), { x: 0, y: 134, width: 1200, height: 716 });
    assert.equal(this.view.getVisible(), false);
  });
  const tab = f.owner.newTab("https://example.test/background", true);
  assert.equal(tab.session, f.owner.session);
  assert.deepEqual(events, ["capture", "construct", "load", "restore"]);
});

test("inactive Temp conversion sizes its replacement before navigation and restores focus", (t) => {
  const f = fixture(), events: string[] = [], session = {};
  Object.assign(f.owner.app, { recordings: { isRecordingTab: () => false }, tempSession: () => session });
  Object.assign(f.hidden, { destroy: () => { events.push("destroy"); } });
  f.owner.captureFocus = () => { events.push("capture"); return f.active.contents as Electron.WebContents; };
  Object.assign(f.active.contents, { focus: () => { events.push("restore"); } });
  t.mock.method(Tab.prototype as unknown as { createContents(): void }, "createContents", function(this: Tab) {
    events.push("construct"); this.view = view() as unknown as Electron.WebContentsView;
    this.contents = { isDestroyed: () => false } as Electron.WebContents;
  });
  t.mock.method(Tab.prototype, "navigate", function(this: Tab) {
    events.push("load");
    assert.deepEqual(this.view.getBounds(), { x: 0, y: 134, width: 1200, height: 716 });
    assert.equal(this.view.getVisible(), false);
  });
  f.owner.makeTemporary("hidden");
  const replacement = f.owner.tabs.find(tab => tab.state.id === "hidden")!;
  assert.equal(replacement.session, session);
  assert.equal(replacement.state.temporary, true);
  assert.equal(f.owner.activeId, "active");
  assert.deepEqual(events, ["capture", "construct", "destroy", "load", "restore"]);
});

test("background construction failure restores the prior owner focus", (t) => {
  const f = fixture();
  let restored = 0;
  Object.assign(f.active.contents, { focus: () => { restored++; } });
  t.mock.method(Tab.prototype as unknown as { createContents(): void }, "createContents", () => { throw new Error("Renderer construction failed"); });
  assert.throws(() => f.owner.newTab("https://example.test/fail", true), /construction failed/);
  assert.equal(restored, 1);
});

test("background attachment failure restores focus without selecting the new tab", (t) => {
  const f = fixture();
  let restored = 0;
  Object.assign(f.active.contents, { focus: () => { restored++; } });
  t.mock.method(Tab.prototype as unknown as { createContents(): void }, "createContents", function(this: Tab) {
    this.view = view() as unknown as Electron.WebContentsView;
    this.contents = { isDestroyed: () => false } as Electron.WebContents;
  });
  f.owner.window.contentView.addChildView = () => { throw new Error("Attachment failed"); };
  assert.throws(() => f.owner.newTab("https://example.test/fail", true), /Attachment failed/);
  assert.equal(restored, 1);
  assert.equal(f.owner.activeId, "active");
});

test("foreground creation retains its normal activation without restoring old focus", (t) => {
  const f = fixture();
  f.owner.captureFocus = () => { assert.fail("Foreground creation must not capture old focus"); };
  t.mock.method(Tab.prototype as unknown as { createContents(): void }, "createContents", function(this: Tab) {
    this.view = view() as unknown as Electron.WebContentsView;
    this.contents = { isDestroyed: () => false } as Electron.WebContents;
  });
  f.owner.activate = id => { f.owner.activeId = id; };
  const tab = f.owner.newTab("https://example.test/foreground", false, undefined, undefined, true);
  assert.equal(f.owner.activeId, tab.state.id);
});
