import type { BlockerState, BlockerMode } from "../../shared/types";
import { el, button, select, check, labeled } from "../dom";
import { send, invoke, navigate } from "../bridge";
import type { ActionPayloads } from "../../shared/types";

export class BlockerPanel {
  element = el("div", "panel blocker-panel");
  private status = el("strong");
  private total = el("span");
  private ads = el("span");
  private trackers = el("span");
  private site = el("span", "hint blocker-site");
  private current?: BlockerState;
  private changing = false;
  private toggle = button("DISABLE FOR THIS SITE", () => {
    if (this.current) send("blocker:site", { disabled: !this.current.siteDisabled });
  });
  private mode = select([["off", "OFF"], ["balanced", "BALANCED"], ["strict", "STRICT"]], "balanced");
  constructor(close: () => void) {
    this.element.setAttribute("role", "region");
    this.element.setAttribute("aria-label", "Ad blocker panel");
    this.mode.setAttribute("aria-label", "Blocking mode");
    this.mode.addEventListener("change", () => {
      this.changing = true; this.mode.disabled = true;
      void invoke("blocker:configure", { mode: this.mode.value as BlockerMode }).catch(() => {}).finally(() => {
        this.changing = false; this.mode.disabled = false;
      });
    });
    this.element.append(
      el("div", "blocker-heading", el("strong", "", "AD BLOCKER"), button("CLOSE", close)),
      this.status, this.site,
      el("div", "blocker-counts", el("strong", "", "THIS PAGE"), this.total,
        el("span", "", "Ads"), this.ads, el("span", "", "Trackers"), this.trackers),
      this.toggle,
      el("div", "blocker-heading", labeled("MODE", this.mode), button("SETTINGS >", () => { close(); navigate("pixel://settings"); })),
    );
  }
  update(state: BlockerState): void {
    this.current = state;
    this.status.textContent = !state.ready ? "FILTERS UNAVAILABLE" : "BLOCKING: " + (state.active ? "ON" : "OFF");
    this.site.textContent = state.local ? "LOCAL DEVELOPMENT / FILTERING PAUSED" : state.site || "OPEN A WEBSITE TO SEE PAGE COUNTS";
    this.total.textContent = `${state.total} requests blocked`;
    this.ads.textContent = String(state.ads); this.trackers.textContent = String(state.trackers);
    this.toggle.textContent = state.siteDisabled ? "ENABLE FOR THIS SITE" : "DISABLE FOR THIS SITE";
    this.toggle.disabled = !state.site || state.local || state.mode === "off";
    if (!this.changing && document.activeElement !== this.mode) this.mode.value = state.mode;
  }
}

export class BlockerSettings {
  element = el("div", "blocker-settings");
  private enabled = check("AD BLOCKER", true);
  private mode = select([["balanced", "BALANCED"], ["strict", "STRICT"]], "balanced");
  private ads = check("EasyList — Ads", true);
  private trackers = check("EasyPrivacy — Trackers", true);
  private lists = el("p", "hint");
  private lastUpdate = el("p", "hint");
  private message = el("p", "hint");
  private exceptions = el("div", "list");
  private signature = "";
  private updateButton = button("UPDATE FILTER LISTS", () => send("blocker:update"));
  private scope = el("p", "hint");
  private changing = false;
  constructor() {
    this.mode.setAttribute("aria-label", "Ad blocker mode");
    this.enabled.input.addEventListener("change", () => this.configure({ mode: this.enabled.input.checked ? this.mode.value as BlockerMode : "off" }));
    this.mode.addEventListener("change", () => this.configure({ mode: this.enabled.input.checked ? this.mode.value as BlockerMode : "off" }));
    this.ads.input.addEventListener("change", () => this.configure({ easyList: this.ads.input.checked }));
    this.trackers.input.addEventListener("change", () => this.configure({ easyPrivacy: this.trackers.input.checked }));
    this.element.append(el("h3", "", "AD BLOCKER"), this.enabled.label, labeled("MODE", this.mode),
      el("h4", "", "FILTER LISTS"), this.ads.label, this.trackers.label, this.lists, this.lastUpdate, this.updateButton, this.message,
      el("h4", "", "SITE EXCEPTIONS"), this.scope, this.exceptions);
    this.message.setAttribute("role", "status");
  }
  private configure(patch: ActionPayloads["blocker:configure"]): void {
    if (this.changing) return;
    this.changing = true;
    const controls = [this.enabled.input, this.mode, this.ads.input, this.trackers.input];
    for (const control of controls) control.disabled = true;
    void invoke("blocker:configure", patch).catch(() => {}).finally(() => {
      this.changing = false;
      for (const control of controls) control.disabled = false;
    });
  }
  update(state: BlockerState, privateContext: boolean): void {
    if (!this.changing) {
      this.enabled.input.checked = state.mode !== "off";
      if (state.mode !== "off" && document.activeElement !== this.mode) this.mode.value = state.mode;
      this.ads.input.checked = state.easyList; this.trackers.input.checked = state.easyPrivacy;
    }
    this.lists.textContent = state.mode === "strict" ? "STRICT also uses Fanboy's Annoyance List. Some sites may need an exception." : "BALANCED uses site-specific cosmetic rules for compatibility.";
    this.lastUpdate.textContent = "LAST FILTER UPDATE / " + (state.lastUpdate ? new Date(state.lastUpdate).toISOString().slice(0, 10) : "BUNDLED RULES");
    this.updateButton.disabled = state.updating;
    this.updateButton.textContent = state.updating ? "UPDATING…" : "UPDATE FILTER LISTS";
    this.message.textContent = state.message;
    this.scope.textContent = "Exceptions include www and subdomains. " + (privateContext ? "Changes in this session are temporary." : "Changes are saved in this profile.");
    const signature = JSON.stringify(state.exceptions);
    if (signature === this.signature) return;
    this.signature = signature;
    this.exceptions.replaceChildren(...state.exceptions.map(hostname => el("div", "list-row", el("span", "row-main", hostname),
      button("REMOVE", () => send("blocker:remove-exception", { hostname })))));
    if (!state.exceptions.length) this.exceptions.append(el("p", "hint", "No site exceptions."));
  }
}
