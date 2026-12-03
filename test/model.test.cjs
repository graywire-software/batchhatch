const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { renameStem, normalizeOptions, invalidName, capabilities, inspectFiles, planBatch } = require('../src/core/model.cjs');
async function fixture(t, names) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-model-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const files = [];
  for (const name of names) { const file = path.join(dir, name); await fs.writeFile(file, 'fixture'); files.push(file); }
  return { dir, files: (await inspectFiles(files)).files };
}
test('literal, case-insensitive global replacement excludes extensions', () => {
  const opts = normalizeOptions({ find: '[sale]', replace: '$&' });
  assert.equal(renameStem('[Sale]-[sale].JPG', opts), '$&-$&.JPG');
  assert.equal(renameStem('sale.jpg', normalizeOptions({ find: 'jpg', replace: 'png' })), 'sale.jpg');
  assert.equal(renameStem('Sale-sale.png', normalizeOptions({ find: 'sale', replace: 'new', caseSensitive: true })), 'Sale-new.png');
});
test('prefixes and suffixes preserve the last extension', () => {
  assert.equal(renameStem('photo.final.jpeg', normalizeOptions({ renameMode: 'add', add: '-cms', position: 'suffix' })), 'photo.final-cms.jpeg');
  assert.equal(renameStem('README', normalizeOptions({ renameMode: 'add', add: 'new-' })), 'new-README');
});
test('portable filename validation blocks paths, devices and trailing dots', () => {
  for (const name of ['../a', 'a/b.png', 'a\\b.png', 'CON.txt', 'LPT1', 'file.', 'file ', '', 'a:b.txt']) assert.ok(invalidName(name), name);
  assert.equal(invalidName('café summer.webp'), null);
});
test('common conversion targets are the intersection, independent of extensions', () => {
  assert.ok(capabilities(['a.png', 'b.jpg', 'c.tiff']).targets.some(target => target.value === 'webp'));
  assert.equal(capabilities(['a.png', 'b.docx']).targets.length, 0);
  assert.deepEqual(capabilities(['a.doc', 'b.docx']).targets.map(target => target.value), ['txt']);
  assert.equal(capabilities(['a.pdf', 'b.txt']).targets.length, 0);
  assert.equal(capabilities(['a.mp4'], { video: false }).targets.length, 0);
});
test('renamed preview catches converging filenames and existing outputs', async t => {
  const { files, dir } = await fixture(t, ['a.jpg', 'a.png']);
  const duplicate = await planBatch(files, { convertEnabled: true, target: 'webp' });
  assert.equal(duplicate.errors, 2);
  await fs.writeFile(path.join(dir, 'a.webp'), 'keep me');
  assert.equal((await planBatch(files.slice(0, 1), { convertEnabled: true, target: 'webp' })).errors, 1);
});
test('recompression gets a new filename and cannot replace its source', async t => {
  const { files, dir } = await fixture(t, ['photo.webp']);
  const plan = await planBatch(files, { convertEnabled: true, target: 'webp' });
  assert.equal(plan.rows[0].renamed, 'photo-hatched.webp');
  assert.equal(plan.errors, 0);
  assert.equal((await planBatch(files, { convertEnabled: true, target: 'webp', destination: 'folder' })).rows[0].output, path.join(dir, 'hatched', 'photo.webp'));
});
test('inspection excludes directories, deduplicates paths and reports missing files', async t => {
  const { files, dir } = await fixture(t, ['one.txt']);
  const result = await inspectFiles([files[0].path, files[0].path, dir, path.join(dir, 'missing')]);
  assert.equal(result.files.length, 1);
  assert.equal(result.rejected.length, 2);
});

test('operation switches default to rename on and conversion off', () => {
  const defaults = normalizeOptions({ target: 'webp' });
  assert.equal(defaults.renameEnabled, true);
  assert.equal(defaults.convertEnabled, false);
  assert.equal(defaults.target, '');
});

test('disabled Rename ignores every stored naming option during conversion', async t => {
  const { files } = await fixture(t, ['IMG_photo.png']);
  for (const naming of [
    { find: 'IMG_', replace: '../' },
    { renameMode: 'add', add: '../', position: 'prefix' },
    { renameMode: 'add', add: '../', position: 'suffix' }
  ]) {
    const plan = await planBatch(files, { ...naming, renameEnabled: false, convertEnabled: true, target: 'webp' });
    assert.equal(plan.rows[0].renamed, 'IMG_photo.webp');
    assert.equal(plan.rows[0].action, 'convert');
    assert.equal(plan.errors, 0);
  }
});

test('disabled Convert ignores its target and output folder for mixed files', async t => {
  const { files, dir } = await fixture(t, ['photo.png', 'brief.docx']);
  const options = { renameMode: 'add', add: 'new-', convertEnabled: false, target: 'webp', destination: 'folder' };
  const rename = await planBatch(files, options);
  assert.equal(rename.changed, 2);
  assert.equal(rename.errors, 0);
  assert.deepEqual(rename.rows.map(row => row.output), ['new-photo.png', 'new-brief.docx'].map(name => path.join(dir, name)));
  const unchanged = await planBatch(files, { ...options, renameEnabled: false });
  assert.equal(unchanged.changed, 0);
  assert.equal(unchanged.errors, 0);
  assert.ok(unchanged.rows.every(row => row.output === row.path));
});

test('recompression with Rename off keeps the name and requires a separate folder', async t => {
  const { files, dir } = await fixture(t, ['photo.webp']);
  const options = { renameEnabled: false, convertEnabled: true, target: 'webp' };
  const conflict = await planBatch(files, options);
  assert.equal(conflict.rows[0].renamed, 'photo.webp');
  assert.equal(conflict.errors, 1);
  assert.match(conflict.rows[0].error, /different output folder/);
  const folder = await planBatch(files, { ...options, destination: 'folder' });
  assert.equal(folder.errors, 0);
  assert.equal(folder.rows[0].output, path.join(dir, 'hatched', 'photo.webp'));
  await fs.mkdir(path.join(dir, 'hatched'));
  await fs.writeFile(folder.rows[0].output, 'already here');
  assert.equal((await planBatch(files, { ...options, destination: 'folder' })).errors, 1);
});
