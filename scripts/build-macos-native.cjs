// Build on a local Mac volume via local-mac.sh; no Electron runtime is packaged.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const plist = require('plist');
const sharp = require('sharp');
const root = path.resolve(__dirname, '..');
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: root, stdio: 'inherit', ...options });
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const copy = (from, to) => fs.cp(from, to, { recursive: true });
async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}
async function files(directory) {
  const result = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await files(full));
    else if (entry.isFile()) result.push(full);
  }
  return result;
}
async function officialNode(directory) {
  const name = `node-${process.version}-darwin-${process.arch}`;
  const archive = path.join(directory, name + '.tar.gz');
  await fs.mkdir(directory, { recursive: true });
  const checksums = (await download(`https://nodejs.org/dist/${process.version}/SHASUMS256.txt`)).toString();
  const expected = checksums.split('\n').find(line => line.endsWith(`  ${name}.tar.gz`))?.split(/\s+/)[0];
  if (!expected) throw Error('Missing official Node checksum.');
  let bytes = await fs.readFile(archive).catch(() => null);
  if (!bytes || hash(bytes) !== expected) { bytes = await download(`https://nodejs.org/dist/${process.version}/${name}.tar.gz`); if (hash(bytes) !== expected) throw Error('Node archive checksum mismatch.'); await fs.writeFile(archive, bytes); }
  run('tar', ['-xzf', archive, '-C', directory]);
  return path.join(directory, name);
}
(async () => {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch)) throw Error('Build on an Apple Silicon or Intel Mac.');
  const version = require('../package.json').version, arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const work = path.join(root, '.native-mac'), app = path.join(work, 'batchhatch.app');
  const contents = path.join(app, 'Contents'), resources = path.join(contents, 'Resources'), backend = path.join(resources, 'backend');
  await fs.rm(app, { recursive: true, force: true });
  for (const directory of ['MacOS', 'Resources/art', 'Resources/runtime', 'Resources/ai', 'Resources/backend']) await fs.mkdir(path.join(contents, directory), { recursive: true });
  for (const script of ['fetch-pandoc.cjs', 'fetch-typst.cjs', 'fetch-ai.cjs', 'build-finder.cjs']) run(process.execPath, [path.join(root, 'scripts', script), ...(script === 'fetch-ai.cjs' ? ['--models-only'] : [])]);
  const coreml = path.join(root, 'vendor/coreml');
  let provenance = await fs.readFile(path.join(coreml, 'provenance.json'), 'utf8').then(JSON.parse).catch(() => null);
  const catalog = require('../src/core/ai-settings.cjs').AI_MODELS;
  let valid = !!provenance && provenance.version === 1;
  if (valid) for (const [method, model] of Object.entries(catalog)) {
    const converted = provenance.models[method];
    if (converted?.source?.sha256 !== model.sha256) { valid = false; break; }
    for (const [file, expected] of Object.entries(converted.files)) {
      if (hash(await fs.readFile(path.join(coreml, converted.package, file)).catch(() => Buffer.alloc(0))) !== expected) valid = false;
    }
  }
  if (!valid) {
    const python = process.env.BATCHHATCH_COREML_PYTHON || path.join(require('node:os').homedir(), 'Library/Caches/batchhatch-coreml-tools/bin/python');
    run(python, [path.join(root, 'scripts/convert-coreml.py')]);
  }
  for (const [name, sources] of [
    ['batchhatch', ['BackendClient', 'BatchModel', 'BatchView', 'Application', 'NativeSmoke']],
    ['batchhatch-ai', ['CoreMLUpscaler']]
  ]) {
    run('xcrun', ['swiftc', '-swift-version', '5', '-O', '-parse-as-library', '-target', `${arch}-apple-macos13.0`, ...sources.map(file => path.join(root, 'native/macos', file + '.swift')), '-o', path.join(name === 'batchhatch' ? path.join(contents, 'MacOS') : path.join(resources, 'ai'), name)]);
  }
  const manifest = {};
  for (const method of Object.keys(catalog)) {
    run('xcrun', ['coremlcompiler', 'compile', path.join(coreml, method + '.mlpackage'), path.join(resources, 'ai')]);
    const compiled = path.join(resources, 'ai', method + '.mlmodelc');
    manifest[method] = Object.fromEntries(await Promise.all((await files(compiled)).map(async file => [path.relative(compiled, file), hash(await fs.readFile(file))])));
  }
  await fs.writeFile(path.join(resources, 'ai/compiled-models.json'), JSON.stringify(manifest, null, 2));
  await copy(path.join(coreml, 'provenance.json'), path.join(resources, 'ai/provenance.json'));
  for (const folder of ['src/backend', 'src/core']) await copy(path.join(root, folder), path.join(backend, folder));
  for (const file of ['src/worker.cjs', 'src/preview-worker.cjs']) await copy(path.join(root, file), path.join(backend, file));
  await fs.writeFile(path.join(backend, 'package.json'), JSON.stringify({ name: 'batchhatch', version, private: true }));
  const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json')));
  for (const [relative, metadata] of Object.entries(lock.packages)) {
    if (!relative || metadata.dev || /(?:^|\/)node_modules\/onnxruntime-(web|common)(?:\/|$)/.test(relative)) continue;
    const source = path.join(root, relative);
    const installed = await fs.readFile(path.join(source, 'package.json'), 'utf8').then(JSON.parse).catch(error => { if (metadata.optional && error.code === 'ENOENT') return null; throw error; });
    if (!installed) continue;
    if (installed.version !== metadata.version) throw Error(`Reinstall dependencies: ${relative} differs from the lockfile.`);
    await fs.cp(source, path.join(backend, relative), { recursive: true, filter: name => name === source || path.basename(name) !== 'node_modules' });
  }
  for (const tool of ['pandoc', 'typst']) await copy(path.join(root, 'vendor', tool), path.join(backend, 'vendor', tool));
  await copy(path.join(root, 'vendor/finder'), path.join(resources, 'finder'));
  const node = await officialNode(path.join(work, 'downloads'));
  await copy(path.join(node, 'bin/node'), path.join(resources, 'runtime/node'));
  await fs.chmod(path.join(resources, 'runtime/node'), 0o755);
  await copy(path.join(node, 'LICENSE'), path.join(resources, 'Node-LICENSE.txt'));
  // Render the shared artwork at Retina resolution for native UI.
  for (const name of ['rename', 'convert', 'resize', 'presets', 'nest']) {
    await sharp(path.join(root, 'assets', name + '.svg'), { density: 288 }).png().toFile(path.join(resources, 'art', name + '.png'));
  }
  await sharp(path.join(root, 'assets/egg-yolk.svg'), { density: 288 }).png().toFile(path.join(resources, 'art/egg-yolk.png'));
  // Compile the user's layered Icon Composer artwork. actool emits the Liquid
  // Glass asset catalog plus an ICNS fallback for pre-26 macOS releases.
  const iconName = 'batchhatch-icon-composer';
  const iconInfoFile = path.join(work, 'icon-info.plist');
  run('xcrun', ['actool', '--compile', resources, '--output-format', 'human-readable-text',
    '--platform', 'macosx', '--minimum-deployment-target', '13.0', '--app-icon', iconName,
    '--output-partial-info-plist', iconInfoFile, path.join(root, 'assets/mac', iconName + '.icon')]);
  const iconInfo = plist.parse(await fs.readFile(iconInfoFile, 'utf8'));
  if (iconInfo.CFBundleIconName !== iconName || !iconInfo.CFBundleIconFile) throw Error('The custom Mac icon did not compile.');
  await fs.access(path.join(resources, 'Assets.car'));
  await fs.access(path.join(resources, iconInfo.CFBundleIconFile + '.icns'));
  // Generate platform notices in the local staging checkout only.
  run(process.execPath, [path.join(root, 'scripts/licenses.cjs')]);
  await copy(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(resources, 'THIRD_PARTY_NOTICES.md'));
  await copy(path.join(root, 'LICENSE'), path.join(resources, 'LICENSE'));
  await copy(path.join(root, 'licenses'), path.join(resources, 'licenses'));
  await fs.writeFile(path.join(contents, 'Info.plist'), plist.build({
    CFBundleIdentifier: 'com.batchhatch.app', CFBundleName: 'batchhatch', CFBundleDisplayName: 'batchhatch', CFBundleExecutable: 'batchhatch',
    CFBundlePackageType: 'APPL', CFBundleShortVersionString: version, CFBundleVersion: version,
    CFBundleIconFile: iconInfo.CFBundleIconFile, CFBundleIconName: iconInfo.CFBundleIconName,
    // Launch Services uses this declaration to accept Finder/Dock icon drops,
    // including before the first launch. Any regular file can be renamed.
    CFBundleDocumentTypes: [{
      CFBundleTypeName: 'Batch files', CFBundleTypeRole: 'Editor',
      LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.data', 'public.content'],
      CFBundleTypeExtensions: ['*']
    }],
    LSMinimumSystemVersion: '13.0', NSHighResolutionCapable: true, NSPrincipalClass: 'NSApplication',
    LSApplicationCategoryType: 'public.app-category.utilities', NSSupportsAutomaticGraphicsSwitching: true,
    NSHumanReadableCopyright: 'batchhatch'
  }));
  // Sign inside-out, including Node native addons and their bundled dylibs.
  const candidates = await files(resources);
  for (const file of candidates) {
    if (!/\.(node|dylib|so)$/.test(file) && !['node', 'ffmpeg', 'pandoc', 'typst', 'batchhatch-ai', 'batchhatch-finder'].includes(path.basename(file))) continue;
    const type = execFileSync('/usr/bin/file', ['-b', file], { encoding: 'utf8' });
    if (type.includes('Mach-O')) run('codesign', ['--force', '--sign', '-', file]);
  }
  run('codesign', ['--force', '--sign', '-', path.join(resources, 'finder/batchhatch.service')]);
  run('codesign', ['--force', '--sign', '-', app]);
  run('codesign', ['--verify', '--deep', '--strict', app]);
  run(path.join(resources, 'runtime/node'), ['-e', "require('sharp'); require('@resvg/resvg-js'); const fs=require('fs'); if(!fs.existsSync(require('ffmpeg-static'))) throw Error('FFmpeg missing');"], { cwd: backend, env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME } });
  console.log(`Native macOS app ready: ${app}`);
  if (process.argv.includes('--launch')) run('open', ['-n', app]);
})().catch(error => { console.error(error); process.exitCode = 1; });
