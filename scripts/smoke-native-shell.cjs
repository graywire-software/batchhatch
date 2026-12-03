// Packaged app cold/warm selection delivery; does not register with Explorer.
const { _electron: electron, expect } = require('@playwright/test');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { requestDirectory } = require('../src/core/shell-request.cjs');
const root = path.resolve(__dirname, '..');
(async () => {
  const directory = await fs.mkdtemp(path.join(root, '.test-artifacts/native-shell-'));
  const executable = process.env.BATCHHATCH_EXECUTABLE || path.join(root, 'dist/win-unpacked/batchhatch.exe');
  const userDataArg = '--user-data-dir=' + path.join(directory, 'profile');
  const files = Array.from({ length: 250 }, (_, i) => path.join(directory, `café & selected ${i}.txt`));
  for (const file of files) await fs.writeFile(file, 'native shell smoke');
  const requests = requestDirectory(); await fs.mkdir(requests, { recursive: true });
  async function request(selection) {
    const token = randomUUID();
    await fs.writeFile(path.join(requests, token + '.json'), JSON.stringify({ format: 'batchhatch-shell-selection', version: 1, files: selection }));
    return '--shell-request=' + token;
  }
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const firstRequest = await request(files);
  const app = await electron.launch({ executablePath: executable, args: [userDataArg, firstRequest], env });
  try {
    const first = await app.firstWindow();
    await expect(first.locator('.file-row')).toHaveCount(250);
    assert.equal(app.windows().length, 1, 'Cold start opens one populated window');
    assert.deepEqual((await first.evaluate(() => window.batchhatch.state())).files.map(file => file.path).sort(), [...files].sort());
    await app.evaluate(({ BrowserWindow, app }) => {
      BrowserWindow.getAllWindows().forEach(window => window.hide());
      app.on('browser-window-created', (_event, window) => window.once('ready-to-show', () => window.hide()));
    });
    async function send(selection) {
      const arg = await request(selection);
      const child = spawn(executable, [userDataArg, arg], { env, windowsHide: true, stdio: 'ignore' });
      await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', code => code ? reject(new Error(`Second launch failed: ${code}`)) : resolve()); });
      return arg;
    }
    // Independent selections sent together must never be merged by a timer.
    const sent = await Promise.all([send([files[0], files[1]]), send([files[2]])]);
    await expect.poll(() => app.windows().length).toBe(3);
    const states = await Promise.all(app.windows().map(window => window.evaluate(() => window.batchhatch.state())));
    assert.deepEqual(states.map(state => state.files.length).sort((a,b) => a-b), [1,2,250]);
    for (const arg of [firstRequest, ...sent]) await assert.rejects(fs.stat(path.join(requests, arg.slice('--shell-request='.length) + '.json')), { code: 'ENOENT' });
    for (const file of files) assert.equal(await fs.readFile(file, 'utf8'), 'native shell smoke');
    console.log('Native packaged handoff passed: 250 files on cold launch; concurrent selections open separate windows; originals preserved; requests cleaned.');
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await app.close().catch(() => {});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
