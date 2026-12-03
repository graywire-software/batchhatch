const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const sharp = require('sharp');
const { inspectFiles } = require('../src/core/model.cjs');
const { executeBatch } = require('../src/core/engine.cjs');
const { ffmpegPath, runProcess } = require('../src/core/converters.cjs');
const pandoc = path.resolve(__dirname, '../vendor/pandoc', process.platform === 'win32' ? 'pandoc.exe' : 'pandoc');
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-engine-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
test('marketing workflow: rename mixed PNG/JPEG and encode 75% lossy WebP, keeping originals', async t => {
  const dir = await fixture(t);
  const inputs = [path.join(dir, 'IMG_01.png'), path.join(dir, 'IMG_02.jpg')];
  for (const file of inputs) await sharp({ create: { width: 96, height: 64, channels: 3, background: '#5e8358' } }).toFile(file);
  const before = await Promise.all(inputs.map(file => fs.readFile(file)));
  const files = (await inspectFiles(inputs)).files;
  const result = await executeBatch(files, { find: 'IMG_', replace: 'campaign-', convertEnabled: true, target: 'webp', quality: 75 });
  assert.equal(result.results.filter(row => row.status === 'done').length, 2, JSON.stringify(result));
  for (let i = 0; i < inputs.length; i++) {
    assert.deepEqual(await fs.readFile(inputs[i]), before[i]);
    const output = await sharp(result.results[i].output).metadata();
    assert.equal(output.format, 'webp');
    assert.equal(output.width, 96);
    assert.match(path.basename(result.results[i].output), /^campaign-/);
  }
});
test('rename-only moves files; case-only rename works', async t => {
  const dir = await fixture(t);
  const input = path.join(dir, 'original.txt');
  await fs.writeFile(input, 'preserve exactly');
  let files = (await inspectFiles([input])).files;
  let result = await executeBatch(files, { find: 'original', replace: 'ORIGINAL' });
  assert.equal(result.results[0].status, 'done', JSON.stringify(result));
  assert.ok((await fs.readdir(dir)).includes('ORIGINAL.txt'));
  files = (await inspectFiles([result.results[0].output])).files;
  result = await executeBatch(files, { renameMode: 'add', add: '-new', position: 'suffix' });
  assert.equal(await fs.readFile(result.results[0].output, 'utf8'), 'preserve exactly');
  assert.deepEqual(await fs.readdir(dir), ['ORIGINAL-new.txt']);
});

test('conversion with Rename off preserves the filename in lowercase hatched', async t => {
  const dir = await fixture(t);
  const input = path.join(dir, 'IMG_original.webp');
  await sharp({ create: { width: 24, height: 18, channels: 3, background: 'green' } }).toFile(input);
  const original = await fs.readFile(input);
  const files = (await inspectFiles([input])).files;
  const options = { renameEnabled: false, find: 'IMG_', replace: '../', convertEnabled: true, target: 'webp' };
  await assert.rejects(executeBatch(files, options), /conflict/);
  const result = await executeBatch(files, { ...options, destination: 'folder' });
  assert.equal(result.results[0].status, 'done', JSON.stringify(result));
  assert.equal(result.results[0].output, path.join(dir, 'hatched', 'IMG_original.webp'));
  assert.deepEqual(await fs.readFile(input), original);
  assert.equal((await sharp(result.results[0].output).metadata()).format, 'webp');
  assert.ok((await fs.readdir(dir)).includes('hatched'));
  assert.ok(!(await fs.readdir(dir)).includes('Hatched'));
});

