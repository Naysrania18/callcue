// The only bridge between the window and the app. The window never sees the sign-in token or Node.
const { contextBridge, ipcRenderer } = require('electron');

const EVENT_CHANNEL = 'callcue:event';

contextBridge.exposeInMainWorld('callcue', {
  getState: () => ipcRenderer.invoke('callcue:get-state'),
  signIn: () => ipcRenderer.invoke('callcue:sign-in'),
  signOut: () => ipcRenderer.invoke('callcue:sign-out'),
  openBuy: () => ipcRenderer.invoke('callcue:open-buy'),
  getProfile: () => ipcRenderer.invoke('callcue:get-profile'),
  saveProfile: (about, context) => ipcRenderer.invoke('callcue:save-profile', { about: String(about), context: String(context) }),
  listSources: () => ipcRenderer.invoke('callcue:list-sources'),
  startSession: (mode, source) => ipcRenderer.invoke('callcue:start-session', { mode: String(mode), source }),
  reconnectSource: () => ipcRenderer.send('callcue:reconnect-source'),
  endSession: () => ipcRenderer.invoke('callcue:end-session'),
  sendSegment: (data, mimeType, endOfTurn) => ipcRenderer.send('callcue:segment', { data, mimeType, endOfTurn }),
  sendSpeech: () => ipcRenderer.send('callcue:speech'),
  captureEnded: () => ipcRenderer.send('callcue:capture-ended'),
  minimize: () => ipcRenderer.send('callcue:minimize'),
  close: () => ipcRenderer.send('callcue:close'),
  resizeTo: (width, height) => ipcRenderer.send('callcue:resize', { width, height }),
  setFontSize: (size) => ipcRenderer.send('callcue:set-font', size),
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(EVENT_CHANNEL, listener);
    return () => ipcRenderer.removeListener(EVENT_CHANNEL, listener);
  }
});
