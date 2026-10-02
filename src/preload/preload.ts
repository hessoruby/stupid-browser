import { contextBridge, ipcRenderer } from "electron";
import type { PixelAPI, BrowserState } from "../shared/types";
const api: PixelAPI = {
  invoke: (action, payload) =>
    ipcRenderer.invoke("pixel:action", action, payload),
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
