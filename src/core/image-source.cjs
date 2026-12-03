const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { ICON_TARGETS, VECTOR_INPUTS, checkDimensions } = require('./image-settings.cjs');
const { decodeIcon } = require('./icons.cjs');
const { rasterizeVector } = require('./vectors.cjs');
// libvips' file cache otherwise keeps Windows source files locked.
sharp.cache(false);

// Shared by conversion and the read-only preview worker, including orientation,
// primary HEIC images, the largest icon representation and vector rasterization.
async function openImage(row, options, signal) {
  let pipeline;
  const ext = path.extname(row.path).slice(1).toLowerCase();
  if (ICON_TARGETS.includes(ext) || VECTOR_INPUTS.includes(ext)) {
    if (row.size > 32 * 1024 * 1024) throw new Error('This icon/vector file exceeds the 32 MB input limit.');
    const data = await fs.readFile(row.path);
    if (ICON_TARGETS.includes(ext)) pipeline = await decodeIcon(data, ext);
    else pipeline = sharp(await rasterizeVector(data, options.vectorPpi, signal, ext), { limitInputPixels: 100_000_000 });
  } else if (['heic', 'heif'].includes(ext)) {
    if (row.size > 128 * 1024 * 1024) throw new Error('This HEIC file exceeds the 128 MB input limit.');
    const decode = require('heic-decode');
    const decoded = await decode({ buffer: await fs.readFile(row.path) });
    pipeline = sharp(Buffer.from(decoded.data), { raw: { width: decoded.width, height: decoded.height, channels: 4 } });
  } else {
    pipeline = sharp(row.path, { limitInputPixels: 100_000_000, failOn: 'warning' });
    const metadata = await pipeline.metadata();
    if ((metadata.pages || 1) > 1) throw new Error('Animated or multipage images are not supported yet; the original has been kept.');
    pipeline = pipeline.rotate();
  }
  const metadata = await pipeline.metadata();
  const { width, height } = metadata.autoOrient || metadata;
  checkDimensions(width, height);
  return { pipeline, width, height };
}
module.exports = { openImage };
