const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { DEFAULTS, inspectFiles, planBatch } = require('../src/core/model.cjs');
const { executeBatch } = require('../src/core/engine.cjs');
const { parsePreset, serializePreset } = require('../src/core/presets.cjs');
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-output-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const output = path.join(root, 'chosen folder'); await fs.mkdir(output);
  const source = path.join(root, 'photo.png');
  await sharp({ create: { width: 24, height: 12, channels: 3, background: 'gold' } }).withExifMerge({ IFD0: { Copyright: 'metadata fixture' } }).png().toFile(source);
  return { root, output, source, files: (await inspectFiles([source])).files };
}
test('custom conversion folder survives presets and produces files without overwriting', async t => {
  const { output, source, files } = await fixture(t);
  const original = await fs.readFile(source);
  const options = { ...DEFAULTS, renameEnabled: false, convertEnabled: true, target: 'webp', destination: 'custom', outputDirectory: output };
  assert.deepEqual(parsePreset(serializePreset(options)), options);
  const plan = await planBatch(files, options);
  assert.equal(plan.rows[0].output, path.join(output, 'photo.webp'));
  assert.ok(plan.rows[0].preview.operations.some(op => op.kind === 'folder' && op.detail === output));
  const result = await executeBatch(files, options);
  assert.equal(result.results[0].status, 'done');
  const bytes = await fs.readFile(result.results[0].output);
  assert.equal((await planBatch(files, options)).errors, 1);
  assert.deepEqual(await fs.readFile(result.results[0].output), bytes);
  assert.deepEqual(await fs.readFile(source), original);
});
test('standalone custom resize honors its own metadata choice and ignores disabled conversion settings', async t => {
  const { root, output, source, files } = await fixture(t);
  for (const preserve of [true, false]) {
    const options = { ...DEFAULTS, renameMode: 'add', add: `${preserve}-`, resizeEnabled: true, maxWidth: 12, resizeDestination: 'custom', resizeOutputDirectory: output, resizePreserveMetadata: preserve, preserveMetadata: !preserve, destination: 'custom', outputDirectory: path.join(root, 'missing') };
    assert.deepEqual(parsePreset(serializePreset(options)), options);
    const result = await executeBatch(files, options);
    assert.equal(result.results[0].status, 'done', result.results[0].error);
    const info = await sharp(result.results[0].output).metadata();
    assert.deepEqual([info.width, info.height], [12, 6]);
    assert.equal(!!info.exif, preserve);
    assert.equal(path.dirname(result.results[0].output), output);
  }
  assert.equal((await sharp(source).metadata()).width, 24);
});
test('custom destinations reject missing folders, relative paths, duplicate names and source replacement', async t => {
  const { root, output, source, files } = await fixture(t);
  const options = { ...DEFAULTS, renameEnabled: false, convertEnabled: true, target: 'png', destination: 'custom', outputDirectory: output };
  for (const directory of ['', 'relative', source, path.join(root, 'missing')]) await assert.rejects(planBatch(files, { ...options, outputDirectory: directory }), /output folder/);
  assert.equal((await planBatch(files, { ...options, outputDirectory: root })).errors, 1);
  const other = path.join(root, 'other'); await fs.mkdir(other); await fs.copyFile(source, path.join(other, 'photo.png'));
  const duplicate = (await inspectFiles([source, path.join(other, 'photo.png')])).files;
  assert.equal((await planBatch(duplicate, options)).errors, 2);
  await assert.rejects(executeBatch(duplicate, options), /conflict/i);
  assert.deepEqual(await fs.readdir(output), []);
});
