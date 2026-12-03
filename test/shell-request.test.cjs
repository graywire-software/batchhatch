const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { requestToken, readShellRequest } = require('../src/core/shell-request.cjs');
async function fixture(t, data) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-request-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const token = randomUUID(), file = path.join(directory, token + '.json');
  await fs.writeFile(file, typeof data === 'string' ? data : JSON.stringify(data));
  return { token, file, directory };
}
const envelope = files => ({ format: 'batchhatch-shell-selection', version: 1, files });
test('Explorer requests preserve large Unicode selections and are consumed exactly once', async t => {
  const files = Array.from({ length: 250 }, (_, i) => path.resolve(`space & café 🥚 ${i}.txt`));
  const { token, file, directory } = await fixture(t, envelope(files));
  assert.equal(requestToken(['app.exe', `--shell-request=${token}`]), token);
  assert.deepEqual(await readShellRequest(token, directory), files);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  await assert.rejects(readShellRequest(token, directory), { code: 'ENOENT' });
});
test('Explorer token traversal cannot read or remove unrelated files', async t => {
  const { file, directory } = await fixture(t, 'untouched');
  for (const token of ['', '../outside', '..\\outside', file]) await assert.rejects(readShellRequest(token, directory), /Invalid Explorer/);
  assert.equal(await fs.readFile(file, 'utf8'), 'untouched');
});
test('Explorer requests reject malformed data and invalid selections', async t => {
  for (const data of ['not json', envelope([]), envelope(['relative.txt']), envelope([path.resolve('nul') + '\0']), envelope(Array(10001).fill(path.resolve('file.txt'))), { ...envelope([path.resolve('file.txt')]), version: 2 }]) {
    const { token, file, directory } = await fixture(t, data);
    await assert.rejects(readShellRequest(token, directory));
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  }
});
test('Expired and oversized Explorer requests are rejected and cleaned up', async t => {
  for (const expired of [true, false]) {
    const { token, file, directory } = await fixture(t, envelope([path.resolve('file.txt')]));
    if (expired) { const old = new Date(Date.now() - 11 * 60 * 1000); await fs.utimes(file, old, old); }
    else await fs.writeFile(file, Buffer.alloc(8 * 1024 * 1024 + 1));
    await assert.rejects(readShellRequest(token, directory), /too large or has expired/);
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  }
});
test('A directory masquerading as an Explorer request is never removed', async t => {
  const { token, file, directory } = await fixture(t, '');
  await fs.unlink(file); await fs.mkdir(file);
  await assert.rejects(readShellRequest(token, directory), /not a regular file/);
  assert.ok((await fs.stat(file)).isDirectory());
});
