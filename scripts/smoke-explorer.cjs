// Requires a test installation and trusted identity package. Operates only on a
// named test Explorer window; closes only the app instance launched by this test.
const { _electron: electron, expect } = require('@playwright/test');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const assert = require('node:assert/strict');
const run = promisify(execFile);
const root = path.resolve(__dirname, '..');
const executable = process.env.BATCHHATCH_EXECUTABLE || path.join(process.env.LOCALAPPDATA, 'batchhatch-install-test/batchhatch.exe');
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
async function menu(action) {
  // Package registration is synchronous, Explorer refresh is asynchronous.
  for (let attempt=0;;attempt++) {
    try {
      const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts/test-explorer.ps1'), '-Action', action], { windowsHide: true, timeout: 30000 });
      console.log(result.stdout.trim()); return;
    } catch (error) {
      if (!['Inspect','Absent'].includes(action) || attempt>=3) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
}
(async () => {
  const app = await electron.launch({ executablePath: executable, env });
  try {
    const first = await app.firstWindow();
    const firstWindow = await app.browserWindow(first);
    const state = await first.evaluate(() => window.batchhatch.state());
    assert.equal(state.integration, true); assert.equal(state.integrationMode, 'native'); assert.equal(state.nativeIntegration, true);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.hide()));
    await menu('Invoke');
    await expect.poll(() => app.windows().length).toBe(2);
    const batch = app.windows().find(window => window !== first);
    await expect(batch.locator('.file-row')).toHaveCount(2);
    const paths = (await batch.evaluate(() => window.batchhatch.state())).files.map(file => path.basename(file.path)).sort();
    assert.deepEqual(paths, ['one.txt', 'two.md']);
    assert.equal((await first.evaluate(() => window.batchhatch.state())).files.length, 0);
    console.log('Real Explorer menu activation passed: two selected files open together, existing batch preserved.');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.hide()));
    await firstWindow.evaluate(window => window.show());
    await first.locator('#help').click();
    await expect(first.locator('#integration-title')).toHaveText('Windows 11 context menu');
    await first.locator('#toggle-integration').click();
    await expect(first.locator('#toggle-integration')).toHaveText('Enable Windows 11 menu');
    assert.equal((await first.evaluate(() => window.batchhatch.state())).integration, false);
    await firstWindow.evaluate(window => window.hide());
    await menu('Absent');
    await firstWindow.evaluate(window => window.show());
    await first.locator('#toggle-integration').click();
    await expect(first.locator('#toggle-integration')).toHaveText('Remove Explorer shortcut');
    assert.equal((await first.evaluate(() => window.batchhatch.state())).integration, true);
    await firstWindow.evaluate(window => window.hide());
    await menu('Inspect');
    console.log('Help button disable/re-enable passed against real Explorer and package registration.');
  } finally {
    await menu('Close').catch(() => {});
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await app.close().catch(() => {});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
