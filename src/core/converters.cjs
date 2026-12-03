const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { extension } = require('./model.cjs');
const { ICON_TARGETS, resizeDimensions, bitmapFormat } = require('./image-settings.cjs');
const { exportIcon } = require('./icons.cjs');
const { openImage } = require('./image-source.cjs');
const sharp = require('sharp');
const { isAi, aiPasses } = require('./ai-settings.cjs');

async function resizeWithAi(pipeline, width, height, dimensions, options, context) {
  const passes = aiPasses(width, height, dimensions.width, dimensions.height, options.upscale);
  if (!context.upscaleAI) throw new Error('The local AI engine is unavailable. Choose a conventional upscaling method.');
  const original = pipeline.clone();
  const metadata = await original.metadata();
  let { data } = await original.clone().toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const expectedChannels = width * height * 3;
  if (data.length !== expectedChannels) throw new Error('AI requires an 8-bit RGB image. The original has been kept.');
  for (let index = 0; index < passes.length; index++) {
    context.signal?.throwIfAborted();
    const request = { pixels: new Uint8Array(data).buffer, width, height, method: options.upscale };
    const result = await context.upscaleAI(request, detail => context.onAiProgress?.(`${detail}${passes.length > 1 ? ` · pass ${index + 1}/${passes.length}` : ''}`));
    if (result.width !== passes[index].width || result.height !== passes[index].height || result.pixels.byteLength !== result.width * result.height * 3) throw new Error('AI returned an invalid image.');
    width = result.width; height = result.height; data = Buffer.from(result.pixels);
  }
  context.signal?.throwIfAborted();
  // Each model has a native integer scale. Finish at the user's aspect-preserving
  // dimensions with Lanczos; never stretch to unrelated width/height constraints.
  let image = sharp(data, { raw: { width, height, channels: 3 } }).resize(dimensions.width, dimensions.height, { fit: 'fill', kernel: 'lanczos3', fastShrinkOnLoad: false });
  if (metadata.hasAlpha) {
    const alpha = await original.clone().resize(dimensions.width, dimensions.height, { fit: 'fill', kernel: 'cubic' }).extractChannel('alpha').raw().toBuffer();
    const rgb = await image.raw().toBuffer();
    image = sharp(rgb, { raw: { width: dimensions.width, height: dimensions.height, channels: 3 } }).joinChannel(alpha, { raw: { width: dimensions.width, height: dimensions.height, channels: 1 } });
  }
  const overlay = await image.png().toBuffer();
  // Keep the source's supported metadata on the base pipeline; composite replaces
  // its pixels. AI operates in sRGB, so attach an sRGB profile when retaining tags.
  if (options.preserveMetadata) pipeline = pipeline.withIccProfile('srgb');
  return pipeline.resize(dimensions.width, dimensions.height, { fit: 'fill', kernel: 'cubic' }).composite([{ input: overlay, blend: 'source' }]);
}

