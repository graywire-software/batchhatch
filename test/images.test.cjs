const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const sharp = require('sharp');
const { Icns, IcnsImage } = require('@fiahfy/icns');
const { executeBatch } = require('../src/core/engine.cjs');
const { inspectFiles, capabilities, DEFAULTS } = require('../src/core/model.cjs');
const { icoFrames, icnsChunks, decodeIcon } = require('../src/core/icons.cjs');
const { ffmpegPath, runProcess } = require('../src/core/converters.cjs');
const { rasterizeVector } = require('../src/core/vectors.cjs');
sharp.cache(false);
const eps = '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 72 36\n%%EndComments\n1 0 0 setrgbcolor 0 0 72 36 rectfill showpage\n%%EOF\n';
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-images-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
async function convert(file, options) {
  return (await executeBatch((await inspectFiles([file])).files, { ...DEFAULTS, convertEnabled: true, renameMode: 'add', add: 'out-', target: 'png', ...options })).results[0];
}
async function dimensions(result) {
  assert.equal(result.status, 'done', result.error);
  const metadata = await sharp(result.output).metadata();
  return [metadata.width, metadata.height];
}
function pdfArtwork() {
  const stream = '1 0 0 rg 0 0 72 36 re f\n';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 36] /Resources << >> /Contents 4 0 R >>', `<< /Length ${stream.length} >>\nstream\n${stream}endstream`];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

test('bitmap, icon and vector inputs share targets; bitmap-to-vector is never offered', () => {
  const result = capabilities(['photo.jpg', 'logo.svg', 'mac.icns', 'windows.ico', 'art.eps', 'art.ai']);
  assert.equal(result.kind, 'image');
  assert.equal(result.hasVectors, true);
  assert.deepEqual(result.targets.map(target => target.value), ['webp', 'jpg', 'png', 'avif', 'tiff', 'ico', 'icns']);
  assert.equal(capabilities(['art.svg', 'brief.docx']).targets.length, 0);
});

test('ICO and ICNS embed selected sizes, pad instead of stretching, and convert back to bitmaps', async t => {
  const dir = await fixture(t);
  const input = path.join(dir, 'wide.png');
  await sharp({ create: { width: 120, height: 60, channels: 4, background: '#ff0000' } }).png().toFile(input);
  const original = await fs.readFile(input);
  const ico = await convert(input, { target: 'ico', icoSizes: [32, 64, 256] });
  assert.equal(ico.status, 'done', ico.error);
  const frames = icoFrames(await fs.readFile(ico.output));
  assert.deepEqual(frames.map(frame => frame.width), [256, 64, 32]);
  const { data, info } = await sharp(Buffer.from(frames[0].data)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 256);
  assert.equal(data[3], 0); // Transparent padding above the 2:1 artwork.
  assert.equal(data[(64 * 256 + 128) * 4 + 3], 255);
  assert.equal(data[(192 * 256 + 128) * 4 + 3], 0);
  const icns = await convert(ico.output, { target: 'icns', icnsSizes: [16, 128, 512, 1024] });
  assert.equal(icns.status, 'done', icns.error);
  assert.deepEqual([...new Set(icnsChunks(await fs.readFile(icns.output)).map(chunk => chunk.size))].sort((a, b) => a - b), [16, 128, 512, 1024]);
  assert.deepEqual(await dimensions(await convert(icns.output)), [1024, 1024]);
  assert.deepEqual(await dimensions(await convert(ico.output)), [256, 256]);
  assert.deepEqual(await fs.readFile(input), original);
});

test('single-size icons include only the chosen size and empty multi-size exports are blocked', async t => {
  const dir = await fixture(t);
  const input = path.join(dir, 'small.jpg');
  await sharp({ create: { width: 24, height: 24, channels: 3, background: 'blue' } }).jpeg().toFile(input);
  const result = await convert(input, { target: 'ico', iconMultiple: false, icoSize: 128 });
  assert.equal(result.status, 'done', result.error);
  assert.deepEqual(icoFrames(await fs.readFile(result.output)).map(frame => frame.width), [128]);
  await assert.rejects(convert(input, { target: 'ico', icoSizes: [] }), /at least one icon size/);
  await assert.rejects(convert(input, { target: 'svg' }), /not supported|no changes|Unsupported/);
});

