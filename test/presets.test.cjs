const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DEFAULTS } = require('../src/core/model.cjs');
const { serializePreset, parsePreset, readPreset, writePreset } = require('../src/core/presets.cjs');

test('presets round-trip both action switches, literal Unicode text and conversion settings', () => {
  for (const renameEnabled of [false, true]) for (const convertEnabled of [false, true]) {
    const options = { ...DEFAULTS, renameEnabled, convertEnabled, renameMode: 'add', find: '[Sale]', replace: '$& café', caseSensitive: true, add: '-🥚', position: 'suffix', target: 'webp', quality: 63, lossless: true, destination: 'folder' };
    assert.deepEqual(parsePreset(serializePreset(options)), options);
    assert.deepEqual(parsePreset('\uFEFF' + serializePreset(options)), options);
  }
});

test('presets only include settings and retain unknown formats for compatibility warnings', () => {
  const input = { ...DEFAULTS, convertEnabled: true, target: 'future', files: ['private.txt'], command: 'do not run' };
  const saved = JSON.parse(serializePreset(input));
  assert.equal(saved.format, 'batchhatch-preset');
  assert.equal(saved.version, 6);
  assert.equal(saved.options.target, 'future');
  assert.equal(Object.hasOwn(saved.options, 'files'), false);
  assert.equal(Object.hasOwn(saved.options, 'command'), false);
  assert.deepEqual(Object.keys(saved.options), Object.keys(DEFAULTS));
});

test('malformed files and unsupported schema versions are rejected', () => {
  for (const text of ['{', 'null', '[]', '{}', JSON.stringify({ format: 'another-app', version: 1, options: DEFAULTS })]) assert.throws(() => parsePreset(text), /preset/i);
  assert.throws(() => parsePreset(JSON.stringify({ format: 'batchhatch-preset', version: 99, options: DEFAULTS })), /version is not supported/);
  assert.throws(() => parsePreset(' '.repeat(128 * 1024 + 1)), /too large/);
});

test('invalid action settings cannot silently become different operations', () => {
  const invalid = [{ renameEnabled: 'false' }, { convertEnabled: 1 }, { find: null }, { replace: 'a'.repeat(4097) }, { add: [] }, { renameMode: 'regex' }, { position: 'middle' }, { quality: 0 }, { quality: 101 }, { quality: 50.5 }, { quality: NaN }, { lossless: 'true' }, { preserveMetadata: 'true' }, { resizeDestination: '../other' }, { destination: '../other' }, { target: '../exe' }, { convertEnabled: true, target: '' }];
  for (const patch of invalid) assert.throws(() => serializePreset({ ...DEFAULTS, ...patch }), /preset/i);
  const missing = { ...DEFAULTS };
  delete missing.renameEnabled;
  assert.throws(() => serializePreset(missing), /renameEnabled/);
});

test('preset writes replace a selected preset completely and clean up staging files', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-presets-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'marketing.bhp');
  await writePreset(file, { ...DEFAULTS, find: 'IMG_', replace: 'summer-', convertEnabled: true, target: 'webp' });
  assert.equal((await readPreset(file)).replace, 'summer-');
  await writePreset(file, DEFAULTS);
  assert.deepEqual(await readPreset(file), DEFAULTS);
  assert.deepEqual(await fs.readdir(directory), ['marketing.bhp']);
  await assert.rejects(writePreset(directory, DEFAULTS));
  assert.deepEqual(await fs.readdir(directory), ['marketing.bhp']);
});

test('oversized preset files and directories are rejected before applying settings', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-presets-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'oversized.bhp');
  await fs.writeFile(file, Buffer.alloc(128 * 1024 + 1));
  await assert.rejects(readPreset(file), /too large/);
  await assert.rejects(readPreset(directory));
});

test('obsolete preset schemas are rejected without migration', () => {
  for (const version of [1, 2]) assert.throws(() => parsePreset(JSON.stringify({ format: 'batchhatch-preset', version, options: DEFAULTS })), /Create a new preset/);
});

test('current presets round-trip icon, rasterization and resize options and reject invalid values', () => {
  const options = { ...DEFAULTS, convertEnabled: true, target: 'ico', icoSizes: [32, 128, 256], icnsSizes: [512, 1024], iconMultiple: false, icoSize: 128, vectorPpi: 300, resizeEnabled: true, minWidth: 128, maxHeight: 2048, downscale: 'nearest', upscale: 'linear' };
  assert.deepEqual(parsePreset(serializePreset(options)), options);
  for (const patch of [{ icoSizes: [512] }, { icnsSizes: null }, { icoSizes: [32, 32] }, { vectorPpi: 0 }, { minWidth: -1 }, { maxHeight: 1000000 }, { downscale: 'unknown' }, { upscale: 'lanczos3' }]) assert.throws(() => serializePreset({ ...options, ...patch }), /preset/i);
});
