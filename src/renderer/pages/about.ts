import type { BrowserState } from "../../shared/types";
import { el, type Page } from "../dom";
import { logo } from "../icons";
export function aboutPage(state: BrowserState): Page {
  const element = el(
    "section",
    "page",
    el("div", "about-logo", logo(), el("h1", "", "STUPID BROWSER")),
    el(
      "p",
      "about-copy",
      "An original monochrome browser for an open web. Built with Electron and Chromium, with separate sandboxed website renderers and a minimal TypeScript interface.",
    ),
    el(
      "p",
      "about-copy",
      `STUPID BROWSER ${state.version}\nElectron ${state.electronVersion}\nChromium ${state.chromiumVersion}`,
    ),
    el(
      "p",
      "hint",
      "HTTPS means an encrypted connection, not an endorsement of a website. Private browsing removes local session data when all private windows close; it does not make you anonymous to websites or your network.",
    ),
    el(
      "p",
      "hint",
      "Electron does not include Chrome extensions, browser sync, a password manager or licensed Widevine DRM. Some identity providers restrict login in embedded browsers. See the README for limitations and update instructions.",
    ),
  );
  return { element, update: () => {} };
}
