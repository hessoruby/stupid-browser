import { fallbackLetter } from "../../shared/favicons";
import type { BrowserState, Shortcut } from "../../shared/types";
import { el, button, input, formDialog, labeled, type Page } from "../dom";
import { logo } from "../icons";
import { navigate, send, invoke } from "../bridge";
export function newtab(initial: BrowserState): Page {
  const element = el("section", "newtab");
  const search = input("Search the web…");
  search.setAttribute("aria-label", "Search the web");
  const form = el(
    "form",
    "nt-search",
    search,
    button("↵", () => {}),
  );
  form.querySelector("button")!.type = "submit";
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (search.value.trim()) navigate(search.value);
  });
  const shortcuts = el("div", "shortcuts");
  const privateNotice = el("p", "private-notice", "PRIVATE WINDOW");
  privateNotice.hidden = !initial.private;
  const content = el(
    "div",
    "newtab-content",
    el("div", "wordmark", logo(), el("h1", "", "STUPID BROWSER")),
    form,
    shortcuts,
    privateNotice,
  );
  element.append(content);
  let signature = "";
  const update = (state: BrowserState) => {
    const key = JSON.stringify([state.shortcuts, state.favicons]);
    if (key === signature) return;
    signature = key;
    shortcuts.replaceChildren(
      ...state.shortcuts.map((s, index) => {
        const main = button("", () => navigate(s.url), "shortcut-main");
        const tile = el("span", "shortcut-icon");
        const letter = fallbackLetter(s.title, s.url);
        const fallback = () =>
          tile.replaceChildren(el("span", "letter-tile", letter));
        fallback();
        const source = state.favicons[s.id];
        if (source) {
          const image = el("img", "shortcut-favicon");
          image.alt = "";
          image.src = source;
          image.addEventListener("error", fallback, { once: true });
          tile.replaceChildren(image);
        }
        main.append(tile, el("span", "shortcut-title", s.title));
        main.title = s.url;
        const node = el(
          "div",
          "shortcut",
          main,
          button("···", () => shortcutMenu(s), "shortcut-edit"),
        );
        node.draggable = true;
        node.addEventListener("dragstart", (e) =>
          e.dataTransfer?.setData("text/pixel-shortcut", s.id),
        );
        node.addEventListener("dragover", (e) => e.preventDefault());
        node.addEventListener("drop", (e) => {
          e.preventDefault();
          const id = e.dataTransfer?.getData("text/pixel-shortcut");
          if (id) send("shortcut:move", { id, index });
        });
        return node;
      }),
      (() => {
        const add = button("", () => editShortcut(), "shortcut shortcut-add");
        add.append(
          el("span", "shortcut-icon shortcut-plus", "+"),
          el("span", "shortcut-title", "ADD"),
        );
        add.setAttribute("aria-label", "Add shortcut");
        return add;
      })(),
    );
  };
  update(initial);
  return { element, update };
}
function shortcutMenu(shortcut: Shortcut): void {
  document.querySelector(".shortcut-menu")?.remove();
  const menu = el("dialog", "pixel-dialog shortcut-menu");
  const action = (label: string, callback: () => void) =>
    button(label, () => {
      menu.close();
      callback();
    });
  menu.append(
    action("EDIT", () => editShortcut(shortcut)),
    action("REMOVE", () => send("shortcut:remove", { id: shortcut.id })),
    action("OPEN IN NEW TAB", () => send("tab:new", { url: shortcut.url })),
    action("CANCEL", () => {}),
  );
  menu.addEventListener("close", () => menu.remove());
  document.body.append(menu);
  menu.showModal();
}
function editShortcut(shortcut?: Shortcut): void {
  const title = input("Name", shortcut?.title || ""),
    url = input("URL", shortcut?.url || "");
  title.required = true;
  title.maxLength = 80;
  url.required = true;
  formDialog(
    shortcut ? "EDIT SHORTCUT" : "ADD SHORTCUT",
    [labeled("NAME", title), labeled("URL", url)],
    async () => {
      await invoke("shortcut:save", {
        id: shortcut?.id,
        title: title.value,
        url: url.value,
      });
    },
    shortcut ? "SAVE" : "ADD",
  );
}
