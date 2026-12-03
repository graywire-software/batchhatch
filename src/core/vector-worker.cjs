const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs/promises');
const { checkDimensions } = require('./image-settings.cjs');

async function rasterize() {
  let data = Buffer.from(workerData.data);
  const ppi = workerData.ppi;
  if (workerData.format === 'svg') {
    const { Resvg } = require('@resvg/resvg-js');
    // CSS pixel units use 96 PPI. Apply one scale to physical and pixel dimensions.
    const scale = ppi / 96;
    const renderer = new Resvg(data, { dpi: 96, fitTo: { mode: 'zoom', value: scale }, font: { loadSystemFonts: true } });
    checkDimensions(Math.ceil(renderer.width * scale), Math.ceil(renderer.height * scale));
    if (renderer.imagesToResolve().length) throw new Error('This SVG references external images. Embed those images in the SVG before converting.');
    return renderer.render().asPng();
  }
  // DOS EPS contains preview images around a bounded PostScript payload.
  if (data.length >= 30 && data.readUInt32LE(0) === 0xc6d3d0c5) {
    const offset = data.readUInt32LE(4), length = data.readUInt32LE(8);
    if (offset < 30 || offset + length > data.length) throw new Error('Invalid EPS header.');
    data = data.subarray(offset, offset + length);
  }
  const pdf = data.subarray(0, 1024).includes(Buffer.from('%PDF-'));
  if (pdf) {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data: new Uint8Array(data), isEvalSupported: false });
    try {
      const doc = await task.promise;
      const viewport = (await doc.getPage(1)).getViewport({ scale: ppi / 72 });
      checkDimensions(Math.ceil(viewport.width), Math.ceil(viewport.height));
    } finally { await task.destroy(); }
  } else {
    const text = data.toString('latin1');
    if (!text.startsWith('%!PS')) throw new Error('This AI/EPS file has no readable PDF or PostScript artwork. Save AI with “Create PDF Compatible File” enabled.');
    const pattern = /^%%(?:HiResBoundingBox|BoundingBox):\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)/gm;
    const boxes = [...text.matchAll(pattern)];
    const box = boxes.find(match => match[0].startsWith('%%HiResBoundingBox')) || boxes[0];
    if (!box) throw new Error('This EPS/AI file has no usable bounding box. Re-export it with an artboard bounding box.');
    checkDimensions(Math.ceil((Number(box[3]) - Number(box[1])) * ppi / 72), Math.ceil((Number(box[4]) - Number(box[2])) * ppi / 72));
  }
  const binary = await fs.readFile(require.resolve('@jspawn/ghostscript-wasm/gs.wasm'));
  const compiled = await WebAssembly.compile(binary);
  const module = await require('@jspawn/ghostscript-wasm')({
    noInitialRun: true,
    instantiateWasm(imports, ready) {
      const instance = new WebAssembly.Instance(compiled, imports);
      ready(instance);
      return instance.exports;
    }
  });
  // Only the supplied artwork is visible to Ghostscript. Never mount host folders.
  module.FS.writeFile('/input', data);
  const args = ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-dFirstPage=1', '-dLastPage=1', pdf ? '-dUseCropBox' : '-dEPSCrop', '-sDEVICE=pngalpha', '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', `-r${ppi}`, '-sOutputFile=/output.png', '/input'];
  const code = module.callMain(args);
  if (code) throw new Error('The vector renderer could not read this artwork. Re-export it as SVG, EPS or PDF-compatible AI.');
  return module.FS.readFile('/output.png');
}
rasterize().then(data => parentPort.postMessage({ data }), error => parentPort.postMessage({ error: error.message }));
