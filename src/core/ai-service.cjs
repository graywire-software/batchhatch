const { BrowserWindow, protocol, ipcMain, session, net } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { AI_MODELS } = require('./ai-settings.cjs');
const { randomUUID } = require('node:crypto');
// Must run before app.ready. This origin serves only an explicit local allowlist.
protocol.registerSchemesAsPrivileged([{ scheme: 'batchhatch-ai', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
class AiService {
  constructor(root) {
    this.root = root; this.window = null; this.pending = null; this.queue = Promise.resolve(); this.counter = 0;
  }
  async open() {
    if (this.window && !this.window.isDestroyed()) return;
    const aiSession = session.fromPartition(`ai-${randomUUID()}`);
    aiSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    const assets = new Map([
      ['index.html', path.resolve(__dirname, '../ai/index.html')], ['inference.js', path.resolve(__dirname, '../ai/inference.js')],
      ['tiles.mjs', path.resolve(__dirname, '../ai/tiles.mjs')],
      ...['ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'].map(file => ['runtime/' + file, path.join(this.root, 'runtime', file)]),
      ...Object.values(AI_MODELS).map(model => [model.file, path.join(this.root, model.file)])
    ]);
    aiSession.protocol.handle('batchhatch-ai', request => {
      const url = new URL(request.url), file = assets.get(url.pathname.slice(1));
      if (url.host !== 'local' || !file || request.method !== 'GET' || url.search) return new Response('', { status: 404 });
      return net.fetch(pathToFileURL(file).href);
    });
    aiSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
    const window = new BrowserWindow({ show: false, webPreferences: { session: aiSession, preload: path.resolve(__dirname, '../ai-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    this.window = window;
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    const trusted = event => event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === 'batchhatch-ai://local/index.html';
    const result = (event, message) => {
      if (!trusted(event) || message?.id !== this.pending?.id) return;
      if (message.error) this.pending.reject(new Error(message.error)); else this.pending.resolve(message);
    };
    const progress = (event, message) => { if (trusted(event) && message?.id === this.pending?.id) this.pending.progress?.(message.detail); };
    ipcMain.on('ai:result', result); ipcMain.on('ai:progress', progress);
    window.on('closed', () => { ipcMain.removeListener('ai:result', result); ipcMain.removeListener('ai:progress', progress); this.pending?.reject(new Error('AI processing stopped. The original has been kept.')); });
    window.webContents.on('render-process-gone', () => this.dispose());
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(new Error('The local AI engine could not start.')), 30000);
      const ready = event => { if (trusted(event)) finish(); };
      const closed = () => finish(new Error('AI processing cancelled.'));
      const finish = error => { clearTimeout(timeout); ipcMain.removeListener('ai:ready', ready); window.removeListener('closed', closed); error ? reject(error) : resolve(); };
      window.once('closed', closed);
      ipcMain.on('ai:ready', ready);
      window.loadURL('batchhatch-ai://local/index.html').catch(finish);
    }).catch(error => { this.dispose(); throw error; });
  }
  run(task, signal, progress) {
    const operation = this.queue.catch(() => {}).then(async () => {
      signal?.throwIfAborted();
      const cancel = () => this.dispose();
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        await this.open(); signal?.throwIfAborted();
        return await new Promise((resolve, reject) => {
          const id = ++this.counter;
          this.pending = { id, resolve, reject, progress };
          this.window.webContents.send('ai:task', { ...task, id, model: AI_MODELS[task.method] });
        });
      } finally { this.pending = null; signal?.removeEventListener('abort', cancel); }
    });
    this.queue = operation;
    return operation;
  }
  dispose() { if (this.window && !this.window.isDestroyed()) this.window.destroy(); this.window = null; }
}
module.exports = { AiService };
