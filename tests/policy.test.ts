import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveInput,
  internalPage,
  isWebURL,
  guestURLAllowed,
} from "../src/shared/urls";
import { validateAction } from "../src/shared/validation";
test("omnibox resolves websites, development hosts and queries", () => {
  for (const [input, expected] of [
    ["example.com", "https://example.com/"],
    ["localhost:3000", "http://localhost:3000/"],
    ["192.168.1.1", "http://192.168.1.1/"],
    ["https://github.com", "https://github.com/"],
    ["pixel art browser", "https://www.google.com/search?q=pixel+art+browser"],
  ])
    assert.equal(resolveInput(input), expected);
  assert.equal(
    resolveInput("hello world", {
      searchEngine: "duckduckgo",
      customSearchUrl: "",
    }),
    "https://duckduckgo.com/?q=hello+world",
  );
});
test("privileged, credentialed and executable URLs are rejected", () => {
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "pixel-app://ui/index.html",
    "https://a:b@example.com",
    "data:text/html,hi",
  ]) {
    assert.equal(guestURLAllowed(url), false);
    assert.throws(() => resolveInput(url));
  }
  assert.equal(isWebURL("https://github.com"), true);
  assert.equal(internalPage("pixel://history"), "history");
  assert.equal(internalPage("pixel://settings/evil"), null);
  assert.equal(guestURLAllowed("about:blank"), true);
  assert.equal(guestURLAllowed("view-source:https://example.com"), true);
});
test("IPC accepts only typed allowlisted payloads and rejects surplus keys", () => {
  assert.doesNotThrow(() => validateAction("tab:close", { id: "abc" }));
  for (const [action, payload] of [
    ["fs:read", {}],
    ["tab:close", { id: 1 }],
    ["layout", { top: NaN }],
    ["navigate", { input: "x", evil: true }],
    ["permission:reply", { id: "a", allow: "yes", remember: false }],
    ["window:new", { url: "x", private: 1 }],
  ])
    assert.throws(() => validateAction(action, payload));
});
