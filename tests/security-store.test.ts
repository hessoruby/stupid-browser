import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/main/storage/store";
import { isWebURL, guestURLAllowed, externalURLAllowed } from "../src/shared/urls";

function temporary(run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "sb-security-store-"));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test("all URL policies reject controls, credentials, oversized input and malformed blob origins", () => {
  for (const value of ["https://example.com/\nsecret", "https://example.com/\0", "https://example.com/" + "a".repeat(8192)])
    assert.equal(isWebURL(value), false, value.slice(0, 60));
  for (const value of ["blob:https://user:password@example.com/id", "blob:https://", "blob:https://example.com/\0", "blob:file:///etc/passwd"])
    assert.equal(guestURLAllowed(value), false, value);
  for (const value of ["mailto:", "tel:", "steam://user:pass@run/123", "discord://\nopen"])
    assert.equal(externalURLAllowed(value), false, value);
});

test("loaded records are validated without dropping the remaining usable user data", () => temporary(directory => {
  const good = { id: "good", title: '<img src=x onerror="alert(1)">', url: "https://example.com/", folderId: null, createdAt: 1 };
  writeFileSync(join(directory, "bookmarks.json"), JSON.stringify([good, { id: "bad", title: {}, url: "javascript:alert(1)" }]));
  writeFileSync(join(directory, "shortcuts.json"), JSON.stringify([{ id: "bad", title: null, url: "file:///etc/passwd" }]));
  writeFileSync(join(directory, "permissions.json"), JSON.stringify([{ origin: "https://example.com/path", permission: "camera", decision: "allow" }, {origin:"https://example.com",permission:"microphone",decision:"allow"}]));
  const store = new Store(directory, "/tmp/downloads");
  assert.deepEqual(store.bookmarks, [good]);
  assert.deepEqual(store.shortcuts, []);
  assert.deepEqual(store.permissions, [{origin:"https://example.com",permission:"microphone",decision:"allow"}]);
  assert.ok(store.warnings.length);
  assert.ok(readdirSync(directory).some(file => file.startsWith("bookmarks.json.corrupt-")));
}));

test("restored tabs cannot carry unsafe URLs or private and temporary markers", () => temporary(directory => {
  writeFileSync(join(directory, "closedTabs.json"), JSON.stringify([
    {url:"https://example.com/",pinned:true,muted:true},
    {url:"javascript:alert(1)",pinned:false},
    {url:"file:///etc/passwd",pinned:false},
    {url:"blob:https://example.com/uuid",pinned:false},
    {url:"https://private.example/",pinned:false,private:true},
    {url:"https://temp.example/",pinned:false,temporary:true}
  ]));
  writeFileSync(join(directory,"windows.json"), JSON.stringify([{tabs:[{url:"https://safe.example/",pinned:false},{url:"pixel-app://ui/index.html",pinned:false}],activeIndex:999,bounds:{x:0,y:0,width:NaN,height:-1}}]));
  const store = new Store(directory, "/tmp/downloads");
  assert.equal(store.closedTabs.length,1);
  assert.ok(store.windows.every(window => window.tabs.every(tab => tab.url === "https://safe.example/")));
}));

test("a damaged primary store recovers its last valid durable copy", () => temporary(directory => {
  const store = new Store(directory, "/tmp/downloads");
  store.visit("https://example.com/", "Kept title"); store.flush();
  writeFileSync(join(directory,"history.json"), "{broken");
  const recovered = new Store(directory, "/tmp/downloads");
  assert.equal(recovered.history[0]?.title,"Kept title");
  assert.ok(recovered.warnings.length);
}));

test("clearing history removes recovery copies that retain cleared visits", () => temporary(directory => {
  const store = new Store(directory, "/tmp/downloads");
  store.visit("https://private.example/secret", "Secret title"); store.flush();
  writeFileSync(join(directory,"history.json.corrupt-test"), "Secret title");
  store.clearHistory(); store.flush();
  for(const file of readdirSync(directory).filter(file=>file.startsWith("history.json")))
    assert.ok(!readFileSync(join(directory,file),"utf8").includes("Secret title"),file);
}));
