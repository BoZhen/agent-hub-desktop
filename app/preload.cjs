'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Only packaged dialogs use this preload. Each handler also checks its sender.
contextBridge.exposeInMainWorld('hubDesktop', {
  server: selection => ipcRenderer.invoke('hub:server', selection),
  tools: (action, tool) => ipcRenderer.invoke('hub:tools', action, tool),
  login: (user, password) => ipcRenderer.send('hub:login', user, password),
  update: (action, value) => ipcRenderer.invoke('hub:update', action, value),
  onUpdate: callback => ipcRenderer.on('hub:update-state', (_event, state) => callback(state)),
});
