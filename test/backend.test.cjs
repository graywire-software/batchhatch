const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { BackendSession } = require('../src/backend/session.cjs');
const { DEFAULTS } = require('../src/core/model.cjs');
const { RENAME_DEFAULTS } = require('../src/core/rename.cjs');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-backend-'));
  const events = [];
  let nextEvent;
  const session = new BackendSession(event => { events.push(event); nextEvent?.(event); });
  t.after(async () => { await session.dispose(); await fs.rm(directory, { recursive: true, force: true }); });
  const complete = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Batch timed out.')), 30000);
    nextEvent = event => {
      if (event.type === 'complete' || event.type === 'failure') { clearTimeout(timer); nextEvent = null; if (event.type === 'failure') reject(new Error(event.error)); else resolve(event); }
    };
  });
  return { directory, session, events, complete };
}

test('backend readiness and rename preview do not load any converter runtime', async t => {
  const { directory, session } = await fixture(t);
  const input = path.join(directory, 'original.txt'); await fs.writeFile(input, 'unchanged');
  await session.request('add', { paths: [input] });
  await session.request('preview', { options: { ...DEFAULTS, find: 'original', replace: 'new' } });
  assert.equal(session.state().version, '0.6.1');
  const loaded = Object.keys(require.cache).filter(file => /(?:core[\\/](?:converters|engine|image-source|icons|ai-service)\.cjs|node_modules[\\/](?:sharp|electron|onnxruntime-web)[\\/])/.test(file));
  assert.deepEqual(loaded, []);
});

test('preview revision protects hatch and the shared engine preserves Unicode contents', async t => {
  const { directory, session, complete } = await fixture(t);
  const input = path.join(directory, 'café 日本語 🥚.txt'); await fs.writeFile(input, 'Keep these bytes.');
  const state = await session.request('add', { paths: [input, input] }); assert.equal(state.files.length, 1);
  const options = { ...DEFAULTS, renameMode: 'add', add: 'Project-$nn(14)$-', position: 'prefix' };
  const preview = await session.request('preview', { options });
  await assert.rejects(session.request('hatch', { options, revision: preview.revision - 1 }), /Refresh the preview/);
  await assert.rejects(session.request('hatch', { options: { ...options, add: 'different' }, revision: preview.revision }), /Refresh the preview/);
  const finished = complete(); await session.request('hatch', { options, revision: preview.revision });
  await assert.rejects(session.request('clear'), /Wait for this batch/);
  const event = await finished; assert.equal(event.result.results[0].status, 'done');
  const output = path.join(directory, 'Project-14-café 日本語 🥚.txt'); assert.equal(await fs.readFile(output, 'utf8'), 'Keep these bytes.');
  assert.equal(session.state().files[0].path, output);
  await assert.rejects(fs.stat(input), { code: 'ENOENT' });
});

test('collisions and changed sources are rejected without touching originals', async t => {
  const { directory, session, complete } = await fixture(t);
  const source = path.join(directory, 'source.txt'); const occupied = path.join(directory, 'occupied.txt');
  await fs.writeFile(source, 'original'); await fs.writeFile(occupied, 'keep destination');
  await session.request('add', { paths: [source] });
  const options = { ...DEFAULTS, find: 'source', replace: 'occupied' };
  const conflict = await session.request('preview', { options }); assert.equal(conflict.errors, 1);
  await assert.rejects(session.request('hatch', { options, revision: conflict.revision }), /conflicts/);
  options.replace = 'available'; const preview = await session.request('preview', { options });
  await fs.writeFile(source, 'changed after inspection');
  const finished = complete(); await session.request('hatch', { options, revision: preview.revision });
  await assert.rejects(finished, /source changed/);
  assert.equal(await fs.readFile(source, 'utf8'), 'changed after inspection'); assert.equal(await fs.readFile(occupied, 'utf8'), 'keep destination');
});

test('rename actions run in order in saved presets, preview and Hatch', async t => {
  const { directory, session, complete } = await fixture(t);
  const files = ['ImageA-DESKTOP.jpg', 'ImageA-MOBILE.jpg'].map(name => path.join(directory, name));
  await Promise.all(files.map(file => fs.writeFile(file, path.basename(file))));
  await session.request('add', { paths: files });
  const options = {
    ...DEFAULTS,
    renameMode: 'remove',
    removeCount: 5,
    additionalRenameActions: [
      { ...RENAME_DEFAULTS, find: 'A-DESKTOP', replace: 'A-D' },
      { ...RENAME_DEFAULTS, find: 'A-MOBILE', replace: 'A-M' }
    ]
  };
  const file = path.join(directory, 'chain.bhp');
  await session.request('save-preset', { path: file, options });
  const loaded = (await session.request('load-preset', { path: file })).options;
  assert.deepEqual(loaded, options);
  const disabled = await session.request('preview', { options: { ...loaded, renameEnabled: false } });
  assert.equal(disabled.changed, 0);
  const preview = await session.request('preview', { options: loaded });
  assert.deepEqual(preview.rows.map(row => row.renamed), ['A-D.jpg', 'A-M.jpg']);
  const finished = complete();
  await session.request('hatch', { options: loaded, revision: preview.revision });
  const event = await finished;
  assert.deepEqual(event.result.results.map(row => row.status), ['done', 'done']);
  for (const [index, row] of preview.rows.entries()) {
    assert.equal(await fs.readFile(row.output, 'utf8'), path.basename(files[index]));
    await assert.rejects(fs.stat(files[index]), { code: 'ENOENT' });
  }
});