test('disabled conversion performs only the rename and ignores its saved destination', async t => {
  const dir = await fixture(t);
  const input = path.join(dir, 'brief.txt');
  await fs.writeFile(input, 'keep these exact bytes');
  const result = await executeBatch((await inspectFiles([input])).files, {
    renameMode: 'add', add: 'new-', convertEnabled: false, target: 'webp', destination: 'folder'
  });
  assert.equal(result.results[0].status, 'done', JSON.stringify(result));
  assert.equal(result.results[0].action, 'rename');
  assert.deepEqual(await fs.readdir(dir), ['new-brief.txt']);
  assert.equal(await fs.readFile(result.results[0].output, 'utf8'), 'keep these exact bytes');
});
test('collisions are rejected before the first rename; changed sources are rejected', async t => {
  const dir = await fixture(t);
  const original = path.join(dir, 'a.txt');
  await fs.writeFile(original, 'original');
  await fs.writeFile(path.join(dir, 'b.txt'), 'existing');
  const files = (await inspectFiles([original])).files;
  await assert.rejects(executeBatch(files, { find: 'a', replace: 'b' }), /conflict/);
  assert.equal(await fs.readFile(original, 'utf8'), 'original');
  assert.equal(await fs.readFile(path.join(dir, 'b.txt'), 'utf8'), 'existing');
  await fs.writeFile(original, 'changed source contents');
  await assert.rejects(executeBatch(files, { find: 'a', replace: 'c' }), /source changed/);
});
test('a corrupt image reports a per-file error and leaves no partial output', async t => {
  const dir = await fixture(t);
  const file = path.join(dir, 'bad.png');
  await fs.writeFile(file, 'not an image');
  const result = await executeBatch((await inspectFiles([file])).files, { convertEnabled: true, target: 'webp' });
  assert.equal(result.results[0].status, 'error');
  assert.deepEqual(await fs.readdir(dir), ['bad.png']);
});
test('cancelled batches leave unprocessed originals intact', async t => {
  const dir = await fixture(t);
  const file = path.join(dir, 'one.txt');
  await fs.writeFile(file, 'one');
  const abort = new AbortController();
  abort.abort();
  const result = await executeBatch((await inspectFiles([file])).files, { renameMode: 'add', add: 'new-' }, { signal: abort.signal });
  assert.equal(result.results[0].status, 'cancelled');
  assert.deepEqual(await fs.readdir(dir), ['one.txt']);
});
test('case-only rename preserves a recovery file when a racing file prevents restore', async t => {
  const dir = await fixture(t);
  const file = path.join(dir, 'recovery.txt');
  await fs.writeFile(file, 'precious original');
  const files = (await inspectFiles([file])).files;
  const link = fs.link;
  fs.link = async (source, destination) => {
    if (path.basename(source).endsWith('.rename')) {
      await fs.writeFile(file, 'concurrently created file');
      const error = new Error('Destination created by another process');
      error.code = 'EEXIST';
      throw error;
    }
    return link(source, destination);
  };
  let result;
  try { result = await executeBatch(files, { find: 'recovery', replace: 'RECOVERY' }); }
  finally { fs.link = link; }
  assert.equal(result.results[0].status, 'error');
  assert.match(result.results[0].error, /Your file is safe at/);
  const backup = (await fs.readdir(dir)).find(name => name.endsWith('.rename'));
  assert.ok(backup);
  assert.equal(await fs.readFile(path.join(dir, backup), 'utf8'), 'precious original');
});
test('PNG, JPEG, WebP, TIFF and AVIF inputs decode to each image output format', async t => {
  const dir = await fixture(t);
  for (const source of ['png', 'jpg', 'webp', 'tiff', 'avif']) {
    const file = path.join(dir, `source-${source}.${source}`);
    await sharp({ create: { width: 24, height: 18, channels: 4, background: '#49a17780' } }).toFile(file);
    for (const target of ['webp', 'png', 'jpg', 'tiff', 'avif']) {
      const result = await executeBatch((await inspectFiles([file])).files, { convertEnabled: true, target, renameMode: 'add', add: `${target}-` });
      assert.equal(result.results[0].status, 'done', `${source} -> ${target}: ${JSON.stringify(result)}`);
      assert.equal((await sharp(result.results[0].output).metadata()).width, 24);
    }
  }
});
test('bundled FFmpeg converts every supported video container', { timeout: 120000 }, async t => {
  const dir = await fixture(t);
  const seed = path.join(dir, 'seed.mp4');
  await runProcess(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=32x32:d=0.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', seed]);
  for (const target of ['mp4', 'mov', 'mkv', 'wmv', 'avi', 'webm']) {
    const result = await executeBatch((await inspectFiles([seed])).files, { convertEnabled: true, target, renameMode: 'add', add: `${target}-` });
    assert.equal(result.results[0].status, 'done', JSON.stringify(result));
    const roundtrip = await executeBatch((await inspectFiles([result.results[0].output])).files, { convertEnabled: true, target: 'mp4', renameMode: 'add', add: 'back-' });
    assert.equal(roundtrip.results[0].status, 'done', JSON.stringify(roundtrip));
  }
});
test('bundled Pandoc converts DOCX, RTF and ODT back to text; literal TXT remains literal', async t => {
  const dir = await fixture(t);
  const seed = path.join(dir, 'hello.md');
  await fs.writeFile(seed, '# Hello batchhatch\n\nA **fresh** start for files.\n');
  for (const target of ['docx', 'rtf', 'odt', 'txt']) {
    const result = await executeBatch((await inspectFiles([seed])).files, { convertEnabled: true, target }, { pandoc });
    assert.equal(result.results[0].status, 'done', JSON.stringify(result));
    if (target !== 'txt') {
      const back = await executeBatch((await inspectFiles([result.results[0].output])).files, { convertEnabled: true, target: 'txt', renameMode: 'add', add: target + '-' }, { pandoc });
      assert.equal(back.results[0].status, 'done', JSON.stringify(back));
      assert.match(await fs.readFile(back.results[0].output, 'utf8'), /Hello batchhatch/);
    }
  }
  const txt = path.join(dir, 'literal.txt');
  await fs.writeFile(txt, '# Not a heading\n**not bold**');
  const doc = await executeBatch((await inspectFiles([txt])).files, { convertEnabled: true, target: 'docx' }, { pandoc });
  assert.equal(doc.results[0].status, 'done', JSON.stringify(doc));
  const back = await executeBatch((await inspectFiles([doc.results[0].output])).files, { convertEnabled: true, target: 'txt', renameMode: 'add', add: 'back-' }, { pandoc });
  assert.match(await fs.readFile(back.results[0].output, 'utf8'), /\*\*not bold\*\*/);
});
