import { test } from "node:test";
import assert from "node:assert/strict";
import { shortcutURL } from "../src/shared/urls";
test("shortcut URLs normalize domains and never turn invalid input into search shortcuts", () => {
  assert.equal(shortcutURL("github.com"), "https://github.com/");
  assert.equal(shortcutURL("localhost:3000"), "http://localhost:3000/");
  assert.equal(
    shortcutURL("https://example.com/path"),
    "https://example.com/path",
  );
  for (const value of [
    "",
    "a search query",
    "invalid",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://user:pass@example.com",
    "https://bad host",
  ])
    assert.throws(() => shortcutURL(value));
});
