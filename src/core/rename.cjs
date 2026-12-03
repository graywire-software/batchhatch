const path = require('node:path');
const { dateContext, formatDate } = require('./date-format.cjs');
const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const RENAME_DEFAULTS = Object.freeze({ renameMode: 'replace', find: '', replace: '', caseSensitive: false, add: '', position: 'prefix', removeCount: 1, removeFrom: 'start' });
const RENAME_CHOICES = { renameMode: ['replace', 'add', 'remove'], position: ['prefix', 'suffix', 'rename'], removeFrom: ['start', 'end'] };

function compileAddText(text, context = dateContext()) {
  const pieces = [];
  let end = 0;
  for (const match of text.matchAll(/\$(?:(n+)(?:\((\d*)\))?|df\(([^$]*)\))\$/g)) {
    pieces.push(text.slice(end, match.index));
    pieces.push(match[1] ? { width: match[1].length, start: BigInt(match[2] || '1') } : formatDate(match[3], context));
    end = match.index + match[0].length;
  }
  pieces.push(text.slice(end));
  return index => pieces.map(piece => typeof piece === 'string' ? piece : (piece.start + BigInt(index)).toString().padStart(piece.width, '0')).join('');
}
function expandAddText(text, index = 0, context) {
  return compileAddText(text, context)(index);
}
function validateRemoveCount(count) {
  if (!Number.isInteger(count) || count < 1 || count > 4096) throw new Error('Characters to remove must be a whole number from 1 to 4096.');
}
function normalizeRenameAction(input) {
  const action = { ...RENAME_DEFAULTS };
  for (const [key, values] of Object.entries(RENAME_CHOICES)) {
    if (values.includes(input[key])) action[key] = input[key];
  }
  for (const key of ['find', 'replace', 'add']) {
    if (typeof input[key] === 'string') action[key] = input[key].slice(0, 4096);
  }
  action.caseSensitive = input.caseSensitive === true;
  action.removeCount = input.removeCount === undefined ? RENAME_DEFAULTS.removeCount : input.removeCount;
  return action;
}
function compileRename(options, context = dateContext()) {
  const actions = options.renameEnabled ? [options, ...(options.additionalRenameActions ?? [])] : [];
  const steps = actions.map(action => {
    if (action.renameMode === 'add') {
      const expand = compileAddText(action.add, context);
      return (stem, index) => {
        const text = expand(index);
        return action.position === 'rename' ? text : action.position === 'suffix' ? stem + text : text + stem;
      };
    }
    if (action.renameMode === 'remove') {
      const count = action.removeCount;
      validateRemoveCount(count);
      return stem => {
        const parts = Array.from(characters.segment(stem), part => part.segment);
        return (action.removeFrom === 'end' ? parts.slice(0, Math.max(0, parts.length - count)) : parts.slice(count)).join('');
      };
    }
    if (!action.find) return stem => stem;
    const escaped = action.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(escaped, action.caseSensitive ? 'g' : 'gi');
    return stem => stem.replace(pattern, () => action.replace);
  });
  return (filename, index = 0) => {
    const stem = filename.slice(0, filename.length - path.extname(filename).length);
    return steps.reduce((name, step) => step(name, index), stem);
  };
}
function renameStem(filename, options, index = 0) {
  return compileRename(options)(filename, index) + path.extname(filename);
}
module.exports = { RENAME_DEFAULTS, RENAME_CHOICES, normalizeRenameAction, expandAddText, validateRemoveCount, compileRename, renameStem };
