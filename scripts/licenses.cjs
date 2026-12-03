const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'licenses/upstream');
async function read(file) { try { return await fs.readFile(file, 'utf8'); } catch { return null; } }
async function licenseFiles(directory, depth = 0) {
  const found = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory() && depth < 3) found.push(...await licenseFiles(full, depth + 1));
    else if (entry.isFile() && /^(licen[cs]e|copying|copyright|notice)(?:[._-]|$)/i.test(entry.name) && !/\.html$/i.test(entry.name)) found.push(full);
  }
  return found;
}
async function copy(source, destination) {
  const data = await fs.readFile(source);
  await fs.writeFile(path.join(output, destination), data);
}
function replaceSection(text, name, content) {
  const start = `<!-- ${name}:START -->`;
  const end = `<!-- ${name}:END -->`;
  if (!text.includes(start) || !text.includes(end)) throw new Error(`Third-party notices marker missing: ${name}`);
  return text.slice(0, text.indexOf(start) + start.length) + '\n' + content + '\n' + text.slice(text.indexOf(end));
}
(async () => {
  await fs.mkdir(output, { recursive: true });
  const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
  const inventory = new Map();
  const notices = [];
  const missing = [];
  for (const [relative, metadata] of Object.entries(lock.packages)) {
    if (!relative || !metadata.version) continue;
    const name = relative.split('node_modules/').at(-1);
    const id = `${name}@${metadata.version}`;
    if (inventory.has(id)) continue;
    const directory = path.join(root, relative);
    const packageText = await read(path.join(directory, 'package.json'));
    const pkg = packageText ? JSON.parse(packageText) : null;
    const license = pkg?.license || metadata.license || (pkg?.licenses ? pkg.licenses.map(item => item.type).join(' OR ') : 'Not declared by upstream');
    inventory.set(id, { name, version: metadata.version, license: typeof license === 'string' ? license : license.type, use: name === 'electron' ? 'Runtime / build' : metadata.dev ? 'Build / test' : metadata.optional ? 'Runtime (optional/platform)' : 'Runtime' });
    if (!pkg) continue;
    const files = await licenseFiles(directory);
    notices.push(`## ${id}`, '', `Declared license: ${typeof license === 'string' ? license : license.type}`, '', `Package: https://www.npmjs.com/package/${name}/v/${metadata.version}`, '');
    if (!files.length) { missing.push(id); notices.push('No separate license file was present in the published npm package. Consult the package metadata and upstream source.', ''); }
    for (const file of files) {
      const text = await fs.readFile(file, 'utf8');
      notices.push(`### ${path.relative(directory, file).replaceAll('\\', '/')}`, '', '````text', text.trim(), '````', '');
    }
  }
  const binaries = [
    ['node_modules/electron/dist/LICENSE', 'electron-LICENSE.txt'],
    ['node_modules/electron/dist/LICENSES.chromium.html', 'electron-LICENSES.chromium.html'],
    [`node_modules/ffmpeg-static/ffmpeg${process.platform === 'win32' ? '.exe' : ''}.LICENSE`, 'ffmpeg-binary-LICENSE.txt'],
    [`node_modules/ffmpeg-static/ffmpeg${process.platform === 'win32' ? '.exe' : ''}.README`, 'ffmpeg-binary-README.txt'],
    ['node_modules/libheif-js/libheif/LICENSE', 'libheif-embedded-LICENSE.txt'],
    ['node_modules/@resvg/resvg-js/LICENSE', 'resvg-js-MPL-2.0.txt'],
    ['node_modules/@jspawn/ghostscript-wasm/LICENSE', 'ghostscript-wasm-AGPL-3.0.txt'],
    ['node_modules/@jspawn/ghostscript-wasm/README.md', 'ghostscript-wasm-README.md']
  ];
  for (const [source, destination] of binaries) await copy(path.join(root, source), destination);
  for (const name of ['AI-MODELS.md', 'Real-ESRGAN-BSD-3-Clause.txt']) {
    const content = await fs.readFile(path.join(root, 'licenses', name), 'utf8');
    notices.push(`## ${name}`, '', content, '');
  }
  // The published ORT npm packages omit these texts. Preserve the versioned
  // upstream notices for the bundled JavaScript and WebAssembly runtime.
  for (const name of ['onnxruntime-1.27.0-LICENSE.txt', 'onnxruntime-1.27.0-ThirdPartyNotices.txt']) {
    const content = await fs.readFile(path.join(output, name), 'utf8');
    notices.push(`## ${name}`, '', 'Source: https://github.com/microsoft/onnxruntime/tree/v1.27.0', '', '````text', content.trim(), '````', '');
  }
  // Native package README includes libvips' detailed codec/library attribution table.
  for (const name of ['llvm-LICENSE.txt', 'mingw-w64-runtime-LICENSE.txt', 'mingw-w64-winpthreads-LICENSE.txt', 'mingw-w64-ZPL-2.1.txt']) {
    const content = await fs.readFile(path.join(output, name), 'utf8');
    notices.push(`## Windows Explorer extension: ${name}`, '', 'Built using https://github.com/mstorsjo/llvm-mingw/releases/tag/20261006. These notices cover the statically linked native runtime.', '', '````text', content.trim(), '````', '');
  }
  const native = path.join(root, 'node_modules/@img', `sharp-${process.platform}-${process.arch}`);
  const nativeReadme = await read(path.join(native, 'README.md'));
  if (nativeReadme) await fs.writeFile(path.join(output, 'sharp-native-README.md'), nativeReadme);
  const noticesPath = path.join(root, 'THIRD_PARTY_NOTICES.md');
  let document = (await fs.readFile(noticesPath, 'utf8')).replaceAll('\r\n', '\n');
  const rows = [...inventory.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const table = ['<details>', `<summary>All ${rows.length} locked npm package versions and their licenses</summary>`, '', '| Package | Version | Use | Declared license |', '| --- | --- | --- | --- |', ...rows.map(item => `| ${item.name} | ${item.version} | ${item.use} | ${item.license.replaceAll('|', '\\|')} |`), '', '</details>'].join('\n');
  document = replaceSection(document, 'NPM-LICENSES', table);
  if (nativeReadme) {
    const start = nativeReadme.indexOf('| Library');
    const end = nativeReadme.indexOf('\n\n', start);
    if (start >= 0) document = replaceSection(document, 'NATIVE-LICENSES', nativeReadme.slice(start, end > start ? end : undefined).trim());
  }
  document = replaceSection(document, 'INSTALLED-LICENSES', notices.join('\n').trimEnd());
  await fs.writeFile(noticesPath, document);
  await fs.writeFile(path.join(root, 'licenses/npm-inventory.json'), JSON.stringify(rows, null, 2) + '\n');
  console.log(`Recorded ${rows.length} npm package versions, installed license texts, and bundled binary notices.`);
  if (missing.length) console.log(`Packages without separate published license files: ${missing.join(', ')}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
