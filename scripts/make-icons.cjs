const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
(async () => {
  const root = path.join(__dirname, '..', 'assets');
  await sharp(path.join(root, 'egg-white.svg')).resize(512).png().toFile(path.join(root, 'icon.png'));
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const images = await Promise.all(sizes.map(size => sharp(path.join(root, 'egg-white.svg')).resize(size).png().toBuffer()));
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((bytes, i) => {
    const at = 6 + i * 16;
    header[at] = sizes[i] % 256;
    header[at + 1] = sizes[i] % 256;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(bytes.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += bytes.length;
  });
  await fs.mkdir(path.join(root, 'windows'), { recursive: true });
  await fs.writeFile(path.join(root, 'windows/icon.ico'), Buffer.concat([header, ...images]));
  console.log('Created PNG and multi-resolution Windows icon.');
})().catch(error => { console.error(error); process.exitCode = 1; });
