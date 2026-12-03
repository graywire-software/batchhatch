const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const KEY = 'HKCU\\Software\\Classes\\*\\shell\\batchhatch';
const path = require('node:path');
const fs = require('node:fs');
let nativeRoot;
function configure(directory) {
  if (process.platform === 'darwin') { require('./finder.cjs').configure(directory); return; }
  nativeRoot = directory && fs.existsSync(path.join(directory, 'register-shell.ps1')) ? directory : null;
}
async function nativeAction(action) {
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  try {
    const result = await run(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', path.join(nativeRoot, 'register-shell.ps1'), '-Action', action, '-InstallRoot', path.resolve(nativeRoot, '../..')], { windowsHide: true, timeout: 120000 });
    return action === 'Status' ? JSON.parse(result.stdout.trim()) : result.stdout.trim();
  } catch (error) { throw new Error(error.stdout?.trim() || error.message); }
}
async function enable(executable) {
  if (process.platform === 'darwin') return require('./finder.cjs').enable(executable);
  if (process.platform !== 'win32') throw new Error('Explorer integration is available on Windows. Finder integration is planned for the macOS build.');
  if (nativeRoot) { await nativeAction('Register'); await removeClassic(); return; }
  const values = [
    [KEY, '/ve', '/d', 'Add to batch'],
    [KEY, '/v', 'Icon', '/d', `"${executable}",0`],
    [KEY, '/v', 'MultiSelectModel', '/d', 'Player'],
    [KEY + '\\command', '/ve', '/d', `"${executable}" --shell "%1"`]
  ];
  for (const args of values) await run('reg.exe', ['add', ...args, '/t', 'REG_SZ', '/f'], { windowsHide: true });
}
async function disable() {
  if (process.platform === 'darwin') return require('./finder.cjs').disable();
  if (process.platform !== 'win32') return;
  if (nativeRoot) await nativeAction('Unregister');
  await removeClassic();
}
async function removeClassic() {
  try { await run('reg.exe', ['delete', KEY, '/f'], { windowsHide: true }); }
  catch (error) { if (await classicInstalled()) throw error; }
}
async function classicInstalled() {
  if (process.platform !== 'win32') return false;
  try { await run('reg.exe', ['query', KEY], { windowsHide: true }); return true; }
  catch { return false; }
}
async function status() {
  if (process.platform === 'darwin') return require('./finder.cjs').status();
  if (!nativeRoot) return { enabled: await classicInstalled(), mode: 'classic', native: false };
  try {
    const result = await nativeAction('Status');
    return { enabled: result.enabled, mode: result.enabled ? 'native' : await classicInstalled() ? 'classic' : 'disabled', native: true };
  } catch { return { enabled: false, mode: 'unavailable', native: true }; }
}
async function installed() { return (await status()).enabled; }
module.exports = { enable, disable, installed, status, configure };
