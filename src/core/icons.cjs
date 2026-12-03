const fs = require('node:fs/promises');
const sharp = require('sharp');
const decodeIco = require('decode-ico');
const { Icns, IcnsImage } = require('@fiahfy/icns');
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const ICNS_TYPES = { icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512, is32: 16, il32: 32, ih32: 48, it32: 128, ic04: 16, ic05: 32 };

function icoFrames(buffer) {
  if (buffer.length < 6 || buffer.readUInt16LE(0) !== 0 || buffer.readUInt16LE(2) !== 1) throw new Error('This is not a valid ICO file.');
  const count = buffer.readUInt16LE(4);
  if (!count || count > 256 || buffer.length < 6 + count * 16) throw new Error('Invalid ICO image directory.');
  for (let index = 0; index < count; index++) {
    const at = 6 + index * 16;
    const bytes = buffer.readUInt32LE(at + 8);
    const offset = buffer.readUInt32LE(at + 12);
    if (bytes < 40 || offset < 6 + count * 16 || offset + bytes > buffer.length) throw new Error('Truncated ICO image.');
    const data = buffer.subarray(offset, offset + bytes);
    const png = data.subarray(0, 8).equals(PNG);
    const width = png ? data.readUInt32BE(16) : data.readInt32LE(4);
    const height = png ? data.readUInt32BE(20) : Math.abs(data.readInt32LE(8)) / 2;
    if (width < 1 || height < 1 || width > 256 || height > 256) throw new Error('ICO images must be at most 256 × 256 pixels.');
  }
  return decodeIco(buffer).sort((a, b) => b.width * b.height - a.width * a.height || b.bpp - a.bpp);
}
function icnsChunks(buffer) {
  if (buffer.length < 8 || buffer.toString('ascii', 0, 4) !== 'icns' || buffer.readUInt32BE(4) !== buffer.length) throw new Error('This is not a valid ICNS file.');
  const chunks = [];
  for (let offset = 8; offset < buffer.length;) {
    if (chunks.length >= 256 || offset + 8 > buffer.length) throw new Error('Invalid ICNS image directory.');
    const type = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32BE(offset + 4);
    if (size < 8 || offset + size > buffer.length) throw new Error('Truncated ICNS image.');
    chunks.push({ type, size: ICNS_TYPES[type], data: buffer.subarray(offset + 8, offset + size) });
    offset += size;
  }
  return chunks;
}
function unpackChannels(data, length) {
  const output = Buffer.alloc(length);
  let source = 0, target = 0;
  while (source < data.length && target < length) {
    const marker = data[source++];
    const count = marker < 128 ? marker + 1 : marker - 125;
    if (target + count > length || source + (marker < 128 ? count : 1) > data.length) throw new Error('Invalid ICNS channel data.');
    if (marker < 128) { data.copy(output, target, source, source + count); source += count; }
    else output.fill(data[source++], target, target + count);
    target += count;
  }
  if (target !== length || source !== data.length) throw new Error('Incomplete ICNS channel data.');
  return output;
}
async function decodeIcns(buffer) {
  const chunks = icnsChunks(buffer);
  const frames = chunks.filter(chunk => chunk.size).sort((a, b) => b.size - a.size);
  let failure;
  for (const frame of frames) {
    try {
      let data = frame.data;
      if (data.subarray(0, 8).equals(PNG)) {
        const pipeline = sharp(data, { limitInputPixels: 1024 * 1024 });
        const metadata = await pipeline.metadata();
        if (metadata.width !== frame.size || metadata.height !== frame.size) throw new Error('ICNS image dimensions do not match its directory.');
        return pipeline;
      }
      if (data.subarray(0, 4).equals(Buffer.from('0000000c', 'hex')) || data.subarray(0, 2).equals(Buffer.from('ff4f', 'hex'))) {
        const { JpxImage } = await import('pdfjs-dist/image_decoders/pdf.image_decoders.mjs');
        const info = JpxImage.parseImageProperties(data);
        if (info.width !== frame.size || info.height !== frame.size) throw new Error('Invalid ICNS JPEG 2000 dimensions.');
        JpxImage.setOptions({ useWasm: true, useWorkerFetch: false, handler: { sendWithPromise: async (_name, { filename }) => {
          if (filename !== 'openjpeg.wasm') throw new Error('Unknown image decoder.');
          return new Uint8Array(await fs.readFile(require.resolve('pdfjs-dist/wasm/openjpeg.wasm')));
        } } });
        const pixels = await JpxImage.instance.decode(data, { numComponents: 4, smaskInData: true });
        const channels = pixels.length / (info.width * info.height);
        if (![1, 2, 3, 4].includes(channels)) throw new Error('Invalid ICNS JPEG 2000 pixels.');
        return sharp(Buffer.from(pixels), { raw: { width: info.width, height: info.height, channels } });
      }
      if (!['is32', 'il32', 'ih32', 'it32', 'ic04', 'ic05'].includes(frame.type)) continue;
      const count = frame.size ** 2;
      const rgba = Buffer.alloc(count * 4, 255);
      const argb = data.toString('ascii', 0, 4) === 'ARGB';
      if (frame.type === 'it32' || argb) data = data.subarray(4);
      if (!argb && data.length === count * 4) {
        for (let pixel = 0; pixel < count; pixel++) data.copy(rgba, pixel * 4, pixel * 4 + 1, pixel * 4 + 4);
      } else {
        const planes = unpackChannels(data, count * (argb ? 4 : 3));
        for (let pixel = 0; pixel < count; pixel++) {
          for (let channel = 0; channel < 3; channel++) rgba[pixel * 4 + channel] = planes[(channel + (argb ? 1 : 0)) * count + pixel];
          if (argb) rgba[pixel * 4 + 3] = planes[pixel];
        }
      }
      const mask = chunks.find(chunk => chunk.type === { is32: 's8mk', il32: 'l8mk', ih32: 'h8mk', it32: 't8mk' }[frame.type]);
      if (mask) {
        if (mask.data.length !== count) throw new Error('Invalid ICNS transparency mask.');
        for (let pixel = 0; pixel < count; pixel++) rgba[pixel * 4 + 3] = mask.data[pixel];
      }
      return sharp(rgba, { raw: { width: frame.size, height: frame.size, channels: 4 } });
    } catch (error) { failure = error; }
  }
  throw new Error(`This ICNS file has no readable image.${failure ? ' ' + failure.message : ''}`);
}
async function decodeIcon(buffer, extension) {
  if (extension === 'icns') return decodeIcns(buffer);
  const frame = icoFrames(buffer)[0];
  return frame.type === 'png' ? sharp(Buffer.from(frame.data), { limitInputPixels: 256 * 256 }) : sharp(Buffer.from(frame.data), { raw: { width: frame.width, height: frame.height, channels: 4 } });
}
function encodeIco(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, index) => {
    const at = 6 + index * 16;
    header[at] = header[at + 1] = size % 256;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(image => image.data)]);
}
function encodeIcns(images) {
  const icns = new Icns();
  const types = { 16: ['icp4'], 32: ['icp5', 'ic11'], 64: ['icp6', 'ic12'], 128: ['ic07'], 256: ['ic08', 'ic13'], 512: ['ic09', 'ic14'], 1024: ['ic10'] };
  for (const { size, data } of images) for (const type of types[size]) icns.append(IcnsImage.fromPNG(data, type));
  return icns.data;
}
async function exportIcon(pipeline, output, options) {
  const sizes = options.iconMultiple ? options[options.target + 'Sizes'] : [options[options.target + 'Size']];
  if (!sizes.length) throw new Error('Select at least one icon size.');
  const images = [];
  for (const size of sizes) {
    const data = await pipeline.clone().resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 }, kernel: 'lanczos3', fastShrinkOnLoad: false }).png({ compressionLevel: 9 }).toBuffer();
    images.push({ size, data });
  }
  await fs.writeFile(output, options.target === 'ico' ? encodeIco(images) : encodeIcns(images));
}
module.exports = { decodeIcon, exportIcon, icoFrames, icnsChunks, encodeIco, encodeIcns };
