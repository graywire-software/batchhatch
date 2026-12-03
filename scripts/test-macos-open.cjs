// Exercise the Launch Services route used by drops onto an app/Dock icon.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const plist = require('plist');
const root = path.resolve(__dirname, '..');
const app = process.env.BATCHHATCH_APP || path.join(root, '.native-mac/batchhatch.app');
const executable = path.join(app, 'Contents/MacOS/batchhatch');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const normalize = files => files.map(file => file.normalize('NFC')).sort();
(async () => {
  const parent = path.join(root, '.test-artifacts/mac-native'); await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'open-'));
  const invoke = path.join(directory, 'open-documents'), service = path.join(directory, 'service-control');
  await run('xcrun', ['clang', '-fobjc-arc', '-framework', 'AppKit', '-framework', 'CoreServices', path.join(root, 'test/macos-open-documents.m'), '-o', invoke]);
  await run('xcrun', ['clang', '-fobjc-arc', '-framework', 'AppKit', '-framework', 'CoreServices', path.join(root, 'test/macos-service.m'), '-o', service]);
  const running = async () => JSON.parse((await run(service, ['--running', executable])).stdout);
  assert.equal((await running()).length, 0, 'Close this test build before running open-document tests.');
  const info = plist.parse(await fs.readFile(path.join(app, 'Contents/Info.plist'), 'utf8'));
  assert.ok(info.CFBundleDocumentTypes.some(type => type.CFBundleTypeRole === 'Editor' && type.LSHandlerRank === 'Alternate' && type.LSItemContentTypes.includes('public.data')));
  const cold = ['café 日本語 🥚.txt', 'no extension', 'quote " dollar $ backtick `.batchhatch-test-unknown'].map(name => path.join(directory, name));
  const warm = [path.join(directory, 'image & space.png')];
  const again = [path.join(directory, '-another selection.txt')];
  for (const file of [...cold, ...again]) await fs.writeFile(file, 'Original dropped file bytes');
  const sharp = require(path.join(app, 'Contents/Resources/backend/node_modules/sharp'));
  await sharp({ create: { width: 12, height: 8, channels: 3, background: '#ffa700' } }).png().toFile(warm[0]);
  const originals = await Promise.all([...cold, ...warm, ...again].map(file => fs.readFile(file)));
  const checkpoint = name => path.join(directory, name + '.json');
  const script = path.join(directory, 'script.json');
  await fs.writeFile(script, JSON.stringify({ actions: [
    { action: 'await-batches', paths: [cold] }, { action: 'checkpoint', path: checkpoint('cold') },
    { action: 'await-batches', paths: [cold, warm] }, { action: 'checkpoint', path: checkpoint('warm') },
    { action: 'close-windows' }, { action: 'checkpoint', path: checkpoint('closed') },
    { action: 'await-batches', paths: [again] }, { action: 'checkpoint', path: checkpoint('reopened') }
  ] }));
  async function waitFor(file) {
    for (let i = 0; i < 300; i++) {
      const bytes = await fs.readFile(file, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
      if (bytes) return JSON.parse(bytes);
      const failure = await fs.readFile(script + '.result.json', 'utf8').then(JSON.parse).catch(() => null);
      if (failure?.passed === false) throw Error(failure.error);
      await delay(100);
    }
    throw Error('Timed out waiting for ' + file);
  }
  try {
    await run(invoke, ['--accepts', app, ...cold, ...warm, ...again]);
    const pid = Number((await run(invoke, ['--cold', app, script, ...cold], { timeout: 35000 })).stdout.trim());
    const first = await waitFor(checkpoint('cold'));
    assert.equal(first.pid, pid); assert.equal(first.batches.length, 1);
    assert.deepEqual(normalize(first.batches[0]), normalize(cold));
    assert.equal(Number((await run(invoke, ['--warm', app, ...warm], { timeout: 35000 })).stdout.trim()), pid);
    const second = await waitFor(checkpoint('warm'));
    assert.deepEqual(second.batches.map(normalize), [cold, warm].map(normalize));
    assert.deepEqual((await waitFor(checkpoint('closed'))).batches, []);
    assert.equal(Number((await run(invoke, ['--warm', app, ...again], { timeout: 35000 })).stdout.trim()), pid);
    const third = await waitFor(checkpoint('reopened'));
    assert.deepEqual(third.batches.map(normalize), [again].map(normalize));
    assert.equal((await waitFor(script + '.result.json')).passed, true);
    for (const [index, file] of [...cold, ...warm, ...again].entries()) assert.deepEqual(await fs.readFile(file), originals[index]);
    await fs.writeFile(path.join(directory, 'results.json'), JSON.stringify({ passed: true, cold: first, warm: second, reopened: third }, null, 2));
    console.log(`PASS: Launch Services accepts regular/unknown/extensionless files; real open-documents events import one cold-launch batch, preserve it on a warm drop, reopen after all windows close, and leave originals unchanged. Evidence: ${directory}`);
  } finally {
    await run(service, ['--quit', executable]).catch(() => {});
    const installed = '/Applications/batchhatch.app/Contents/Resources/finder/batchhatch.service/Contents/MacOS/batchhatch-finder';
    await run(installed, ['--refresh']).catch(() => {});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
