const path = require('node:path');
const { BITMAP_TARGETS, ICON_TARGETS, VECTOR_INPUTS, resizeDimensions, processingOptions, bitmapFormat } = require('./image-settings.cjs');
const { AI_MODELS, isAi, aiPasses } = require('./ai-settings.cjs');
const dimensions = ({ width, height }) => `${width} × ${height} px`;
const format = ext => ({ jpg: 'JPEG', jpeg: 'JPEG', tif: 'TIFF', tiff: 'TIFF', webp: 'WebP' }[ext] || ext.toUpperCase());
const methods = { nearest: 'Nearest neighbor', linear: 'Bilinear', cubic: 'Bicubic', mitchell: 'Mitchell', lanczos2: 'Lanczos 2', lanczos3: 'Lanczos 3', 'ai-photo': 'AI Photo', 'ai-cartoon': 'AI Cartoon' };
function needsImageDetails(row, options) {
  return row.kind === 'image' && (!VECTOR_INPUTS.includes(row.extension) || !!options.target);
}
function describeOperations(row, options, image) {
  const conversion = !!options.target;
  options = processingOptions(row.extension, options);
  const operations = [];
  const result = { operations, pending: !image && needsImageDetails(row, options), source: null, output: null, outputApproximate: false, warning: '' };
  const add = (kind, label, detail = '') => operations.push({ kind, label, detail });
  if (path.parse(row.name).name !== path.parse(row.renamed).name) add('rename', 'Rename', `${row.name} → ${row.renamed}`);
  const vector = VECTOR_INPUTS.includes(row.extension);
  if (image?.width) result.source = dimensions(image) + (vector ? ` at ${options.vectorPpi} PPI` : '');
  if (!options.target) {
    if (!row.changed) add('unchanged', 'No change');
    return result;
  }
  const sameFormat = format(row.extension) === format(options.target);
  let encoding = sameFormat ? `Re-encode ${format(options.target)}` : `${format(row.extension)} → ${format(options.target)}`;
  if (row.kind === 'image') {
    if (['png', 'tiff', ...ICON_TARGETS].includes(options.target) || (options.lossless && ['webp', 'avif'].includes(options.target))) encoding += ' · lossless';
    else encoding += ` · ${options.quality}%`;
  } else if (row.kind === 'video') encoding += ` · ${options.quality}%`;
  add(conversion ? 'convert' : 'encoding', conversion ? encoding : `${format(options.target)} · ${options.target === 'jpg' ? '100% lossy' : 'lossless'}`, conversion ? sameFormat ? 'Encode again using the selected settings. A smaller file is not guaranteed.' : 'Convert the file format.' : 'Keep the original format. Resize uses lossless encoding where available; JPEG uses 100% lossy quality.');
  if (options.preserveMetadata && (row.kind === 'video' || (bitmapFormat(row.extension) && BITMAP_TARGETS.includes(options.target)))) add('metadata', 'Keep metadata', 'Retain embedded metadata supported by the output format.');
  if (vector) add('rasterize', `Rasterize · ${options.vectorPpi} PPI`, 'Render the first artboard/page to pixels before any resizing.');
  if (options.destination === 'folder') add('folder', 'hatched/', 'Save in a hatched subfolder beside the source.');
  if (options.destination === 'custom') add('folder', 'Custom folder', options.outputDirectory);
  if (row.kind !== 'image') return result;
  if (ICON_TARGETS.includes(options.target)) {
    const sizes = options.iconMultiple ? options[options.target + 'Sizes'] : [options[options.target + 'Size']];
    add('icons', `${sizes.length === 1 ? 'Icon size' : 'Icon sizes'} · ${sizes.join(', ')} px`, 'Square sizes embedded in the exported icon.');
    if (image?.width) {
      const longest = Math.max(image.width, image.height);
      const down = sizes.some(size => size < longest), up = sizes.some(size => size > longest);
      add(up && down ? 'resize' : up ? 'upscale' : down ? 'downscale' : 'unchanged-size', up && down ? 'Upscale + downscale' : up ? 'Upscale' : down ? 'Downscale' : 'Size unchanged', 'Each size is generated from the source artwork, keeping its aspect ratio.');
      if (image.width !== image.height) add('padding', 'Transparent padding', 'Center the artwork on each square icon canvas without cropping or stretching.');
    }
  } else if (BITMAP_TARGETS.includes(options.target) && image?.width) {
    try {
      const requested = options.resizeEnabled ? resizeDimensions(image.width, image.height, options) : { ...image, scale: 1 };
      const ai = requested.scale > 1 && isAi(options.upscale);
      if (ai) {
        const passes = aiPasses(image.width, image.height, requested.width, requested.height, options.upscale);
        add('ai', AI_MODELS[options.upscale].label, `${passes.length} local AI pass${passes.length === 1 ? '' : 'es'} at ${AI_MODELS[options.upscale].scale}×, then fit to the requested dimensions. BSD-3-Clause model.`);
      }
      // Match sharp's fit: inside operation on the rounded bounding rectangle.
      const scale = Math.min(requested.width / image.width, requested.height / image.height);
      const output = ai ? { width: requested.width, height: requested.height } : { width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale)) };
      // Native decoders/resizers can round fractional dimensions differently
      // (notably JPEG shrink-on-load). Identify estimates rather than promising
      // exact pixels without rendering a second full conversion for every edit.
      const approximate = !ai && (Math.abs(image.width * scale - output.width) > 1e-7 || Math.abs(image.height * scale - output.height) > 1e-7);
      result.output = output;
      result.outputApproximate = approximate;
      const changed = output.width !== image.width || output.height !== image.height;
      const direction = scale < 1 ? 'downscale' : 'upscale';
      add(changed ? direction : 'unchanged-size', changed ? `${scale < 1 ? 'Downscale' : 'Upscale'} → ${approximate ? '≈ ' : ''}${dimensions(output)}` : `Size unchanged · ${dimensions(output)}`, changed ? `${dimensions(image)} → ${dimensions(output)} · ${methods[options[direction]]} · Aspect ratio preserved${approximate ? ' · Estimated dimensions; whole-pixel rounding may vary.' : ''}` : options.resizeEnabled ? 'Already within the resize limits.' : 'No bitmap resizing.');
      if (options.resizeEnabled && (output.width < options.minWidth || output.height < options.minHeight || (options.maxWidth && output.width > options.maxWidth) || (options.maxHeight && output.height > options.maxHeight))) {
        add('warning', 'Check resize limits');
        result.warning = 'Whole-pixel rounding may prevent these exact limits from being met. Adjust the limits to allow for rounding.';
      }
    } catch (error) { add('warning', 'Cannot resize'); result.warning = error.message; }
  }
  if (image?.error) { add('warning', 'Dimensions unavailable'); result.warning = image.error; }
  return result;
}
module.exports = { describeOperations, needsImageDetails };
