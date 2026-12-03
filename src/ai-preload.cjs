const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('aiHost', {
  onTask: callback => ipcRenderer.on('ai:task', (_event, task) => callback(task)),
  ready: () => ipcRenderer.send('ai:ready'),
  progress: (id, detail) => ipcRenderer.send('ai:progress', { id, detail }),
  result: result => ipcRenderer.send('ai:result', result)
});
