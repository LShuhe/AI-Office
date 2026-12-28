const { contextBridge, ipcRenderer } = require('electron');

if (window.top === window && location.protocol === 'http:' && location.hostname === '127.0.0.1' &&
    location.pathname === '/' && !location.search &&
    process.argv.includes('--ai-office-origin=' + location.origin)) {
  contextBridge.exposeInMainWorld('officeDesktop', Object.freeze({
    pickFolder: () => ipcRenderer.invoke('office:pick-folder')
  }));
}
