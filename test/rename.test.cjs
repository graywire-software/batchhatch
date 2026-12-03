const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DEFAULTS, normalizeOptions, renameStem, inspectFiles, planBatch } = require('../src/core/model.cjs');
const { executeBatch } = require('../src/core/engine.cjs');
const { expandAddText } = require('../src/core/rename.cjs');
const { serializePreset, parsePreset } = require('../src/core/presets.cjs');
async function fixture(t, names) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-rename-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const paths = names.map(name => path.join(directory, name));
  for (const [index, file] of paths.entries()) await fs.writeFile(file, `original ${index}`);
  return { directory, paths, files: (await inspectFiles(paths)).files };
}
test('number tokens implement padding, explicit starts, zero, repeated tokens and literal dollars', () => {
  for (const [text, expected] of [
    ['Kyle-$nn$-', ['Kyle-01-', 'Kyle-02-']],
    ['elephant$nnn(14)$', ['elephant014', 'elephant015']],
    ['_$n(0)$', ['_0', '_1']],
    ['$n$-$nn(10)$', ['1-10', '2-11']],
    ['$$ $& $price $', ['$$ $& $price $', '$$ $& $price $']]
  ]) assert.deepEqual([0, 1].map(index => expandAddText(text, index)), expected);
  assert.equal(expandAddText('$nn(99)$', 1), '100');
  assert.equal(expandAddText('$n(9007199254740993)$', 1), '9007199254740994');
  assert.equal(expandAddText('$nn(000)$', 1), '01');
  assert.equal(expandAddText('$nn()$', 0), '01');
  for (const literal of ['$nnn14$', '$n0$', '$nn(1.5)$', '$nn(-1)$', '$nn(14)', '$nn(14) $']) assert.equal(expandAddText(literal), literal);
  assert.equal(expandAddText('$n-1$ $N$ $nn', 1), '$n-1$ $N$ $nn');
});
test('remove counts visible characters at either end and preserves extensions', () => {
  const remove = (file, count, from = 'start') => renameStem(file, normalizeOptions({ renameMode: 'remove', removeCount: count, removeFrom: from }));
  assert.equal(remove('921096322-file.webp', 10), 'file.webp');
  assert.equal(remove('file-id.final.jpeg', 3, 'end'), 'file-id.fi.jpeg');
  assert.equal(remove('👨‍👩‍👧‍👦e\u0301x.PNG', 2), 'x.PNG');
  assert.equal(remove('x🥚.PNG', 1, 'end'), 'x.PNG');
  assert.equal(remove('README', 2), 'ADME');
  for (const removeCount of [0, -1, 1.5, NaN, Infinity, '2', 4097]) assert.throws(() => normalizeOptions({ renameMode: 'remove', removeCount }), /whole number/);
  assert.equal(renameStem('original.png', normalizeOptions({ renameEnabled: false, renameMode: 'remove', removeCount: 0 })), 'original.png');
});
test('full rename and numbered prefix/suffix preserve the original extension', () => {
  const options = normalizeOptions({ renameMode: 'add', position: 'rename', add: 'elephant$nnn(14)$' });
  assert.equal(renameStem('photo.final.JPG', options, 1), 'elephant015.JPG');
  assert.equal(renameStem('README', options), 'elephant014');
  assert.equal(renameStem('file.webp', { ...options, position: 'prefix', add: 'Kyle-$nn$-' }, 1), 'Kyle-02-file.webp');
  assert.equal(renameStem('file.webp', { ...options, position: 'suffix', add: '_$n(0)$' }, 0), 'file_0.webp');
});
test('empty or whitespace-only stems are blocked for remove, full rename and conversion', async t => {
  const { files, paths } = await fixture(t, ['a.png', 'b.png']);
  for (const settings of [
    { renameMode: 'remove', removeCount: 1 }, { renameMode: 'remove', removeCount: 10, removeFrom: 'end' },
    { renameMode: 'add', position: 'rename', add: '' }, { renameMode: 'add', position: 'rename', add: ' ' },
    { renameMode: 'remove', removeCount: 1, convertEnabled: true, target: 'jpg' }
  ]) {
    const plan = await planBatch(files, settings);
    assert.equal(plan.errors, 2);
    assert.match(plan.rows[0].error, /name is empty/);
    await assert.rejects(executeBatch(files, settings), /conflicts/);
  }
  for (const [index, file] of paths.entries()) assert.equal(await fs.readFile(file, 'utf8'), `original ${index}`);
});
test('numbering follows batch order, recomputes after removing files, and matches actual output', async t => {
  const { directory, files } = await fixture(t, ['z.webp', 'a.webp', 'm.webp']);
  const settings = { renameMode: 'add', position: 'rename', add: 'Kyle-$nn$' };
  const preview = await planBatch(files, settings);
  assert.deepEqual(preview.rows.map(row => row.renamed), ['Kyle-01.webp', 'Kyle-02.webp', 'Kyle-03.webp']);
  assert.equal((await planBatch(files.slice(1), settings)).rows[0].renamed, 'Kyle-01.webp');
  const result = await executeBatch(files, settings);
  assert.deepEqual(result.results.map(row => row.status), ['done', 'done', 'done']);
  for (const [index, row] of preview.rows.entries()) assert.equal(await fs.readFile(row.output, 'utf8'), `original ${index}`);
  assert.deepEqual((await fs.readdir(directory)).sort(), ['Kyle-01.webp', 'Kyle-02.webp', 'Kyle-03.webp']);
});
test('removal and full rename retain collision and portable filename protection', async t => {
  const { files, directory } = await fixture(t, ['1-file.webp', '2-file.webp']);
  assert.equal((await planBatch(files, { renameMode: 'remove', removeCount: 2 })).errors, 2);
  assert.equal((await planBatch(files, { renameMode: 'add', position: 'rename', add: 'same' })).errors, 2);
  for (const add of ['../$n$', 'CON', 'a'.repeat(256), '$' + 'n'.repeat(256) + '()$']) {
    assert.equal((await planBatch(files, { renameMode: 'add', position: 'rename', add })).errors, 2);
  }
  await fs.writeFile(path.join(directory, 'new01.webp'), 'existing');
  assert.equal((await planBatch(files, { renameMode: 'add', position: 'rename', add: 'new$nn$' })).errors, 1);
});
test('v6 presets round-trip new modes and reject older schemas and invalid removal settings', () => {
  for (const patch of [{ renameMode: 'remove', removeCount: 10, removeFrom: 'start' }, { renameMode: 'remove', removeCount: 2, removeFrom: 'end' }, { renameMode: 'add', position: 'rename', add: '$nnn(14)$' }]) {
    const options = { ...DEFAULTS, ...patch };
    assert.deepEqual(parsePreset(serializePreset(options)), options);
  }
  assert.throws(() => parsePreset(JSON.stringify({ format: 'batchhatch-preset', version: 5, options: DEFAULTS })), /version is not supported/);
  for (const patch of [{ removeCount: 0 }, { removeCount: 1.5 }, { removeFrom: 'middle' }]) assert.throws(() => serializePreset({ ...DEFAULTS, ...patch }), /preset/i);
});
