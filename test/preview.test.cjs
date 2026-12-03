const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const sharp = require('sharp');
const { inspectFiles, planBatch, DEFAULTS } = require('../src/core/model.cjs');
const { PreviewInspector } = require('../src/core/preview-inspector.cjs');
const { executeBatch } = require('../src/core/engine.cjs');
const { describeOperations } = require('../src/core/operation-preview.cjs');
sharp.cache(false);
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-preview-'));
  const inspector = new PreviewInspector();
  t.after(async () => { await inspector.dispose(); await fs.rm(directory, { recursive: true, force: true }); });
  const png = async (name, width, height) => {
    const file = path.join(directory, name + '.png');
    await sharp({ create: { width, height, channels: 3, background: 'red' } }).png().toFile(file);
    return file;
  };
  const preview = async (paths, options) => inspector.inspect(await planBatch((await inspectFiles(paths)).files, options));
  return { directory, inspector, png, preview };
}
const labels = row => row.preview.operations.map(operation => operation.label);

test('per-file previews distinguish upscale, downscale and unchanged size and match actual exports', async t => {
  const { directory, png, preview } = await fixture(t);
  const files = await Promise.all([png('IMG_large', 1600, 800), png('IMG_small', 200, 100), png('IMG_ready', 800, 400)]);
  const originals = await Promise.all(files.map(file => fs.readFile(file)));
  const options = { ...DEFAULTS, find: 'IMG_', replace: 'summer-', convertEnabled: true, target: 'webp', resizeEnabled: true, minWidth: 600, maxWidth: 1000, destination: 'folder' };
  const plan = await preview(files, options);
  assert.ok(labels(plan.rows[0]).includes('Downscale → 1000 × 500 px'));
  assert.ok(labels(plan.rows[1]).includes('Upscale → 600 × 300 px'));
  assert.ok(labels(plan.rows[2]).includes('Size unchanged · 800 × 400 px'));
  for (const row of plan.rows) {
    assert.ok(labels(row).includes('Rename'));
    assert.ok(labels(row).includes('PNG → WebP · 75%'));
    assert.ok(labels(row).includes('hatched/'));
    assert.equal(row.preview.pending, false);
  }
  assert.equal((await fs.readdir(directory)).length, 3); // Reading the preview writes nothing.
  const results = await executeBatch((await inspectFiles(files)).files, options);
  for (let i = 0; i < files.length; i++) {
    assert.equal(results.results[i].status, 'done');
    const actual = await sharp(results.results[i].output).metadata();
    assert.deepEqual(plan.rows[i].preview.output, { width: actual.width, height: actual.height });
    assert.deepEqual(await fs.readFile(files[i]), originals[i]);
  }
});

test('preview dimensions match pixel rounding and EXIF orientation used by conversion', async t => {
  const { directory, png, preview } = await fixture(t);
  for (const [width, height, bounds] of [[101, 67, { maxWidth: 50 }], [101, 67, { minWidth: 200 }], [2, 3, { minWidth: 3 }], [3, 2, { minWidth: 4 }], [19, 101, { maxHeight: 51 }]]) {
    const file = await png(`odd-${width}-${height}-${Object.values(bounds)[0]}`, width, height);
    const options = { convertEnabled: true, target: 'png', destination: 'folder', resizeEnabled: true, ...bounds };
    const plan = await preview([file], options);
    const result = (await executeBatch((await inspectFiles([file])).files, options)).results[0];
    if (result.status === 'error') assert.ok(plan.rows[0].preview.warning, result.error);
    else {
      const actual = await sharp(result.output).metadata();
      assert.deepEqual(plan.rows[0].preview.output, { width: actual.width, height: actual.height }, `${width} × ${height}`);
    }
  }
  const rotated = path.join(directory, 'portrait.jpg');
  await sharp({ create: { width: 120, height: 60, channels: 3, background: 'blue' } }).withMetadata({ orientation: 6 }).jpeg().toFile(rotated);
  const plan = await preview([rotated], { convertEnabled: true, target: 'png', resizeEnabled: true, maxHeight: 80 });
  assert.equal(plan.rows[0].preview.source, '60 × 120 px');
  assert.ok(labels(plan.rows[0]).includes('Downscale → 40 × 80 px'));
  // JPEG shrink-on-load must lead to the same prediction as the PNG path.
  for (const [width, height] of [[4027, 2685], [2331, 1773]]) {
    const file = path.join(directory, `large-${width}.jpg`);
    await sharp({ create: { width, height, channels: 3, background: 'green' } }).jpeg().toFile(file);
    const options = { convertEnabled: true, target: 'webp', resizeEnabled: true, maxWidth: 391 };
    const previewed = await preview([file], options);
    const result = (await executeBatch((await inspectFiles([file])).files, options)).results[0];
    assert.equal(result.status, 'done', result.error);
    const actual = await sharp(result.output).metadata();
    const predicted = previewed.rows[0].preview;
    if (predicted.outputApproximate) {
      assert.ok(Math.abs(predicted.output.width - actual.width) <= 1);
      assert.ok(Math.abs(predicted.output.height - actual.height) <= 1);
      assert.match(predicted.operations.find(item => item.kind === 'downscale').label, /≈/);
    } else assert.deepEqual(predicted.output, { width: actual.width, height: actual.height });
  }
});

