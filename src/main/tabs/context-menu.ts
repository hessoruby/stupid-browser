import { Menu, clipboard, dialog } from "electron";
import { isWebURL, guestURLAllowed } from "../../shared/urls";
import type { PixelWindow } from "../windows/browser-window";
import type { Tab } from "./tab";
export function pageContextMenu(
  owner: PixelWindow,
  tab: Tab,
  p: Electron.ContextMenuParams,
): void {
  const wc = tab.contents;
  const openTab = (url: string, background = false) =>
    owner.newTab(
      url,
      background,
      undefined,
      undefined,
      false,
      tab.state.temporary,
    );
  const template: Electron.MenuItemConstructorOptions[] = [];
  if (p.linkURL && isWebURL(p.linkURL))
    template.push(
      {
        label: "Open Link in New Tab",
        click: () => openTab(p.linkURL, true),
      },
      {
        label: "Open Link in New Window",
        click: () => {
          if (tab.state.temporary) {
            const target = owner.app.createWindow(owner.privateMode);
            const placeholder = target.active;
            target.newTab(p.linkURL, false, undefined, undefined, false, true);
            if (placeholder) target.removeTab(placeholder.state.id, false);
          } else
            owner.app.createWindow(
              owner.privateMode,
              [p.linkURL],
              undefined,
              owner.privateMode ? owner.session : undefined,
            );
        },
      },
      {
        label: "Copy Link Address",
        click: () => clipboard.writeText(p.linkURL),
      },
      { label: "Save Link As…", click: () => wc.downloadURL(p.linkURL) },
      { type: "separator" },
    );
  if (p.mediaType === "image" && isWebURL(p.srcURL))
    template.push(
      { label: "Open Image in New Tab", click: () => openTab(p.srcURL) },
      { label: "Save Image As…", click: () => wc.downloadURL(p.srcURL) },
      { label: "Copy Image", click: () => wc.copyImageAt(p.x, p.y) },
      {
        label: "Copy Image Address",
        click: () => clipboard.writeText(p.srcURL),
      },
      { type: "separator" },
    );
  if (p.isEditable)
    template.push(
      { label: "Cut", enabled: p.editFlags.canCut, click: () => wc.cut() },
      { label: "Copy", enabled: p.editFlags.canCopy, click: () => wc.copy() },
      {
        label: "Paste",
        enabled: p.editFlags.canPaste,
        click: () => wc.paste(),
      },
      { type: "separator" },
    );
  else if (p.selectionText)
    template.push(
      { label: "Copy", click: () => wc.copy() },
      { type: "separator" },
    );
  template.push(
    { label: "Back", enabled: tab.state.canGoBack, click: () => tab.back() },
    {
      label: "Forward",
      enabled: tab.state.canGoForward,
      click: () => wc.navigationHistory.goForward(),
    },
    { label: "Reload", click: () => wc.reload() },
    { type: "separator" },
    { label: "Save Page…", click: () => void savePage(owner, tab) },
    { label: "Print…", click: () => wc.print({}) },
    {
      label: "View Page Source",
      enabled: isWebURL(tab.state.url),
      click: () => openTab("view-source:" + tab.state.url),
    },
    { label: "Select All", click: () => wc.selectAll() },
    { type: "separator" },
    { label: "Inspect", click: () => wc.inspectElement(p.x, p.y) },
  );
  for (const item of template) {
    const click = item.click;
    if (click) item.click = (...args) => {
      if (owner.disposing || owner.window.isDestroyed() || wc.isDestroyed() || tab.contents !== wc || !owner.tabs.includes(tab)) return;
      try { click(...args); } catch { owner.notify("This page action is no longer available."); }
    };
  }
  Menu.buildFromTemplate(template).popup({ window: owner.window });
}
export async function savePage(owner: PixelWindow, tab: Tab): Promise<void> {
  if (!guestURLAllowed(tab.state.url) || owner.disposing) return;
  const wc = tab.contents;
  const result = await dialog.showSaveDialog(owner.window, {
    defaultPath: "page.html",
    filters: [{ name: "HTML", extensions: ["html"] }],
  });
  if (!owner.disposing && !wc.isDestroyed() && owner.tabs.includes(tab) && tab.contents === wc && !result.canceled && result.filePath)
    try {
      await wc.savePage(result.filePath, "HTMLComplete");
    } catch (e) {
      owner.notify(String(e));
    }
}
export function tabContextMenu(owner: PixelWindow, id: string): void {
  const tab = owner.tabs.find((t) => t.state.id === id);
  if (!tab) return;
  Menu.buildFromTemplate([
    { label: "New Tab", click: () => owner.newTab("pixel://newtab") },
    {
      label: "NEW TEMP TAB",
      click: () =>
        owner.newTab(
          "pixel://newtab",
          false,
          undefined,
          undefined,
          false,
          true,
        ),
    },
    {
      label: "MAKE TEMP TAB",
      enabled: !tab.state.temporary,
      click: () => owner.makeTemporary(id),
    },
    {
      label: tab.state.sleeping ? "WAKE TAB" : "SLEEP TAB",
      enabled: tab.state.sleeping || owner.active !== tab,
      click: () => {
        if (tab.state.sleeping) tab.wake();
        else void tab.sleep();
      },
    },
    {
      label: "NEVER SLEEP THIS TAB",
      type: "checkbox",
      checked: tab.state.neverSleep,
      click: () => {
        tab.state.neverSleep = !tab.state.neverSleep;
        tab.scheduleSleep();
        owner.changed();
      },
    },
    {
      label: "Duplicate Tab",
      click: () =>
        owner.newTab(
          tab.state.url,
          false,
          tab.state,
          undefined,
          false,
          tab.state.temporary,
        ),
    },
    {
      label: tab.state.pinned ? "Unpin Tab" : "Pin Tab",
      click: () => owner.pin(id),
    },
    {
      label: tab.state.muted ? "Unmute Tab" : "Mute Tab",
      click: () => owner.mute(id),
    },
    { type: "separator" },
    { label: "Close Tab", click: () => owner.removeTab(id) },
    { label: "Reopen Closed Tab", click: () => owner.reopen() },
  ]).popup({ window: owner.window });
}
