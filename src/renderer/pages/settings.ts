import type { BrowserState, Settings } from "../../shared/types";
import {
  el,
  input,
  button,
  labeled,
  select,
  check,
  formDialog,
  type Page,
} from "../dom";
import { icon } from "../icons";
import { send, invoke } from "../bridge";
import { BlockerSettings } from "../components/blocker";
export function settingsPage(initial: BrowserState): Page {
  let state = initial;
  const element = el("section", "page");
  element.append(
    el("div", "page-heading", icon("settings"), el("h1", "", "SETTINGS")),
  );
  const form = el("form");
  const blocker = new BlockerSettings();
  const s = initial.settings;
  const startup = select(
      [
        ["newtab", "Open New Tab"],
        ["restore", "Restore Previous Session"],
        ["specific", "Open Specific Pages"],
      ],
      s.startup,
    ),
    homepage = input("Homepage", s.homepage);
  const startupPages = el("textarea");
  startupPages.value = s.startupPages.join("\n");
  startupPages.setAttribute("aria-label", "Startup pages, one URL per line");
  const compact = check("Compact tabs", s.compactTabs),
    bevel = check("Beveled corners", s.beveledCorners),
    scale = select(
      [
        ["0.85", "85%"],
        ["1", "100%"],
        ["1.15", "115%"],
        ["1.3", "130%"],
        ["1.5", "150%"],
      ],
      String(s.uiScale),
    );
  const engine = select(
      [
        ["google", "Google"],
        ["duckduckgo", "DuckDuckGo"],
        ["bing", "Bing"],
        ["custom", "Custom"],
      ],
      s.searchEngine,
    ),
    custom = input("Custom search URL containing %s", s.customSearchUrl),
    location = input("Download directory", s.downloadPath),
    ask = check("Ask where to save each file", s.askDownloadLocation),
    hardware = check(
      "Hardware acceleration (restart required)",
      s.hardwareAcceleration,
    );
  const sleep = check("Tab sleep", s.tabSleep);
  const sleepMinutes = select(
    [
      ["15", "15 MIN"],
      ["30", "30 MIN"],
      ["60", "60 MIN"],
      ["0", "NEVER"],
    ],
    String(s.sleepMinutes),
  );
  const permissions = el("div", "list"),
    defaultStatus = el("p");
  const section = (title: string, ...children: HTMLElement[]) =>
    el("section", "section", el("h2", "", title), ...children);
  form.append(
    section(
      "GENERAL",
      labeled("STARTUP", startup),
      labeled(
        "STARTUP PAGES",
        startupPages,
        "One HTTP(S) or pixel:// page per line.",
      ),
      labeled("HOMEPAGE", homepage),
    ),
    section(
      "APPEARANCE",
      compact.label,
      bevel.label,
      labeled("STUPID BROWSER UI SCALE", scale),
    ),
    section(
      "PERFORMANCE",
      sleep.label,
      labeled("SLEEP INACTIVE TABS AFTER", sleepMinutes),
      el("p", "hint", "Pinned tabs and tabs with ongoing work stay awake."),
    ),
    section(
      "SEARCH ENGINE",
      labeled("SEARCH ENGINE", engine),
      labeled(
        "CUSTOM SEARCH URL",
        custom,
        "Use %s where the search query should go.",
      ),
    ),
    section(
      "DOWNLOADS",
      labeled("DOWNLOAD LOCATION", location),
      button("CHOOSE DIRECTORY", async () => {
        const path = await invoke("downloads:choose-path");
        if (typeof path === "string") location.value = path;
      }),
      ask.label,
    ),
    section(
      "PRIVACY",
      el(
        "p",
        "hint",
        "Chromium manages cookies, localStorage, IndexedDB and service workers. Clearing site data signs you out.",
      ),
      button("CLEAR BROWSING DATA", clearData),
      blocker.element,
      el("h3", "", "SITE PERMISSIONS"),
      permissions,
    ),
    section(
      "SYSTEM",
      defaultStatus,
      button("SET AS DEFAULT BROWSER", () => send("default:set")),
      button("CHECK DEFAULT STATUS", () => send("default:check")),
      el(
        "p",
        "hint",
        "Install the desktop entry first with npm run install:local. Default registration happens only when you press the button.",
      ),
      hardware.label,
      el(
        "p",
        "hint",
        `STUPID BROWSER ${state.version} / Electron ${state.electronVersion} / Chromium ${state.chromiumVersion}`,
      ),
    ),
  );
  const status = el("span", "hint");
  const save = el("button", "primary", "SAVE SETTINGS");
  save.type = "submit";
  form.append(el("div", "settings-actions", save, status));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true;
    try {
      await invoke("settings:save", {
        startup: startup.value as Settings["startup"],
        startupPages: startupPages.value
          .split("\n")
          .map((x) => x.trim())
          .filter(Boolean),
        homepage: homepage.value,
        compactTabs: compact.input.checked,
        beveledCorners: bevel.input.checked,
        tabSleep: sleep.input.checked,
        sleepMinutes: Number(sleepMinutes.value) as Settings["sleepMinutes"],
        uiScale: Number(scale.value),
        searchEngine: engine.value as Settings["searchEngine"],
        customSearchUrl: custom.value,
        downloadPath: location.value,
        askDownloadLocation: ask.input.checked,
        hardwareAcceleration: hardware.input.checked,
      });
      status.textContent = "SAVED";
    } catch (e) {
      status.textContent = String(e);
    } finally {
      save.disabled = false;
    }
  });
  element.append(form);
  let signature = "";
  const update = (next: BrowserState) => {
    state = next;
    blocker.update(state.blocker, state.private || !!state.tabs.find(tab => tab.id === state.activeTabId)?.temporary);
    defaultStatus.textContent = state.defaultBrowser
      ? "STUPID BROWSER IS YOUR DEFAULT BROWSER"
      : "STUPID BROWSER is not currently your default browser.";
    const key = JSON.stringify(state.permissions);
    if (key === signature) return;
    signature = key;
    permissions.replaceChildren(
      ...state.permissions.map((p) =>
        el(
          "div",
          "list-row",
          el(
            "div",
            "row-main",
            el("strong", "", p.origin),
            el(
              "div",
              "row-meta",
              p.permission + " / " + p.decision.toUpperCase(),
            ),
          ),
          button("RESET", () =>
            send("permission:remove", {
              origin: p.origin,
              permission: p.permission,
            }),
          ),
        ),
      ),
    );
    if (!state.permissions.length)
      permissions.append(el("p", "hint", "No remembered site permissions."));
  };
  update(initial);
  return { element, update };
}
function clearData(): void {
  const history = check("History and recently closed tabs", true),
    cookies = check("Cookies and all website storage", false),
    cache = check("Cached resources", true),
    permissions = check("Site permissions", false);
  formDialog(
    "CLEAR BROWSING DATA",
    [history.label, cookies.label, cache.label, permissions.label],
    () =>
      invoke("data:clear", {
        history: history.input.checked,
        cookies: cookies.input.checked,
        cache: cache.input.checked,
        permissions: permissions.input.checked,
      }).then(() => {}),
    "CLEAR SELECTED",
  );
}
