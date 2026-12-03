// Runs against a packaged app without installing an Explorer registry entry.
// A separate user-data directory keeps the smoke test isolated from a user's app.
const { _electron: electron } = require('@playwright/test');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
(async () => {
  const directory = await fs.mkdtemp(path.join(root, '.test-artifacts/shell-'));
  const executable = path.resolve(root, 'dist/win-unpacked/batchhatch.exe');
  const userDataArg = '--user-data-dir=' + path.join(directory, 'profile');
  const files = ['first.txt', 'second.txt', 'third.txt'].map(name => path.join(directory, name));
  for (const file of files) await fs.writeFile(file, 'shell smoke test');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: executable, args: [userDataArg], env });
  try {
    await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.hide()));
    async function send(file) {
      const child = spawn(executable, [userDataArg, '--shell', file], { windowsHide: true, env, stdio: 'ignore' });
      await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
    }
    // Both events are part of a single Explorer selection.
    await Promise.all([send(files[0]), send(files[1])]);
    let batch;
    for (let attempt = 0; attempt < 40; attempt++) {
      for (const window of app.windows()) {
        if (await window.locator('.file-row').count() === 2) batch = window;
      }
      if (batch) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(batch, 'The two shell invocations should share one new batch window.');
    assert.equal(app.windows().length, 2, 'The existing window is preserved.');
    await new Promise(resolve => setTimeout(resolve, 1600));
    await send(files[2]);
    for (let attempt = 0; attempt < 40 && app.windows().length < 3; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(app.windows().length, 3, 'A later Explorer selection opens another window.');
    console.log('Shell integration smoke passed: multiple files group into one new window; later selections open another.');
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await app.close().catch(() => {});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