function unpacked(file) { return file.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'); }
function ffmpegPath() { return unpacked(require('ffmpeg-static')); }
function runProcess(executable, args, { signal, cwd, maxOutput = 16 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal, cwd });
    const stdout = [];
    let outputBytes = 0;
    let stderr = '';
    let oversized = false;
    child.stdout.on('data', chunk => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutput) { oversized = true; child.kill(); } else stdout.push(chunk);
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-6000); });
    child.once('error', reject);
    child.once('close', code => {
      if (oversized) reject(new Error('The document is too large to render safely.'));
      else if (code === 0) resolve(Buffer.concat(stdout).toString('utf8'));
      else reject(new Error(stderr.trim().slice(-1200) || `Converter exited with code ${code}.`));
    });
  });
}
async function convertImage(row, output, options, context = {}) {
  let { pipeline, width, height } = await openImage(row, options, context.signal);
  if (ICON_TARGETS.includes(options.target)) {
    await exportIcon(pipeline, output, options);
    return;
  }
  if (options.preserveMetadata && bitmapFormat(extension(row.path))) pipeline = pipeline.keepMetadata();
  if (options.resizeEnabled) {
    const dimensions = resizeDimensions(width, height, options);
    if (dimensions.scale > 1 && isAi(options.upscale)) pipeline = await resizeWithAi(pipeline, width, height, dimensions, options, context);
    else if (dimensions.scale !== 1) pipeline = pipeline.resize(dimensions.width, dimensions.height, { fit: 'inside', kernel: dimensions.scale < 1 ? options.downscale : options.upscale, fastShrinkOnLoad: false });
  }
  const { quality, lossless } = options;
  switch (options.target) {
    case 'webp': pipeline = pipeline.webp({ quality, lossless, effort: 4 }); break;
    case 'jpg': pipeline = pipeline.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true }); break;
    case 'png': pipeline = pipeline.png({ compressionLevel: 9 }); break;
    case 'avif': pipeline = pipeline.avif({ quality, lossless, effort: 4 }); break;
    case 'tiff': pipeline = pipeline.tiff({ compression: 'lzw' }); break;
    default: throw new Error('Unsupported image target.');
  }
  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  if (options.resizeEnabled && (info.width < options.minWidth || info.height < options.minHeight || (options.maxWidth && info.width > options.maxWidth) || (options.maxHeight && info.height > options.maxHeight))) {
    throw new Error('These limits cannot be met at whole-pixel dimensions while keeping this image’s aspect ratio.');
  }
  await fs.writeFile(output, data);
}
async function convertVideo(row, output, options, signal) {
  const crf = String(Math.round(40 - options.quality * 0.28));
  const encoders = {
    mp4: ['-c:v', 'libx264', '-preset', 'medium', '-crf', crf, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'],
    mov: ['-c:v', 'libx264', '-preset', 'medium', '-crf', crf, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'],
    mkv: ['-c:v', 'libx264', '-preset', 'medium', '-crf', crf, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k'],
    webm: ['-c:v', 'libvpx-vp9', '-crf', crf, '-b:v', '0', '-deadline', 'good', '-cpu-used', '3', '-c:a', 'libopus', '-b:a', '128k'],
    avi: ['-c:v', 'mpeg4', '-q:v', String(Math.max(2, Math.round(15 - options.quality * 0.13))), '-c:a', 'libmp3lame', '-b:a', '192k'],
    wmv: ['-c:v', 'wmv2', '-q:v', String(Math.max(2, Math.round(15 - options.quality * 0.13))), '-c:a', 'wmav2', '-b:a', '192k']
  };
  if (!encoders[options.target]) throw new Error('Unsupported video target.');
  await runProcess(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', row.path, '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', options.preserveMetadata ? '0' : '-1', ...(!options.preserveMetadata ? ['-map_metadata:s', '-1'] : []), '-map_chapters', '-1', '-sn', '-dn', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', ...encoders[options.target], output], { signal });
}
async function extractPdf(file) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(await fs.readFile(file)), isEvalSupported: false, useSystemFonts: false });
  const pdf = await task.promise;
  try {
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const text = await page.getTextContent();
      pages.push(text.items.map(item => item.str === undefined ? '' : item.str + (item.hasEOL ? '\n' : ' ')).join('').trim());
    }
    const result = pages.join('\n\n').trim();
    if (!result) throw new Error('This PDF has no extractable text. Scanned PDFs need OCR, which is not included yet.');
    return result + '\n';
  } finally { await task.destroy(); }
}
async function convertDocument(row, output, options, context) {
  const ext = extension(row.path);
  if (row.size > 128 * 1024 * 1024) throw new Error('This document exceeds the 128 MB input limit.');
  if (ext === 'pdf') {
    if (options.target !== 'txt') throw new Error('PDF input currently supports text extraction only.');
    await fs.writeFile(output, await extractPdf(row.path));
    return;
  }
  if (ext === 'doc') {
    if (options.target !== 'txt') throw new Error('Legacy Word input currently supports text extraction only.');
    const WordExtractor = require('word-extractor');
    const document = await new WordExtractor().extract(row.path);
    await fs.writeFile(output, document.getBody());
    return;
  }
  const formats = { md: 'gfm', docx: 'docx', rtf: 'rtf', txt: 'plain', odt: 'odt', pdf: 'html5' };
  // Plain text is supplied as a Pandoc JSON document, so Markdown punctuation is literal.
  let source = row.path;
  let temporary;
  try {
    if (ext === 'txt') {
      const text = await fs.readFile(row.path, 'utf8');
      temporary = output + '.json';
      const blocks = text.split(/\r?\n\r?\n/).map(paragraph => ({ t: 'Para', c: paragraph.split(/\r?\n/).flatMap((line, index) => [...(index ? [{ t: 'LineBreak' }] : []), { t: 'Str', c: line }]) }));
      await fs.writeFile(temporary, JSON.stringify({ 'pandoc-api-version': [1, 23, 1], meta: {}, blocks }), { flag: 'wx' });
      source = temporary;
    }
    const args = ['--sandbox', '--from', ext === 'txt' ? 'json' : formats[ext], '--to', formats[options.target], '--wrap=none', '--standalone', source];
    if (options.target === 'pdf') {
      if (context.typst) {
        // macOS /var and /tmp resolve through /private. Compare canonical roots
        // with canonical media paths so legitimate embedded images stay inside.
        const work = await fs.realpath(await fs.mkdtemp(path.join(path.dirname(output), '.batchhatch-pdf-')));
        try {
          // Keep embedded media and compiler reads inside this conversion's staging directory.
          const reader = ext === 'txt' ? 'json' : ext === 'md' ? 'gfm-raw_html' : formats[ext];
          const document = JSON.parse(await runProcess(context.pandoc, ['--sandbox', '--from', reader, '--to', 'json', '--extract-media=media', source], { signal: context.signal, cwd: work }));
          let mediaBytes = 0, mediaCount = 0;
          const sourceRoot = await fs.realpath(path.dirname(row.path));
          async function localMedia(value) {
            if (!value || typeof value !== 'object') return;
            if (value.t === 'Image') {
              const reference = value.c[2][0];
              if (/^[a-z][a-z0-9+.-]*:/i.test(reference) || path.isAbsolute(reference)) throw new Error('PDF images must be embedded or use a relative path inside the document folder.');
              const decoded = decodeURIComponent(reference);
              const staged = path.resolve(work, decoded);
              const inside = (directory, file) => { const relative = path.relative(directory, file); return relative && !relative.startsWith('..') && !path.isAbsolute(relative); };
              if (!inside(work, staged)) throw new Error('PDF image path leaves the document folder.');
              let image;
              try { image = await fs.realpath(staged); if (!inside(work, image)) throw new Error('Invalid embedded image path.'); }
              catch (error) {
                if (error.code !== 'ENOENT') throw error;
                image = await fs.realpath(path.resolve(sourceRoot, decoded));
                if (!inside(sourceRoot, image)) throw new Error('PDF image path leaves the document folder.');
              }
              const stat = await fs.stat(image); mediaBytes += stat.size;
              if (!stat.isFile() || mediaBytes > 128 * 1024 * 1024) throw new Error('PDF images exceed the 128 MB limit.');
              const name = `media/asset-${++mediaCount}${path.extname(image)}`;
              await fs.mkdir(path.join(work, 'media'), { recursive: true });
              await fs.copyFile(image, path.join(work, name)); value.c[2][0] = name;
            }
            for (const child of Object.values(value)) if (typeof child === 'object') await localMedia(child);
          }
          await localMedia(document);
          function stripRaw(value) {
            if (Array.isArray(value)) return value.filter(item => !['RawBlock', 'RawInline'].includes(item?.t)).map(stripRaw);
            if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, stripRaw(item)]));
            return value;
          }
          const input = path.join(work, 'document.json');
          await fs.writeFile(input, JSON.stringify(stripRaw(document)));
          const typst = await runProcess(context.pandoc, ['--sandbox', '--from', 'json', '--to', 'typst', '--standalone', input], { signal: context.signal, cwd: work });
          const script = path.join(work, 'document.typ'); await fs.writeFile(script, typst);
          await runProcess(context.typst, ['compile', '--root', work, script, output], { signal: context.signal, cwd: work });
        } finally { await fs.rm(work, { recursive: true, force: true }); }
      } else {
        const html = await runProcess(context.pandoc, args, { signal: context.signal });
        await context.renderPdf(html, output);
      }
    } else await runProcess(context.pandoc, [...args, '--output', output], { signal: context.signal });
  } finally { if (temporary) await fs.unlink(temporary).catch(() => {}); }
}
async function convert(row, output, options, context) {
  if (row.kind === 'image') await convertImage(row, output, options, context);
  else if (row.kind === 'video') await convertVideo(row, output, options, context.signal);
  else if (row.kind === 'document') await convertDocument(row, output, options, context);
  else throw new Error('No converter is available for this file.');
}
module.exports = { convert, convertImage, convertVideo, convertDocument, ffmpegPath, runProcess };
