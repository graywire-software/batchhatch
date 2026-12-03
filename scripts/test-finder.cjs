// Exercises the bundled provider as Finder discovers it, before first-run setup.
// Restores any legacy service/configuration and never changes source files.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const { _electron: electron, expect } = require('@playwright/test');
const finder = require('../src/finder.cjs');
const { requestDirectory } = require('../src/core/shell-request.cjs');
const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(callback, description) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) { if (await callback()) return; await delay(200); }
  throw new Error(`Timed out: ${description}`);
}
(async () => {
  if (process.platform !== 'darwin') throw new Error('Finder integration tests require macOS.');
  const executable = process.env.BATCHHATCH_EXECUTABLE || path.join(root, `dist/mac${process.arch === 'arm64' ? '-arm64' : ''}/batchhatch.app/Contents/MacOS/batchhatch`);
  const appBundle = path.resolve(executable, '../../..');
  const resources = path.join(appBundle, 'Contents/Resources/finder');
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-finder-test-'));
  const invoke = path.join(fixture, 'invoke-service');
  await run('xcrun', ['clang', '-fobjc-arc', '-framework', 'AppKit', '-framework', 'CoreServices', path.join(root, 'test/macos-service.m'), '-o', invoke]);
  const running = async () => JSON.parse((await run(invoke, ['--running', executable])).stdout);
  assert.equal((await running()).length, 0, 'Close this test build before running test:finder.');
  const service = path.join(os.homedir(), 'Library/Services/batchhatch.service');
  const config = path.join(os.homedir(), 'Library/Application Support/batchhatch/finder-service.json');
  const previousConfig = await fs.readFile(config).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  const previousService = await fs.lstat(service).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  if (previousService) {
    assert.ok(previousService.isDirectory() && !previousService.isSymbolicLink());
    assert.match(await fs.readFile(path.join(service, 'Contents/Info.plist'), 'utf8'), /com\.batchhatch\.finder/);
    await fs.cp(service, path.join(fixture, 'previous.service'), { recursive: true });
  }
  const names = ['space & punctuation.txt', 'café 日本語 🥚.txt', 'quote " dollar $ backtick `.txt', '-leading.txt'];
  const files = names.map(name => path.join(fixture, name));
  for (const file of files) await fs.writeFile(file, 'original bytes');
  let app;
  finder.configure(resources);
  try {
    // Do not enable through the app or create a saved app path: those steps
    // masked the original fresh-install failure. Register only the bundle.
    if (previousService) await fs.rm(service, { recursive: true });
    if (previousConfig) await fs.rm(config);
    await run(path.join(resources, 'batchhatch.service/Contents/MacOS/batchhatch-finder'), ['--refresh']);
    assert.equal((await run(path.join(resources, 'batchhatch.service/Contents/MacOS/batchhatch-finder'), ['--app-path'], { timeout: 10000 })).stdout.trim(), appBundle);
    assert.equal((await finder.status()).enabled, true);
    await run('codesign', ['--verify', '--deep', '--strict', path.join(resources, 'batchhatch.service')]);
    // Launch through the OS service with the app completely closed.
    const pendingBefore = new Set(await fs.readdir(requestDirectory()).catch(() => []));
    await run(invoke, files, { timeout: 20000 });
    await until(async () => (await running()).length === 1, 'cold app launch');
    await until(async () => !(await fs.readdir(requestDirectory())).some(name => !pendingBefore.has(name)), 'cold request consumption');
    console.log('Bundled Services launches the closed app without first-run setup, a copied service or saved app path.');
    await run(invoke, ['--quit', executable]);
    await until(async () => (await running()).length === 0, 'cold app exit');
    // Reproduce an upgrade from the old sidecar-based implementation. A normal
    // launch must retire only batchhatch's old service and stale configuration.
    await fs.mkdir(path.dirname(service), { recursive: true });
    await fs.cp(path.join(resources, 'batchhatch.service'), service, { recursive: true });
    await fs.writeFile(config, JSON.stringify({ appPath: path.join(fixture, 'missing.app') }), { mode: 0o600 });
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ executablePath: executable, args: [], env });
    assert.equal(await app.evaluate(({ app }) => app.getVersion()), require('../package.json').version);
    const initial = await app.firstWindow();
    await initial.waitForSelector('#help');
    await until(async () => !(await fs.access(service).then(() => true, () => false)) && !(await fs.access(config).then(() => true, () => false)), 'legacy service cleanup on normal launch');
    await initial.locator('#help').click();
    await expect(initial.locator('#toggle-integration')).toHaveText('Refresh Finder service');
    await expect(initial.locator('#integration-description')).toContainText('No first-run setup is needed');
    await initial.locator('#toggle-integration').click();
    await expect(initial.locator('#toggle-integration')).toBeEnabled();
    assert.equal((await finder.status()).mode, 'bundled');
    await assert.rejects(fs.access(config), { code: 'ENOENT' });
    await assert.rejects(fs.access(service), { code: 'ENOENT' });
    await initial.locator('#close-about').click();
    let opened = app.waitForEvent('window');
    await run(invoke, files, { timeout: 20000 });
    const selection = await opened;
    await expect(selection.locator('.file-row')).toHaveCount(files.length);
    // NSURL/APFS can return canonically equivalent decomposed filenames.
    await expect.poll(async () => (await selection.locator('.file-cell:not(.renamed) .file-name').allTextContents()).map(name => name.normalize('NFC'))).toEqual(names.map(name => name.normalize('NFC')));
    const many = Array.from({ length: 250 }, (_, index) => path.join(fixture, `large-selection-${index}.txt`));
    for (const file of many) await fs.writeFile(file, 'original bytes');
    opened = app.waitForEvent('window');
    await run(invoke, ['--legacy', ...many], { timeout: 20000 });
    const large = await opened;
    await expect(large.locator('.file-row')).toHaveCount(many.length, { timeout: 20000 });
    assert.equal(app.windows().length, 3, 'Each service invocation opens its own batch');
    for (const file of [...files, ...many]) assert.equal(await fs.readFile(file, 'utf8'), 'original bytes');
    console.log('Bundled Services preserves Unicode/punctuation and 250-file selections in separate windows; upgrade cleanup and Help refresh work without creating configuration.');
  } finally {
    if (app) { await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); await app.close().catch(() => {}); }
    await run(invoke, ['--quit', executable]).catch(() => {});
    await fs.rm(service, { recursive: true, force: true });
    await fs.rm(config, { force: true });
    if (previousService) await fs.cp(path.join(fixture, 'previous.service'), service, { recursive: true });
    if (previousConfig) await fs.writeFile(config, previousConfig, { mode: 0o600 });
    // Do not leave macOS pointing at a test build when an installed copy exists.
    const installed = '/Applications/batchhatch.app/Contents/Resources/finder/batchhatch.service';
    const restore = previousService ? service : await fs.access(installed).then(() => installed, () => path.join(resources, 'batchhatch.service'));
    await run(path.join(resources, 'batchhatch.service/Contents/MacOS/batchhatch-finder'), ['--refresh']);
    await run(invoke, ['--register', restore]);
    await fs.rm(fixture, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
