// Real Core ML integration tests. Run after build:mac on the target Mac.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { NativeAI } = require('../src/backend/native-ai.cjs');
const { BackendSession } = require('../src/backend/session.cjs');
const { AI_MODELS } = require('../src/core/ai-settings.cjs');
const { DEFAULTS } = require('../src/core/model.cjs');
const executable = process.env.BATCHHATCH_AI_EXECUTABLE || path.resolve(__dirname, '../.native-mac/batchhatch.app/Contents/Resources/ai/batchhatch-ai');
const root = path.resolve(__dirname, '../.test-artifacts/mac-native');
const helpers = [];
function helper(device, tile = 192) {
  process.env.BATCHHATCH_AI_DEVICE = device; process.env.BATCHHATCH_AI_TILE = String(tile);
  const instance = new NativeAI(executable); instance.start(); helpers.push(instance); return instance;
}
async function main() {
  const directory = await fs.mkdtemp((await fs.mkdir(root, { recursive: true }), path.join(root, 'ai-')));
  const measurements = [];
  assert.ok(Object.values(AI_MODELS).reduce((n, model) => n + model.bytes, 0) <= 200_000_000);
  assert.ok(Object.values(AI_MODELS).every(model => model.license === 'BSD-3-Clause'));
  const width = 213, height = 127;
  const pixels = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 3;
    pixels[at] = (x * 3 + y) % 256; pixels[at + 1] = (x ^ y) % 256; pixels[at + 2] = ((x / 13 | 0) % 2) * 255;
  }
  const cpu = helper('cpu'), full = helper('cpu', 512), gpu = helper('auto');
  for (const method of Object.keys(AI_MODELS)) {
    const task = { pixels: pixels.buffer, width, height, method };
    const start = performance.now(); const reference = await cpu.upscale(task);
    assert.equal(reference.provider, 'Core ML · CPU'); assert.equal(reference.width, width * 4); assert.equal(reference.height, height * 4);
    const whole = await full.upscale(task);
    const a = new Uint8Array(reference.pixels), b = new Uint8Array(whole.pixels);
    let seamMax = 0; for (let i = 0; i < a.length; i++) seamMax = Math.max(seamMax, Math.abs(a[i] - b[i]));
    assert.ok(seamMax <= 1, `${method}: tiled vs whole image differ by ${seamMax}`);
    const accelerated = await gpu.upscale(task); assert.equal(accelerated.provider, 'Core ML · automatic');
    const c = new Uint8Array(accelerated.pixels); let max = 0, total = 0;
    for (let i = 0; i < a.length; i++) { const difference = Math.abs(a[i] - c[i]); max = Math.max(max, difference); total += difference; }
    assert.ok(max <= 3 && total / a.length < 0.2, `${method}: automatic/CPU drift ${max}/${total / a.length}`);
    await sharp(Buffer.from(c), { raw: { width: accelerated.width, height: accelerated.height, channels: 3 } }).png().toFile(path.join(directory, method + '.png'));
    measurements.push({ method, provider: accelerated.provider, maxByteError: max, meanByteError: total / a.length, tiledVsWholeMax: seamMax, testMs: performance.now() - start });
    console.log('PASS: Core ML automatic/CPU inference and seam parity', measurements.at(-1));
  }
  // Exercise the failure transition, including actual CPU inference afterward.
  process.env.BATCHHATCH_AI_TEST_FAIL_ACCELERATION = '1';
  const fallback = helper('auto'); delete process.env.BATCHHATCH_AI_TEST_FAIL_ACCELERATION;
  const transitions = [];
  const recovered = await fallback.upscale({ pixels: pixels.buffer, width, height, method: 'ai-cartoon' }, detail => transitions.push(detail));
  assert.equal(recovered.provider, 'Core ML · CPU'); assert.ok(transitions.some(detail => detail.includes('unavailable; trying')));
  console.log('PASS: automatic selection recovers from failed acceleration using CPU.');
  helpers.forEach(ai => ai.dispose());
  process.env.BATCHHATCH_AI_EXECUTABLE = executable; process.env.BATCHHATCH_AI_DEVICE = 'cpu'; delete process.env.BATCHHATCH_AI_TILE;
  const source = path.join(directory, 'transparent.png');
  const rgba = Buffer.alloc(8 * 5 * 4);
  for (let i = 0; i < 40; i++) { rgba[i * 4] = i * 5; rgba[i * 4 + 1] = 150; rgba[i * 4 + 2] = 50; rgba[i * 4 + 3] = i * 6; }
  await sharp(rgba, { raw: { width: 8, height: 5, channels: 4 } }).png().toFile(source);
  const original = await fs.readFile(source);
  let complete, fail, cancelOnProgress = false; const events = [];
  const session = new BackendSession(event => {
    events.push(event);
    if (cancelOnProgress && event.type === 'progress' && /AI upscaling/.test(event.progress.detail || '')) { cancelOnProgress = false; void session.request('cancel'); }
    if (event.type === 'complete') complete?.(event.result);
    if (event.type === 'failure') fail?.(new Error(event.error));
  });
  async function hatch(options) {
    const preview = await session.request('preview', { options });
    const finished = new Promise((resolve, reject) => { complete = resolve; fail = reject; });
    await session.request('hatch', { options, revision: preview.revision }); return finished;
  }
  try {
    assert.equal(session.state().engines.ai, true); assert.equal(session.ai, undefined);
    await session.request('add', { paths: [source] });
    const options = { ...DEFAULTS, renameEnabled: false, resizeEnabled: true, minWidth: 80, upscale: 'ai-cartoon' };
    const result = await hatch(options); assert.equal(result.results[0].status, 'done');
    const output = path.join(directory, 'hatched/transparent.png');
    const metadata = await sharp(output).metadata(); assert.equal(metadata.width, 80); assert.equal(metadata.height, 50); assert.equal(metadata.hasAlpha, true);
    const expectedAlpha = await sharp(source).extractChannel('alpha').resize(80, 50, { kernel: 'cubic' }).raw().toBuffer();
    const actualAlpha = await sharp(output).extractChannel('alpha').raw().toBuffer(); assert.deepEqual(actualAlpha, expectedAlpha);
    assert.deepEqual(await fs.readFile(source), original);
    console.log('PASS: native backend, two AI passes, exact target dimensions, transparency and source preservation.');
    cancelOnProgress = true;
    await fs.mkdir(path.join(directory, 'cancelled'));
    const cancelled = await hatch({ ...options, minWidth: 300, resizeDestination: 'custom', resizeOutputDirectory: path.join(directory, 'cancelled') });
    assert.equal(cancelled.cancelled, true); assert.ok(cancelled.results.some(row => row.status === 'cancelled'));
    assert.deepEqual(await fs.readdir(path.join(directory, 'cancelled')), []); assert.deepEqual(await fs.readFile(source), original);
    assert.equal(session.ai.child, null);
    console.log('PASS: cancellation stops native inference and leaves no partial output.');
    const retry = await hatch({ ...options, minWidth: 40, resizeDestination: 'custom', resizeOutputDirectory: path.join(directory, 'cancelled') });
    assert.equal(retry.results[0].status, 'done');
    console.log('PASS: a new AI batch succeeds after cancellation.');
  } finally { await session.dispose(); }
  await fs.writeFile(path.join(directory, 'results.json'), JSON.stringify(measurements, null, 2));
  console.log(`Core ML integration tests passed. Artifacts: ${directory}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => helpers.forEach(ai => ai.dispose()));