test('icon previews describe embedded sizes, both scale directions and square padding', async t => {
  const { png, preview } = await fixture(t);
  const file = await png('wide', 128, 64);
  const plan = await preview([file], { convertEnabled: true, target: 'ico', icoSizes: [16, 128, 256] });
  assert.ok(labels(plan.rows[0]).includes('Icon sizes · 16, 128, 256 px'));
  assert.ok(labels(plan.rows[0]).includes('Upscale + downscale'));
  assert.ok(labels(plan.rows[0]).includes('Transparent padding'));
  const single = await preview([file], { convertEnabled: true, target: 'icns', iconMultiple: false, icnsSize: 512 });
  assert.ok(labels(single.rows[0]).includes('Icon size · 512 px'));
  assert.ok(labels(single.rows[0]).includes('Upscale'));
});

test('vector previews follow rasterization PPI, refresh after changes and do not render during rename-only work', async t => {
  const { directory, inspector, preview } = await fixture(t);
  const file = path.join(directory, 'logo.svg');
  await fs.writeFile(file, '<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="0.5in"><rect width="100%" height="100%" fill="red"/></svg>');
  const options = { convertEnabled: true, target: 'png', vectorPpi: 144, resizeEnabled: true, maxWidth: 120 };
  const plan = await preview([file], options);
  assert.equal(plan.rows[0].preview.source, '144 × 72 px at 144 PPI');
  assert.ok(labels(plan.rows[0]).includes('Rasterize · 144 PPI'));
  assert.ok(labels(plan.rows[0]).includes('Downscale → 120 × 60 px'));
  const updated = await preview([file], { ...options, vectorPpi: 96, minWidth: 120 });
  assert.ok(labels(updated.rows[0]).includes('Upscale → 120 × 60 px'));
  assert.equal(updated.rows[0].preview.source, '96 × 48 px at 96 PPI');
  const rename = await planBatch((await inspectFiles([file])).files, { renameMode: 'add', add: 'new-' });
  assert.equal(rename.rows[0].preview.pending, false);
  assert.deepEqual(labels(rename.rows[0]), ['Rename']);
  await inspector.inspect(rename);
});

test('previews reveal impossible resize bounds, unreadable images and changed sources without modifying files', async t => {
  const { directory, png, preview, inspector } = await fixture(t);
  const file = await png('tall', 100, 200);
  const options = { convertEnabled: true, target: 'webp', resizeEnabled: true, minWidth: 300, maxHeight: 200 };
  const plan = await preview([file], options);
  assert.ok(labels(plan.rows[0]).includes('Cannot resize'));
  assert.match(plan.rows[0].preview.warning, /aspect ratio/);
  assert.equal(plan.errors, 0); // Existing per-file processing behavior is preserved.
  const source = (await inspectFiles([file])).files;
  await fs.appendFile(file, 'changed');
  const stale = await inspector.inspect(await planBatch(source, { convertEnabled: true, target: 'webp' }));
  assert.match(stale.rows[0].preview.warning, /source changed/);
  const bad = path.join(directory, 'broken.png');
  await fs.writeFile(bad, 'invalid');
  const invalid = await preview([bad], { convertEnabled: true, target: 'webp', resizeEnabled: true, maxWidth: 20 });
  assert.ok(labels(invalid.rows[0]).includes('Dimensions unavailable'));
  assert.equal(invalid.rows[0].preview.pending, false);
  assert.deepEqual((await fs.readdir(directory)).sort(), ['broken.png', 'tall.png']);
});

test('disabled operations and unchanged names do not claim a rename, conversion or resize', () => {
  const row = { path: '/a.jpg', name: 'a.jpg', renamed: 'a.jpg', kind: 'image', extension: 'jpg', changed: false };
  assert.deepEqual(describeOperations(row, { ...DEFAULTS, target: '' }, { width: 10, height: 5 }).operations.map(item => item.label), ['No change']);
  const conversion = describeOperations({ ...row, renamed: 'a.webp' }, { ...DEFAULTS, target: 'webp' }, { width: 10, height: 5 });
  assert.ok(!conversion.operations.some(item => item.kind === 'rename'));
  assert.ok(conversion.operations.some(item => item.label === 'Size unchanged · 10 × 5 px'));
  const doc = describeOperations({ name: 'notes.md', renamed: 'notes.docx', kind: 'document', extension: 'md' }, { ...DEFAULTS, target: 'docx' });
  assert.equal(doc.pending, false);
  assert.deepEqual(doc.operations.map(item => item.label), ['MD → DOCX']);
  const same = describeOperations(row, { ...DEFAULTS, target: 'jpg', quality: 80 }, { width: 10, height: 5 });
  assert.equal(same.operations[0].label, 'Re-encode JPEG · 80%');
});

test('superseded preview requests resolve without overwriting the newest settings', async t => {
  const { directory, png, inspector } = await fixture(t);
  const vector = path.join(directory, 'slow.eps');
  await fs.writeFile(vector, '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 72 36\n{} loop\n');
  const slow = await planBatch((await inspectFiles([vector])).files, { convertEnabled: true, target: 'png' });
  const pending = inspector.inspect(slow);
  const file = await png('fast', 200, 100);
  const latest = await inspector.inspect(await planBatch((await inspectFiles([file])).files, { convertEnabled: true, target: 'webp', resizeEnabled: true, maxWidth: 80 }));
  assert.equal(await pending, null);
  assert.ok(labels(latest.rows[0]).includes('Downscale → 80 × 40 px'));
});
