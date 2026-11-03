// Bridge between the sandboxed UI and the main process. Sandboxed preloads may only load 'electron', so this file
// imports nothing else at runtime (the shared contract is type-only and erased at compile time).
import { contextBridge, ipcRenderer } from 'electron';
import type { Events, Invokes, KestrelApi, Sends } from '../shared/ipc';

const api: KestrelApi = {
  platform: process.platform,
  invoke: <K extends keyof Invokes>(channel: K, ...args: Invokes[K]['args']) => ipcRenderer.invoke(channel, ...args) as Promise<Invokes[K]['result']>,
  send: <K extends keyof Sends>(channel: K, data: Sends[K]) => ipcRenderer.send(channel, data),
  on: <K extends keyof Events>(channel: K, cb: (data: Events[K]) => void) => {
    const fn = (_e: Electron.IpcRendererEvent, data: Events[K]) => cb(data);
    ipcRenderer.on(channel, fn);
    return () => { ipcRenderer.removeListener(channel, fn); };
  },
};

contextBridge.exposeInMainWorld('kestrel', api);
