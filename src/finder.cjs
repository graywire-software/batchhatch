const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const legacyService = path.join(os.homedir(), 'Library/Services/batchhatch.service');
const legacyConfig = path.join(os.homedir(), 'Library/Application Support/batchhatch/finder-service.json');
let bundledService;
function configure(directory) {
  const candidate = directory && path.join(directory, 'batchhatch.service');
  bundledService = candidate && syncFs.existsSync(path.join(candidate, 'Contents/MacOS/batchhatch-finder')) ? candidate : null;
}
async function removeLegacyService() {
  const stat = await fs.lstat(legacyService).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (stat) {
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Another item already uses the old batchhatch Finder service path.');
    const info = await fs.readFile(path.join(legacyService, 'Contents/Info.plist'), 'utf8');
    if (!info.includes('<string>com.batchhatch.finder</string>')) throw new Error('Another service already uses the old batchhatch Finder service path.');
    await fs.rm(legacyService, { recursive: true });
  }
  await fs.rm(legacyConfig, { force: true });
}
async function enable() {
  if (!bundledService) throw new Error('Use the packaged Mac app to refresh Finder integration.');
  // The bundled provider is discovered automatically and locates its enclosing
  // app. Retire the old copied service, which depended on a saved app path.
  await removeLegacyService();
  await run(path.join(bundledService, 'Contents/MacOS/batchhatch-finder'), ['--refresh'], { timeout: 15000 });
}
async function disable() {
  throw new Error('Hide Add to batch in System Settings → Keyboard → Keyboard Shortcuts → Services.');
}
async function status() {
  return { enabled: !!bundledService, mode: bundledService ? 'bundled' : 'unavailable', native: !!bundledService };
}
module.exports = { configure, enable, disable, status };
