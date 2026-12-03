const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const VERSION = '0.15.1';
async function find(directory, name) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) { const result = await find(file, name); if (result) return result; }
    else if (entry.name === name) return file;
  }
}
(async () => {
  const target = process.platform === 'win32' && process.arch === 'x64' ? 'x86_64-pc-windows-msvc.zip'
    : process.platform === 'darwin' ? `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin.tar.xz` : null;
  if (!target) throw new Error('No Typst bundle configured for this platform.');
  const output = path.resolve(__dirname, '../vendor/typst');
  const executable = process.platform === 'win32' ? 'typst.exe' : 'typst';
  const binary = path.join(output, executable);
  try {
    const stamp = JSON.parse(await fs.readFile(path.join(output, 'version.json'), 'utf8'));
    const hash = crypto.createHash('sha256').update(await fs.readFile(binary)).digest('hex');
    if (stamp.version === VERSION && stamp.target === target && stamp.binarySha256 === hash) { console.log(`Typst ${VERSION} verified.`); return; }
  } catch {}
  const response = await fetch(`https://api.github.com/repos/typst/typst/releases/tags/v${VERSION}`);
  if (!response.ok) throw new Error(`Typst release lookup failed: ${response.status}`);
  const asset = (await response.json()).assets.find(item => item.name === `typst-${target}`);
  if (!asset?.digest?.startsWith('sha256:')) throw new Error('Missing official Typst checksum.');
  const download = await fetch(asset.browser_download_url);
  if (!download.ok) throw new Error(`Typst download failed: ${download.status}`);
  const bytes = Buffer.from(await download.arrayBuffer());
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  if (`sha256:${digest}` !== asset.digest) throw new Error('Typst archive checksum mismatch.');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-typst-'));
  try {
    const archive = path.join(temporary, asset.name); await fs.writeFile(archive, bytes);
    execFileSync('tar', ['-xf', archive, '-C', temporary], { windowsHide: true });
    const source = await find(temporary, executable);
    if (!source) throw new Error('Typst executable missing.');
    await fs.mkdir(output, { recursive: true }); await fs.copyFile(source, binary);
    if (process.platform !== 'win32') await fs.chmod(binary, 0o755);
    for (const name of ['LICENSE', 'NOTICE']) {
      const notice = await find(temporary, name);
      if (!notice) throw new Error(`Typst archive is missing ${name}.`);
      await fs.copyFile(notice, path.join(output, `${name}.txt`));
    }
    await fs.writeFile(path.join(output, 'version.json'), JSON.stringify({ version: VERSION, target, source: asset.browser_download_url, archiveSha256: digest, binarySha256: crypto.createHash('sha256').update(await fs.readFile(binary)).digest('hex') }, null, 2));
    console.log(`Bundled Typst ${VERSION}, SHA-256 verified.`);
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
