import "./styles.css";
import type { BrowserState } from "../shared/types";
import { internalPage } from "../shared/urls";
import { Chrome } from "./chrome";
import { profilesPage } from "./pages/profiles";
import { newtab } from "./pages/newtab";
import { libraryPage } from "./pages/library";
import { downloadsPage } from "./pages/downloads";
import { settingsPage } from "./pages/settings";
import { aboutPage } from "./pages/about";
import { el, button, type Page } from "./dom";
import { icon } from "./icons";
import { send, onError } from "./bridge";
const app = document.querySelector("#app")!;
const chrome = new Chrome();
const host = el("main", "page-host");
app.append(chrome.element, host);
let page: Page | undefined;
let key = "";
let toastTimer: ReturnType<typeof setTimeout>;
function showNotice(message: string): void {
  document.querySelector(".toast")?.remove();
  const node = el(
    "div",
    "toast",
    el("span", "", message),
    button("×", () => node.remove()),
  );
  node.setAttribute("role", "status");
  document.body.append(node);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), 7000);
}
onError(showNotice);
function update(state: BrowserState): void {
  document.documentElement.style.setProperty(
    "--scale",
    String(state.settings.uiScale),
  );
  document.body.classList.toggle("fullscreen", state.fullscreen);
  document.body.classList.toggle("compact", state.settings.compactTabs);
  document.body.classList.toggle("beveled", state.settings.beveledCorners);
  chrome.update(state);
  const tab = state.tabs.find((t) => t.id === state.activeTabId);
  if (!tab) return;
  document.title =
    (tab.title === "New tab"
      ? "STUPID BROWSER"
      : tab.title + " / STUPID BROWSER") + (state.private ? " / PRIVATE" : "");
  const route = internalPage(tab.url);
  const next =
    tab.id + ":" + (tab.error ? JSON.stringify(tab.error) : route || "website");
  if (next !== key) {
    key = next;
    page?.destroy?.();
    page = undefined;
    host.replaceChildren();
    if (tab.error) {
      const error = el(
        "section",
        "error-page",
        icon("warning"),
        el(
          "h1",
          "",
          tab.error.code === "PAGE_CRASHED"
            ? "PAGE CRASHED"
            : tab.error.code.includes("CERT")
              ? "CERTIFICATE ERROR"
              : "CONNECTION LOST",
        ),
        el("p", "", "STUPID BROWSER could not load this page."),
        el("p", "error-code", tab.error.code + " / " + tab.error.description),
        el("p", "error-url", tab.url),
        button("TRY AGAIN", () => send("reload", {}), "primary"),
      );
      host.append(error);
    } else if (route) {
      page =
        route === "profiles"
          ? profilesPage(state)
          : route === "newtab"
            ? newtab(state)
            : route === "settings"
              ? settingsPage(state)
              : route === "downloads"
                ? downloadsPage(state)
                : route === "about"
                  ? aboutPage(state)
                  : libraryPage(route, state);
      host.append(page.element);
    }
  }
  page?.update(state);
  requestLayout();
}
let layoutPending = false;
let lastLayoutTop = -1;
function requestLayout(): void {
  if (layoutPending) return;
  layoutPending = true;
  requestAnimationFrame(() => {
    layoutPending = false;
    const modal = !!document.querySelector("dialog[open]");
    const top = modal
      ? window.innerHeight
      : chrome.element.getBoundingClientRect().height;
    if (top === lastLayoutTop) return;
    lastLayoutTop = top;
    send("layout", { top });
  });
}
new ResizeObserver(requestLayout).observe(chrome.element);
new MutationObserver(requestLayout).observe(document.body, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["open"],
});
window.addEventListener("resize", requestLayout);
window.pixel.onState(update);
window.pixel.onEvent((event) => {
  if (event.type === "focus-address") chrome.focusAddress();
  else if (event.type === "focus-find")
    setTimeout(() => chrome.focusFind(), 70);
  else if (event.message) showNotice(event.message);
});
void window.pixel
  .invoke("state:get")
  .then((state) => update(state as BrowserState))
  .catch((e) => showNotice(String(e)));
