const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
(async () => {
  const root = path.join(process.env.LOCALAPPDATA, 'batchhatch-native-tools');
  await fs.mkdir(root, { recursive: true });
  for (const [name, url, expected] of [
    ['llvm.zip', 'https://github.com/mstorsjo/llvm-mingw/releases/download/20261006/llvm-mingw-20261006-ucrt-x86_64.zip', '317492c456aa27ee607a5919f1d2d38dcdc1112516a24d0bf4b00d078f52d17a'],
    ['sdk.zip', 'https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.buildtools/10.0.28000.2705/microsoft.windows.sdk.buildtools.10.0.28000.2705.nupkg', '8bfdfb6ca2633f531cf80b5fa22512ba61a394d7988f0970db83baadc67929ed']
  ]) {
    const file = path.join(root, name);
    let bytes = await fs.readFile(file).catch(() => null);
    if (!bytes) { const response = await fetch(url, { signal: AbortSignal.timeout(180000) }); if (!response.ok) throw new Error(`Native tool download failed: ${response.status}`); bytes = Buffer.from(await response.arrayBuffer()); }
    if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error(`Native build tool checksum mismatch: ${name}`);
    await fs.writeFile(file, bytes);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
