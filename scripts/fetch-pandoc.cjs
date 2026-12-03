const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const VERSION = '3.12.1';
async function find(directory, name) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.name === name && entry.isFile()) return full;
    if (entry.isDirectory()) { const result = await find(full, name); if (result) return result; }
  }
}
(async () => {
  const destination = path.resolve(__dirname, '../vendor/pandoc');
  const executable = process.platform === 'win32' ? 'pandoc.exe' : 'pandoc';
  const platform = `${process.platform}-${process.arch}`;
  const stamp = path.join(destination, 'version.json');
  try {
    const previous = JSON.parse(await fs.readFile(stamp, 'utf8'));
    if (previous.version === VERSION && previous.platform === platform) {
      await fs.access(path.join(destination, executable));
      console.log(`Bundled Pandoc ${VERSION} is ready.`);
      return;
    }
  } catch {}
  const suffix = process.platform === 'win32' && process.arch === 'x64' ? 'windows-x86_64.zip'
    : process.platform === 'darwin' ? `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-macOS.zip`
    : process.platform === 'linux' ? `linux-${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tar.gz` : null;
  if (!suffix) throw new Error(`No bundled Pandoc build configured for ${platform}`);
  const response = await fetch(`https://api.github.com/repos/jgm/pandoc/releases/tags/${VERSION}`);
  if (!response.ok) throw new Error(`Pandoc release lookup failed: ${response.status}`);
  const release = await response.json();
  const asset = release.assets.find(item => item.name === `pandoc-${VERSION}-${suffix}`);
  if (!asset?.digest?.startsWith('sha256:')) throw new Error('Missing official SHA-256 digest for Pandoc download.');
  console.log(`Downloading ${asset.name} for bundling (users do not need to install it).`);
  const download = await fetch(asset.browser_download_url);
  if (!download.ok) throw new Error(`Pandoc download failed: ${download.status}`);
  const bytes = Buffer.from(await download.arrayBuffer());
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  if (`sha256:${digest}` !== asset.digest) throw new Error('Pandoc download checksum mismatch.');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-pandoc-'));
  try {
    const archive = path.join(temporary, asset.name);
    await fs.writeFile(archive, bytes);
    await run('tar', ['-xf', archive, '-C', temporary], { windowsHide: true });
    const binary = await find(temporary, executable);
    if (!binary) throw new Error('Pandoc executable missing from archive.');
    await fs.mkdir(destination, { recursive: true });
    await fs.copyFile(binary, path.join(destination, executable));
    if (process.platform !== 'win32') await fs.chmod(path.join(destination, executable), 0o755);
    const license = await find(temporary, 'COPYING.md') || await find(temporary, 'COPYING') || await find(temporary, 'COPYRIGHT');
    if (license) await fs.copyFile(license, path.join(destination, 'COPYING.txt'));
    await fs.writeFile(stamp, JSON.stringify({ version: VERSION, platform, sha256: digest, source: asset.browser_download_url }, null, 2));
    console.log(`Bundled Pandoc ${VERSION}, SHA-256 verified.`);
  } finally {
    if (path.dirname(temporary) === path.resolve(os.tmpdir()) && path.basename(temporary).startsWith('batchhatch-pandoc-')) {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
