const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DEFAULTS } = require('./model.cjs');
const { imageOptions } = require('./image-settings.cjs');
const { RENAME_DEFAULTS, RENAME_CHOICES, validateRemoveCount } = require('./rename.cjs');

const FORMAT = 'batchhatch-preset';
const VERSION = 6;
const CHAIN_VERSION = 7;
const MAX_BYTES = 128 * 1024;

// Presets are data only. Copy known settings, including explicit output folders, never input files or arbitrary keys.
function validateFields(input, defaults) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('This preset has no valid settings.');
  const options = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = input[key];
    if (!Object.hasOwn(input, key) || typeof value !== typeof fallback) throw new Error(`Invalid preset setting: ${key}.`);
    options[key] = value;
  }
  return options;
}

function validateRenameAction(action) {
  for (const key of ['find', 'replace', 'add']) {
    if (action[key].length > 4096) throw new Error(`Preset setting ${key} is too long.`);
  }
  for (const [key, values] of Object.entries(RENAME_CHOICES)) {
    if (!values.includes(action[key])) throw new Error(`Invalid preset setting: ${key}.`);
  }
  try { validateRemoveCount(action.removeCount); }
  catch (error) { throw new Error(`Invalid preset: ${error.message}`); }
  return action;
}

function validateOptions(input) {
  const options = validateFields(input, DEFAULTS);
  validateRenameAction(options);
  if (input.additionalRenameActions !== undefined) {
    if (!Array.isArray(input.additionalRenameActions)) throw new Error('Invalid preset rename actions.');
    if (input.additionalRenameActions.length) {
      options.additionalRenameActions = input.additionalRenameActions.map(action => validateRenameAction(validateFields(action, RENAME_DEFAULTS)));
    }
  }
  for (const [key, values] of Object.entries({ destination: ['alongside', 'folder', 'custom'], resizeDestination: ['alongside', 'folder', 'custom'] })) {
    if (!values.includes(options[key])) throw new Error(`Invalid preset setting: ${key}.`);
  }
  for (const key of ['outputDirectory', 'resizeOutputDirectory']) {
    if (options[key].length > 4096 || options[key].includes('\0') || (options[key] && !path.isAbsolute(options[key]))) throw new Error(`Invalid preset output folder: ${key}.`);
  }
  for (const [key, folder] of [['destination', 'outputDirectory'], ['resizeDestination', 'resizeOutputDirectory']]) {
    if (options[key] === 'custom' && !options[folder]) throw new Error('Choose an output folder before saving this preset.');
  }
  if (!Number.isInteger(options.quality) || options.quality < 1 || options.quality > 100) throw new Error('Preset quality must be a whole number from 1 to 100.');
  // Unknown formats remain intact so the UI can warn instead of substituting one.
  if (options.target !== '' && !/^[a-z0-9]{1,16}$/.test(options.target)) throw new Error('Invalid preset conversion format.');
  if (options.convertEnabled && !options.target) throw new Error('This preset enables conversion without an output format.');
  try { return { ...options, ...imageOptions(options) }; }
  catch (error) { throw new Error(`Invalid preset: ${error.message}`); }
}

function serializePreset(options) {
  const validated = validateOptions(options);
  const version = validated.additionalRenameActions ? CHAIN_VERSION : VERSION;
  const text = JSON.stringify({ format: FORMAT, version, options: validated }, null, 2) + '\n';
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new Error('This preset is too large (maximum 128 KB).');
  return text;
}

function parsePreset(text) {
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new Error('This preset is too large (maximum 128 KB).');
  let preset;
  try { preset = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('This preset is not valid JSON.'); }
  if (!preset || preset.format !== FORMAT) throw new Error('This is not a batchhatch preset.');
  if (![VERSION, CHAIN_VERSION].includes(preset.version)) throw new Error('This preset version is not supported. Create a new preset with the current version of batchhatch.');
  const options = validateOptions(preset.options);
  if ((preset.version === CHAIN_VERSION) !== Boolean(options.additionalRenameActions)) throw new Error('Invalid preset rename actions for this version.');
  return options;
}

async function readPreset(file) {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Select a regular .bhp preset file.');
    if (stat.size > MAX_BYTES) throw new Error('This preset is too large (maximum 128 KB).');
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > MAX_BYTES) throw new Error('This preset is too large (maximum 128 KB).');
    return parsePreset(buffer.subarray(0, length).toString('utf8'));
  } finally { await handle.close(); }
}

async function writePreset(file, options) {
  const text = serializePreset(options);
  const temporary = path.join(path.dirname(file), `.batchhatch-preset-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, text, { encoding: 'utf8', flag: 'wx' });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}

module.exports = { serializePreset, parsePreset, readPreset, writePreset, validateOptions };
