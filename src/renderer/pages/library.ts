import type { BrowserState, Bookmark } from "../../shared/types";
import {
  el,
  button,
  input,
  labeled,
  select,
  formDialog,
  empty,
  type Page,
} from "../dom";
import { icon } from "../icons";
import { navigate, send, invoke } from "../bridge";
export function libraryPage(
  kind: "history" | "bookmarks",
  initial: BrowserState,
): Page {
  let state = initial,
    folder: string | null | undefined,
    signature = "";
  const selected = new Set<string>();
  const element = el("section", "page"),
    list = el("div", "list"),
    search = input("Search " + kind),
    folders = el("div", "folder-list"),
    tools = el("div", "actions");
  search.className = "page-search";
  const heading = el(
    "div",
    "page-heading",
    icon(kind === "history" ? "history" : "bookmark"),
    el("h1", "", kind.toUpperCase()),
  );
  if (kind === "bookmarks")
    heading.append(
      button("ADD BOOKMARK", () => editBookmark(undefined, state)),
      button("NEW FOLDER", () => editFolder(undefined, "")),
    );
  else {
    heading.append(button("CLEAR DATA", () => navigate("pixel://settings")));
    tools.append(
      button("DELETE SELECTED", () => {
        send("history:remove", { ids: [...selected] });
        selected.clear();
      }),
      el("small", "", "Select entries to delete."),
    );
  }
  element.append(heading, search, tools, folders, list);
  search.addEventListener("input", () => render(true));
  const render = (force = false) => {
    const key = JSON.stringify([
      kind === "history" ? state.history : [state.bookmarks, state.folders],
      search.value,
      folder,
    ]);
    if (!force && key === signature) return;
    signature = key;
    const q = search.value.toLowerCase();
    if (kind === "bookmarks") {
      folders.replaceChildren(
        button(
          "ALL",
          () => {
            folder = undefined;
            render(true);
          },
          folder === undefined ? "active-filter" : "",
        ),
        button(
          "UNFILED",
          () => {
            folder = null;
            render(true);
          },
          folder === null ? "active-filter" : "",
        ),
        ...state.folders.map((f) =>
          el(
            "div",
            "actions",
            button(
              f.title,
              () => {
                folder = f.id;
                render(true);
              },
              folder === f.id ? "active-filter" : "",
            ),
            button("OPEN ALL", () => send("folder:open", { id: f.id })),
            button("EDIT", () => editFolder(f.id, f.title)),
            button("×", () => send("folder:remove", { id: f.id })),
          ),
        ),
      );
    }
    const rows =
      kind === "history"
        ? state.history.filter((h) =>
            (h.url + " " + h.title).toLowerCase().includes(q),
          )
        : state.bookmarks.filter(
            (b) =>
              (folder === undefined || b.folderId === folder) &&
              (b.url + " " + b.title).toLowerCase().includes(q),
          );
    list.replaceChildren(
      ...rows.map((entry) => {
        const title = button(
          entry.title || entry.url,
          () => navigate(entry.url),
          "row-title",
        );
        title.title = entry.url;
        title.addEventListener("auxclick", (e) => {
          if (e.button === 1) {
            e.preventDefault();
            send("tab:new", { url: entry.url, background: true });
          }
        });
        const row = el("div", "list-row");
        if (kind === "history") {
          const checkbox = input("Select history entry", "", "checkbox");
          checkbox.checked = selected.has(entry.id);
          checkbox.addEventListener("change", () => {
            if (checkbox.checked) selected.add(entry.id);
            else selected.delete(entry.id);
          });
          row.append(checkbox);
        }
        row.append(
          icon(kind === "history" ? "history" : "bookmark"),
          el(
            "div",
            "row-main",
            title,
            el("div", "row-url", entry.url),
            ...("timestamp" in entry
              ? [
                  el(
                    "div",
                    "row-meta",
                    new Date(entry.timestamp).toLocaleString() +
                      ` / ${entry.visitCount} visits`,
                  ),
                ]
              : []),
          ),
          el(
            "div",
            "actions",
            ...(kind === "bookmarks"
              ? [button("EDIT", () => editBookmark(entry as Bookmark, state))]
              : []),
            button("REMOVE", () =>
              kind === "history"
                ? send("history:remove", { ids: [entry.id] })
                : send("bookmark:remove", { id: entry.id }),
            ),
          ),
        );
        return row;
      }),
    );
    if (!rows.length)
      list.append(
        empty(
          kind === "history" && state.private
            ? "PRIVATE HISTORY"
            : "NOTHING HERE",
          kind === "history" && state.private
            ? "Visits in private windows are not recorded."
            : "Your " + kind + " will appear here.",
        ),
      );
  };
  render();
  return {
    element,
    update: (next) => {
      state = next;
      render();
    },
  };
}
function editFolder(id: string | undefined, value: string): void {
  const title = input("Folder name", value);
  formDialog(
    id ? "RENAME FOLDER" : "NEW FOLDER",
    [labeled("NAME", title)],
    () => invoke("folder:save", { id, title: title.value }).then(() => {}),
  );
}
function editBookmark(
  bookmark: Bookmark | undefined,
  state: BrowserState,
): void {
  const title = input("Title", bookmark?.title || ""),
    url = input("URL", bookmark?.url || "https://"),
    folder = select(
      [
        ["", "No folder"],
        ...state.folders.map((f) => [f.id, f.title] as [string, string]),
      ],
      bookmark?.folderId || "",
    );
  formDialog(
    bookmark ? "EDIT BOOKMARK" : "ADD BOOKMARK",
    [labeled("TITLE", title), labeled("URL", url), labeled("FOLDER", folder)],
    () =>
      invoke("bookmark:save", {
        id: bookmark?.id,
        title: title.value,
        url: url.value,
        folderId: folder.value || null,
      }).then(() => {}),
  );
}
