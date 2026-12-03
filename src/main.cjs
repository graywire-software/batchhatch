const { app, BrowserWindow, ipcMain, dialog, shell, Menu, session, nativeTheme } = require('electron');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { inspectFiles, planBatch, pathKey } = require('./core/model.cjs');
const { readPreset, writePreset, validateOptions } = require('./core/presets.cjs');
const { PreviewInspector } = require('./core/preview-inspector.cjs');
const { AiService } = require('./core/ai-service.cjs');
const integration = require('./shell.cjs');
const { requestToken, readShellRequest } = require('./core/shell-request.cjs');

app.setAppUserModelId('com.batchhatch.app');
integration.configure(app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE ? path.join(process.resourcesPath, process.platform === 'darwin' ? 'finder' : 'shell') : null);
const testMode = process.argv.includes('--test-mode');
if (testMode) app.setPath('userData', path.join(app.getPath('temp'), `batchhatch-test-${process.pid}`));
const entry = path.join(__dirname, 'renderer/index.html');
const entryUrl = pathToFileURL(entry).href;
const windows = new Map();
nativeTheme.themeSource = 'system';
function windowBackground() { return nativeTheme.shouldUseDarkColors ? '#1d1b18' : '#faf9f6'; }
nativeTheme.on('updated', () => {
  for (const state of windows.values()) {
    if (!state.window.isDestroyed()) state.window.setBackgroundColor(windowBackground());
  }
});
const busyPaths = new Set();
const pandoc = path.join(app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..', 'vendor'), 'pandoc', process.platform === 'win32' ? 'pandoc.exe' : 'pandoc');
const engines = { images: true, video: syncFs.existsSync(require('./core/converters.cjs').ffmpegPath()), documents: syncFs.existsSync(pandoc) };
const aiRoot = path.join(app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../vendor'), 'ai');
const ai = new AiService(aiRoot);
engines.ai = ['photo.onnx', 'cartoon.onnx', 'runtime/ort.webgpu.min.mjs'].every(file => syncFs.existsSync(path.join(aiRoot, file)));
let shellBatch;
let shellTimer;
let earlyFiles = [];
function fileArgs(args) { return args.filter(arg => path.isAbsolute(arg) && arg !== process.execPath && arg !== app.getAppPath()); }
function send(state, message) { if (!state.window.isDestroyed()) state.window.webContents.send('batch:update', message); }
function snapshot(state) { return { files: state.files, platform: process.platform, packaged: app.isPackaged, engines, busy: !!state.worker, integration: state.integration, integrationMode: state.integrationMode, nativeIntegration: state.nativeIntegration, version: app.getVersion() }; }
function invalidatePreview(state) { state.previewToken++; state.previewPlan = null; state.inspector.cancel(); }
async function addFiles(state, paths) {
  if (state.worker) throw new Error('Wait for this batch to finish before adding files.');
  if (!Array.isArray(paths) || paths.length > 10000) throw new Error('A batch can contain up to 10,000 files.');
  invalidatePreview(state);
  const { files, rejected } = await inspectFiles(paths);
  const existing = new Set(state.files.map(file => pathKey(file.path)));
  for (const file of files) if (!existing.has(pathKey(file.path))) { state.files.push(file); existing.add(pathKey(file.path)); }
  if (state.files.length > 10000) { state.files = state.files.slice(0, 10000); rejected.push('The batch is limited to 10,000 files.'); }
  send(state, { type: 'files', ...snapshot(state), rejected });
  return { ...snapshot(state), rejected };
}
function queueFiles(state, paths) {
  state.addQueue = state.addQueue.catch(() => {}).then(() => addFiles(state, paths));
  return state.addQueue;
}
function createWindow(paths = []) {
  const window = new BrowserWindow({
    width: 1220, height: 920, minWidth: 900, minHeight: 640,
    title: 'batchhatch', backgroundColor: windowBackground(),
    icon: path.resolve(__dirname, '../assets/icon.png'),
    autoHideMenuBar: true, show: !testMode,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false }
  });
  const state = { window, files: [], addQueue: Promise.resolve(), worker: null, inspector: new PreviewInspector(), previewToken: 0, previewPlan: null, integration: false, outputs: new Set() };
  windows.set(window.webContents.id, state);
  state.integrationReady = integration.status().then(value => { state.integration = value.enabled; state.integrationMode = value.mode; state.nativeIntegration = value.native; });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('close', event => {
    if (state.worker) {
      event.preventDefault();
      send(state, { type: 'notice', text: 'A batch is running. Cancel it or let it finish before closing this window.' });
    }
  });
  const id = window.webContents.id;
  window.on('closed', () => { state.inspector.dispose(); windows.delete(id); if (shellBatch === state) shellBatch = null; if (!windows.size) ai.dispose(); });
  window.loadFile(entry);
  if (paths.length) queueFiles(state, paths).catch(error => send(state, { type: 'notice', text: error.message }));
  return state;
}
function receiveShell(paths) {
  if (!shellBatch || shellBatch.window.isDestroyed() || shellBatch.worker) shellBatch = createWindow();
  queueFiles(shellBatch, paths).catch(error => send(shellBatch, { type: 'notice', text: error.message }));
  if (!testMode) { shellBatch.window.show(); shellBatch.window.focus(); }
  clearTimeout(shellTimer);
  shellTimer = setTimeout(() => { shellBatch = null; }, 1400);
}
async function receiveNativeShell(token) {
  await app.whenReady();
  try {
    const files = await readShellRequest(token);
    const state = createWindow(files);
    if (!testMode) { state.window.show(); state.window.focus(); }
  } catch (error) {
    const state = createWindow();
    state.window.webContents.once('did-finish-load', () => send(state, { type: 'notice', text: `Could not open the ${process.platform === 'darwin' ? 'Finder' : 'Explorer'} selection: ${error.message}` }));
  }
}
async function printPdf(html, output) {
  const pdfSession = session.fromPartition(`pdf-${randomUUID()}`);
  pdfSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith('data:') }));
  const window = new BrowserWindow({ show: false, webPreferences: { session: pdfSession, javascript: false, sandbox: true, nodeIntegration: false, contextIsolation: true } });
  try {
    const style = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:"><style>body{font-family:Arial,sans-serif;font-size:11pt;line-height:1.5;max-width:100%;margin:0;color:#222}img{max-width:100%}pre{white-space:pre-wrap}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px}h1,h2,h3{break-after:avoid}</style>';
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(style + html));
    const bytes = await window.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } });
    await fs.writeFile(output, bytes);
  } finally { window.destroy(); }
}
function handle(name, callback) {
  ipcMain.handle(`batch:${name}`, async (event, ...args) => {
    if (event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== entryUrl) throw new Error('Untrusted request.');
    const state = windows.get(event.sender.id);
    if (!state) throw new Error('This batch window is closed.');
    await state.addQueue;
    await state.integrationReady;
    return callback(state, ...args);
  });
}
function idle(state) { if (state.worker) throw new Error('This batch is already running.'); }
handle('state', state => snapshot(state));
handle('browse', async state => {
  idle(state);
  const result = await dialog.showOpenDialog(state.window, { title: 'Add files to batch', buttonLabel: 'Add to batch', properties: ['openFile', 'multiSelections'] });
  if (!result.canceled) return queueFiles(state, result.filePaths);
  return snapshot(state);
});
handle('output-directory', async (state, current) => {
  idle(state);
  const result = await dialog.showOpenDialog(state.window, { title: 'Save files somewhere else', buttonLabel: 'Use this folder', properties: ['openDirectory', 'createDirectory'], ...(typeof current === 'string' && path.isAbsolute(current) ? { defaultPath: current } : {}) });
  idle(state);
  return result.canceled ? null : result.filePaths[0] || null;
});
handle('add', (state, paths) => queueFiles(state, paths));
handle('remove', (state, paths) => { idle(state); if (!Array.isArray(paths)) throw new Error('Invalid selection.'); invalidatePreview(state); const selected = new Set(paths); state.files = state.files.filter(file => !selected.has(file.path)); return snapshot(state); });
handle('clear', state => { idle(state); invalidatePreview(state); state.files = []; state.outputs.clear(); return snapshot(state); });
handle('preview', async (state, options) => {
  invalidatePreview(state);
  const previewToken = state.previewToken;
  const plan = await planBatch(state.files, options, engines);
  if (previewToken === state.previewToken) {
    state.previewPlan = plan;
    state.previewInput = JSON.stringify(options);
  }
  return { ...plan, previewToken };
});
handle('preview-details', (state, token) => {
  // Only enrich the current plan. An obsolete request must not cancel a newer
  // inspection, even if its earlier filesystem checks finished out of order.
  if (token !== state.previewToken || !state.previewPlan) return null;
  return state.inspector.inspect(state.previewPlan);
});
const presetFilters = [{ name: 'batchhatch preset', extensions: ['bhp'] }];
handle('save-preset', async (state, input) => {
  idle(state);
  const options = validateOptions(input);
  const result = await dialog.showSaveDialog(state.window, { title: 'Save preset', buttonLabel: 'Save preset', defaultPath: 'preset.bhp', filters: presetFilters, properties: ['showOverwriteConfirmation', 'createDirectory'] });
  if (result.canceled || !result.filePath) return null;
  idle(state);
  const file = result.filePath.toLowerCase().endsWith('.bhp') ? result.filePath : result.filePath + '.bhp';
  // If an extension was appended, the dialog did not confirm replacing this path.
  if (file !== result.filePath && syncFs.existsSync(file)) throw new Error('A preset with this name already exists. Select its full .bhp filename to replace it.');
  await writePreset(file, options);
  return { name: path.basename(file) };
});
handle('load-preset', async state => {
  idle(state);
  const result = await dialog.showOpenDialog(state.window, { title: 'Load preset', buttonLabel: 'Load preset', filters: presetFilters, properties: ['openFile'] });
  if (result.canceled || !result.filePaths.length) return null;
  idle(state);
  const file = result.filePaths[0];
  const options = await readPreset(file);
  if (options.additionalRenameActions) throw new Error('Open this multi-action preset in the native Windows or macOS app.');
  return { name: path.basename(file), options };
});
handle('new', () => { createWindow(); return true; });
handle('cancel', state => { state.aiAbort?.abort(); state.worker?.postMessage({ type: 'cancel' }); return true; });
handle('reveal', (state, file) => { if (state.files.some(item => item.path === file) || state.outputs.has(file)) shell.showItemInFolder(file); });
handle('integration', async (state, enabled) => {
  if (!app.isPackaged) throw new Error('Use the packaged app to enable file manager integration.');
  const executable = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  if (enabled) await integration.enable(executable); else await integration.disable();
  const status = await integration.status(); state.integration = status.enabled; state.integrationMode = status.mode; state.nativeIntegration = status.native;
  return state.integration;
});
handle('hatch', async (state, options) => {
  idle(state);
  // Freeze date expressions at the preview the user reviewed. Settings/file
  // changes invalidate that preview; the worker still rechecks all collisions.
  const renameContext = state.previewInput === JSON.stringify(options) ? state.previewPlan?.renameContext : undefined;
  invalidatePreview(state);
  const plan = await planBatch(state.files, options, engines, renameContext);
  if (plan.errors || !plan.changed) throw new Error(plan.errors ? 'Resolve the highlighted filename conflicts.' : 'There are no changes to hatch.');
  const keys = state.files.map(file => pathKey(file.path));
  if (keys.some(key => busyPaths.has(key))) throw new Error('One of these files is being processed in another batch.');
  keys.forEach(key => busyPaths.add(key));
  let worker;
  try { worker = new Worker(path.join(__dirname, 'worker.cjs'), { workerData: { files: state.files, options: plan.options, renameContext: plan.renameContext, engines, pandoc }, resourceLimits: { maxOldGenerationSizeMb: 1024 } }); }
  catch (error) { keys.forEach(key => busyPaths.delete(key)); throw error; }
  state.worker = worker;
  state.aiAbort = new AbortController();
  let finished = false;
  const aiAbort = state.aiAbort;
  const release = () => { state.worker = null; aiAbort.abort(); state.aiAbort = null; keys.forEach(key => busyPaths.delete(key)); };
  worker.on('message', async message => {
    if (message.type === 'ai') {
      try {
        const result = await ai.run(message.task, aiAbort.signal, detail => { if (state.worker === worker) worker.postMessage({ type: 'ai-progress', detail }); });
        if (state.worker === worker) worker.postMessage({ type: 'ai-result', result }, [result.pixels]);
      } catch (error) { if (state.worker === worker) worker.postMessage({ type: 'ai-result', error: error.message }); }
    } else if (message.type === 'pdf') {
      try { await printPdf(message.html, message.output); worker.postMessage({ type: 'pdf-result' }); }
      catch (error) { worker.postMessage({ type: 'pdf-result', error: error.message }); }
    } else if (message.type === 'complete') {
      finished = true;
      const renamed = new Map(message.result.results.filter(result => result.status === 'done' && result.action === 'rename').map(result => [result.path, result.output]));
      for (const result of message.result.results) if (result.status === 'done') state.outputs.add(result.output);
      if (renamed.size) state.files = (await inspectFiles(state.files.map(file => renamed.get(file.path) || file.path))).files;
      release();
      send(state, message);
    } else if (message.type === 'failure') { finished = true; release(); send(state, message); }
    else send(state, message);
  });
  worker.on('error', error => { if (!finished) { finished = true; release(); send(state, { type: 'failure', error: error.message }); } });
  worker.on('exit', code => { if (!finished) { release(); send(state, { type: 'failure', error: `The conversion worker stopped unexpectedly (${code}).` }); } });
  return { started: true };
});

