const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { DEFAULTS, inspectFiles, planBatch } = require('../src/core/model.cjs');
const { executeBatch } = require('../src/core/engine.cjs');
const { parsePreset, serializePreset } = require('../src/core/presets.cjs');
const { describeOperations } = require('../src/core/operation-preview.cjs');
const { runProcess, ffmpegPath } = require('../src/core/converters.cjs');
sharp.cache(false);
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-refinements-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
const picture = () => sharp({ create: { width: 120, height: 60, channels: 3, background: '#ffa700' } });
const inspect = async paths => (await inspectFiles(paths)).files;

test('standalone resizing keeps mixed bitmap formats and exact extensions; inactive Convert settings are ignored', async t => {
  const dir = await fixture(t);
  const files = ['photo.PNG', 'portrait.JPEG', 'drawing.webp', 'scan.TIF', 'poster.avif'].map(name => path.join(dir, name));
  for (const file of files) await picture().toFile(file);
  const originals = await Promise.all(files.map(file => fs.readFile(file)));
  const rows = await inspect(files);
  const options = { ...DEFAULTS, renameEnabled: false, resizeEnabled: true, maxWidth: 60, target: 'ico', quality: 1, lossless: false, destination: 'alongside' };
  const plan = await planBatch(rows, options);
  assert.equal(plan.errors, 0);
  for (const row of plan.rows) {
    assert.equal(row.action, 'resize');
    assert.equal(path.basename(row.output), row.name);
    const preview = describeOperations(row, plan.options, { width: 120, height: 60 });
    assert.ok(!preview.operations.some(item => item.kind === 'convert' || item.kind === 'rename'));
    assert.ok(preview.operations.some(item => item.kind === 'downscale'));
    assert.deepEqual(preview.output, { width: 60, height: 30 });
  }
  const result = await executeBatch(rows, options);
  for (let i = 0; i < files.length; i++) {
    const output = result.results[i];
    assert.equal(output.status, 'done', output.error);
    const metadata = await sharp(output.output).metadata();
    assert.deepEqual([metadata.width, metadata.height], [60, 30]);
    assert.equal(metadata.format, (await sharp(files[i]).metadata()).format);
    assert.deepEqual(await fs.readFile(files[i]), originals[i]);
  }
});

test('standalone resize preserves originals with Rename on or off and rejects collisions', async t => {
  const dir = await fixture(t);
  const file = path.join(dir, 'photo.png');
  await picture().toFile(file);
  const rows = await inspect([file]);
  const options = { ...DEFAULTS, resizeEnabled: true, maxWidth: 30, resizeDestination: 'alongside' };
  const conflict = await planBatch(rows, { ...options, renameEnabled: false });
  assert.match(conflict.rows[0].error, /replace the original/);
  const result = await executeBatch(rows, options);
  assert.equal(result.results[0].status, 'done');
  assert.equal(path.basename(result.results[0].output), 'photo-hatched.png');
  assert.equal((await sharp(file).metadata()).width, 120);
  assert.equal((await planBatch(rows, options)).errors, 1);
  await assert.rejects(planBatch(rows, { ...options, minWidth: 60, maxWidth: 30 }), /Minimum dimensions/);
});

test('standalone resize refuses vectors, icons, HEIC and non-image batches', async () => {
  for (const extension of ['svg', 'eps', 'ai', 'ico', 'icns', 'heic', 'txt']) {
    const file = { path: path.resolve(`example.${extension}`), name: `example.${extension}`, extension, size: 1 };
    await assert.rejects(planBatch([file], { resizeEnabled: true }), /Resize needs|Enable Convert/);
  }
});

