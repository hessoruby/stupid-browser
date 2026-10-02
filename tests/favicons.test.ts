import { test } from "node:test";
import assert from "node:assert/strict";
import { faviconOrigin, fallbackLetter } from "../src/shared/favicons";
test("favicon keys deduplicate by origin and reject privileged or credentialed URLs", () => {
  assert.equal(
    faviconOrigin("https://github.com/example"),
    "https://github.com",
  );
  assert.equal(faviconOrigin("https://github.com/other"), "https://github.com");
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:pass@example.com",
    "not a URL",
  ])
    assert.equal(faviconOrigin(url), undefined);
});
test("missing shortcut favicons use meaningful title or domain letters", () => {
  assert.equal(fallbackLetter("GitHub", "https://github.com"), "G");
  assert.equal(fallbackLetter("YouTube", "https://youtube.com"), "Y");
  assert.equal(fallbackLetter(" + itch.io", "https://itch.io"), "I");
  assert.equal(fallbackLetter("", "https://www.wikipedia.org"), "W");
});
