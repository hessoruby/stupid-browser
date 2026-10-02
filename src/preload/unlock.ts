import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("unlockBrowser", (password: unknown): Promise<boolean> => {
  if (typeof password !== "string" || password.length > 256 || password.includes("\0")) return Promise.resolve(false);
  return ipcRenderer.invoke("pixel:unlock", password);
});
