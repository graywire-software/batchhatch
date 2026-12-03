const { parentPort, workerData } = require('node:worker_threads');
const { executeBatch } = require('./core/engine.cjs');
const abort = new AbortController();
let pendingPdf;
let pendingAi;
parentPort.on('message', message => {
  if (message.type === 'cancel') { abort.abort(); pendingAi?.reject(new Error('Cancelled.')); pendingAi = null; }
  if (message.type === 'ai-progress') pendingAi?.progress?.(message.detail);
  if (message.type === 'ai-result' && pendingAi) {
    if (message.error) pendingAi.reject(new Error(message.error)); else pendingAi.resolve(message.result);
    pendingAi = null;
  }
  if (message.type === 'pdf-result' && pendingPdf) {
    if (message.error) pendingPdf.reject(new Error(message.error));
    else pendingPdf.resolve();
    pendingPdf = null;
  }
});
executeBatch(workerData.files, workerData.options, {
  pandoc: workerData.pandoc,
  typst: workerData.typst,
  engines: workerData.engines,
  renameContext: workerData.renameContext,
  signal: abort.signal,
  onProgress: progress => parentPort.postMessage({ type: 'progress', progress }),
  upscaleAI: (task, progress) => new Promise((resolve, reject) => {
    pendingAi = { resolve, reject, progress };
    parentPort.postMessage({ type: 'ai', task }, [task.pixels]);
  }),
  renderPdf: (html, output) => new Promise((resolve, reject) => {
    pendingPdf = { resolve, reject };
    parentPort.postMessage({ type: 'pdf', html, output });
  })
}).then(result => parentPort.postMessage({ type: 'complete', result }))
  .catch(error => parentPort.postMessage({ type: 'failure', error: error.message }))
  .finally(() => parentPort.close());
