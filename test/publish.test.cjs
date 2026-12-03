const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { publish, executeBatch } = require('../src/core/engine.cjs');
const { inspectFiles } = require('../src/core/model.cjs');

async function fixture(t) {
  const root = path.resolve(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(root, 'batchhatch-publish-'));
  assert.equal(path.dirname(directory), root);
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'source.txt');
  const destination = path.join(directory, 'output.txt');
  await fs.writeFile(source, 'original bytes');
  return { directory, source, destination };
}
function rejectLinks(t, code = 'EISDIR') {
  const error = Object.assign(new Error('Hard link rejected: ' + code), { code });
  t.mock.method(fs, 'link', async () => { throw error; });
  return error;
}

test('EISDIR from a virtual filesystem falls back to copying a regular file', async t => {
  const { source, destination } = await fixture(t);
  rejectLinks(t);
  const bytes = Buffer.from([0, 255, 65, 10, 128, 0]);
  await fs.writeFile(source, bytes);
  await publish(source, destination);
  assert.deepEqual(await fs.readFile(destination), bytes);
  assert.deepEqual(await fs.readFile(source), bytes);
});

test('EISDIR fallback cannot replace an existing file or directory', async t => {
  const { source, destination, directory } = await fixture(t);
  rejectLinks(t);
  await fs.writeFile(destination, 'existing output');
  await assert.rejects(publish(source, destination), { code: 'EEXIST' });
  assert.equal(await fs.readFile(destination, 'utf8'), 'existing output');
  const folder = path.join(directory, 'folder');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'keep.txt'), 'keep');
  await assert.rejects(publish(source, folder));
  assert.equal(await fs.readFile(path.join(folder, 'keep.txt'), 'utf8'), 'keep');
  assert.equal(await fs.readFile(source, 'utf8'), 'original bytes');
});

test('EISDIR for an actual source directory remains an error', async t => {
  const { directory, destination } = await fixture(t);
  const error = rejectLinks(t);
  await assert.rejects(publish(directory, destination), value => value === error);
  await assert.rejects(fs.stat(destination), { code: 'ENOENT' });
  assert.ok((await fs.stat(directory)).isDirectory());
});

test('unrelated link failures are not treated as unsupported hard links', async t => {
  const { source, destination } = await fixture(t);
  const error = rejectLinks(t, 'EIO');
  await assert.rejects(publish(source, destination), value => value === error);
  await assert.rejects(fs.stat(destination), { code: 'ENOENT' });
  assert.equal(await fs.readFile(source, 'utf8'), 'original bytes');
});

test('copy permission failures are reported while preserving the source', async t => {
  const { source, destination } = await fixture(t);
  rejectLinks(t);
  const denied = Object.assign(new Error('Copy denied'), { code: 'EACCES' });
  t.mock.method(fs, 'copyFile', async () => { throw denied; });
  await assert.rejects(publish(source, destination), value => value === denied);
  assert.equal(await fs.readFile(source, 'utf8'), 'original bytes');
  await assert.rejects(fs.stat(destination), { code: 'ENOENT' });
});

test('normal and case-only renames work when every hard link reports EISDIR', async t => {
  const { source, directory } = await fixture(t);
  rejectLinks(t);
  let files = (await inspectFiles([source])).files;
  const renamed = await executeBatch(files, { find: 'source', replace: 'renamed' });
  assert.equal(renamed.results[0].status, 'done', JSON.stringify(renamed));
  files = (await inspectFiles([renamed.results[0].output])).files;
  const upper = await executeBatch(files, { find: 'renamed', replace: 'RENAMED' });
  assert.equal(upper.results[0].status, 'done', JSON.stringify(upper));
  assert.deepEqual(await fs.readdir(directory), ['RENAMED.txt']);
  assert.equal(await fs.readFile(upper.results[0].output, 'utf8'), 'original bytes');
});
