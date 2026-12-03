const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { aiPasses } = require('../src/core/ai-settings.cjs');
const { executeBatch } = require('../src/core/engine.cjs');
const { inspectFiles, planBatch, DEFAULTS } = require('../src/core/model.cjs');
const { describeOperations } = require('../src/core/operation-preview.cjs');
sharp.cache(false);
test('overlapping tiles cover every output pixel exactly once, including short edges and odd sizes', async () => {
  const { tiles, tensorInput, stitch } = await import('../src/ai/tiles.mjs');
  for (const [width, height] of [[1, 1], [17, 11], [240, 241], [256, 256], [257, 263], [480, 481], [513, 275]]) {
    const source = Buffer.from(Array.from({ length: width * height * 3 }, (_, i) => i % 256));
    const output = new Uint8Array(width * height * 2 * 2 * 3), counts = new Uint8Array(width * height);
    for (const tile of tiles(width, height)) {
      const input = tensorInput(source, width, height, tile, true);
      assert.equal(input.w % 2, 0); assert.equal(input.h % 2, 0);
      const prediction = new Float32Array(input.w * input.h * 4 * 3);
      for (let c = 0; c < 3; c++) for (let y = 0; y < input.h * 2; y++) for (let x = 0; x < input.w * 2; x++) prediction[c * input.w * input.h * 4 + y * input.w * 2 + x] = input.data[c * input.w * input.h + Math.floor(y / 2) * input.w + Math.floor(x / 2)];
      stitch(output, width * 2, prediction, input.w, input.h, tile, 2);
      for (let y = tile.top; y < tile.h - tile.bottom; y++) for (let x = tile.left; x < tile.w - tile.right; x++) counts[(tile.y + y) * width + tile.x + x]++;
    }
    assert.ok(counts.every(count => count === 1), `${width}x${height} coverage`);
    for (let y = 0; y < height * 2; y++) for (let x = 0; x < width * 2; x++) for (let c = 0; c < 3; c++) assert.equal(output[(y * width * 2 + x) * 3 + c], source[(Math.floor(y / 2) * width + Math.floor(x / 2)) * 3 + c]);
  }
});
test('AI plans native passes to cover arbitrary limits and rejects excessive intermediate images', () => {
  assert.deepEqual(aiPasses(20, 10, 60, 30, 'ai-photo'), [{ width: 80, height: 40 }]);
  assert.deepEqual(aiPasses(20, 10, 60, 30, 'ai-cartoon'), [{ width: 80, height: 40 }]);
  assert.deepEqual(aiPasses(20, 10, 100, 50, 'ai-cartoon'), [{ width: 80, height: 40 }, { width: 320, height: 160 }]);
  assert.deepEqual(aiPasses(20, 10, 20, 10, 'ai-photo'), []);
  assert.throws(() => aiPasses(4000, 3000, 5000, 3750, 'ai-photo'), /100 megapixel intermediate/);
});
test('AI previews appear only on files actually upscaled and show the exact final dimensions', () => {
  const row = { name: 'photo.png', renamed: 'photo.png', extension: 'png', kind: 'image', changed: true };
  const options = { ...DEFAULTS, resizeEnabled: true, minWidth: 70, maxWidth: 200, upscale: 'ai-photo' };
  const small = describeOperations(row, options, { width: 31, height: 21 });
  assert.ok(small.operations.some(item => item.label === 'AI Photo'));
  assert.deepEqual(small.output, { width: 70, height: 47 });
  for (const width of [100, 300]) assert.ok(!describeOperations(row, options, { width, height: width / 2 }).operations.some(item => item.kind === 'ai'));
  const large = describeOperations(row, { ...options, minWidth: 5000, maxWidth: 0 }, { width: 4000, height: 3000 });
  assert.match(large.warning, /intermediate/);
});
test('AI failure and cancellation leave originals and output folders free of partial images', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-ai-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'photo.png');
  await sharp({ create: { width: 20, height: 10, channels: 3, background: 'gold' } }).png().toFile(source);
  const original = await fs.readFile(source), files = (await inspectFiles([source])).files;
  const options = { renameEnabled: false, resizeEnabled: true, minWidth: 40, upscale: 'ai-photo' };
  const failed = await executeBatch(files, options, { upscaleAI: async () => { throw new Error('Test GPU failure'); } });
  assert.equal(failed.results[0].status, 'error');
  const abort = new AbortController();
  const cancelled = await executeBatch(files, options, { signal: abort.signal, upscaleAI: async () => { abort.abort(); throw new Error('Cancelled'); } });
  assert.equal(cancelled.results[0].status, 'cancelled');
  assert.deepEqual(await fs.readFile(source), original);
  assert.deepEqual(await fs.readdir(path.join(directory, 'hatched')), []);
});
