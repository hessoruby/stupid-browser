import type { Action, ActionPayloads, BrowserState } from "../shared/types";
let report: (message: string) => void = () => {};
export function onError(callback: typeof report): void {
  report = callback;
}
export async function invoke<K extends Action>(
  action: K,
  payload?: ActionPayloads[K],
): Promise<unknown> {
  try {
    return await window.pixel.invoke(action, payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report(message.replace(/^Error invoking remote method '[^']+': /, ""));
    throw error;
  }
}
export function send<K extends Action>(
  action: K,
  payload?: ActionPayloads[K],
): void {
  void invoke(action, payload).catch(() => {});
}
export const navigate = (input: string): void => send("navigate", { input });
export interface Page {
  element: HTMLElement;
  update(state: BrowserState): void;
  destroy?(): void;
}
