const api = window.batchhatch;
const $ = id => document.getElementById(id);
const shapes = {
  sparkle: '<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3Z"/><path d="M20 2v4M18 4h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M4 12h15m-5-5 5 5-5 5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 5 .5c0 1.5-2.5 1.5-2.5 3M12 16h.01"/>',
  text: '<path d="M4 5h16M12 5v15M8 20h8"/>',
  convert: '<path d="M4 7h14l-4-4m4 4-4 4M20 17H6l4-4m-4 4 4 4"/>',
  resize: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M4 4l5 5m11-5-5 5m5 11-5-5M4 20l5-5"/>',
  upscale: '<path d="M7 17 17 7M7 7h10v10"/>',
  downscale: '<path d="m7 7 10 10M7 17h10V7"/>',
  folder: '<path d="M3 7V5h7l2 3h9v12H3V7Z"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4V3Z"/>',
  crackedEgg: '<path d="M5.5 10C7.2 5.5 9.8 2 12 2s4.8 3.5 6.5 8l-3.2-1.5-3.3 2-3.3-2L5.5 10Z"/><path d="m4.5 13.5 4-1.5 3.5 2.5 3.5-2.5 4 1.5c.3 1 .5 2 .5 3C20 20 16.4 22 12 22s-8-2-8-5.5c0-1 .2-2 .5-3Z"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m3 16 5-6 5 6 3-3 5 5"/><circle cx="16" cy="8" r="1"/>',
  document: '<path d="M5 3h9l5 5v13H5V3Z"/><path d="M14 3v6h5M8 13h8M8 17h6"/>',
  video: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m10 8 6 4-6 4V8Z"/>',
  file: '<path d="M5 3h9l5 5v13H5V3Z"/><path d="M14 3v6h5"/>',
  check: '<path d="m5 12 4 4L19 6"/>'
};
function icon(name, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  svg.innerHTML = shapes[name] || shapes.file;
  return svg;
}
document.querySelectorAll('[data-icon]').forEach(element => element.replaceWith(icon(element.dataset.icon, element.className)));
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function bytes(value) {
  if (!value) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const power = Math.min(Math.floor(Math.log(Math.abs(value)) / Math.log(1024)), 3);
  return `${(value / 1024 ** power).toFixed(power > 0 ? 1 : 0)} ${units[power]}`;
}
function notice(message) { $('notice-text').textContent = message; $('notice').hidden = !message; }
function errorMessage(error) { return String(error.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''); }
let state = { files: [], busy: false, engines: {}, integration: false };
let plan = null;
let busy = false;
let completed = false;
let previewId = 0;
let previewTimer;
let previewError = '';
let filesId = 0;
let presetBusy = false;
let folderBusy = false;
const outputDirectories = { destination: '', 'resize-destination': '' };
let pendingPreset = null;
let lastOutput;
let available = { targets: [], reason: '' };
const rowNodes = new Map();
const bitmapTargets = ['webp', 'jpg', 'png', 'avif', 'tiff'];
const iconSizes = { ico: [16, 24, 32, 48, 64, 128, 256], icns: [16, 32, 64, 128, 256, 512, 1024] };
for (const [format, sizes] of Object.entries(iconSizes)) {
  $(format + '-sizes').replaceChildren(...sizes.map(size => {
    const label = element('label');
    const input = document.createElement('input');
    input.type = 'checkbox'; input.value = String(size); input.checked = true;
    input.setAttribute('aria-label', `${format.toUpperCase()} ${size}px`);
    label.append(input, document.createTextNode(`${size}px`));
    return label;
  }));
  $(format + '-size').replaceChildren(...sizes.map(size => new Option(`${size}px`, size)));
  $(format + '-size').value = format === 'ico' ? '256' : '512';
}
function imageSettings() {
  return {
    iconMultiple: $('icon-multiple').checked,
    icoSizes: [...$('ico-sizes').querySelectorAll('input:checked')].map(input => Number(input.value)),
    icnsSizes: [...$('icns-sizes').querySelectorAll('input:checked')].map(input => Number(input.value)),
    icoSize: Number($('ico-size').value), icnsSize: Number($('icns-size').value), vectorPpi: Number($('vector-ppi').value),
    resizeEnabled: $('resize-enabled').checked, minWidth: Number($('min-width').value), minHeight: Number($('min-height').value),
    maxWidth: Number($('max-width').value), maxHeight: Number($('max-height').value), downscale: $('downscale').value, upscale: $('upscale').value
  };
}
function options() {
  return { renameEnabled: $('rename-enabled').checked, convertEnabled: $('convert-enabled').checked, renameMode: $('rename-mode').value, find: $('find').value, replace: $('replace').value, caseSensitive: $('case-sensitive').checked, add: $('add-text').value, position: $('position').value, removeCount: Number($('remove-count').value), removeFrom: $('remove-from').value, target: $('convert-enabled').checked ? $('target').value : '', quality: Number($('quality').value), lossless: $('lossless').checked, preserveMetadata: $('preserve-metadata').checked, destination: $('destination').value, resizeDestination: $('resize-destination').value, outputDirectory: outputDirectories.destination, resizeOutputDirectory: outputDirectories['resize-destination'], resizePreserveMetadata: $('resize-preserve-metadata').checked, ...imageSettings() };
}
function resizeAvailable() {
  return $('convert-enabled').checked ? available.kind === 'image' && bitmapTargets.includes($('target').value) : available.resizeWithoutConversion;
}
function metadataAvailable() {
  return available.kind === 'video' || (available.bitmapSources && bitmapTargets.includes($('target').value));
}
function presetStatus(message) { $('preset-status').textContent = message; $('preset-status').hidden = !message; }
function conversionWarning(detail) {
  notice(`Some conversion settings could not be applied to the current batch. ${detail}`);
}
function setStatus(title, detail, type = '') { $('status-title').textContent = title; $('status-detail').textContent = detail; $('status-indicator').className = 'status-indicator ' + type; }
function updateControls() {
  if (!resizeAvailable()) $('resize-enabled').checked = false;
  const opts = options();
  const selectedTarget = $('target').value;
  $('replace-fields').hidden = opts.renameMode !== 'replace';
  $('add-fields').hidden = opts.renameMode !== 'add';
  $('remove-fields').hidden = opts.renameMode !== 'remove';
  const qualityEnabled = available.kind === 'video' || (available.kind === 'image' && ['webp', 'jpg', 'avif'].includes(selectedTarget));
  const losslessEnabled = available.kind === 'image' && ['webp', 'avif'].includes(selectedTarget);
  const iconTarget = Object.hasOwn(iconSizes, selectedTarget);
  $('icon-settings').hidden = !iconTarget;
  for (const format of Object.keys(iconSizes)) {
    $(format + '-size-settings').hidden = selectedTarget !== format;
    $(format + '-sizes').hidden = !opts.iconMultiple;
  }
  document.querySelectorAll('.single-icon-size').forEach(node => { node.hidden = opts.iconMultiple; });
  $('vector-settings').hidden = !available.hasVectors;
  const canResize = resizeAvailable();
  $('resize-enabled').disabled = busy || !canResize;
  $('resize-fields').disabled = busy || !canResize || !opts.resizeEnabled;
  $('resize-fields').hidden = !canResize || !opts.resizeEnabled;
  $('resize-toggle-hint').dataset.unavailable = String(busy || !canResize);
  $('resize-toggle-hint').tabIndex = busy || !canResize ? 0 : -1;
  $('resize-toggle-tooltip').textContent = busy ? 'Wait for this batch to finish before changing resizing.' : opts.convertEnabled && iconTarget ? 'Icon sizes are set in Convert.' : available.resizeReason || 'Choose a bitmap output in Convert to resize.';
  $('resize-output-settings').hidden = opts.convertEnabled;
  $('ai-note').hidden = !['ai-photo', 'ai-cartoon'].includes(opts.upscale);
  $('resize-destination').disabled = busy || opts.convertEnabled;
  $('resize-output-note').textContent = 'Originals are kept. Formats are preserved.' + (state.files.some(file => ['jpg', 'jpeg'].includes(file.extension)) ? ' JPEG uses 100% lossy quality.' : ' Encoding is lossless.');
  $('quality-settings').hidden = !qualityEnabled || (losslessEnabled && opts.lossless);
  $('lossless-label').hidden = !losslessEnabled;
  $('metadata-settings').hidden = !metadataAvailable();
  $('quality-value').textContent = `${opts.quality}% Lossy`;
  $('rename-enabled').disabled = busy;
  $('rename-toggle-hint').dataset.unavailable = String(busy);
  $('rename-toggle-hint').tabIndex = busy ? 0 : -1;
  $('rename-fields').disabled = busy || !opts.renameEnabled;
  $('rename-fields').hidden = !opts.renameEnabled;
  const conversionUnavailable = busy || !available.targets.length;
  $('convert-enabled').disabled = conversionUnavailable;
  $('conversion-fields').disabled = conversionUnavailable || !opts.convertEnabled;
  $('conversion-fields').hidden = !available.targets.length || !opts.convertEnabled;
  $('convert-toggle-hint').dataset.unavailable = String(conversionUnavailable);
  $('convert-toggle-hint').tabIndex = conversionUnavailable ? 0 : -1;
  $('convert-toggle-tooltip').textContent = busy ? 'Wait for this batch to finish before changing conversions.' : available.reason;
  $('quality').disabled = busy || (losslessEnabled && opts.lossless);
  $('destination').disabled = busy || folderBusy;
  for (const id of ['destination', 'resize-destination']) {
    $(id).dataset.previous = $(id).value;
    $(id + '-custom').hidden = $(id).value !== 'custom';
    $(id + '-path').textContent = outputDirectories[id];
    $(id + '-path').title = outputDirectories[id];
    $(id + '-browse').disabled = busy || folderBusy;
  }
  $('save-preset').disabled = busy || presetBusy || folderBusy;
  $('load-preset').disabled = busy || presetBusy || folderBusy;
  $('add-files').disabled = busy;
  $('browse-empty').disabled = busy;
  $('clear').disabled = busy || !state.files.length;
  $('cancel').hidden = !busy;
  $('hatch').disabled = busy || presetBusy || folderBusy || completed || !plan || !plan.changed || !!plan.errors || plan.rows.some(row => row.preview?.pending);
  $('hatch-label').textContent = busy ? 'Hatching…' : 'Hatch';
  $('hatch-count').textContent = plan?.changed ? `${plan.changed} file${plan.changed === 1 ? '' : 's'}` : '';
  $('format-note').textContent = available.kind === 'document' && selectedTarget ? 'Document layout may change. DOC & PDF input extract text only. PDF export omits linked images.'
    : available.kind === 'video' && selectedTarget ? 'First video + audio tracks. Subtitles are omitted. Smaller output is not guaranteed.'
    : iconTarget ? 'The largest readable icon image is used on import. Sizes are in pixels.'
    : selectedTarget === 'jpg' ? 'Transparent areas become white. JPEG uses lossy compression at every quality setting.'
    : ['png', 'tiff'].includes(selectedTarget) ? 'Lossless output. Still images only.'
    : selectedTarget ? 'Still images only. Orientation is applied.' : '';
  $('format-note').hidden = !$('format-note').textContent;
  for (const row of rowNodes.values()) row.remove.disabled = busy;
}
function renderRows() {
  rowNodes.clear();
  const fragment = document.createDocumentFragment();
  for (const row of plan?.rows || []) {
    const node = element('div', 'file-row' + (row.error ? ' error' : !row.changed ? ' unchanged' : '') + (row.preview?.warning ? ' preview-warning' : ''));
    node.setAttribute('role', 'listitem');
    const original = element('div', 'file-cell');
    const type = element('span', `type-icon ${row.kind}`);
    type.append(icon(row.kind));
    const names = element('div', 'file-names');
    const name = element('div', 'file-name', row.name);
    name.title = row.path;
    const source = element('div', 'file-meta import-meta', `${row.extension.toUpperCase() || 'FILE'} · ${bytes(row.size)}`);
    names.append(name, source);
    if (row.preview?.source) names.append(element('div', 'file-meta source-dimensions', row.preview.source));
    original.append(type, names);
    const renamed = element('div', 'file-cell renamed');
    const arrow = icon('arrow', 'row-arrow');
    const preview = element('div', 'file-names');
    const output = element('div', 'file-name', row.renamed);
    output.title = row.output;
    const operations = element('div', 'operation-list');
    operations.setAttribute('aria-label', 'Planned operations');
    const actions = element('div', 'operation-group');
    const sizing = element('div', 'operation-group');
    for (const operation of row.preview?.operations || []) {
      const badge = element('span', `operation-chip operation-${operation.kind}`);
      badge.dataset.operation = operation.kind;
      badge.title = operation.detail;
      const symbol = { rename: 'text', convert: 'convert', upscale: 'upscale', downscale: 'downscale', resize: 'resize', folder: 'folder', ai: 'sparkle' }[operation.kind];
      if (symbol) badge.append(icon(symbol));
      badge.append(document.createTextNode(operation.label));
      (['rename', 'convert', 'folder', 'unchanged'].includes(operation.kind) ? actions : sizing).append(badge);
    }
    if (row.preview?.pending) sizing.append(element('span', 'operation-pending', 'Reading dimensions…'));
    if (actions.childNodes.length) operations.append(actions);
    if (sizing.childNodes.length) operations.append(sizing);
    const meta = element('div', 'file-meta export-status', row.error || row.preview?.warning || '');
    meta.hidden = !meta.textContent;
    meta.title = meta.textContent;
    preview.append(output, operations, meta);
    const remove = element('button', 'icon-button row-remove', '×');
    remove.title = `Remove ${row.name} from batch`;
    remove.setAttribute('aria-label', remove.title);
    remove.disabled = busy;
    remove.addEventListener('click', () => run(async () => applyFiles(await api.remove([row.path]))));
    renamed.append(arrow, preview, remove);
    node.append(original, renamed);
    rowNodes.set(row.path, { node, meta, arrow, remove });
    fragment.append(node);
  }
  $('file-list').replaceChildren(fragment);
  $('file-list').hidden = !state.files.length;
  $('empty-state').hidden = !!state.files.length;
  $('file-count').textContent = state.files.length;
  $('kind-badge').hidden = !state.files.length;
  $('kind-badge').textContent = { image: 'IMAGES', video: 'VIDEOS', document: 'DOCUMENTS', file: 'FILES', mixed: 'MIXED FILE TYPES' }[available.kind] || '';
  $('batch-summary').textContent = state.files.length ? `${state.files.length} file${state.files.length === 1 ? '' : 's'} in this batch` : 'No files added yet';
  $('batch-size').textContent = plan?.bytes ? `${bytes(plan.bytes)} total` : '';
}
async function preview() {
  if (busy) return;
  const id = ++previewId;
  completed = false;
  $('hatch').disabled = true;
  $('show-output').hidden = true;
  try {
    const settings = options();
    const result = await api.preview(settings);
    if (id !== previewId || busy) return;
    if (previewError && $('notice-text').textContent === previewError) notice('');
    previewError = '';
    plan = result;
    available = result.capabilities;
    renderRows();
    updateControls();
    if (result.rows.some(row => row.preview?.pending)) {
      setStatus('Reading image dimensions', 'Checking the planned changes for each file.');
      const detailed = await api.previewDetails(result.previewToken);
      if (id !== previewId || busy || !detailed) return;
      plan = detailed;
      renderRows();
      updateControls();
    }
    if (!state.files.length) setStatus('No files added', 'Add files to prepare a batch.');
    else if (plan.errors) setStatus(`${plan.errors} filename conflict${plan.errors === 1 ? '' : 's'} to resolve`, 'Adjust your settings or remove the highlighted files.', 'error');
    else if (!plan.changed) setStatus('No changes', 'Enable Rename, Convert or Resize and choose your settings.');
    else {
      const warnings = plan.rows.filter(row => row.preview?.warning).length;
      setStatus('Ready to hatch', warnings ? `${warnings} file${warnings === 1 ? '' : 's'} need attention. See Export details.` : settings.target || settings.resizeEnabled ? 'New files will be created. Originals are kept.' : 'Filenames will change in their original folders.', 'ready');
    }
  } catch (error) { if (id === previewId) { plan = null; updateControls(); previewError = errorMessage(error); notice(previewError); } }
}
async function applyFiles(value) {
  if (!value) return;
  const id = ++filesId;
  ++previewId;
  plan = null;
  $('hatch').disabled = true;
  state = { ...state, ...value };
  if (value.rejected?.length) notice(value.rejected.slice(0, 4).join(' '));
  const result = await api.preview({ ...options(), convertEnabled: false, resizeEnabled: false, target: '' });
  if (id !== filesId) return;
  available = result.capabilities;
  const currentTarget = pendingPreset ? pendingPreset.options.target : $('target').value;
  const wantsConversion = pendingPreset ? pendingPreset.options.convertEnabled : $('convert-enabled').checked;
  const supported = available.targets.some(target => target.value === currentTarget);
  $('target').replaceChildren(...(available.targets.length ? available.targets.map(target => new Option(target.label, target.value)) : [new Option('No supported formats', '')]));
  if (supported) $('target').value = currentTarget;
  $('convert-enabled').checked = wantsConversion && supported;
  const wantsResize = pendingPreset ? pendingPreset.options.resizeEnabled : $('resize-enabled').checked;
  $('resize-enabled').checked = !!wantsResize && !!resizeAvailable() && !(wantsConversion && !supported);
  if (pendingPreset && !state.files.length) {
    if (currentTarget) $('target').replaceChildren(new Option(`${currentTarget.toUpperCase()} (waiting for files)`, currentTarget));
    presetStatus(`Loaded ${pendingPreset.name}.${wantsConversion || wantsResize ? ' Image settings will be checked when files are added.' : ''}`);
  } else {
    if (pendingPreset) presetStatus(`Loaded ${pendingPreset.name}.`);
    if (state.files.length && wantsConversion && !supported) {
      conversionWarning(`${currentTarget.toUpperCase()} is not supported by every file. Convert has been turned off.`);
    } else if (pendingPreset && wantsConversion) {
      const warnings = [];
      if ($('lossless').checked && !(available.kind === 'image' && ['webp', 'avif'].includes(currentTarget))) {
        $('lossless').checked = false;
        warnings.push('Lossless compression is not available for this output format.');
      }
      if (wantsResize && !$('resize-enabled').checked) {
        warnings.push('Bitmap resize limits are not available for this output format.');
      }
      if ($('preserve-metadata').checked && !metadataAvailable()) {
        $('preserve-metadata').checked = false;
        warnings.push('Preserve metadata is not available for this batch and output format.');
      }
      if (warnings.length) conversionWarning(warnings.join(' '));
    }
    if (state.files.length && wantsResize && !wantsConversion && !$('resize-enabled').checked) notice(`Some resize settings could not be applied to the current batch. ${available.resizeReason} Resize has been turned off.`);
    pendingPreset = null;
  }
  await preview();
}
async function savePreset() {
  if (busy || presetBusy) return;
  presetBusy = true;
  updateControls();
  try {
    const settings = { ...options(), target: $('target').value };
    if (pendingPreset) { settings.convertEnabled = pendingPreset.options.convertEnabled; settings.target = pendingPreset.options.target; settings.resizeEnabled = pendingPreset.options.resizeEnabled; }
    const result = await api.savePreset(settings);
    if (result) presetStatus(`Saved ${result.name}.`);
  } finally { presetBusy = false; updateControls(); }
}
async function loadPreset() {
  if (busy || presetBusy) return;
  presetBusy = true;
  updateControls();
  try {
    const result = await api.loadPreset();
    if (!result) return;
    clearTimeout(previewTimer);
    ++previewId;
    const opts = result.options;
    $('rename-enabled').checked = opts.renameEnabled;
    $('rename-mode').value = opts.renameMode;
    $('find').value = opts.find;
    $('replace').value = opts.replace;
    $('case-sensitive').checked = opts.caseSensitive;
    $('add-text').value = opts.add;
    $('position').value = opts.position;
    $('remove-count').value = opts.removeCount;
    $('remove-from').value = opts.removeFrom;
    $('quality').value = opts.quality;
    $('lossless').checked = opts.lossless;
    $('preserve-metadata').checked = opts.preserveMetadata;
    $('destination').value = opts.destination;
    $('resize-destination').value = opts.resizeDestination;
    outputDirectories.destination = opts.outputDirectory;
    outputDirectories['resize-destination'] = opts.resizeOutputDirectory;
    $('resize-preserve-metadata').checked = opts.resizePreserveMetadata;
    $('icon-multiple').checked = opts.iconMultiple;
    for (const format of Object.keys(iconSizes)) {
      $(format + '-size').value = opts[format + 'Size'];
      $(format + '-sizes').querySelectorAll('input').forEach(input => { input.checked = opts[format + 'Sizes'].includes(Number(input.value)); });
    }
    $('vector-ppi').value = opts.vectorPpi;
    $('resize-enabled').checked = opts.resizeEnabled;
    for (const [id, key] of [['min-width', 'minWidth'], ['min-height', 'minHeight'], ['max-width', 'maxWidth'], ['max-height', 'maxHeight']]) $(id).value = opts[key] || '';
    $('downscale').value = opts.downscale;
    $('upscale').value = opts.upscale;
    pendingPreset = result;
    notice('');
    await applyFiles(await api.state());
  } finally { presetBusy = false; updateControls(); }
}
async function run(callback) { try { await callback(); } catch (error) { notice(errorMessage(error)); } }
async function browse() { if (!busy) await applyFiles(await api.browse()); }
async function hatch() {
  if ($('hatch').disabled) return;
  // A queued settings preview must not overwrite a fast batch's results.
  clearTimeout(previewTimer);
  busy = true;
  completed = false;
  ++previewId;
  notice('');
  $('progress').hidden = false;
  $('progress').value = 0;
  $('cancel').disabled = false;
  $('cancel').textContent = 'Cancel batch';
  updateControls();
  setStatus('Hatching batch', 'You can cancel safely; finished files will be kept.', 'working');
  try { await api.hatch(options()); }
  catch (error) { busy = false; $('progress').hidden = true; updateControls(); notice(errorMessage(error)); setStatus('This batch needs a quick look', errorMessage(error), 'error'); }
}
function showProgress(progress) {
  $('progress').value = progress.total ? progress.completed / progress.total * 100 : 0;
  setStatus(`Hatching ${Math.min(progress.completed + 1, progress.total)} of ${progress.total}`, progress.name, 'working');
  const row = rowNodes.get(progress.path);
  if (row) {
    row.node.classList.toggle('working', progress.state === 'working');
    if (progress.result) showResult(progress.result);
    else { row.meta.textContent = progress.detail || 'Hatching…'; row.meta.hidden = false; }
  }
}
function showResult(result) {
  const row = rowNodes.get(result.path);
  if (!row) return;
  row.node.classList.remove('working');
  row.node.classList.remove('preview-warning');
  row.node.classList.add(result.status);
  row.meta.textContent = result.status === 'done' ? result.action === 'rename' ? 'Renamed' : `Hatched · ${bytes(result.after)}`
    : result.status === 'cancelled' ? 'Cancelled · original kept' : result.error || 'No change';
  row.meta.title = result.error || '';
  row.meta.hidden = false;
  if (result.status === 'done') row.arrow.replaceWith(icon('check', 'result-icon'));
}
async function finish(result) {
  busy = false;
  completed = true;
  result.results.forEach(showResult);
  const done = result.results.filter(row => row.status === 'done');
  const errors = result.results.filter(row => row.status === 'error');
  const cancelled = result.results.filter(row => row.status === 'cancelled');
  const converted = done.filter(row => ['convert', 'resize'].includes(row.action));
  const saved = converted.reduce((total, row) => total + row.before - row.after, 0);
  lastOutput = done.at(-1)?.output;
  $('show-output').hidden = !lastOutput;
  $('progress').hidden = true;
  $('batch-summary').textContent = `${done.length} hatched${errors.length ? ` · ${errors.length} failed` : ''}${cancelled.length ? ` · ${cancelled.length} cancelled` : ''}`;
  const title = errors.length ? `${done.length} hatched, ${errors.length} need attention` : result.cancelled ? 'Batch cancelled' : 'Batch complete';
  const detail = `${done.length} file${done.length === 1 ? '' : 's'} finished` + (converted.length ? ` · ${saved >= 0 ? bytes(saved) + ' saved' : bytes(-saved) + ' larger'}` : '') + ' · ' + (result.durationMs / 1000).toFixed(1) + ' seconds';
  setStatus(title, detail, errors.length ? 'error' : 'done');
  state = await api.state();
  updateControls();
}
api.onUpdate(message => {
  if (message.type === 'files') run(() => applyFiles(message));
  else if (message.type === 'progress') showProgress(message.progress);
  else if (message.type === 'complete') run(() => finish(message.result));
  else if (message.type === 'failure') { busy = false; completed = false; $('progress').hidden = true; updateControls(); notice(message.error); setStatus('This batch needs a quick look', message.error, 'error'); }
  else if (message.type === 'notice') notice(message.text);
});
$('settings-form').addEventListener('submit', event => event.preventDefault());
$('settings-form').addEventListener('input', event => {
  if (busy) return;
  if (['destination', 'resize-destination'].includes(event.target.id)) return;
  if (event.target.closest('#conversion-section')) pendingPreset = null;
  ++previewId;
  completed = false;
  plan = null;
  updateControls();
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => run(preview), 100);
});
async function chooseOutput(id) {
  if (busy || folderBusy) return;
  const previous = $(id).dataset.previous;
  const previousDirectory = outputDirectories[id];
  clearTimeout(previewTimer); ++previewId;
  if ($(id).value === 'custom') {
    folderBusy = true; updateControls();
    try {
      const selected = await api.chooseOutputDirectory(previousDirectory);
      if (selected) outputDirectories[id] = selected;
      else $(id).value = previous;
    } catch (error) { $(id).value = previous; notice(errorMessage(error)); }
    finally { folderBusy = false; }
  }
  if ($(id).value !== previous || outputDirectories[id] !== previousDirectory) pendingPreset = null;
  await preview();
}
for (const id of ['destination', 'resize-destination']) {
  $(id).addEventListener('change', () => run(() => chooseOutput(id)));
  $(id + '-browse').addEventListener('click', () => run(() => chooseOutput(id)));
}
$('save-preset').addEventListener('click', () => run(savePreset));
$('load-preset').addEventListener('click', () => run(loadPreset));
$('add-files').addEventListener('click', () => run(browse));
$('browse-empty').addEventListener('click', () => run(browse));
$('clear').addEventListener('click', () => run(async () => { notice(''); await applyFiles(await api.clear()); }));
$('hatch').addEventListener('click', () => run(hatch));
$('cancel').addEventListener('click', () => run(async () => { $('cancel').disabled = true; $('cancel').textContent = 'Cancelling…'; await api.cancel(); }));
$('show-output').addEventListener('click', () => run(() => api.reveal(lastOutput)));
$('dismiss-notice').addEventListener('click', () => notice(''));
function integrationControls() {
  if (state.platform === 'darwin') {
    $('integration-title').textContent = 'Finder integration';
    $('integration-description').textContent = 'With batchhatch in Applications, right-click files in Finder and choose Services → Add to batch. No first-run setup is needed. If the menu is missing, refresh it here. Enable or hide it in System Settings → Keyboard → Keyboard Shortcuts → Services.';
    $('toggle-integration').textContent = 'Refresh Finder service';
    return;
  }
  if (state.platform === 'win32' && state.nativeIntegration) {
    $('integration-title').textContent = 'Windows 11 context menu';
    $('integration-description').textContent = state.integration ? 'Add to batch opens the entire selection in one new window, directly from the main Explorer menu. Up to 10,000 files per batch.' : state.integrationMode === 'classic' ? 'The classic shortcut is active under Show more options. Enable the native menu to use the main Windows 11 context menu.' : 'Enable Add to batch in the main Windows 11 Explorer menu. This requires the installed app and a trusted signing certificate.';
  }
  $('toggle-integration').textContent = state.integration ? 'Remove Explorer shortcut' : state.nativeIntegration ? 'Enable Windows 11 menu' : 'Enable Explorer shortcut';
}
$('help').addEventListener('click', () => {
  $('version').textContent = state.version;
  $('toggle-integration').hidden = !['win32', 'darwin'].includes(state.platform) || !state.packaged;
  $('toggle-integration').textContent = state.integration ? 'Remove Explorer shortcut' : 'Enable Explorer shortcut';
  integrationControls();
  $('about-dialog').showModal();
});
$('close-about').addEventListener('click', () => $('about-dialog').close());
$('toggle-integration').addEventListener('click', () => run(async () => {
  $('toggle-integration').disabled = true;
  try {
    await api.integration(state.platform === 'darwin' || !state.integration);
    state = await api.state();
    integrationControls();
  } finally { $('toggle-integration').disabled = false; }
}));
let dragDepth = 0;
document.addEventListener('dragenter', event => { event.preventDefault(); if (busy || !event.dataTransfer.types.includes('Files')) return; dragDepth++; $('drop-overlay').hidden = false; });
document.addEventListener('dragover', event => { event.preventDefault(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy'; });
document.addEventListener('dragleave', event => { event.preventDefault(); dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('drop-overlay').hidden = true; });
document.addEventListener('drop', event => { event.preventDefault(); dragDepth = 0; $('drop-overlay').hidden = true; if (!busy) { const files = Array.from(event.dataTransfer.files); run(async () => applyFiles(await api.drop(files))); } });
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') { event.preventDefault(); run(browse); }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); run(hatch); }
});
run(async () => applyFiles(await api.state()));
