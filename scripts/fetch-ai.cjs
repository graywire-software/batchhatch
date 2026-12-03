const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { AI_MODELS } = require('../src/core/ai-settings.cjs');
const root = path.resolve(__dirname, '..');
const digest = data => createHash('sha256').update(data).digest('hex');
(async () => {
  const directory = path.join(root, 'vendor/ai');
  if (Object.values(AI_MODELS).reduce((sum, model) => sum + model.bytes, 0) > 200_000_000) throw new Error('AI models exceed the 200 MB release budget.');
  await fs.mkdir(path.join(directory, 'runtime'), { recursive: true });
  for (const model of Object.values(AI_MODELS)) {
    const file = path.join(directory, model.file);
    const existing = await fs.readFile(file).catch(() => null);
    if (existing?.length === model.bytes && digest(existing) === model.sha256) continue;
    console.log(`Fetching ${model.name} (build time only)...`);
    const response = await fetch(model.url, { signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw new Error(`Model download failed: ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length !== model.bytes || digest(data) !== model.sha256) throw new Error(`${model.name}: model checksum mismatch. Do not ship unverified weights.`);
    await fs.writeFile(file + '.tmp', data);
    await fs.rename(file + '.tmp', file);
  }
  for (const file of process.argv.includes('--models-only') ? [] : ['ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) {
    await fs.copyFile(path.join(root, 'node_modules/onnxruntime-web/dist', file), path.join(directory, 'runtime', file));
  }
  await fs.writeFile(path.join(directory, 'models.json'), JSON.stringify(AI_MODELS, null, 2) + '\n');
  console.log('Bundled AI models verified (7,359,336 bytes total).');
})().catch(error => { console.error(error); process.exitCode = 1; });
