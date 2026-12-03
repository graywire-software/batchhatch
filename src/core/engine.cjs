const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { planBatch, pathKey } = require('./model.cjs');
const { processingOptions } = require('./image-settings.cjs');

async function unchanged(row) {
  const stat = await fs.lstat(row.path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== row.size || stat.mtimeMs !== row.mtimeMs || stat.ino !== row.ino || stat.dev !== row.dev) {
    throw new Error('The source changed after it was added. Remove it and add it again.');
  }
}
async function publish(source, destination) {
  // Both paths are on the same volume. A hard link creates the destination
  // atomically without replacing anything; virtual filesystems need a copy.
  try { await fs.link(source, destination); }
  catch (error) {
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EINVAL', 'EACCES', 'UNKNOWN', 'EISDIR'].includes(error.code)) throw error;
    // Google Drive's Windows filesystem reports EISDIR for hard links even
    // when the source is a regular file. Do not reinterpret a real directory.
    if (error.code === 'EISDIR' && !(await fs.lstat(source)).isFile()) throw error;
    await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
  }
}
async function renameSafely(row) {
  await unchanged(row);
  if (pathKey(row.path) === pathKey(row.output)) {
    // The staging name is random and reserved exclusively before moving data.
    const intermediate = path.join(path.dirname(row.path), `.batchhatch-${randomUUID()}.rename`);
    await publish(row.path, intermediate);
    let keepRecovery = false;
    try {
      await unchanged(row);
      await fs.unlink(row.path);
      keepRecovery = true;
      try { await publish(intermediate, row.output); keepRecovery = false; }
      catch (error) {
        try { await publish(intermediate, row.path); keepRecovery = false; }
        catch { throw new Error(`Could not restore the original name. Your file is safe at ${intermediate}`); }
        throw error;
      }
    } finally {
      if (!keepRecovery) await fs.unlink(intermediate).catch(() => {});
    }
  } else {
    await publish(row.path, row.output);
    try { await unchanged(row); await fs.unlink(row.path); }
    catch (error) { await fs.unlink(row.output).catch(() => {}); throw error; }
  }
}
async function executeBatch(files, input, context = {}) {
  const plan = await planBatch(files, input, context.engines, context.renameContext);
  if (plan.errors) throw new Error('Resolve the filename conflicts before hatching.');
  if (!plan.changed) throw new Error('There are no changes to hatch.');
  // Validate every source before changing the first file.
  for (const row of plan.rows) if (row.changed) await unchanged(row);
  const results = [];
  const started = Date.now();
  let completed = 0;
  for (const row of plan.rows) {
    if (!row.changed) { results.push({ path: row.path, output: row.path, status: 'unchanged', before: row.size, after: row.size }); continue; }
    if (context.signal?.aborted) { results.push({ path: row.path, output: row.output, status: 'cancelled' }); continue; }
    context.onProgress?.({ completed, total: plan.changed, path: row.path, name: row.name, state: 'working' });
    let staging;
    try {
      await unchanged(row);
      if (row.action === 'rename') await renameSafely(row);
      else {
        // Rename-only batches never need to load image/video/document engines.
        const { convert } = require('./converters.cjs');
        await fs.mkdir(path.dirname(row.output), { recursive: true });
        staging = path.join(path.dirname(row.output), `.batchhatch-${randomUUID()}.${row.target}`);
        const handle = await fs.open(staging, 'wx');
        await handle.close();
        await convert(row, staging, processingOptions(row.extension, plan.options), { ...context, onAiProgress: detail => context.onProgress?.({ completed, total: plan.changed, path: row.path, name: row.name, state: 'working', detail }) });
        if (context.signal?.aborted) throw new Error('Cancelled.');
        await unchanged(row);
        const generated = await fs.stat(staging);
        if (!generated.size) throw new Error('The converter produced an empty file.');
        await publish(staging, row.output);
      }
      const output = await fs.stat(row.output);
      results.push({ path: row.path, output: row.output, status: 'done', before: row.size, after: output.size, action: row.action });
    } catch (error) {
      results.push({ path: row.path, output: row.output, status: context.signal?.aborted ? 'cancelled' : 'error', error: error.code === 'EEXIST' ? 'A file with this name already exists. Nothing was overwritten.' : error.message });
    } finally { if (staging) await fs.unlink(staging).catch(() => {}); }
    completed++;
    context.onProgress?.({ completed, total: plan.changed, path: row.path, name: row.name, result: results.at(-1), state: 'finished' });
  }
  return { results, durationMs: Date.now() - started, cancelled: !!context.signal?.aborted };
}
module.exports = { executeBatch, renameSafely, publish, unchanged };
