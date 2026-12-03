// Package the published WinUI application with an offline Node conversion backend.
// electron-builder supplies NSIS packaging only; no Electron runtime is included.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const work = path.join(root, '.native-release');
const payload = path.join(work, 'app');
async function copy(from, to) { await fs.cp(from, to, { recursive: true }); }
async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}
(async () => {
  // Only our fixed staging directory is ever cleaned.
  await fs.rm(work, { recursive: true, force: true });
  await fs.mkdir(work, { recursive: true });
  await copy(path.join(root, 'dist/windows-native'), payload);
  await fs.rm(path.join(payload, 'backend.json'));
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
  await fs.writeFile(path.join(payload, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, private: true }));
  await copy(path.join(root, 'src/backend'), path.join(payload, 'src/backend'));
  await copy(path.join(root, 'src/core'), path.join(payload, 'src/core'));
  await copy(path.join(root, 'src/worker.cjs'), path.join(payload, 'src/worker.cjs'));
  await copy(path.join(root, 'src/preview-worker.cjs'), path.join(payload, 'src/preview-worker.cjs'));
  let count = 0;
  for (const [relative, metadata] of Object.entries(lock.packages)) {
    if (!relative || metadata.dev || /(?:^|\/)node_modules\/onnxruntime-(web|common)(?:\/|$)/.test(relative)) continue;
    const source = path.join(root, relative);
    let installed;
    try { installed = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' && metadata.optional) continue; throw error; }
    if (installed.version !== metadata.version) throw new Error(`Reinstall dependencies: ${relative} differs from the lockfile.`);
    await fs.cp(source, path.join(payload, relative), { recursive: true, filter: name => name === source || path.basename(name) !== 'node_modules' });
    count++;
  }
  execFileSync(process.execPath, [path.join(root, 'scripts/fetch-pandoc.cjs')], { cwd: root, stdio: 'inherit', windowsHide: true });
  await copy(path.join(root, 'vendor/pandoc'), path.join(payload, 'vendor/pandoc'));
  execFileSync(process.execPath, [path.join(root, 'scripts/fetch-typst.cjs')], { cwd: root, stdio: 'inherit', windowsHide: true });
  await copy(path.join(root, 'vendor/typst'), path.join(payload, 'vendor/typst'));
  await copy(path.join(root, 'vendor/shell'), path.join(payload, 'resources/shell'));
  await copy(path.join(root, 'scripts/configure-native-shell.ps1'), path.join(payload, 'resources/shell/configure-native-shell.ps1'));
  await copy(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(payload, 'THIRD_PARTY_NOTICES.md'));
  await copy(path.join(root, 'LICENSE'), path.join(payload, 'LICENSE'));
  await copy(path.join(root, 'licenses/upstream'), path.join(payload, 'licenses/upstream'));
  await fs.mkdir(path.join(payload, 'runtime'), { recursive: true });
  const nodeVersion = process.version;
  const nodeBytes = await fs.readFile(process.execPath);
  const hashes = await download(`https://nodejs.org/dist/${nodeVersion}/SHASUMS256.txt`);
  const expected = hashes.split('\n').find(line => line.trim().endsWith(' win-x64/node.exe'))?.trim().split(/\s+/)[0];
  if (!expected || crypto.createHash('sha256').update(nodeBytes).digest('hex') !== expected) throw new Error('Installed Node is not the official Windows x64 binary.');
  await fs.writeFile(path.join(payload, 'runtime/node.exe'), nodeBytes);
  await fs.writeFile(path.join(payload, 'licenses/Node-LICENSE.txt'), await download(`https://raw.githubusercontent.com/nodejs/node/${nodeVersion}/LICENSE`));
  // Exercise native addons and tool resolution using only the bundled runtime.
  execFileSync(path.join(payload, 'runtime/node.exe'), ['-e', "require('sharp'); require('@resvg/resvg-js'); const fs=require('fs'); if(!fs.existsSync(require('ffmpeg-static'))) throw Error('FFmpeg missing');"], { cwd: payload, stdio: 'inherit', windowsHide: true });
  console.log(`Prepared standalone WinUI payload with Node ${nodeVersion} and ${count} production packages.`);
  const config = {
    extends: null, appId: 'com.batchhatch.native', productName: 'batchhatch', executableName: 'Batchhatch',
    directories: { output: path.join(work, 'artifacts'), buildResources: path.join(root, 'assets') },
    npmRebuild: false, publish: null,
    win: { icon: path.join(root, 'assets/windows/icon.ico'), signAndEditExecutable: false },
    nsis: { oneClick: false, perMachine: false, allowElevation: false, packElevateHelper: false, allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true, differentialPackage: false, include: path.join(root, 'scripts/native-installer.nsh'), artifactName: 'batchhatch-${version}-setup.exe' },
    // In pinned electron-builder 26.15.3, true selects per-launch $PLUGINSDIR.
    // false generates one directory per build, shared by every running instance.
    portable: { artifactName: 'batchhatch-${version}-portable.exe', unpackDirName: true }
  };
  const configFile = path.join(work, 'builder.json');
  await fs.writeFile(configFile, JSON.stringify(config, null, 2));
  execFileSync(process.execPath, [path.join(root, 'node_modules/electron-builder/out/cli/cli.js'), '--prepackaged', payload, '--win', 'nsis', 'portable', '--x64', '--config', configFile, '--publish', 'never'], { cwd: root, stdio: 'inherit', windowsHide: true });
  const names = [`batchhatch-${pkg.version}-portable.exe`, `batchhatch-${pkg.version}-setup.exe`];
  const checksums = [];
  for (const name of names) {
    const bytes = await fs.readFile(path.join(work, 'artifacts', name));
    checksums.push(`${crypto.createHash('sha256').update(bytes).digest('hex')}  ${name}`);
  }
  await fs.writeFile(path.join(work, 'artifacts/SHA256SUMS.txt'), checksums.join('\n') + '\n');
  console.log(`Release artifacts: ${path.join(work, 'artifacts')}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
