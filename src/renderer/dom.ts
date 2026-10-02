import type { BrowserState } from "../shared/types";
export interface Page {
  element: HTMLElement;
  update(state: BrowserState): void;
  destroy?(): void;
}
export type Child = Node | string | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  children.forEach((child) => {
    if (child !== null && child !== undefined && child !== false)
      node.append(child);
  });
  return node;
}
export function button(
  label: string,
  action: () => void,
  className = "",
): HTMLButtonElement {
  const node = el("button", className, label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}
export function input(
  placeholder: string,
  value = "",
  type = "text",
): HTMLInputElement {
  const node = el("input");
  node.type = type;
  node.placeholder = placeholder;
  node.value = value;
  node.setAttribute("aria-label", placeholder);
  return node;
}
export function labeled(
  label: string,
  control: HTMLElement,
  hint?: string,
): HTMLLabelElement {
  return el(
    "label",
    "field",
    el("span", "field-label", label),
    control,
    hint ? el("small", "hint", hint) : null,
  );
}
export function select<T extends string>(
  values: readonly [T, string][],
  current: T,
): HTMLSelectElement {
  const node = el("select");
  values.forEach(([value, label]) => {
    const option = el("option", "", label);
    option.value = value;
    node.append(option);
  });
  node.value = current;
  return node;
}
export function check(
  label: string,
  checked: boolean,
): { label: HTMLLabelElement; input: HTMLInputElement } {
  const control = input(label, "", "checkbox");
  control.checked = checked;
  return {
    label: el("label", "check", control, el("span", "", label)),
    input: control,
  };
}
export function empty(title: string, description: string): HTMLElement {
  return el(
    "div",
    "empty-state",
    el("div", "empty-glyph", "□"),
    el("h2", "", title),
    el("p", "", description),
  );
}
export function linkButton(
  label: string,
  href: string,
  navigate: (url: string) => void,
): HTMLButtonElement {
  return button(label, () => navigate(href), "text-link");
}
export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const unit = Math.min(3, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** unit).toFixed(unit ? 1 : 0)} ${["B", "KB", "MB", "GB"][unit]}`;
}
export function host(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}
export function formDialog(
  title: string,
  fields: HTMLElement[],
  submit: () => Promise<boolean | void> | boolean | void,
  submitLabel = "SAVE",
): void {
  const dialog = el("dialog", "pixel-dialog");
  const form = el("form", "dialog-form");
  form.append(el("h2", "", title), ...fields);
  const save = el("button", "primary", submitLabel);
  save.type = "submit";
  const error = el("p", "form-error");
  error.setAttribute("role", "alert");
  form.append(
    error,
    el(
      "div",
      "actions",
      button("CANCEL", () => dialog.close()),
      save,
    ),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    save.disabled = true;
    try {
      if ((await submit()) !== false) dialog.close();
    } catch (reason) {
      error.textContent =
        reason instanceof Error ? reason.message : String(reason);
    } finally {
      save.disabled = false;
    }
  });
  dialog.append(form);
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove());
  dialog.showModal();
}
export function highlight(text: string, needle: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const offset = text.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase());
  if (!needle || offset < 0) fragment.append(text);
  else
    fragment.append(
      text.slice(0, offset),
      el("mark", "", text.slice(offset, offset + needle.length)),
      text.slice(offset + needle.length),
    );
  return fragment;
}
