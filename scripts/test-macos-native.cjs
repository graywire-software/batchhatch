const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const root = path.resolve(__dirname, '..');
const app = process.env.BATCHHATCH_APP || path.join(root, '.native-mac/batchhatch.app');
const backend = path.join(app, 'Contents/Resources/backend');
const sharp = require(path.join(backend, 'node_modules/sharp'));
const { DEFAULTS } = require(path.join(backend, 'src/core/model.cjs'));
(async () => {
  const parent = path.join(root, '.test-artifacts/mac-native'); await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'ui-'));
  const a = path.join(directory, 'café 日本語 🥚.txt'), b = path.join(directory, 'second & file.txt');
  await fs.writeFile(a, 'Original A'); await fs.writeFile(b, 'Original B');
  const image = path.join(directory, 'transparent.png');
  const rgba = Buffer.alloc(24 * 16 * 4);
  for (let i = 0; i < 24 * 16; i++) { rgba[i * 4] = i % 256; rgba[i * 4 + 1] = 167; rgba[i * 4 + 2] = 30; rgba[i * 4 + 3] = i % 256; }
  await sharp(rgba, { raw: { width: 24, height: 16, channels: 4 } }).png().toFile(image);
  const document = path.join(directory, 'document.md'); await fs.writeFile(document, '# Native Mac PDF\n\nA **SwiftUI** batch.');
  const preset = path.join(directory, 'shared.bhp');
  const options = settings => ({ action: 'settings', options: { ...DEFAULTS, ...settings } });
  const renamed = [path.join(directory, 'Hatch-01-' + path.basename(a)), path.join(directory, 'Hatch-02-' + path.basename(b))];
  const actions = [
    { action: 'appearance', value: 'light' },
    { action: 'screenshot', path: path.join(directory, 'empty-light.png') },
    { action: 'appearance', value: 'dark' },
    { action: 'screenshot', path: path.join(directory, 'empty.png') },
    { action: 'add', paths: [a, b, a] }, { action: 'assert', count: 2, canHatch: false },
    options({ renameMode: 'add', add: 'Hatch-$nn$-', position: 'prefix' }),
    { action: 'assert', canHatch: true, exports: renamed.map(file => path.basename(file)) },
    { action: 'save', path: preset }, { action: 'screenshot', path: path.join(directory, 'rename.png') },
    { action: 'hatch' },
    options({ renameMode: 'replace', find: 'Hatch-', replace: 'Done-' }), { action: 'hatch' },
    { action: 'clear' }, { action: 'new' },
    { action: 'add', paths: [image] },
    options({ renameEnabled: false, convertEnabled: true, target: 'webp', destination: 'folder' }), { action: 'hatch' },
    options({ renameEnabled: false, resizeEnabled: true, minWidth: 48, upscale: 'cubic' }), { action: 'hatch' },
    options({ renameEnabled: true, renameMode: 'add', add: 'AI-', convertEnabled: true, target: 'png', destination: 'folder', resizeEnabled: true, minWidth: 72, upscale: 'ai-cartoon' }),
    { action: 'screenshot', path: path.join(directory, 'ai-preview.png') },
    // Reproduce expanded glass cards scrolling past the native title bar/footer.
    { action: 'notice', text: 'Review the files in the batch.' },
    { action: 'scroll-settings', offset: 190 },
    { action: 'screenshot', path: path.join(directory, 'scrolled-dark.png') },
    { action: 'appearance', value: 'light' },
    { action: 'screenshot', path: path.join(directory, 'scrolled-light.png') },
    { action: 'window-size', width: 960, height: 700 },
    { action: 'scroll-settings' },
    { action: 'screenshot', path: path.join(directory, 'small-bottom.png') },
    { action: 'scroll-settings', offset: 0 },
    { action: 'screenshot', path: path.join(directory, 'small-top.png') },
    { action: 'window-size', width: 1200, height: 850 },
    { action: 'appearance', value: 'dark' }, { action: 'notice', text: '' },
    { action: 'hatch' },
    { action: 'screenshot', path: path.join(directory, 'ai-complete.png') },
    { action: 'clear' }, { action: 'add', paths: [document] },
    options({ renameEnabled: false, convertEnabled: true, target: 'pdf', destination: 'folder' }), { action: 'hatch' },
    // Existing PDF blocks another write, preserving both input and output.
    options({ renameEnabled: false, convertEnabled: true, target: 'pdf', destination: 'folder' }), { action: 'assert', canHatch: false },
    { action: 'clear' }, { action: 'load', path: preset },
    { action: 'add', paths: [image] }, { action: 'assert', exports: ['Hatch-01-transparent.png'], canHatch: true },
    { action: 'remove', paths: [image] }, { action: 'assert', count: 0 },
    { action: 'help' }, { action: 'screenshot', path: path.join(directory, 'help.png') }
  ];
  const script = path.join(directory, 'script.json'); await fs.writeFile(script, JSON.stringify({ actions }));
  const env = { ...process.env, PATH: '/usr/bin:/bin' }; delete env.BATCHHATCH_NODE; delete env.BATCHHATCH_BACKEND_ROOT; delete env.BATCHHATCH_AI_EXECUTABLE;
  const executable = path.join(app, 'Contents/MacOS/batchhatch');
  try { await run(executable, [`--test-script=${script}`], { env, timeout: 240000, maxBuffer: 4 * 1024 * 1024 }); }
  catch (error) { console.error(await fs.readFile(script + '.result.json', 'utf8').catch(() => error.stderr)); throw error; }
  assert.equal(JSON.parse(await fs.readFile(script + '.result.json')).passed, true);
  for (const [file, expected] of [[a, 'Original A'], [b, 'Original B']]) {
    const index = file === a ? '01' : '02'; assert.equal(await fs.readFile(path.join(directory, `Done-${index}-${path.basename(file)}`), 'utf8'), expected);
    await assert.rejects(fs.access(file));
  }
  assert.equal((await sharp(path.join(directory, 'hatched/transparent.webp')).metadata()).format, 'webp');
  const resized = await sharp(path.join(directory, 'hatched/transparent.png')).metadata(); assert.equal(resized.width, 48); assert.equal(resized.height, 32);
  const ai = await sharp(path.join(directory, 'hatched/AI-transparent.png')).metadata(); assert.equal(ai.width, 72); assert.equal(ai.height, 48); assert.equal(ai.hasAlpha, true);
  assert.deepEqual(await sharp(image).raw().toBuffer(), rgba);
  assert.equal((await fs.readFile(path.join(directory, 'hatched/document.pdf'))).subarray(0, 5).toString(), '%PDF-');
  const missing = path.join(directory, 'missing.json'); await fs.writeFile(missing, JSON.stringify({ expectMissingBackend: true }));
  await run(executable, [`--test-script=${missing}`], { env: { ...env, BATCHHATCH_NODE: path.join(directory, 'missing-node') }, timeout: 30000 });
  assert.equal(JSON.parse(await fs.readFile(missing + '.result.json')).passed, true);
  console.log(`PASS: SwiftUI app, Unicode/dedup import, consecutive renames, presets, independent batches, WebP, resize, Core ML, PDF, collision protection, Help, and missing-backend UI. PATH contains no Node or Python. Evidence: ${directory}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
