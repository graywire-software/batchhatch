const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { dateContext, formatDate } = require('../src/core/date-format.cjs');
const { expandAddText } = require('../src/core/rename.cjs');
const { inspectFiles, planBatch, DEFAULTS } = require('../src/core/model.cjs');
const { executeBatch } = require('../src/core/engine.cjs');
const { serializePreset, parsePreset } = require('../src/core/presets.cjs');
// Each Node test file has its own process. Exercise a real DST-observing zone.
process.env.TZ = 'America/New_York';
const context = dateContext(new Date(2026, 9, 15, 13, 4, 5).getTime(), 'en-US');
test('df implements calendar, localized names and the documented numeric date codes', () => {
  assert.equal(formatDate('y yy yyyy M MM MMM MMMM d dd', context), '2026 26 2026 10 10 Oct October 15 15');
  assert.equal(formatDate('E EE EEE EEEE D DDD w ww e f F o', context), 'Thu Thu Thu Thursday 288 288 42 42 5 4 3 31');
  assert.equal(formatDate('yyyy-MM-dd, 2024y2M29d', context), '2024-02-29');
  assert.equal(formatDate('D DDD o, 2024y2M29d', context), '60 060 29');
  assert.equal(formatDate('w f, 2021y1M1d', context), '53 5');
  assert.equal(formatDate('w, 2021y1M4d', context), '1');
});
test('df supports 12/24-hour tokens, AM/PM, epoch seconds and local timezone codes', () => {
  assert.equal(formatDate('h hh H HH k kk m mm s ss a A W', context), '1 01 13 13 1 01 4 04 5 05 PM PM 01:04');
  const twentyFour = { ...context, hour12: false };
  assert.equal(formatDate('h hh H HH k kk a-A', twentyFour), '13 13 13 13 13 13 -PM');
  assert.equal(formatDate('h H k kk, 2026y10M15d0h', twentyFour), '0 0 24 24');
  assert.equal(formatDate('h H k kk, 2026y10M15d0h', context), '12 0 0 00');
  assert.equal(formatDate('S', context), String(context.timestamp / 1000));
  assert.equal(formatDate('Z z zzzz', context), '-14400 EDT Eastern Daylight Time');
});
test('df fixed/relative dates handle month ends, leap years and calendar days across DST', () => {
  const january = dateContext(new Date(2024, 0, 31, 23, 59, 58).getTime(), 'en-US');
  assert.equal(formatDate('yyyy-MM-dd, a1M', january), '2024-02-29');
  assert.equal(formatDate('yyyy-MM-dd, 2M', january), '2024-02-29');
  assert.equal(formatDate('yyyy-MM-dd, 2024y2M29da1y', january), '2025-02-28');
  assert.equal(formatDate('yyyy-MM-dd HH-mm-ss, a12m3s', january), '2024-02-01 00-12-01');
  assert.equal(formatDate('yyyy-MM-dd, r1M', january), '2023-12-31');
  assert.equal(formatDate('yyyy-MM-dd, a1wr1d', january), '2024-02-06');
  const spring = dateContext(new Date(2026, 2, 7, 12).getTime(), 'en-US');
  assert.equal(formatDate('yyyy-MM-dd HH Z, a1d', spring), '2026-03-08 12 -14400');
  assert.equal(Number(formatDate('S, a1d', spring)) - Number(formatDate('S', spring)), 23 * 3600);
  const fall = dateContext(new Date(2026, 9, 31, 12).getTime(), 'en-US');
  assert.equal(Number(formatDate('S, a1d', fall)) - Number(formatDate('S', fall)), 25 * 3600);
});
test('df supports quoted formats, literal words, commas and adjacent expressions', () => {
  assert.equal(formatDate('"EEE, MMM d yyyy"', context), 'Thu, Oct 15 2026');
  assert.equal(formatDate('"yyyy-MM-dd \'at\' HH-mm"', context), '2026-10-15 at 13-04');
  assert.equal(formatDate('yyyy\'\'MM', context), "2026'10");
  assert.equal(formatDate('yyyy-MM-dd, "1955y11M12d22h04m00s"', context), '1955-11-12');
  assert.equal(expandAddText('price $-$df(yyyy-MM-dd)$-$nnn(14)$-$df(HH-mm-ss)$', 1, context), 'price $-2026-10-15-015-13-04-05');
  assert.equal(expandAddText('$df(yyyy)$$df(MM)$$nn$', 0, context), '20261001');
  assert.equal(expandAddText('$df(yyyy) $df yyyy $', 0, context), '$df(yyyy) $df yyyy $');
});
test('date names and weekday origin follow the locale while f remains ISO', () => {
  const french = dateContext(context.timestamp, 'fr-FR');
  assert.equal(formatDate('MMMM EEEE e f', french), 'octobre jeudi 4 4');
  assert.equal(formatDate('h a', french), '13 ');
});
test('df rejects invalid dates/formats and never evaluates nested functions or code', () => {
  for (const input of ['', 'yyyy,', 'yyyy, a1d, r1d', 'yyyy, 2023y2M29d', 'yyyy, 13M', 'yyyy, 24h', 'yyyy, 60m', 'yyyy, 1M2M', 'yyyy, a9007199254740993d', 'yyyy, a999999y', 'yyyy, dp(a1d)', 'yyyy, process.exit()', 'YYYY', 'yyyy-MM-dd \'oops', '"yyyy', 'yyyy, tomorrow']) {
    assert.throws(() => formatDate(input, context), /df\(/, input);
  }
});
test('date expansion uses the local timezone, not UTC', () => {
  const script = `const {formatDate,dateContext}=require('./src/core/date-format.cjs'); process.stdout.write(formatDate('yyyy-MM-dd HH-mm Z',dateContext(Date.UTC(2026,0,1,1),'en-US')));`;
  const read = zone => execFileSync(process.execPath, ['-e', script], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, TZ: zone }, encoding: 'utf8' });
  assert.equal(read('America/Los_Angeles'), '2025-12-31 17-00 -28800');
  assert.equal(read('Asia/Tokyo'), '2026-01-01 10-00 32400');
});
test('date plans retain the preview instant, validate final filenames and produce the previewed files', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-date-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const paths = ['z.txt', 'a.txt'].map(name => path.join(directory, name));
  for (const [index, file] of paths.entries()) await fs.writeFile(file, `original ${index}`);
  const { files } = await inspectFiles(paths);
  const settings = { renameMode: 'add', position: 'rename', add: '$df(yyyy-MM-dd)$-$nnn(14)$' };
  const plan = await planBatch(files, settings, undefined, context);
  assert.deepEqual(plan.rows.map(row => row.renamed), ['2026-10-15-014.txt', '2026-10-15-015.txt']);
  for (const add of ['$df(dd/MM/yyyy)$', '$df(HH:mm)$', '$df(yyyy)$', '$df(a)$']) {
    const invalid = await planBatch(files, { ...settings, add }, undefined, { ...context, hour12: false });
    assert.equal(invalid.errors, 2);
  }
  await assert.rejects(planBatch(files, { ...settings, add: '$df(yyyy, 2023y2M29d)$' }), /Invalid day/);
  const result = await executeBatch(files, settings, { renameContext: plan.renameContext });
  assert.deepEqual(result.results.map(row => row.output), plan.rows.map(row => row.output));
  assert.ok(result.results.every(row => row.status === 'done'));
  for (const [index, row] of plan.rows.entries()) assert.equal(await fs.readFile(row.output, 'utf8'), `original ${index}`);
});
test('presets retain date and numbering expressions rather than the rendered timestamp', () => {
  const options = { ...DEFAULTS, renameMode: 'add', add: '$df(yyyy-MM-dd, a1d)$-$nnn(14)$', position: 'rename' };
  const text = serializePreset(options);
  assert.equal(parsePreset(text).add, options.add);
  assert.equal(JSON.parse(text).options.timestamp, undefined);
});