test('native capabilities detect bundled tools and presets retain schema compatibility', async t => {
  const { directory, session } = await fixture(t);
  const source = path.join(directory, 'notes.md'); await fs.writeFile(source, '# Test'); await session.request('add', { paths: [source] });
  assert.equal(session.state().engines.ai, false); assert.equal(session.state().capabilities.targets.some(target => target.value === 'pdf'), session.engines.pdf);
  if (session.engines.pdf) await session.request('preview', { options: { ...DEFAULTS, convertEnabled: true, target: 'pdf' } });
  else await assert.rejects(session.request('preview', { options: { ...DEFAULTS, convertEnabled: true, target: 'pdf' } }), /PDF/);
  await assert.rejects(session.request('preview', { options: { ...DEFAULTS, resizeEnabled: true, upscale: 'ai-photo' } }), /AI helper/);
  const file = path.join(directory, 'saved.bhp'); const options = { ...DEFAULTS, renameMode: 'add', add: '$df(yyyy-MM-dd)$-$nn$' };
  await session.request('save-preset', { path: file, options }); assert.deepEqual((await session.request('load-preset', { path: file })).options, options);
  await fs.writeFile(file, '{bad json'); await assert.rejects(session.request('load-preset', { path: file }), /valid JSON/);
});

test('image preview, conversion and resize use the existing worker with originals intact', async t => {
  const { directory, session, complete } = await fixture(t);
  const sharp = require('sharp');
  const source = path.join(directory, 'source.png'); await sharp({ create: { width: 120, height: 80, channels: 4, background: '#ffa700' } }).png().toFile(source);
  const original = await fs.readFile(source); await session.request('add', { paths: [source] });
  const options = { ...DEFAULTS, renameEnabled: false, convertEnabled: true, target: 'webp', destination: 'folder', resizeEnabled: true, maxWidth: 60 };
  const preview = await session.request('preview', { options }); const details = await session.request('preview-details', { revision: preview.revision });
  assert.equal(details.rows[0].preview.source, '120 × 80 px');
  const finished = complete(); await session.request('hatch', { options, revision: preview.revision });
  const event = await finished; assert.equal(event.result.results[0].status, 'done');
  const metadata = await sharp(path.join(directory, 'hatched', 'source.webp')).metadata(); assert.equal(metadata.width, 60); assert.equal(metadata.height, 40);
  assert.deepEqual(await fs.readFile(source), original);
  assert.equal(await session.request('preview-details', { revision: preview.revision }), null);
});

test('cancel reaches the worker, leaves clean staging files, and permits a fresh batch', async t => {
  const { directory, session, complete } = await fixture(t);
  const files = await Promise.all(Array.from({ length: 120 }, async (_, index) => { const file = path.join(directory, `source-${index}.txt`); await fs.writeFile(file, 'keep'); return file; }));
  await session.request('add', { paths: files });
  const options = { ...DEFAULTS, find: 'source', replace: 'output' }; const preview = await session.request('preview', { options });
  const finished = complete(); await session.request('hatch', { options, revision: preview.revision }); await session.request('cancel'); const event = await finished;
  assert.equal(event.result.cancelled, true); assert.ok(event.result.results.some(row => row.status === 'cancelled'));
  assert.ok(!(await fs.readdir(directory)).some(name => name.startsWith('.batchhatch-')));
  await session.request('clear'); assert.equal(session.state().files.length, 0);
});

test('stdio protocol handles fragmented Unicode, malformed requests and orderly EOF', async t => {
  const child = spawn(process.execPath, [path.resolve(__dirname, '../src/backend/stdio.cjs')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => { child.stdin.end(); });
  let stderr = ''; child.stderr.on('data', data => { stderr += data; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  const ready = await next(); assert.equal(ready.type, 'ready'); assert.equal(ready.protocol, 1);
  child.stdin.write('not-json\n'); assert.match((await next()).error, /JSON|Unexpected token/);
  const bytes = Buffer.from(JSON.stringify({ id: 1, method: 'preview', params: { options: { ...DEFAULTS, add: '日本語 🥚' } } }) + '\n');
  for (let index = 0; index < bytes.length; index++) child.stdin.write(bytes.subarray(index, index + 1));
  const response = await next(); assert.equal(response.id, 1); assert.equal(response.result.options.add, '日本語 🥚');
  child.stdin.write(JSON.stringify({ id: 2, method: 'unknown' }) + '\n'); assert.match((await next()).error, /Unknown backend method/);
  const exited = once(child, 'exit'); child.stdin.end(); const [code] = await exited; assert.equal(code, 0, stderr);
});

test('oversized protocol input closes the private pipe and exits cleanly', { timeout: 10000 }, async t => {
  const child = spawn(process.execPath, [path.resolve(__dirname, '../src/backend/stdio.cjs')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => child.stdin.end());
  child.stdin.on('error', () => {}); // Expected if the peer rejects before the write completes.
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  assert.equal(JSON.parse((await lines.next()).value).type, 'ready');
  const exited = once(child, 'exit');
  child.stdin.write(Buffer.alloc(4 * 1024 * 1024 + 1, 0x61));
  assert.match(JSON.parse((await lines.next()).value).error, /exceeds 4 MB/);
  assert.equal((await exited)[0], 0);
});
