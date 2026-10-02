import { contextBridge, ipcRenderer } from "electron";
import type { PixelAPI, BrowserState } from "../shared/types";
const api: PixelAPI = {
  invoke: async (action, payload) => {
    const reply = await ipcRenderer.invoke("pixel:action", action, payload);
    if (!reply || reply.ok !== true) throw new Error(typeof reply?.error === "string" ? reply.error : "Invalid browser reply.");
    return reply.value;
  },
  onState: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: BrowserState) =>
      callback(state);
    ipcRenderer.on("pixel:state", listener);
    return () => ipcRenderer.removeListener("pixel:state", listener);
  },
  onEvent: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      event: Parameters<typeof callback>[0],
    ) => callback(event);
    ipcRenderer.on("pixel:event", listener);
    return () => ipcRenderer.removeListener("pixel:event", listener);
  },
};
contextBridge.exposeInMainWorld("pixel", api);
