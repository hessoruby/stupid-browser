import { downloadRow } from "./pages/downloads";
import type { BrowserState, TabState } from "../shared/types";
import { el, button, input, highlight, check, select } from "./dom";
import { icon, logo, type IconName } from "./icons";
import { ScreenRecorder } from "./recording";
import { send, navigate } from "./bridge";
import { BlockerPanel } from "./components/blocker";
export function iconButton(
  name: IconName,
  label: string,
  action: () => void,
  className = "",
): HTMLButtonElement {
  const b = button("", action, "icon-button " + className);
  b.append(icon(name));
  b.title = label;
  b.setAttribute("aria-label", label);
  return b;
}
export class Chrome {
  element = el("header", "chrome");
  private tabs = el("div", "tabs");
  private panels = el("div", "panels");
  private address = input("Search or enter address");
  private security = el("span", "security-icon");
  private current?: BrowserState;
  private tabSignature = "";
  private activeId = "";
  private menuOpen = false;
  private blockerOpen = false;
  private blockerActive?: boolean;
  private blockerPanel = new BlockerPanel(() => { this.blockerOpen = false; this.renderPanels(); });
  private blockerButton = iconButton("shield", "Ad and tracker blocker", () => {
    this.blockerOpen = !this.blockerOpen;
    this.menuOpen = false;
    this.renderPanels();
  });
  private suggestionIndex = -1;
  private suggestionURLs: string[] = [];
  private suggestionPanel = el("div", "panel suggestions");
  private menuPanel = el("div", "panel");
  private permissionPanel = el("div", "panel permission-panel");
  private findPanel = el("div", "panel find-panel");
  private findInput = input("Find in page");
  private findCount = el("span", "find-count");
  private matchCase = check("Aa", false);
  private promptId = "";
  private back = iconButton("back", "Back (Alt+Left)", () => send("back"));
  private forward = iconButton("forward", "Forward (Alt+Right)", () =>
    send("forward"),
  );
  private reload = iconButton("reload", "Reload (Ctrl+R)", () => {});
  private recorder = new ScreenRecorder();
  private recordButton = iconButton(
    "scissors",
    "Record current tab",
    () => {
      if (this.current)
        void this.recorder.toggle(this.current.recording).catch(() => {});
    },
    "record-button",
  );
  private videoPanel = el("div", "panel video-panel");
  private videoSignature = "";
  constructor() {
    this.tabs.setAttribute("role", "tablist");
    this.tabs.setAttribute("aria-label", "Browser tabs");
    const title = el(
      "div",
      "titlebar",
      el("div", "brand", logo(), el("span", "", "STUPID BROWSER")),
      el("span", "private-badge", "PRIVATE"),
      el("div", "dragspace"),
      el(
        "div",
        "window-controls",
        iconButton("minus", "Minimize", () => send("window:minimize")),
        iconButton("maximize", "Maximize or restore", () =>
          send("window:maximize"),
        ),
        iconButton("close", "Close window", () => send("window:close")),
      ),
    );
    const row = el(
      "div",
      "tabs-row",
      this.tabs,
      iconButton(
        "plus",
        "New tab (Ctrl+T)",
        () => {
          send("tab:new", {});
          setTimeout(() => this.focusAddress(), 50);
        },
        "new-tab",
      ),
    );
    const form = el("form", "address-wrap", this.security, this.address);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value =
        this.suggestionIndex >= 0
          ? this.suggestionURLs[this.suggestionIndex]
          : this.address.value;
      if (value) navigate(value);
      this.closeSuggestions();
      this.address.blur();
      send("focus:page");
    });
    this.address.setAttribute("aria-label", "Address and search");
    this.address.setAttribute("autocomplete", "off");
    this.address.setAttribute("spellcheck", "false");
    this.address.addEventListener("input", () => this.suggest());
    this.address.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        this.suggestionIndex = Math.max(
          -1,
          Math.min(
            this.suggestionURLs.length - 1,
            this.suggestionIndex + (event.key === "ArrowDown" ? 1 : -1),
          ),
        );
        this.suggestionPanel
          .querySelectorAll("button")
          .forEach((b, i) =>
            b.classList.toggle("selected", i === this.suggestionIndex),
          );
      }
      if (event.key === "Escape") this.closeSuggestions();
    });
    this.address.addEventListener("blur", () =>
      setTimeout(() => this.closeSuggestions(), 140),
    );
    this.reload.onclick = () => {
      const tab = this.current?.tabs.find(
        (t) => t.id === this.current?.activeTabId,
      );
      if (tab?.loading) send("stop");
      else send("reload", {});
    };
    const toolbar = el(
      "div",
      "toolbar",
      el(
        "div",
        "navigation",
        this.back,
        this.forward,
        this.reload,
        iconButton("home", "Home", () => send("home"), "home-button"),
      ),
      form,
      this.blockerButton,
      iconButton("profile", "Profiles", () => navigate("pixel://profiles")),
      this.recordButton,
      iconButton("video", "Download Video", () => send("video:inspect")),
      iconButton("downloads", "Downloads (Ctrl+J)", () =>
        navigate("pixel://downloads"),
      ),
      iconButton("menu", "Browser menu", () => {
        this.blockerOpen = false;
        this.menuOpen = !this.menuOpen;
        this.renderPanels();
      }),
    );
    this.findInput.type = "text";
    this.findInput.addEventListener("input", () => this.findQuery(true, false));
    this.findInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.findQuery(!event.shiftKey, true);
      }
      if (event.key === "Escape") send("find:close");
    });
    this.matchCase.input.addEventListener("change", () =>
      this.findQuery(true, false),
    );
    this.findPanel.append(
      this.findInput,
      this.findCount,
      iconButton("back", "Previous match", () => this.findQuery(false, true)),
      iconButton("forward", "Next match", () => this.findQuery(true, true)),
      this.matchCase.label,
      iconButton("close", "Close find", () => send("find:close")),
    );
    this.element.append(title, row, toolbar, this.panels);
    document.addEventListener("click", (event) => {
      if ((this.menuOpen || this.blockerOpen) && !this.element.contains(event.target as Node)) {
        this.menuOpen = false;
        this.blockerOpen = false;
        this.renderPanels();
      }
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && this.blockerOpen) {
        this.blockerOpen = false; this.renderPanels(); this.blockerButton.focus();
      }
    });
  }
  update(state: BrowserState): void {
    this.current = state;
    this.blockerPanel.update(state.blocker);
    if (this.blockerActive !== state.blocker.active) {
      this.blockerActive = state.blocker.active;
      this.blockerButton.replaceChildren(icon(state.blocker.active ? "shield" : "shield-off"));
    }
    this.blockerButton.title = "Ad blocker / " + (state.blocker.active ? `${state.blocker.total} requests blocked` : state.blocker.mode === "off" ? "OFF" : state.blocker.siteDisabled ? "Disabled for this site" : "Available on websites");
    this.blockerButton.setAttribute("aria-expanded", String(this.blockerOpen));
    const recording = state.recording.phase === "recording";
    this.recordButton.classList.toggle("recording", recording);
    this.recordButton.setAttribute("aria-pressed", String(recording));
    const recordingLabel = recording
      ? "Stop recording and save"
      : state.recording.phase === "starting"
        ? "Choose recording source…"
        : state.recording.phase === "saving"
          ? "Saving recording…"
          : "Record current tab";
    this.recordButton.title = recordingLabel;
    this.recordButton.setAttribute("aria-label", recordingLabel);
    this.recordButton.disabled =
      state.recording.phase === "starting" ||
      state.recording.phase === "saving";
    this.element.querySelector<HTMLElement>(".private-badge")!.hidden =
      !state.private;
    const active = state.tabs.find((t) => t.id === state.activeTabId);
    if (
      active &&
      (document.activeElement !== this.address ||
        this.activeId !== state.activeTabId)
    )
      this.address.value = active.url === "pixel://newtab" ? "" : active.url;
    const focusNewTab =
      this.activeId !== state.activeTabId && active?.url === "pixel://newtab";
    this.activeId = state.activeTabId;
    if (focusNewTab) this.focusAddress();
    this.back.disabled = !active?.canGoBack;
    this.forward.disabled = !active?.canGoForward;
    this.reload.replaceChildren(icon(active?.loading ? "stop" : "reload"));
    this.reload.title = active?.loading ? "Stop loading" : "Reload (Ctrl+R)";
    this.security.replaceChildren(
      icon(
        active?.security === "https" && !active.error
          ? "lock"
          : active?.security === "error"
            ? "warning"
            : active?.security === "internal"
              ? "page"
              : "globe",
      ),
    );
    this.security.title =
      active?.security === "https"
        ? "HTTPS: encrypted connection. This does not guarantee a trustworthy website."
        : active?.security === "pending"
          ? "Connecting: connection security has not been established."
          : active?.security === "http"
            ? "HTTP: connection is not encrypted."
            : "STUPID BROWSER local page or connection error";
    const signature = JSON.stringify([state.tabs, state.activeTabId]);
    if (signature !== this.tabSignature) {
      this.tabSignature = signature;
      this.renderTabs(state);
    }
    this.findCount.textContent = `${state.find.active} / ${state.find.matches}`;
    if (document.activeElement !== this.findInput)
      this.findInput.value = state.find.query;
    if (state.video.visible) {
      const sourceURLs = new Set(state.video.resources.map(resource => resource.url));
      const videoDownloads = state.downloads.filter(download => sourceURLs.has(download.url)).slice(0, 10);
      const signature = JSON.stringify([state.video, state.videoTools, videoDownloads]);
      if (signature !== this.videoSignature) {
        this.videoSignature = signature;
        this.videoPanel.replaceChildren(
          el(
            "div",
            "actions",
            el("strong", "", "DOWNLOAD VIDEO"),
            button("SCAN AGAIN", () => send("video:inspect")),
            (() => {
              const update = button(
                state.videoTools.updating ? "UPDATING…" : "UPDATE HELPER",
                () => send("video:helper-update"),
              );
              update.disabled = state.videoTools.updating;
              return update;
            })(),
            button("DOWNLOADS", () => navigate("pixel://downloads")),
            button("CLOSE", () => send("video:close")),
          ),
          el("p", "hint", state.video.message),
          ...(state.videoTools.message
            ? [el("p", "hint", state.videoTools.message)]
            : []),
          ...videoDownloads.map(downloadRow),
          ...state.video.resources.map((resource) =>
            el(
              "div",
              "list-row",
              el(
                "div",
                "row-main",
                el("strong", "", resource.title),
                el("div", "row-meta", resource.detail),
                el("div", "row-url", resource.url),
              ),
              button(
                resource.engine === "yt-dlp" ? "DOWNLOAD" : "SAVE SOURCE",
                () => send("video:download", { id: resource.id }),
              ),
            ),
          ),
        );
      }
      if (!this.videoPanel.isConnected) this.panels.append(this.videoPanel);
    } else this.videoPanel.remove();
    this.renderPanels();
  }
  private renderTabs(state: BrowserState): void {
    const scroll = this.tabs.scrollLeft;
    this.tabs.replaceChildren(
      ...state.tabs.map((tab) => {
        const node = el(
          "div",
          `tab ${tab.id === state.activeTabId ? "active" : ""} ${tab.pinned ? "pinned" : ""} ${tab.sleeping ? "sleeping" : ""} ${tab.temporary ? "temporary" : ""}`,
        );
        node.setAttribute("role", "tab");
        node.setAttribute(
          "aria-selected",
          String(tab.id === state.activeTabId),
        );
        node.setAttribute("aria-label", tab.title);
        node.tabIndex = tab.id === state.activeTabId ? 0 : -1;
        node.title = tab.temporary
          ? "TEMP TAB\nHistory and site data disappear when this tab closes."
          : tab.sleeping
            ? "SLEEPING TAB / " + tab.title
            : tab.title;
        node.draggable = true;
        if (tab.temporary) node.append(icon("flame"));
        if (tab.sleeping) node.append(icon("sleep"));
        else if (tab.loading) node.append(el("span", "loader"));
        else if (tab.favicon) {
          const img = el("img");
          img.alt = "";
          img.referrerPolicy = "no-referrer";
          img.src = tab.favicon;
          img.addEventListener("error", () => img.replaceWith(icon("page")), {
            once: true,
          });
          node.append(img);
        } else node.append(icon("page"));
        if (!tab.pinned) {
          node.append(el("span", "tab-title", tab.title));
          if (tab.audible || tab.muted) {
            const audio = iconButton(
              tab.muted ? "muted" : "audio",
              tab.muted ? "Unmute tab" : "Mute tab",
              () => send("tab:mute", { id: tab.id }),
              "tab-audio",
            );
            audio.addEventListener("click", (e) => e.stopPropagation());
            node.append(audio);
          }
          const close = iconButton(
            "close",
            "Close tab",
            () => send("tab:close", { id: tab.id }),
            "tab-close",
          );
          close.addEventListener("click", (e) => e.stopPropagation());
          node.append(close);
        }
        node.addEventListener("click", () =>
          send("tab:activate", { id: tab.id }),
        );
        node.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ")
            send("tab:activate", { id: tab.id });
        });
        node.addEventListener("auxclick", (e) => {
          if (e.button === 1) {
            e.preventDefault();
            send("tab:close", { id: tab.id });
          }
        });
        node.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          send("tab:context", { id: tab.id });
        });
        node.addEventListener("dragstart", (e) =>
          e.dataTransfer?.setData("text/pixel-tab", tab.id),
        );
        node.addEventListener("dragover", (e) => e.preventDefault());
        node.addEventListener("drop", (e) => {
          e.preventDefault();
          const id = e.dataTransfer?.getData("text/pixel-tab");
          if (id) send("tab:move", { id, index: state.tabs.indexOf(tab) });
        });
        return node;
      }),
    );
    this.tabs.scrollLeft = scroll;
  }
  private suggest(): void {
    const state = this.current;
    if (!state) return;
    const query = this.address.value.toLowerCase().trim();
    this.suggestionIndex = -1;
    this.suggestionURLs = [];
    if (!query) {
      this.closeSuggestions();
      return;
    }
    const candidates = [...state.bookmarks, ...state.history];
    const seen = new Set<string>();
    const hits = candidates
      .filter((item) => {
        if (seen.has(item.url)) return false;
        seen.add(item.url);
        return (item.url + " " + item.title).toLowerCase().includes(query);
      })
      .slice(0, 7);
    this.suggestionURLs = hits.map((h) => h.url);
    this.suggestionPanel.replaceChildren(
      ...hits.map((hit) => {
        const b = button(
          "",
          () => {
            navigate(hit.url);
            this.address.value = hit.url;
            this.closeSuggestions();
            this.address.blur();
            send("focus:page");
          },
          "suggestion",
        );
        b.append(
          el("span", "", highlight(hit.title, query)),
          el("span", "suggestion-url", highlight(hit.url, query)),
        );
        return b;
      }),
    );
    if (hits.length) this.panels.prepend(this.suggestionPanel);
    else this.suggestionPanel.remove();
  }
  private closeSuggestions(): void {
    this.suggestionPanel.remove();
    this.suggestionIndex = -1;
  }
  private renderPanels(): void {
    const state = this.current;
    if (!state) return;
    if (this.blockerOpen) {
      this.blockerPanel.update(state.blocker);
      if (!this.blockerPanel.element.isConnected) this.panels.append(this.blockerPanel.element);
    } else this.blockerPanel.element.remove();
    if (this.menuOpen) {
      this.renderMenu();
      if (!this.menuPanel.isConnected) this.panels.append(this.menuPanel);
    } else this.menuPanel.remove();
    if (state.find.visible) {
      if (!this.findPanel.isConnected) {
        this.panels.append(this.findPanel);
        setTimeout(() => this.focusFind(), 0);
      }
    } else this.findPanel.remove();
    if (state.permissionPrompt) {
      if (this.promptId !== state.permissionPrompt.id) {
        this.promptId = state.permissionPrompt.id;
        const p = state.permissionPrompt;
        const remember = check("Remember for this site", false);
        remember.label.hidden = !p.canRemember;
        const sources = p.sources
          ? select(
              p.sources.map((s) => [s.id, s.name] as [string, string]),
              p.sources[0]?.id || "",
            )
          : undefined;
        this.permissionPanel.replaceChildren(
          el(
            "p",
            "",
            el("strong", "", p.origin),
            el("br"),
            el("small", "", p.details),
          ),
          ...(sources ? [sources] : []),
          remember.label,
          button("BLOCK", () =>
            send("permission:reply", {
              id: p.id,
              allow: false,
              remember: remember.input.checked,
            }),
          ),
          button("ALLOW", () =>
            send("permission:reply", {
              id: p.id,
              allow: true,
              remember: remember.input.checked,
              sourceId: sources?.value,
            }),
          ),
        );
      }
      if (!this.permissionPanel.isConnected)
        this.panels.append(this.permissionPanel);
    } else {
      this.permissionPanel.remove();
      this.promptId = "";
    }
  }
  private renderMenu(): void {
    const state = this.current!;
    const action = (label: string, fn: () => void) =>
      button(label, () => {
        this.menuOpen = false;
        this.menuPanel.remove();
        fn();
      });
    const grid = el(
      "div",
      "menu-grid",
      action("NEW TAB", () => send("tab:new", {})),
      action("NEW WINDOW", () => send("window:new", {})),
      action("NEW PRIVATE WINDOW", () => send("window:new", { private: true })),
      action("REOPEN CLOSED TAB", () => send("tab:reopen")),
      ...(["bookmarks", "history", "downloads", "settings"] as const).map(
        (page) => action(page.toUpperCase(), () => navigate("pixel://" + page)),
      ),
      action("PRINT", () => send("print")),
      action("FIND", () => send("find:show")),
      action("SAVE PAGE", () => send("save-page")),
      action("FULLSCREEN", () => send("fullscreen")),
      action("DEVELOPER TOOLS", () => send("devtools")),
      action("VIEW SOURCE", () => send("source")),
      action("ABOUT STUPID BROWSER", () => navigate("pixel://about")),
      action("EXIT", () => send("exit")),
    );
    const percent = Math.round(
      (state.tabs.find((t) => t.id === state.activeTabId)?.zoom || 1) * 100,
    );
    this.menuPanel.replaceChildren(
      grid,
      el(
        "div",
        "zoom-controls",
        el("span", "", "ZOOM"),
        button("−", () => send("zoom", { direction: "out" })),
        button(percent + "%", () => send("zoom", { direction: "reset" })),
        button("+", () => send("zoom", { direction: "in" })),
      ),
    );
  }
  private findQuery(forward: boolean, next: boolean): void {
    send("find:query", {
      query: this.findInput.value,
      forward,
      next,
      matchCase: this.matchCase.input.checked,
    });
  }
  focusAddress(): void {
    this.address.focus();
    this.address.select();
  }
  focusFind(): void {
    if (this.findInput.isConnected) {
      this.findInput.focus();
      this.findInput.select();
    }
  }
}
