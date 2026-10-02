import type { Action, ActionPayloads } from "../shared/types";
export function shortcut(
  input: Electron.Input,
): [Action | string, unknown?] | null {
  if (input.type !== "keyDown") return null;
  const key = input.key.toLowerCase(),
    control = input.control || input.meta;
  if (control) {
    if (key === "l") return ["focus-address"];
    if (key === "t")
      return [
        input.shift ? "tab:reopen" : "tab:new",
        input.shift ? undefined : {},
      ];
    if (key === "w") return ["close-active"];
    if (key === "tab") return [input.shift ? "previous-tab" : "next-tab"];
    if (/^[1-9]$/.test(key)) return ["number-tab", Number(key)];
    if (key === "n") return ["window:new", { private: input.shift }];
    if (key === "r") return ["reload", { hard: input.shift }];
    if (key === "d") return ["bookmark:toggle"];
    if (key === "h") return ["navigate", { input: "pixel://history" }];
    if (key === "j") return ["navigate", { input: "pixel://downloads" }];
    if (key === "f") return ["find:show"];
    if (key === "p") return ["print"];
    if (key === "i" && input.shift) return ["devtools"];
    if (key === "+" || key === "=" || input.code === "NumpadAdd")
      return ["zoom", { direction: "in" } satisfies ActionPayloads["zoom"]];
    if (key === "-" || input.code === "NumpadSubtract")
      return ["zoom", { direction: "out" }];
    if (key === "0") return ["zoom", { direction: "reset" }];
  }
  if (input.alt && key === "arrowleft") return ["back"];
  if (input.alt && key === "arrowright") return ["forward"];
  if (key === "f5") return ["reload", { hard: input.control || input.shift }];
  if (key === "f11") return ["fullscreen"];
  if (key === "f12") return ["devtools"];
  if (key === "escape") return ["escape"];
  return null;
}
