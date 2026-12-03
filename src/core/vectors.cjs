const path = require('node:path');
const { Worker } = require('node:worker_threads');
function rasterizeVector(data, ppi, signal, format = 'eps') {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('Cancelled.')); return; }
    const worker = new Worker(path.join(__dirname, 'vector-worker.cjs'), { workerData: { data, ppi, format }, resourceLimits: { maxOldGenerationSizeMb: 512 }, stdout: true, stderr: true });
    let ended = false;
    const finish = (error, result) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      worker.terminate().catch(() => {});
      if (error) reject(error); else resolve(Buffer.from(result));
    };
    const cancel = () => finish(new Error('Cancelled.'));
    const timer = setTimeout(() => finish(new Error('Vector rasterization took too long. Reduce PPI or simplify the artwork.')), 60000);
    worker.stdout.resume();
    worker.stderr.resume();
    worker.on('message', result => finish(result.error ? new Error(result.error) : null, result.data));
    worker.on('error', error => finish(error));
    worker.on('exit', code => { if (!ended) finish(new Error(`The vector renderer stopped (${code}).`)); });
    signal?.addEventListener('abort', cancel, { once: true });
  });
}
module.exports = { rasterizeVector };
