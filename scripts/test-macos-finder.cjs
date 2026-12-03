// Real NSPerformService dispatch to the packaged native app; restores registration.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const root = path.resolve(__dirname, '..');
const app = process.env.BATCHHATCH_APP || path.join(root, '.native-mac/batchhatch.app');
const executable = path.join(app, 'Contents/MacOS/batchhatch');
const service = path.join(app, 'Contents/Resources/finder/batchhatch.service');
const provider = path.join(service, 'Contents/MacOS/batchhatch-finder');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(callback, description) {
  for (let i = 0; i < 300; i++) { if (await callback()) return; await delay(100); }
  throw Error('Timed out: ' + description);
}
(async () => {
  const parent = path.join(root, '.test-artifacts/mac-native'); await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'finder-'));
  const invoke = path.join(directory, 'invoke-service');
  await run('xcrun', ['clang', '-fobjc-arc', '-framework', 'AppKit', '-framework', 'CoreServices', path.join(root, 'test/macos-service.m'), '-o', invoke]);
  const running = async () => JSON.parse((await run(invoke, ['--running', executable])).stdout);
  assert.equal((await running()).length, 0, 'Close this test build before running Finder tests.');
  const legacy = path.join(os.homedir(), 'Library/Services/batchhatch.service');
  const config = path.join(os.homedir(), 'Library/Application Support/batchhatch/finder-service.json');
  const oldConfig = await fs.readFile(config).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  const oldService = await fs.lstat(legacy).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  if (oldService) {
    assert.ok(oldService.isDirectory() && !oldService.isSymbolicLink());
    assert.match(await fs.readFile(path.join(legacy, 'Contents/Info.plist'), 'utf8'), /com\.batchhatch\.finder/);
    await fs.cp(legacy, path.join(directory, 'previous.service'), { recursive: true });
  }
  const files = ['space & punctuation.txt', 'café 日本語 🥚.txt', 'quote " dollar $ backtick `.txt', '-leading.txt'].map(name => path.join(directory, name));
  for (const file of files) await fs.writeFile(file, 'Original Finder bytes');
  const reportPrefix = path.join(directory, 'delivery');
  const reports = async () => (await fs.readdir(directory)).filter(file => /^delivery-\d+\.json$/.test(file));
  let serviceProcess;
  try {
    if (oldService) await fs.rm(legacy, { recursive: true });
    if (oldConfig) await fs.rm(config);
    await run(provider, ['--refresh']);
    assert.equal((await run(provider, ['--app-path'])).stdout.trim(), app);
    await run('codesign', ['--verify', '--deep', '--strict', app]);
    // Own the registered provider so its diagnostic environment is private to
    // this test, rather than changing launchctl or the user's service settings.
    serviceProcess = spawn(provider, [], { env: { ...process.env, BATCHHATCH_TEST_REPORT: reportPrefix, PATH: '/usr/bin:/bin' }, stdio: 'ignore' });
    await delay(800);
    await run(invoke, files, { timeout: 20000 });
    await until(async () => (await running()).length === 1 && (await reports()).length === 1, 'cold launch and complete native import');
    let report = JSON.parse(await fs.readFile(path.join(directory, (await reports())[0])));
    assert.deepEqual(report.paths.map(p => p.normalize('NFC')), files.map(p => p.normalize('NFC')));
    assert.equal(report.notice, '');
    const firstPid = report.pid;
    await run(invoke, files, { timeout: 20000 });
    await until(async () => (await running()).length === 2 && (await reports()).length === 2, 'repeat selection in independent batch');
    const many = Array.from({ length: 250 }, (_, index) => path.join(directory, `selection-${index}.txt`));
    for (const file of many) await fs.writeFile(file, 'Original Finder bytes');
    await run(invoke, ['--legacy', ...many], { timeout: 20000 });
    await until(async () => (await running()).length === 3 && (await reports()).length === 3, '250 legacy filenames');
    const deliveries = await Promise.all((await reports()).map(async name => JSON.parse(await fs.readFile(path.join(directory, name)))));
    assert.deepEqual(deliveries.find(item => item.paths.length === 250).paths, many);
    process.kill(firstPid, 'SIGTERM');
    await until(async () => (await running()).length === 2, 'other batches survive first process closing');
    for (const file of [...files, ...many]) assert.equal(await fs.readFile(file, 'utf8'), 'Original Finder bytes');
    await run(invoke, ['--quit', executable]);
    await until(async () => (await running()).length === 0, 'native batches exit');
    // A normal launch retires only the old batchhatch sidecar implementation.
    await fs.mkdir(path.dirname(legacy), { recursive: true });
    await fs.cp(service, legacy, { recursive: true });
    await fs.writeFile(config, JSON.stringify({ appPath: '/missing/old-batchhatch.app' }));
    const normal = spawn(executable, [], { env: { ...process.env, PATH: '/usr/bin:/bin' }, stdio: 'ignore' });
    await until(async () => !(await fs.access(legacy).then(() => true, () => false)) && !(await fs.access(config).then(() => true, () => false)), 'legacy cleanup');
    await run(invoke, ['--quit', executable]);
    await until(async () => (await running()).length === 0, 'normal app exit');
    console.log(`PASS: real macOS Services cold launch without configuration, repeated independent batches, Unicode/punctuation, 250-file legacy selection, source preservation, close independence, and upgrade cleanup. Evidence: ${directory}`);
    await fs.writeFile(path.join(directory, 'results.json'), JSON.stringify({ passed: true, deliveries }, null, 2));
  } finally {
    serviceProcess?.kill();
    await run(invoke, ['--quit', executable]).catch(() => {});
    await fs.rm(legacy, { recursive: true, force: true }); await fs.rm(config, { force: true });
    if (oldService) await fs.cp(path.join(directory, 'previous.service'), legacy, { recursive: true });
    if (oldConfig) await fs.writeFile(config, oldConfig, { mode: 0o600 });
    const installed = '/Applications/batchhatch.app/Contents/Resources/finder/batchhatch.service';
    const restore = oldService ? legacy : await fs.access(installed).then(() => installed, () => service);
    await run(invoke, ['--register', restore]);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
