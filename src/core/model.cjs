const path = require('node:path');
const fs = require('node:fs/promises');
const { IMAGE_DEFAULTS, BITMAP_TARGETS, ICON_TARGETS, VECTOR_INPUTS, imageOptions, validateImageAction, bitmapFormat, processingOptions } = require('./image-settings.cjs');
const { describeOperations } = require('./operation-preview.cjs');
const { RENAME_DEFAULTS, normalizeRenameAction, renameStem, validateRemoveCount, compileRename } = require('./rename.cjs');
const { dateContext } = require('./date-format.cjs');

const IMAGE = ['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff', 'heic', 'heif', 'avif', ...ICON_TARGETS, ...VECTOR_INPUTS];
const VIDEO = ['mp4', 'mov', 'mkv', 'wmv', 'avi', 'webm'];
const DOCUMENT = ['md', 'doc', 'docx', 'rtf', 'txt', 'pdf', 'odt'];
const LABELS = { webp: 'WebP', jpg: 'JPEG', png: 'PNG', avif: 'AVIF', tiff: 'TIFF', ico: 'Windows icon (.ico)', icns: 'Mac icon (.icns)', mp4: 'MP4', mov: 'MOV', mkv: 'MKV', webm: 'WebM', avi: 'AVI', wmv: 'WMV', md: 'Markdown', txt: 'Plain text', docx: 'Word (.docx)', rtf: 'Rich text (.rtf)', odt: 'OpenDocument', pdf: 'PDF' };
const DEFAULTS = Object.freeze({ renameEnabled: true, convertEnabled: false, ...RENAME_DEFAULTS, target: '', quality: 75, lossless: false, preserveMetadata: false, destination: 'alongside', resizeDestination: 'folder', outputDirectory: '', resizeOutputDirectory: '', resizePreserveMetadata: true, ...IMAGE_DEFAULTS });
function extension(file) { return path.extname(file).slice(1).toLowerCase(); }
function kindOf(file) {
  const ext = extension(file);
  return IMAGE.includes(ext) ? 'image' : VIDEO.includes(ext) ? 'video' : DOCUMENT.includes(ext) ? 'document' : 'file';
}
function normalizeOptions(input = {}) {
  const imageActive = input.convertEnabled === true ? [...BITMAP_TARGETS, ...ICON_TARGETS].includes(input.target) : input.resizeEnabled === true;
  const resizeActive = input.resizeEnabled === true && (input.convertEnabled !== true || BITMAP_TARGETS.includes(input.target));
  const iconActive = input.convertEnabled === true && ICON_TARGETS.includes(input.target);
  const inactiveIcons = iconActive ? {} : Object.fromEntries(Object.entries(IMAGE_DEFAULTS).filter(([key]) => /^(icon|ico|icns)/.test(key)));
  const options = { ...DEFAULTS, ...imageOptions(imageActive ? { ...input, ...inactiveIcons, ...(input.convertEnabled !== true ? { vectorPpi: IMAGE_DEFAULTS.vectorPpi } : {}), resizeEnabled: resizeActive, ...(!resizeActive ? { minWidth: 0, minHeight: 0, maxWidth: 0, maxHeight: 0 } : {}) } : {}) };
  options.renameEnabled = input.renameEnabled !== false;
  options.convertEnabled = input.convertEnabled === true;
  if (options.convertEnabled && input.target && !Object.hasOwn(LABELS, input.target)) throw new Error('This conversion target is not supported.');
  Object.assign(options, normalizeRenameAction(input));
  if (options.renameEnabled && options.renameMode === 'remove') validateRemoveCount(options.removeCount);
  if (input.additionalRenameActions !== undefined) {
    if (!Array.isArray(input.additionalRenameActions) || input.additionalRenameActions.some(action => !action || typeof action !== 'object' || Array.isArray(action))) {
      throw new Error('Invalid rename actions.');
    }
    options.additionalRenameActions = input.additionalRenameActions.map(normalizeRenameAction);
  }
  options.target = options.convertEnabled && typeof input.target === 'string' && Object.hasOwn(LABELS, input.target) ? input.target : '';
  options.quality = Number.isFinite(input.quality) ? Math.max(1, Math.min(100, Math.round(input.quality))) : 75;
  options.lossless = input.lossless === true;
  options.preserveMetadata = input.preserveMetadata === true;
  options.destination = ['folder', 'custom'].includes(input.destination) ? input.destination : 'alongside';
  options.resizeDestination = ['alongside', 'custom'].includes(input.resizeDestination) ? input.resizeDestination : 'folder';
  options.resizePreserveMetadata = input.resizePreserveMetadata !== false;
  for (const key of ['outputDirectory', 'resizeOutputDirectory']) options[key] = typeof input[key] === 'string' ? input[key] : '';
  return options;
}
function invalidName(name) {
  if (!name || name === '.' || name === '..') return 'The resulting name is empty.';
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name)) return 'The name contains a character Windows cannot use.';
  if (/[. ]$/.test(name)) return 'A filename cannot end with a dot or a space.';
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) return 'This name is reserved by Windows.';
  if (Buffer.byteLength(name, 'utf8') > 255) return 'The filename is too long.';
  if (!path.parse(name).name.trim()) return 'The resulting name is empty.';
  return null;
}
function targetsFor(file, engines = { images: true, video: true, documents: true }) {
  const kind = kindOf(file);
  const ext = extension(file);
  if (kind === 'image' && engines.images) return [...BITMAP_TARGETS, ...ICON_TARGETS];
  if (kind === 'video' && engines.video) return ['mp4', 'mov', 'mkv', 'webm', 'avi', 'wmv'];
  if (kind === 'document') {
    if (ext === 'pdf' || ext === 'doc') return ['txt'];
    if (engines.documents) return ['docx', 'pdf', 'md', 'rtf', 'txt', 'odt'].filter(target => target !== ext && (target !== 'pdf' || engines.pdf !== false));
  }
  return [];
}
function capabilities(files, engines) {
  const kinds = [...new Set(files.map(file => kindOf(file.path || file)))];
  if (!files.length) return { kind: null, targets: [], resizeWithoutConversion: false, resizeReason: 'Add bitmap images to resize.', reason: 'Add files to see available conversions.' };
  if (kinds.length > 1) return { kind: 'mixed', targets: [], resizeWithoutConversion: false, resizeReason: 'Resize needs a batch containing only images.', reason: 'Conversion needs one file type. Images, documents and videos cannot be converted together.' };
  const sets = files.map(file => targetsFor(file.path || file, engines));
  const targets = sets[0].filter(target => sets.every(set => set.includes(target)));
  const bitmapSources = files.every(file => !!bitmapFormat(extension(file.path || file)));
  return { kind: kinds[0], bitmapSources, resizeWithoutConversion: bitmapSources && engines?.images !== false, resizeReason: kinds[0] === 'image' ? 'Enable Convert and choose a bitmap output to resize vectors, icons or HEIC images.' : 'Resize needs a batch containing only images.', hasVectors: files.some(file => VECTOR_INPUTS.includes(extension(file.path || file))), targets: targets.map(value => ({ value, label: LABELS[value] })), reason: targets.length ? '' : 'No supported conversion is available for every file in this batch.' };
}
// Conservative across platforms, including case-insensitive Windows and default macOS volumes.
function pathKey(file) { return path.resolve(file).normalize('NFC').toLowerCase(); }
async function exists(file) { try { await fs.lstat(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
async function inspectFiles(paths) {
  const unique = new Map();
  const rejected = [];
  for (const file of paths) {
    if (typeof file !== 'string' || !path.isAbsolute(file)) continue;
    const resolved = path.resolve(file);
    if (unique.has(pathKey(resolved))) continue;
    try {
      const stat = await fs.lstat(resolved);
      if (!stat.isFile() || stat.isSymbolicLink()) { rejected.push(`${path.basename(file)}: select a regular file.`); continue; }
      unique.set(pathKey(resolved), { path: resolved, name: path.basename(resolved), kind: kindOf(resolved), extension: extension(resolved), size: stat.size, mtimeMs: stat.mtimeMs, dev: stat.dev, ino: stat.ino });
    } catch { rejected.push(`${path.basename(file)}: the file could not be read.`); }
  }
  return { files: [...unique.values()], rejected };
}
async function planBatch(files, input, engines, renameContext = dateContext()) {
  const available = capabilities(files, engines);
  const options = normalizeOptions({ ...input, ...(!available.hasVectors ? { vectorPpi: IMAGE_DEFAULTS.vectorPpi } : {}) });
  if (!(available.kind === 'video' || (available.bitmapSources && BITMAP_TARGETS.includes(options.target)))) options.preserveMetadata = false;
  if (options.target && !available.targets.some(target => target.value === options.target)) throw new Error('This conversion is not supported by every file in the batch.');
  if (!options.convertEnabled && options.resizeEnabled && files.length && !available.resizeWithoutConversion) throw new Error(available.resizeReason);
  validateImageAction(options);
  const renamedStem = compileRename(options, renameContext);
  const destination = options.convertEnabled ? options.destination : options.resizeDestination;
  const outputDirectory = options.convertEnabled ? options.outputDirectory : options.resizeOutputDirectory;
  if ((options.target || options.resizeEnabled) && destination === 'custom') {
    if (!outputDirectory || !path.isAbsolute(outputDirectory) || outputDirectory.includes('\0')) throw new Error('Choose an output folder in the destination dropdown.');
    const directory = await fs.stat(outputDirectory).catch(() => null);
    if (!directory?.isDirectory()) throw new Error('The selected output folder is unavailable. Choose another folder in the destination dropdown.');
  }
  const rows = files.map((file, index) => {
    const processing = processingOptions(file.extension, options);
    const target = processing.target;
    const stem = renamedStem(file.name, index);
    let name = stem + (options.target ? '.' + options.target : path.extname(file.name));
    let directory = path.dirname(file.path);
    if (target && processing.destination === 'folder') directory = path.join(directory, 'hatched');
    else if (target && processing.destination === 'custom') directory = processing.outputDirectory;
    // Recompression to the same format must never overwrite its source.
    if (target && options.renameEnabled && pathKey(path.join(directory, name)) === pathKey(file.path)) name = path.parse(name).name + '-hatched' + path.extname(name);
    const output = path.join(directory, name);
    return { ...file, target, renamed: name, output, changed: !!target || output !== file.path, error: !stem.trim() ? 'The resulting name is empty. Keep at least one filename character.' : invalidName(name), action: options.target ? 'convert' : target ? 'resize' : output !== file.path ? 'rename' : 'unchanged' };
  });
  const counts = new Map();
  for (const row of rows) counts.set(pathKey(row.output), (counts.get(pathKey(row.output)) || 0) + 1);
  await Promise.all(rows.map(async row => {
    if (!row.changed || row.error) return;
    if (counts.get(pathKey(row.output)) > 1) { row.error = 'More than one file would have this name.'; return; }
    if (row.path.length > 240 || row.output.length > 240) { row.error = 'The path is too long for all bundled converters. Use a shorter folder or name.'; return; }
    const sameFile = pathKey(row.output) === pathKey(row.path);
    if (sameFile && ['convert', 'resize'].includes(row.action)) row.error = 'This would replace the original. Choose a different output folder to keep this filename.';
    if (!sameFile && await exists(row.output)) row.error = 'A file with this name already exists.';
  }));
  for (const row of rows) row.preview = describeOperations(row, options);
  return { options, renameContext, capabilities: available, rows, changed: rows.filter(row => row.changed).length, errors: rows.filter(row => row.error).length, bytes: files.reduce((sum, file) => sum + file.size, 0) };
}
module.exports = { DEFAULTS, IMAGE, VIDEO, DOCUMENT, extension, kindOf, normalizeOptions, renameStem, invalidName, targetsFor, capabilities, pathKey, exists, inspectFiles, planBatch };
