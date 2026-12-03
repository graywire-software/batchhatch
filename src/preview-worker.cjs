const { parentPort } = require('node:worker_threads');
const fs = require('node:fs/promises');
const { openImage } = require('./core/image-source.cjs');
const { VECTOR_INPUTS } = require('./core/image-settings.cjs');
const cache = new Map();
let active;
parentPort.on('message', async message => {
  active?.abort();
  if (message.type === 'cancel') return;
  const controller = new AbortController();
  active = controller;
  const keep = new Set(message.files.map(file => file.path));
  for (const key of cache.keys()) if (!keep.has(key)) cache.delete(key);
  const images = {};
  for (const file of message.files) {
    if (controller.signal.aborted) return;
    const key = JSON.stringify([file.size, file.mtimeMs, file.ino, file.dev, VECTOR_INPUTS.includes(file.extension) ? message.options.vectorPpi : null]);
    try {
      const stat = await fs.lstat(file.path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== file.size || stat.mtimeMs !== file.mtimeMs || stat.ino !== file.ino || stat.dev !== file.dev) throw new Error('The source changed after it was added. Remove it and add it again.');
      const previous = cache.get(file.path);
      let value = previous?.key === key ? previous.value : null;
      if (!value) {
        const { width, height } = await openImage(file, message.options, controller.signal);
        value = { width, height };
        cache.set(file.path, { key, value });
      }
      images[file.path] = value;
    } catch (error) {
      if (controller.signal.aborted) return;
      images[file.path] = { error: error.message };
    }
  }
  if (!controller.signal.aborted) parentPort.postMessage({ id: message.id, images });
});
