const unsafe = new Set(["no-sandbox", "disable-setuid-sandbox", "disable-web-security", "ignore-certificate-errors", "ignore-certificate-errors-spki-list", "allow-running-insecure-content", "allow-file-access-from-files", "unsafely-treat-insecure-origin-as-secure", "disable-site-isolation-trials", "disable-site-isolation", "use-fake-ui-for-media-stream"]);
const production = new Set(["remote-debugging-port", "remote-debugging-address", "remote-debugging-pipe", "inspect", "inspect-brk", "inspect-port", "use-fake-device-for-media-stream", "use-file-for-fake-video-capture", "use-file-for-fake-audio-capture"]);
export function unsafeRuntimeOption(args: string[], packaged: boolean): string | undefined {
  for (const argument of args) {
    if (!argument.startsWith("--")) continue;
    const [key, value = ""] = argument.slice(2).split("=", 2);
    if (unsafe.has(key) || (packaged && production.has(key))) return key;
    if (key === "disable-features" && value.split(",").some(feature => /^(?:IsolateOrigins|SitePerProcess|SiteIsolation|StrictOriginIsolation)(?:$|:)/i.test(feature))) return key;
  }
}
export const guardedSwitches = [...unsafe, ...production, "disable-features"];