test('legacy ICNS compressed RGB plus mask and bitmap-based ICO decode correctly', async () => {
  const png = await sharp({ create: { width: 16, height: 16, channels: 4, background: '#ff000080' } }).png().toBuffer();
  const icns = new Icns();
  for (const type of ['is32', 's8mk']) icns.append(IcnsImage.fromPNG(png, type));
  const result = await (await decodeIcon(icns.data, 'icns')).raw().toBuffer();
  assert.deepEqual([...result.subarray(0, 4)], [255, 0, 0, 128]);
  const header = Buffer.alloc(22); header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4); header[6] = header[7] = 2; header.writeUInt16LE(1, 10); header.writeUInt16LE(32, 12); header.writeUInt32LE(64, 14); header.writeUInt32LE(22, 18);
  const bitmap = Buffer.alloc(64); bitmap.writeUInt32LE(40); bitmap.writeInt32LE(2, 4); bitmap.writeInt32LE(4, 8); bitmap.writeUInt16LE(1, 12); bitmap.writeUInt16LE(32, 14);
  for (let at = 40; at < 56; at += 4) { bitmap[at + 2] = 255; bitmap[at + 3] = 255; }
  const decoded = await (await decodeIcon(Buffer.concat([header, bitmap]), 'ico')).raw().toBuffer();
  assert.deepEqual([...decoded.subarray(0, 4)], [255, 0, 0, 255]);
});

