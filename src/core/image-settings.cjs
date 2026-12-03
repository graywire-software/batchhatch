const BITMAP_TARGETS = ['webp', 'jpg', 'png', 'avif', 'tiff'];
const ICON_TARGETS = ['ico', 'icns'];
const VECTOR_INPUTS = ['svg', 'eps', 'ai'];
function bitmapFormat(extension) {
  const format = ({ jpeg: 'jpg', tif: 'tiff' })[extension] || extension;
  return BITMAP_TARGETS.includes(format) ? format : '';
}
// Resize alone must not apply settings from the disabled Convert section.
function processingOptions(extension, options) {
  if (options.convertEnabled || !options.resizeEnabled) return options;
  return { ...options, target: bitmapFormat(extension), quality: 100, lossless: true, preserveMetadata: options.resizePreserveMetadata, destination: options.resizeDestination, outputDirectory: options.resizeOutputDirectory };
}
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const ICNS_SIZES = [16, 32, 64, 128, 256, 512, 1024];
const DOWN_METHODS = ['nearest', 'linear', 'cubic', 'mitchell', 'lanczos2', 'lanczos3'];
const UP_METHODS = ['nearest', 'linear', 'cubic', 'ai-photo', 'ai-cartoon'];
const IMAGE_DEFAULTS = Object.freeze({
  iconMultiple: true, icoSizes: Object.freeze([...ICO_SIZES]), icnsSizes: Object.freeze([...ICNS_SIZES]), icoSize: 256, icnsSize: 512,
  vectorPpi: 144, resizeEnabled: false, minWidth: 0, minHeight: 0, maxWidth: 0, maxHeight: 0,
  downscale: 'lanczos3', upscale: 'cubic'
});
function imageOptions(input = {}) {
  const result = {};
  for (const [key, fallback] of Object.entries(IMAGE_DEFAULTS)) result[key] = input[key] === undefined ? fallback : input[key];
  for (const key of ['iconMultiple', 'resizeEnabled']) if (typeof result[key] !== 'boolean') throw new Error(`Invalid image setting: ${key}.`);
  for (const [kind, sizes] of [['ico', ICO_SIZES], ['icns', ICNS_SIZES]]) {
    const selected = result[kind + 'Sizes'];
    if (!Array.isArray(selected) || selected.length > sizes.length || selected.some(size => !sizes.includes(size)) || new Set(selected).size !== selected.length) throw new Error(`Invalid ${kind.toUpperCase()} sizes.`);
    result[kind + 'Sizes'] = [...selected].sort((a, b) => a - b);
    if (!sizes.includes(result[kind + 'Size'])) throw new Error(`Invalid ${kind.toUpperCase()} size.`);
  }
  if (!Number.isInteger(result.vectorPpi) || result.vectorPpi < 36 || result.vectorPpi > 2400) throw new Error('Rasterization PPI must be a whole number from 36 to 2400.');
  for (const key of ['minWidth', 'minHeight', 'maxWidth', 'maxHeight']) {
    if (!Number.isInteger(result[key]) || result[key] < 0 || result[key] > 32768) throw new Error('Resize limits must be whole pixels from 1 to 32768, or blank for no limit.');
  }
  if (!DOWN_METHODS.includes(result.downscale) || !UP_METHODS.includes(result.upscale)) throw new Error('Unsupported resize method.');
  return result;
}
function validateImageAction(options) {
  if (ICON_TARGETS.includes(options.target) && options.iconMultiple && !options[options.target + 'Sizes'].length) throw new Error('Select at least one icon size.');
  if ((!options.convertEnabled || BITMAP_TARGETS.includes(options.target)) && options.resizeEnabled) {
    if ((options.maxWidth && options.minWidth > options.maxWidth) || (options.maxHeight && options.minHeight > options.maxHeight)) throw new Error('Minimum dimensions cannot exceed maximum dimensions.');
  }
}
function checkDimensions(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width * height > 100_000_000 || width > 100000 || height > 100000) throw new Error('The requested image exceeds the 100 megapixel output limit. Reduce PPI or resize limits.');
}
function resizeDimensions(width, height, options) {
  checkDimensions(width, height);
  const lower = Math.max(options.minWidth / width, options.minHeight / height);
  const upper = Math.min(options.maxWidth ? options.maxWidth / width : Infinity, options.maxHeight ? options.maxHeight / height : Infinity);
  if (lower > upper + 1e-10) throw new Error('These minimum and maximum dimensions cannot be met while keeping this image’s aspect ratio.');
  const scale = Math.min(upper, Math.max(lower, 1));
  const output = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
  checkDimensions(output.width, output.height);
  return output;
}
module.exports = { BITMAP_TARGETS, ICON_TARGETS, VECTOR_INPUTS, ICO_SIZES, ICNS_SIZES, IMAGE_DEFAULTS, imageOptions, validateImageAction, checkDimensions, resizeDimensions, bitmapFormat, processingOptions };
