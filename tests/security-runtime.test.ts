import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { unsafeRuntimeOption } from "../src/main/security/runtime";
import { faviconBytesAllowed, cachedFaviconAllowed } from "../src/main/favicons/image";
import { websiteRequestAllowed } from "../src/shared/urls";

test("unsafe Chromium startup switches and production debugging are rejected", () => {
  for(const flag of ["--no-sandbox","--disable-web-security","--ignore-certificate-errors","--allow-file-access-from-files","--disable-features=IsolateOrigins,Other","--use-fake-ui-for-media-stream"])
    assert.ok(unsafeRuntimeOption([flag],false),flag);
  for(const flag of ["--remote-debugging-port=9222","--remote-debugging-address=0.0.0.0","--remote-debugging-pipe","--inspect=9229","--use-fake-device-for-media-stream"])
    assert.ok(unsafeRuntimeOption([flag],true),flag);
  assert.equal(unsafeRuntimeOption(["--inspect=0","--remote-debugging-port=0"],false),undefined);
  assert.equal(unsafeRuntimeOption(["https://example.com/?flag=--no-sandbox"],true),undefined);
});

test("website resource policy excludes local and privileged schemes", () => {
  for(const url of ["file:///etc/passwd","filesystem:https://example.com/temporary/secret","pixel-app://ui/index.html","chrome://settings","devtools://devtools/bundled/inspector.html","javascript:alert(1)"])
    assert.equal(websiteRequestAllowed(url),false,url);
  for(const url of ["https://example.com/image.png","wss://example.com/socket","data:image/png;base64,AAAA","blob:https://example.com/id"])
    assert.equal(websiteRequestAllowed(url),true,url);
});

test("favicon decoding accepts bounded raster containers and rejects script or oversized resources", () => {
  const bytes=readFileSync("assets/icons/32x32.png");
  assert.equal(faviconBytesAllowed(bytes),"png");
  assert.equal(cachedFaviconAllowed("data:image/png;base64,"+bytes.toString("base64")),true);
  assert.equal(cachedFaviconAllowed('data:image/svg+xml,<svg onload="alert(1)"></svg>'),false);
  assert.equal(faviconBytesAllowed(Buffer.from('<svg onload="alert(1)"></svg>')),undefined);
  const huge=Buffer.from(bytes); huge.writeUInt32BE(2147483647,16);
  assert.equal(faviconBytesAllowed(huge),undefined);
  assert.equal(faviconBytesAllowed(Buffer.alloc(512*1024+1)),undefined);
  assert.equal(faviconBytesAllowed(Buffer.alloc(3)),undefined);
});

import { publicAddress } from "../src/main/favicons/network";
test("cross-origin favicon addresses exclude loopback, private and reserved networks", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.16.1.1", "192.168.1.1", "169.254.169.254", "100.64.1.2", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "not-an-ip"]) assert.equal(publicAddress(address), false, address);
  for (const address of ["8.8.8.8", "2606:4700:4700::1111"]) assert.equal(publicAddress(address), true, address);
});
