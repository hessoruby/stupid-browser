import type { BrowserState, DownloadState } from "../../shared/types";
import { el, button, formatBytes, empty, type Page } from "../dom";
import { icon } from "../icons";
import { send } from "../bridge";
export function downloadsPage(initial: BrowserState): Page {
  const element = el("section", "page"),
    list = el("div", "list");
  element.append(
    el(
      "div",
      "page-heading",
      icon("downloads"),
      el("h1", "", "DOWNLOADS"),
      button("CLEAR FINISHED", () => send("downloads:clear")),
    ),
    button("OPEN RECORDINGS FOLDER", () => send("recording:reveal")),
    list,
  );
  let signature = "";
  const update = (state: BrowserState) => {
    const key = JSON.stringify(state.downloads);
    if (key === signature) return;
    signature = key;
    list.replaceChildren(...state.downloads.map((d) => downloadRow(d)));
    if (!state.downloads.length)
      list.append(
        empty("NO DOWNLOADS", "Files you download will appear here."),
      );
  };
  update(initial);
  return { element, update };
}
export function downloadRow(d: DownloadState): HTMLElement {
  const percent = d.total
    ? Math.min(100, Math.round((d.received / d.total) * 100))
    : 0;
  const progress = el("progress", "download-progress");
  progress.max = d.total || 1;
  if (d.total) progress.value = d.received;
  progress.setAttribute("aria-label", "Download progress");
  const act = (
    label: string,
    action: "pause" | "resume" | "cancel" | "retry" | "open" | "reveal",
  ) => button(label, () => send("download:action", { id: d.id, action }));
  const actions = el("div", "actions");
  if (d.state === "progressing") {
    if (!d.paused && (!d.engine || d.canResume))
      actions.append(act("PAUSE", "pause"));
    else if (d.canResume) actions.append(act("RESUME", "resume"));
    actions.append(act("CANCEL", "cancel"));
  } else if (d.state === "completed")
    actions.append(act("OPEN FILE", "open"), act("SHOW IN FOLDER", "reveal"));
  else actions.append(act("RETRY", "retry"));
  const detail =
    d.state === "progressing"
      ? `${d.paused ? "PAUSED" : percent + "%"} / ${formatBytes(d.received)} of ${d.total ? formatBytes(d.total) : "unknown size"} / ${formatBytes(d.speed)}/s / ${formatBytes(Math.max(0, d.total - d.received))} remaining`
      : d.state.toUpperCase() + " / " + formatBytes(d.received);
  return el(
    "div",
    "list-row",
    icon("downloads"),
    el(
      "div",
      "row-main",
      el("strong", "", d.name),
      el("div", "row-url", d.url),
      ...(d.state === "progressing" ? [progress] : []),
      el("div", "row-meta", detail),
      el("div", "row-meta", d.path),
      ...(d.error ? [el("div", "download-error", d.error)] : []),
    ),
    actions,
  );
}
