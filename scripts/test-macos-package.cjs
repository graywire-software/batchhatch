const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const app = process.env.BATCHHATCH_APP || path.join(root, '.native-mac/batchhatch.app');
const resources = path.join(app, 'Contents/Resources'), backend = path.join(resources, 'backend');
const node = path.join(resources, 'runtime/node');
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: 'inherit', ...options });
(async () => {
  run('codesign', ['--verify', '--deep', '--strict', app]);
  for (const name of ['electron', 'onnxruntime-web', 'onnxruntime-node']) await assert.rejects(fs.access(path.join(backend, 'node_modules', name)));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-package-'));
  try {
    for (const name of ['src', 'node_modules', 'vendor']) await fs.symlink(path.join(backend, name), path.join(directory, name));
    await fs.copyFile(path.join(backend, 'package.json'), path.join(directory, 'package.json'));
    await fs.mkdir(path.join(directory, 'test'));
    // ai.test.cjs includes the retained Electron tiler, deliberately absent from
    // the native payload. Native AI has its own real Core ML integration suite.
    const tests = (await fs.readdir(path.join(root, 'test'))).filter(file => file.endsWith('.test.cjs') && file !== 'ai.test.cjs');
    for (const name of tests) await fs.copyFile(path.join(root, 'test', name), path.join(directory, 'test', name));
    const env = { ...process.env, PATH: '/usr/bin:/bin' }; delete env.NODE_PATH;
    run(node, ['--test', ...tests.map(name => path.join(directory, 'test', name))], { cwd: directory, env });
    // Generate a real Apple HEIC fixture, then decode it using only shipped tools.
    const sharp = require(path.join(backend, 'node_modules/sharp'));
    const { executeBatch } = require(path.join(backend, 'src/core/engine.cjs'));
    const { inspectFiles, DEFAULTS } = require(path.join(backend, 'src/core/model.cjs'));
    const jpeg = path.join(directory, 'image.jpg'), heic = path.join(directory, 'image.heic');
    await sharp({ create: { width: 48, height: 32, channels: 3, background: '#ffa700' } }).jpeg().toFile(jpeg);
    run('/usr/bin/sips', ['-s', 'format', 'heic', jpeg, '--out', heic]);
    const original = await fs.readFile(heic);
    const result = await executeBatch((await inspectFiles([heic])).files, { ...DEFAULTS, renameEnabled: false, convertEnabled: true, target: 'png' });
    assert.equal(result.results[0].status, 'done', JSON.stringify(result));
    const metadata = await sharp(result.results[0].output).metadata(); assert.equal(metadata.width, 48); assert.equal(metadata.height, 32);
    assert.deepEqual(await fs.readFile(heic), original);
    run(node, [path.join(root, 'scripts/test-native-pdf.cjs'), backend], { env });
    console.log('PASS: signed standalone package, shared backend tests with bundled Node/dependencies, real HEIC, all native PDF inputs, and no Electron/ONNX runtime payload.');
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