test('inapplicable hidden settings do not block bitmap processing or partially preserve metadata', async t => {
  const dir = await fixture(t);
  const file = path.join(dir, 'photo.png'), vector = path.join(dir, 'logo.svg');
  await picture().png().toFile(file);
  await fs.writeFile(vector, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  const rows = await inspect([file]);
  for (const convertEnabled of [false, true]) {
    const plan = await planBatch(rows, { convertEnabled, target: 'png', resizeEnabled: true, maxWidth: 60, vectorPpi: 0, icoSizes: [9999] });
    assert.equal(plan.errors, 0);
  }
  const mixed = await planBatch(await inspect([file, vector]), { convertEnabled: true, target: 'webp', preserveMetadata: true });
  assert.equal(mixed.options.preserveMetadata, false);
  assert.ok(mixed.rows.every(row => !row.preview.operations.some(item => item.kind === 'metadata')));
});

test('Preserve metadata retains supported EXIF, XMP and ICC while orientation and dimensions stay correct', async t => {
  const dir = await fixture(t);
  const file = path.join(dir, 'portrait.jpg');
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:description="batchhatch metadata test"/></rdf:RDF></x:xmpmeta>';
  await picture().withMetadata({ orientation: 6 }).withExifMerge({ IFD0: { Copyright: 'batchhatch test copyright' } }).withXmp(xmp).jpeg().toFile(file);
  const rows = await inspect([file]);
  for (const target of ['png', 'jpg', 'webp', 'avif', 'tiff']) for (const preserveMetadata of [false, true]) {
    const result = await executeBatch(rows, { ...DEFAULTS, convertEnabled: true, target, preserveMetadata, resizeEnabled: true, maxHeight: 60, renameMode: 'add', add: `${target}-${preserveMetadata}-` });
    assert.equal(result.results[0].status, 'done', result.results[0].error);
    const meta = await sharp(result.results[0].output).metadata();
    assert.deepEqual([meta.width, meta.height], [30, 60]);
    assert.ok(!meta.orientation || meta.orientation === 1);
    if (preserveMetadata) {
      assert.ok(meta.icc?.length, `${target}: ICC`);
      assert.ok(meta.xmp?.toString().includes('batchhatch metadata test'), `${target}: XMP`);
      if (target !== 'tiff') assert.ok(meta.exif?.includes(Buffer.from('batchhatch test copyright')), `${target}: EXIF`);
    } else {
      assert.equal(meta.icc, undefined);
      assert.equal(meta.xmp, undefined);
      // TIFF includes structural EXIF, but not the imported copyright.
      assert.ok(!meta.exif?.includes(Buffer.from('batchhatch test copyright')));
    }
  }
  const resized = await executeBatch(rows, { renameEnabled: false, resizeEnabled: true, maxHeight: 60, preserveMetadata: false });
  assert.equal(resized.results[0].status, 'done');
  assert.ok((await sharp(resized.results[0].output).metadata()).exif.includes(Buffer.from('batchhatch test copyright')));
});

test('WebP and AVIF quality 100 stay lossy until explicit lossless compression is enabled', async t => {
  const dir = await fixture(t);
  const file = path.join(dir, 'pixels.png');
  const pixels = Buffer.from(Array.from({ length: 40 * 20 * 3 }, (_, i) => (i * 71 + (i % 5) * 43) % 256));
  await sharp(pixels, { raw: { width: 40, height: 20, channels: 3 } }).png().toFile(file);
  for (const target of ['webp', 'avif']) for (const lossless of [false, true]) {
    const result = await executeBatch(await inspect([file]), { ...DEFAULTS, convertEnabled: true, target, quality: 100, lossless, renameMode: 'add', add: `${lossless}-` });
    assert.equal(result.results[0].status, 'done');
    const encoded = await fs.readFile(result.results[0].output);
    if (target === 'webp') assert.equal(encoded.subarray(12, 16).toString(), lossless ? 'VP8L' : 'VP8 ');
    const decoded = await sharp(encoded).removeAlpha().raw().toBuffer();
    if (lossless) assert.deepEqual(decoded, pixels); else assert.notDeepEqual(decoded, pixels);
  }
});

test('video Preserve metadata copies supported tags and its off state removes source tags', async t => {
  const dir = await fixture(t);
  const file = path.join(dir, 'clip.mp4');
  await runProcess(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=32x24:d=0.1', '-metadata', 'title=batchhatch test title', '-c:v', 'libx264', '-y', file]);
  for (const preserveMetadata of [false, true]) {
    const result = await executeBatch(await inspect([file]), { ...DEFAULTS, convertEnabled: true, target: 'mkv', preserveMetadata, renameMode: 'add', add: `${preserveMetadata}-` });
    assert.equal(result.results[0].status, 'done', result.results[0].error);
    const metadata = await runProcess(ffmpegPath(), ['-v', 'error', '-i', result.results[0].output, '-f', 'ffmetadata', '-']);
    assert.equal(metadata.includes('batchhatch test title'), preserveMetadata);
  }
});

test('current presets round-trip AI, resize-only and metadata settings', () => {
  for (const upscale of ['ai-photo', 'ai-cartoon']) {
    const current = { ...DEFAULTS, renameEnabled: false, resizeEnabled: true, minWidth: 600, preserveMetadata: true, upscale };
    assert.deepEqual(parsePreset(serializePreset(current)), current);
  }
});
