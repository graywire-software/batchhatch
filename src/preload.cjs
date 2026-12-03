const { contextBridge, ipcRenderer, webUtils } = require('electron');
const invoke = (name, ...args) => ipcRenderer.invoke(`batch:${name}`, ...args);
contextBridge.exposeInMainWorld('batchhatch', {
  state: () => invoke('state'),
  browse: () => invoke('browse'),
  chooseOutputDirectory: current => invoke('output-directory', current),
  drop: files => invoke('add', Array.from(files, file => webUtils.getPathForFile(file)).filter(Boolean)),
  remove: paths => invoke('remove', paths),
  clear: () => invoke('clear'),
  preview: options => invoke('preview', options),
  previewDetails: token => invoke('preview-details', token),
  savePreset: options => invoke('save-preset', options),
  loadPreset: () => invoke('load-preset'),
  hatch: options => invoke('hatch', options),
  cancel: () => invoke('cancel'),
  reveal: file => invoke('reveal', file),
  newBatch: () => invoke('new'),
  integration: enabled => invoke('integration', enabled),
  onUpdate: callback => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('batch:update', listener);
    return () => ipcRenderer.removeListener('batch:update', listener);
  }
});