app.on('open-file', (event, file) => { event.preventDefault(); if (app.isReady()) receiveShell([file]); else earlyFiles.push(file); });
if (!testMode && !app.requestSingleInstanceLock({ files: fileArgs(process.argv.slice(app.isPackaged ? 1 : 2)), shell: process.argv.includes('--shell'), shellRequest: requestToken(process.argv) })) app.quit();
else {
  app.on('second-instance', (_event, args, _directory, data) => {
    const token = data?.shellRequest ?? requestToken(args);
    if (token !== undefined) { void receiveNativeShell(token); return; }
    const files = Array.isArray(data?.files) ? data.files : fileArgs(args);
    if (files.length && (data?.shell || args.includes('--shell'))) receiveShell(files);
    else createWindow(files);
  });
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { label: 'File', submenu: [{ label: 'New batch', accelerator: 'CmdOrCtrl+N', click: () => createWindow() }, { role: 'close' }] },
      { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] }
    ]));
    const paths = [...fileArgs(process.argv.slice(app.isPackaged ? 1 : 2)), ...earlyFiles];
    earlyFiles = [];
    const token = requestToken(process.argv);
    if (token !== undefined) void receiveNativeShell(token);
    else if (process.argv.includes('--shell') && paths.length) receiveShell(paths); else createWindow(paths);
    // A normal launch after an upgrade retires the old copied/configured
    // provider and refreshes macOS's registration. Don't interrupt the service
    // that is currently delivering a Finder selection or alter OS state in UI tests.
    if (process.platform === 'darwin' && app.isPackaged && !testMode && token === undefined) {
      void integration.enable(process.execPath).catch(error => console.warn('Could not refresh Finder service:', error.message));
    }
  });
  app.on('activate', () => { if (!windows.size) createWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' || testMode) app.quit(); });
}