test('ICNS JPEG 2000 frames decode using the bundled PDF.js image decoder', async t => {
  const dir = await fixture(t);
  const png = path.join(dir, 'seed.png'), jp2 = path.join(dir, 'seed.jp2');
  await sharp({ create: { width: 256, height: 256, channels: 3, background: 'red' } }).png().toFile(png);
  await runProcess(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', png, '-c:v', 'jpeg2000', '-pred', '1', jp2]);
  const image = await fs.readFile(jp2);
  const header = Buffer.alloc(16); header.write('icns'); header.writeUInt32BE(16 + image.length, 4); header.write('ic08', 8); header.writeUInt32BE(8 + image.length, 12);
  const decoded = await (await decodeIcon(Buffer.concat([header, image]), 'icns')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(decoded.info.width, 256);
  assert.deepEqual([...decoded.data.subarray(0, 4)], [255, 0, 0, 255]);
});

test('SVG, EPS, PostScript AI and PDF-compatible AI rasterize at the chosen PPI', async t => {
  const dir = await fixture(t);
  const inputs = { 'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="0.5in"><rect width="100%" height="100%" fill="red"/></svg>', 'logo.eps': eps, 'legacy.ai': eps.replace('EPSF-3.0', 'EPSF-3.0\n%%Creator: Adobe Illustrator'), 'modern.ai': pdfArtwork() };
  for (const [name, data] of Object.entries(inputs)) {
    const file = path.join(dir, name); await fs.writeFile(file, data);
    const result = await convert(file, { vectorPpi: 144, add: name.replace('.', '-') + '-' });
    assert.deepEqual(await dimensions(result), [144, 72], name);
    const pixels = await sharp(result.output).ensureAlpha().raw().toBuffer();
    assert.deepEqual([...pixels.subarray(0, 4)], [255, 0, 0, 255], name);
    assert.equal(await fs.readFile(file, 'utf8'), data);
  }
  const doubled = await convert(path.join(dir, 'logo.eps'), { vectorPpi: 288, add: 'double-' });
  assert.deepEqual(await dimensions(doubled), [288, 144]);
});

test('resize bounds upscale, downscale or preserve sizes while retaining aspect ratio', async t => {
  const dir = await fixture(t);
  const file = path.join(dir, 'photo.png');
  await sharp({ create: { width: 300, height: 200, channels: 3, background: 'green' } }).png().toFile(file);
  for (const [name, settings, expected] of [
    ['down', { maxWidth: 150, maxHeight: 150 }, [150, 100]],
    ['up', { minWidth: 400, minHeight: 400 }, [600, 400]],
    ['same', { minWidth: 100, maxHeight: 300 }, [300, 200]],
    ['height', { maxHeight: 50 }, [75, 50]],
    ['width', { minWidth: 900 }, [900, 600]],
    ['disabled', { resizeEnabled: false, maxWidth: 1 }, [300, 200]]
  ]) {
    const result = await convert(file, { resizeEnabled: true, ...settings, add: name + '-' });
    assert.deepEqual(await dimensions(result), expected, name);
  }
  const conflict = await convert(file, { resizeEnabled: true, minWidth: 600, maxHeight: 200, add: 'conflict-' });
  assert.equal(conflict.status, 'error');
  assert.match(conflict.error, /aspect ratio/);
  assert.equal((await fs.readdir(dir)).some(name => name.startsWith('.batchhatch-') || name === 'conflict-photo.png'), false);
  await assert.rejects(convert(file, { resizeEnabled: true, minWidth: 200, maxWidth: 100 }), /Minimum dimensions/);
});

test('resize methods affect actual pixels, orientation is applied before bounds, and icons ignore bitmap bounds', async t => {
  const dir = await fixture(t);
  const input = path.join(dir, 'checker.png');
  await sharp(Buffer.from([0, 0, 0, 255, 255, 255]), { raw: { width: 2, height: 1, channels: 3 } }).png().toFile(input);
  const nearest = await convert(input, { resizeEnabled: true, minWidth: 20, upscale: 'nearest', add: 'nearest-' });
  const linear = await convert(input, { resizeEnabled: true, minWidth: 20, upscale: 'linear', add: 'linear-' });
  assert.deepEqual(await dimensions(nearest), [20, 10]);
  assert.deepEqual(await dimensions(linear), [20, 10]);
  const a = await sharp(nearest.output).raw().toBuffer(), b = await sharp(linear.output).raw().toBuffer();
  assert.ok(!a.equals(b));
  assert.ok([...b].some(value => value > 0 && value < 255));
  const rotated = path.join(dir, 'rotated.jpg');
  await sharp({ create: { width: 120, height: 60, channels: 3, background: 'green' } }).withMetadata({ orientation: 6 }).jpeg().toFile(rotated);
  assert.deepEqual(await dimensions(await convert(rotated, { resizeEnabled: true, maxHeight: 80 })), [40, 80]);
  const ico = await convert(input, { target: 'ico', iconMultiple: false, icoSize: 64, resizeEnabled: true, maxWidth: 1 });
  assert.equal(ico.status, 'done', ico.error);
  assert.equal(icoFrames(await fs.readFile(ico.output))[0].width, 64);
});

test('corrupt icons/vectors and oversized rasterization preserve originals; vector work can be cancelled', async t => {
  const dir = await fixture(t);
  for (const ext of ['ico', 'icns', 'svg', 'eps', 'ai']) {
    const file = path.join(dir, 'bad.' + ext); await fs.writeFile(file, 'invalid artwork');
    const result = await convert(file);
    assert.equal(result.status, 'error', ext);
    assert.equal(await fs.readFile(file, 'utf8'), 'invalid artwork');
  }
  const huge = path.join(dir, 'huge.eps');
  await fs.writeFile(huge, eps.replace('72 36\n%%EndComments', '72000 36000\n%%EndComments'));
  const result = await convert(huge, { vectorPpi: 2400 });
  assert.equal(result.status, 'error');
  assert.match(result.error, /megapixel/);
  const controller = new AbortController();
  const pending = rasterizeVector(Buffer.from(eps), 144, controller.signal);
  controller.abort();
  await assert.rejects(pending, /Cancelled/);
  assert.equal((await fs.readdir(dir)).some(name => name.startsWith('.batchhatch-')), false);
});
