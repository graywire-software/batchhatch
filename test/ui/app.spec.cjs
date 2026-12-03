const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { ffmpegPath, runProcess } = require('../../src/core/converters.cjs');
const { DEFAULTS } = require('../../src/core/model.cjs');
const { serializePreset } = require('../../src/core/presets.cjs');
const { icoFrames, icnsChunks } = require('../../src/core/icons.cjs');
sharp.cache(false);
const root = path.resolve(__dirname, '../..');
// Override this to exercise the actual Google Drive / network filesystem.
const artifacts = process.env.BATCHHATCH_TEST_DIRECTORY ? path.resolve(process.env.BATCHHATCH_TEST_DIRECTORY) : path.join(root, '.test-artifacts');
let app;
let page;
let errors;
async function launch(files = []) {
  errors = [];
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    ...(process.env.BATCHHATCH_EXECUTABLE ? { executablePath: process.env.BATCHHATCH_EXECUTABLE } : {}),
    args: [...(process.env.BATCHHATCH_EXECUTABLE ? [] : [root]), '--test-mode', ...files],
    env
  });
  page = await app.firstWindow();
  // Let Electron supply the OS appearance instead of Playwright's default light emulation.
  await page.emulateMedia({ colorScheme: null });
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForSelector('#empty-state', { state: 'attached' });
}
test.beforeEach(async () => { await fs.mkdir(artifacts, { recursive: true }); });
test.afterEach(async () => { if (app) { await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); await app.close().catch(() => {}); app = null; } });
test('macOS Command shortcuts, application menu and open-file events preserve Unicode selections', async () => {
  test.skip(process.platform !== 'darwin', 'macOS application integration');
  const directory = await fs.mkdtemp(path.join(artifacts, 'mac-'));
  const file = path.join(directory, 'café 日本語 🥚.txt');
  await fs.writeFile(file, 'Keep these original bytes.');
  await launch();
  const menu = await app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu().items;
    return { appRole: items[0].role, newBatch: items.find(item => item.label === 'File').submenu.items[0].accelerator };
  });
  expect(menu).toEqual({ appRole: 'appmenu', newBatch: 'CmdOrCtrl+N' });
  await app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] }); }, file);
  await page.keyboard.press('Meta+o');
  await expect(page.locator('.file-row')).toHaveCount(1);
  await expect(page.locator('#status-title')).toHaveText('No changes');
  const clockStart = new Date('2030-01-01T00:00:00Z');
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  await page.locator('#find').fill('café');
  await page.locator('#replace').fill('renamed');
  // Reimporting the same selection refreshes the preview immediately while the
  // settings debounce is still queued. Fast batches must retain their results.
  await page.keyboard.press('Meta+o');
  await expect(page.locator('.file-row')).toHaveCount(1);
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.keyboard.press('Meta+Enter');
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  await page.clock.runFor(200);
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  await expect(page.locator('.file-row.done')).toHaveCount(1);
  const renamed = path.join(directory, 'renamed 日本語 🥚.txt');
  expect(await fs.readFile(renamed, 'utf8')).toBe('Keep these original bytes.');

  const second = path.join(directory, 'another selection.txt');
  await fs.writeFile(second, 'Second original.');
  // Exercise Electron's macOS file-open handoff without changing OS associations.
  const opened = app.waitForEvent('window');
  await app.evaluate(({ app }, files) => {
    for (const file of files) app.emit('open-file', { preventDefault() {} }, file);
  }, [renamed, second]);
  const selection = await opened;
  await expect(selection.locator('.file-row')).toHaveCount(2);
  await expect(selection.locator('.file-cell:not(.renamed) .file-name')).toHaveText(['renamed 日本語 🥚.txt', 'another selection.txt']);
  expect(app.windows()).toHaveLength(2);
  expect(await fs.readFile(second, 'utf8')).toBe('Second original.');
  expect(errors).toEqual([]);
});
test('Remove text previews both ends, prevents empty names, and saves a working preset', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'remove-'));
  const files = ['921096322-file.png', '821096322-other.png'].map(name => path.join(directory, name));
  for (const file of files) await sharp({ create: { width: 16, height: 12, channels: 3, background: 'red' } }).png().toFile(file);
  const originals = await Promise.all(files.map(file => fs.readFile(file)));
  await launch(files);
  await page.locator('#rename-mode').selectOption('remove');
  await page.locator('#remove-count').fill('999');
  await expect(page.locator('#status-title')).toContainText('conflict');
  await expect(page.locator('#hatch')).toBeDisabled();
  await page.locator('#remove-from').selectOption('end');
  await page.locator('#remove-count').fill('4');
  await expect(page.locator('.renamed .file-name').first()).toHaveText('921096322-.png');
  await page.locator('#remove-from').selectOption('start');
  await page.locator('#remove-count').fill('10');
  await expect(page.locator('.renamed .file-name')).toHaveText(['file.png', 'other.png']);
  const preset = path.join(directory, 'remove.bhp');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, preset);
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toContainText('Saved');
  await page.locator('#rename-mode').selectOption('replace');
  await choosePreset(preset);
  await expect(page.locator('#rename-mode')).toHaveValue('remove');
  await expect(page.locator('#remove-count')).toHaveValue('10');
  await expect(page.locator('#remove-from')).toHaveValue('start');
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  for (const [index, name] of ['file.png', 'other.png'].entries()) expect(await fs.readFile(path.join(directory, name))).toEqual(originals[index]);
  expect(errors).toEqual([]);
});

test('Add text numbers prefixes, suffixes and complete names with matching converted outputs', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'number-'));
  const files = ['z.png', 'a.png', 'm.png'].map(name => path.join(directory, name));
  for (const file of files) await sharp({ create: { width: 16, height: 12, channels: 3, background: 'blue' } }).png().toFile(file);
  const originals = await Promise.all(files.map(file => fs.readFile(file)));
  await launch(files);
  await page.locator('#rename-mode').selectOption('add');
  await page.locator('#add-text').fill('Kyle-$nn$-');
  await expect(page.locator('.renamed .file-name')).toHaveText(['Kyle-01-z.png', 'Kyle-02-a.png', 'Kyle-03-m.png']);
  await page.locator('#position').selectOption('suffix');
  await page.locator('#add-text').fill('_$n(0)$');
  await expect(page.locator('.renamed .file-name')).toHaveText(['z_0.png', 'a_1.png', 'm_2.png']);
  await page.locator('#position').selectOption('rename');
  await page.locator('#add-text').fill('');
  await expect(page.locator('#status-title')).toContainText('conflict');
  await expect(page.locator('#hatch')).toBeDisabled();
  await page.locator('#add-text').fill('same');
  await expect(page.locator('#status-title')).toContainText('conflict');
  await page.locator('#add-text').fill('elephant$nnn(14)$');
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('webp');
  await expect(page.locator('.renamed .file-name')).toHaveText(['elephant014.webp', 'elephant015.webp', 'elephant016.webp']);
  const preset = path.join(directory, 'numbers.bhp');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, preset);
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toContainText('Saved');
  await page.locator('#position').selectOption('prefix');
  await choosePreset(preset);
  await expect(page.locator('#position')).toHaveValue('rename');
  await expect(page.locator('#add-text')).toHaveValue('elephant$nnn(14)$');
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  for (let index = 0; index < files.length; index++) {
    expect((await sharp(path.join(directory, `elephant0${14 + index}.webp`)).metadata()).format).toBe('webp');
    expect(await fs.readFile(files[index])).toEqual(originals[index]);
  }
  expect(errors).toEqual([]);
});

test('date expressions and numbering retain the reviewed instant across midnight and preset loading', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'date-'));
  const files = ['z.txt', 'a.txt'].map(name => path.join(directory, name));
  for (const [index, file] of files.entries()) await fs.writeFile(file, `original ${index}`);
  await launch(files);
  await app.evaluate(() => { Date.now = () => new Date(2026, 9, 15, 23, 59, 59).getTime(); });
  await page.locator('#rename-mode').selectOption('add');
  await page.locator('#add-text').fill('$df(yyyy-MM-dd)$-');
  await expect(page.locator('.renamed .file-name')).toHaveText(['2026-10-15-z.txt', '2026-10-15-a.txt']);
  await page.locator('#position').selectOption('suffix');
  await page.locator('#add-text').fill('-$df(yyyy-MM-dd, a1d)$');
  await expect(page.locator('.renamed .file-name')).toHaveText(['z-2026-10-16.txt', 'a-2026-10-16.txt']);
  await page.locator('#position').selectOption('rename');
  const expression = '$df(yyyy-MM-dd_HH-mm-ss)$-$nnn(14)$';
  await page.locator('#add-text').fill(expression);
  const names = ['2026-10-15_23-59-59-014.txt', '2026-10-15_23-59-59-015.txt'];
  await expect(page.locator('.renamed .file-name')).toHaveText(names);
  const preset = path.join(directory, 'date.bhp');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, preset);
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toContainText('Saved');
  expect(JSON.parse(await fs.readFile(preset, 'utf8')).options.add).toBe(expression);
  await page.locator('#add-text').fill('changed-$nn$');
  await choosePreset(preset);
  await expect(page.locator('.renamed .file-name')).toHaveText(names);
  await expect(page.locator('#hatch')).toBeEnabled();
  // The main-process clock advances; the worker has its own real clock. Both
  // must use the reviewed preview instant instead of recalculating date text.
  await app.evaluate(() => { Date.now = () => new Date(2026, 9, 16, 0, 0, 5).getTime(); });
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  for (const [index, name] of names.entries()) expect(await fs.readFile(path.join(directory, name), 'utf8')).toBe(`original ${index}`);
  expect(errors).toEqual([]);
});

test('invalid date expressions and filename separators block Hatch and recover when corrected', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'date-invalid-'));
  const file = path.join(directory, 'original.txt');
  await fs.writeFile(file, 'keep this');
  await launch([file]);
  await page.locator('#rename-mode').selectOption('add');
  await page.locator('#position').selectOption('rename');
  await page.locator('#add-text').fill('$df(yyyy-MM-dd, 2023y2M29d)$');
  await expect(page.locator('#notice-text')).toContainText('Invalid day');
  await expect(page.locator('#hatch')).toBeDisabled();
  await page.locator('#add-text').fill('$df(dd/MM/yyyy)$');
  await expect(page.locator('#status-title')).toContainText('conflict');
  await expect(page.locator('#hatch')).toBeDisabled();
  await page.locator('#add-text').fill('$df(YYYY)$');
  await expect(page.locator('#notice-text')).toContainText('Unsupported df()');
  await expect(page.locator('#hatch')).toBeDisabled();
  await page.locator('#add-text').fill('$df(yyyy-MM-dd, 1955y11M12d)$-$nn$');
  await expect(page.locator('.renamed .file-name')).toHaveText('1955-11-12-01.txt');
  await expect(page.locator('#hatch')).toBeEnabled();
  expect(await fs.readFile(file, 'utf8')).toBe('keep this');
  expect(errors).toEqual([]);
});

test('empty state, live rename preview and CMS workflow produce actual WebP files', async () => {
  await fs.mkdir(artifacts, { recursive: true });
  const directory = await fs.mkdtemp(path.join(artifacts, 'marketing-'));
  const names = ['IMG_launch.png', 'IMG_product-detail.jpg', 'IMG_social-story.png', 'IMG_campaign-hero.jpg', 'IMG_email-banner.png'];
  const files = names.map(name => path.join(directory, name));
  for (let index = 0; index < files.length; index++) await sharp({ create: { width: 320, height: 240, channels: 3, background: ['#b9c7aa', '#edc97c', '#b9c3c9', '#d6b7a4', '#a2b5a0'][index] } }).toFile(files[index]);
  await launch();
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
  await expect(page.locator('#rename-enabled')).toBeChecked();
  await expect(page.locator('#convert-enabled')).not.toBeChecked();
  await expect(page.locator('#convert-enabled')).toBeDisabled();
  await expect(page.locator('#hatch')).toBeDisabled();
  await expect(page.locator('#target')).toBeDisabled();
  if (!process.env.BATCHHATCH_EXECUTABLE) await page.screenshot({ path: path.join(artifacts, 'empty-state.png') });
  // Exercise the real preload IPC using the same native file dialog boundary as the UI.
  await app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: selected }); }, files);
  await page.locator('#add-files').click();
  await expect(page.locator('.file-row')).toHaveCount(5);
  await page.locator('#find').fill('IMG_');
  await page.locator('#replace').fill('summer-');
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('webp');
  await expect(page.locator('.renamed .file-name').first()).toHaveText('summer-launch.webp');
  await expect(page.locator('#quality-value')).toHaveText('75% Lossy');
  await expect(page.locator('#hatch')).toBeEnabled();
  await expect(page.locator('#hatch')).toHaveCSS('background-color', 'rgb(255, 167, 0)');
  await page.locator('#save-preset').scrollIntoViewIfNeeded();
  await expect(page.locator('#save-preset')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#load-preset')).toBeInViewport({ ratio: 1 });
  if (!process.env.BATCHHATCH_EXECUTABLE) await page.screenshot({ path: path.join(artifacts, 'marketing-preview.png') });
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete', { timeout: 30000 });
  await expect(page.locator('.file-row.done')).toHaveCount(5);
  for (const file of files) {
    expect((await fs.stat(file)).size).toBeGreaterThan(0);
    const output = path.join(directory, path.parse(file).name.replace('IMG_', 'summer-') + '.webp');
    expect((await sharp(output).metadata()).format).toBe('webp');
  }
  expect(errors).toEqual([]);
});
test('mixed types disable conversion; Add text suffix updates the preview', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'mixed-'));
  const files = [path.join(directory, 'photo.png'), path.join(directory, 'brief.docx')];
  await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).toFile(files[0]);
  await fs.writeFile(files[1], 'only renamed, never parsed');
  await launch(files);
  await expect(page.locator('.file-row')).toHaveCount(2);
  await expect(page.locator('#target')).toBeDisabled();
  await expect(page.locator('#convert-toggle-tooltip')).toContainText('one file type');
  await expect(page.locator('#convert-enabled')).toBeDisabled();
  await page.locator('#convert-toggle-hint').hover();
  await expect(page.locator('#convert-toggle-tooltip')).toBeVisible();
  await expect(page.locator('#convert-toggle-tooltip')).toContainText('cannot be converted together');
  await page.locator('#rename-mode').selectOption('add');
  await page.locator('#add-text').fill('-final');
  await page.locator('#position').selectOption('suffix');
  await expect(page.locator('.renamed .file-name').first()).toHaveText('photo-final.png');
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  expect((await fs.readdir(directory)).sort()).toEqual(['brief-final.docx', 'photo-final.png']);
  expect(errors).toEqual([]);
});
test('document PDF export uses bundled Chromium and text extraction reads it back', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'document-'));
  const source = path.join(directory, 'campaign.md');
  await fs.writeFile(source, '# Summer campaign\n\nA fresh start for your files.\n');
  await launch([source]);
  await expect(page.locator('.file-row')).toHaveCount(1);
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('pdf');
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete', { timeout: 30000 });
  const pdf = path.join(directory, 'campaign.pdf');
  expect((await fs.readFile(pdf)).subarray(0, 4).toString()).toBe('%PDF');
  await page.locator('#clear').click();
  await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, pdf);
  await page.locator('#add-files').click();
  await expect(page.locator('#target option')).toHaveCount(1);
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('txt');
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete', { timeout: 30000 });
  expect(await fs.readFile(path.join(directory, 'campaign.txt'), 'utf8')).toContain('Summer campaign');
  expect(errors).toEqual([]);
});
test('video conversion runs the bundled executable from the desktop app', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'video-'));
  const file = path.join(directory, 'launch.mp4');
  await runProcess(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=32x32:d=0.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  await launch([file]);
  await expect(page.locator('.file-row')).toHaveCount(1);
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('webm');
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  expect((await fs.stat(path.join(directory, 'launch.webm'))).size).toBeGreaterThan(0);
  expect((await fs.stat(file)).size).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('TXT and Markdown convert to every offered document output without changing originals', async () => {
  test.setTimeout(180000);
  const directory = await fs.mkdtemp(path.join(artifacts, 'all-documents-'));
  const inputs = [
    { name: 'notes.txt', text: 'Batchhatch document check\n\nPlain text stays readable.\n' },
    { name: 'outline.md', text: '# Batchhatch document check\n\nMarkdown stays **readable**.\n' }
  ];
  for (const input of inputs) await fs.writeFile(path.join(directory, input.name), input.text);
  await launch();
  for (const input of inputs) {
    if (await page.locator('#clear').isEnabled()) await page.locator('#clear').click();
    const source = path.join(directory, input.name);
    await app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] }); }, source);
    await page.locator('#add-files').click();
    await expect(page.locator('.file-row')).toHaveCount(1);
    await page.locator('#rename-enabled').uncheck();
    await page.locator('#convert-enabled').check();
    const targets = ['docx', 'pdf', 'md', 'rtf', 'txt', 'odt'].filter(target => '.' + target !== path.extname(source));
    expect(await page.locator('#target option').evaluateAll(options => options.map(option => option.value))).toEqual(targets);
    for (const target of targets) {
      await page.locator('#target').selectOption(target);
      await expect(page.locator('#hatch')).toBeEnabled();
      await page.locator('#hatch').click();
      await expect(page.locator('#status-title')).toHaveText('Batch complete', { timeout: 30000 });
      await expect(page.locator('.file-row.done')).toHaveCount(1);
      const output = path.join(directory, path.parse(source).name + '.' + target);
      const content = await fs.readFile(output);
      expect(content.length).toBeGreaterThan(0);
      if (target === 'pdf') expect(content.subarray(0, 4).toString()).toBe('%PDF');
      else if (['docx', 'odt'].includes(target)) expect(content.subarray(0, 2).toString()).toBe('PK');
      else if (target === 'rtf') expect(content.toString()).toMatch(/^\{\\rtf/);
      else expect(content.toString()).toContain('Batchhatch document check');
      expect(await fs.readFile(source, 'utf8')).toBe(input.text);
    }
  }
  expect((await fs.readdir(directory)).some(name => name.startsWith('.batchhatch-'))).toBe(false);
  expect(errors).toEqual([]);
});

test('operation switches retain settings while excluding disabled operations from actual output', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'switches-'));
  const input = path.join(directory, 'IMG_product.png');
  await sharp({ create: { width: 32, height: 24, channels: 3, background: 'green' } }).toFile(input);
  const original = await fs.readFile(input);
  await launch([input]);
  await expect(page.locator('.file-row')).toHaveCount(1);
  await expect(page.locator('#rename-enabled')).toBeChecked();
  await expect(page.locator('#convert-enabled')).not.toBeChecked();
  await expect(page.locator('#target')).toBeDisabled();
  await expect(page.locator('#destination')).toBeDisabled();
  await page.locator('#find').fill('IMG_');
  await page.locator('#replace').fill('summer-');
  await expect(page.locator('.renamed .file-name')).toHaveText('summer-product.png');
  await page.locator('#convert-enabled').check();
  await page.locator('#destination').selectOption('folder');
  await expect(page.locator('.renamed .file-name')).toHaveText('summer-product.webp');
  await page.locator('#convert-enabled').uncheck();
  await expect(page.locator('.renamed .file-name')).toHaveText('summer-product.png');
  await expect(page.locator('#destination')).toBeDisabled();
  await page.locator('#rename-enabled').uncheck();
  await expect(page.locator('.renamed .file-name')).toHaveText('IMG_product.png');
  await expect(page.locator('#hatch')).toBeDisabled();
  await expect(page.locator('#find')).toBeDisabled();
  await expect(page.locator('#replace')).toHaveValue('summer-');
  await page.locator('#rename-enabled').check();
  await page.locator('#replace').fill('../');
  await expect(page.locator('.file-row.error')).toHaveCount(1);
  await page.locator('#rename-enabled').uncheck();
  await page.locator('#convert-enabled').check();
  await expect(page.locator('.renamed .file-name')).toHaveText('IMG_product.webp');
  await expect(page.locator('#destination')).toHaveValue('folder');
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  expect((await fs.readdir(directory)).sort()).toEqual(['IMG_product.png', 'hatched']);
  expect(await fs.readdir(path.join(directory, 'hatched'))).toEqual(['IMG_product.webp']);
  expect(await fs.readFile(input)).toEqual(original);
  expect((await sharp(path.join(directory, 'hatched', 'IMG_product.webp')).metadata()).format).toBe('webp');
  expect(errors).toEqual([]);
});

test('adding mismatched files turns Convert off and removing them does not silently enable it', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'capabilities-'));
  const image = path.join(directory, 'photo.png');
  const document = path.join(directory, 'brief.txt');
  await sharp({ create: { width: 8, height: 8, channels: 3, background: 'green' } }).toFile(image);
  await fs.writeFile(document, 'brief');
  await launch([image]);
  await expect(page.locator('.file-row')).toHaveCount(1);
  await page.locator('#convert-enabled').check();
  await expect(page.locator('.renamed .file-name')).toHaveText('photo.webp');
  await app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] }); }, document);
  await page.locator('#add-files').click();
  await expect(page.locator('.file-row')).toHaveCount(2);
  await expect(page.locator('#convert-enabled')).not.toBeChecked();
  await expect(page.locator('#convert-enabled')).toBeDisabled();
  await expect(page.locator('#hatch')).toBeDisabled();
  await page.locator('.file-row').last().hover();
  await page.getByRole('button', { name: 'Remove brief.txt from batch' }).click();
  await expect(page.locator('.file-row')).toHaveCount(1);
  await expect(page.locator('#convert-enabled')).toBeEnabled();
  await expect(page.locator('#convert-enabled')).not.toBeChecked();
  await expect(page.locator('#target')).toBeDisabled();
  await expect(page.locator('.renamed .file-name')).toHaveText('photo.png');
  expect(errors).toEqual([]);
});

test('system theme changes reach controls and Help while preserving settings', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'theme-'));
  const files = ['IMG_launch.png', 'IMG_product.jpg'].map(name => path.join(directory, name));
  for (const file of files) await sharp({ create: { width: 24, height: 18, channels: 3, background: 'green' } }).toFile(file);
  await launch(files);
  await expect(page.locator('.file-row')).toHaveCount(2);
  expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('system');
  await page.locator('#find').fill('IMG_');
  await page.locator('#replace').fill('summer-');
  await page.locator('#convert-enabled').check();
  await expect(page.locator('.renamed .file-name').first()).toHaveText('summer-launch.webp');
  // Exercise Electron's native theme event without changing the user's OS settings.
  for (const theme of ['light', 'dark', 'light']) {
    await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
    await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
    await expect(page.locator('#find')).toHaveCSS('background-color', theme === 'dark' ? 'rgb(37, 34, 30)' : 'rgb(255, 254, 251)');
    await expect(page.locator('#help')).toHaveCSS('background-color', theme === 'dark' ? 'rgb(37, 34, 30)' : 'rgb(255, 254, 251)');
    await expect(page.locator('#save-preset')).toHaveCSS('background-color', theme === 'dark' ? 'rgb(37, 34, 30)' : 'rgb(255, 254, 251)');
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor())).toMatch(theme === 'dark' ? /1d1b18$/i : /faf9f6$/i);
    await expect(page.locator('#replace')).toHaveValue('summer-');
    await expect(page.locator('#convert-enabled')).toBeChecked();
    if (!process.env.BATCHHATCH_EXECUTABLE) await page.screenshot({ path: path.join(artifacts, 'theme-' + theme + '.png') });
    await page.getByRole('button', { name: 'Help', exact: true }).click();
    await expect(page.locator('#about-dialog')).toBeVisible();
    await expect(page.locator('#about-dialog')).toHaveCSS('background-color', theme === 'dark' ? 'rgb(37, 34, 30)' : 'rgb(255, 254, 251)');
    await page.locator('#close-about').click();
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640));
  await expect(page.locator('#help')).toBeInViewport();
  await expect(page.locator('#hatch')).toBeInViewport();
  await page.locator('#destination').scrollIntoViewIfNeeded();
  await expect(page.locator('#destination')).toBeInViewport();
  await page.locator('#load-preset').scrollIntoViewIfNeeded();
  await expect(page.locator('#load-preset')).toBeInViewport();
  await expect(page.locator('#help')).toBeInViewport();
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'system'; });
  expect(errors).toEqual([]);
});

async function choosePreset(file) {
  await app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async (_window, options) => {
    if (options.title !== 'Load preset' || options.filters[0].extensions[0] !== 'bhp') throw new Error('Wrong preset dialog');
    return { canceled: false, filePaths: [selected] };
  }; }, file);
  await page.locator('#load-preset').click();
}
async function chooseBatch(files) {
  await app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: selected }); }, files);
  await page.locator('#add-files').click();
}

test('presets save and restore both actions through native dialogs and produce the previewed output', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'preset-combined-'));
  const source = path.join(directory, 'IMG_launch.png');
  const preset = path.join(directory, 'marketing.bhp');
  await sharp({ create: { width: 32, height: 24, channels: 3, background: 'gold' } }).toFile(source);
  const original = await fs.readFile(source);
  await launch([source]);
  await expect(page.locator('.file-row')).toHaveCount(1);
  await expect(page.getByText('CMS ready', { exact: true })).toHaveCount(0);
  await expect(page.locator('#presets-heading')).toHaveText('Presets');
  await page.locator('#find').fill('IMG_');
  await page.locator('#case-sensitive').check();
  await page.locator('#replace').fill('summer-');
  await page.locator('#convert-enabled').check();
  await page.locator('#quality').evaluate(input => { input.value = '63'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#destination').selectOption('folder');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async (_window, options) => {
    if (options.filters[0].extensions[0] !== 'bhp') throw new Error('Wrong preset filter');
    return { canceled: false, filePath: file };
  }; }, preset);
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toHaveText('Saved marketing.bhp.');
  const saved = JSON.parse(await fs.readFile(preset, 'utf8'));
  expect(saved).toEqual({ format: 'batchhatch-preset', version: 6, options: { ...DEFAULTS, find: 'IMG_', replace: 'summer-', caseSensitive: true, convertEnabled: true, target: 'webp', quality: 63, destination: 'folder' } });
  await page.locator('#replace').fill('wrong-');
  await page.locator('#rename-enabled').uncheck();
  await page.locator('#convert-enabled').uncheck();
  await choosePreset(preset);
  await expect(page.locator('#preset-status')).toHaveText('Loaded marketing.bhp.');
  await expect(page.locator('#rename-enabled')).toBeChecked();
  await expect(page.locator('#convert-enabled')).toBeChecked();
  await expect(page.locator('#case-sensitive')).toBeChecked();
  await expect(page.locator('#quality')).toHaveValue('63');
  await expect(page.locator('#destination')).toHaveValue('folder');
  await expect(page.locator('.renamed .file-name')).toHaveText('summer-launch.webp');
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toHaveText('Saved marketing.bhp.');
  expect(JSON.parse(await fs.readFile(preset, 'utf8'))).toEqual(saved);
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  expect((await sharp(path.join(directory, 'hatched', 'summer-launch.webp')).metadata()).format).toBe('webp');
  expect(await fs.readFile(source)).toEqual(original);
  expect(errors).toEqual([]);
});

test('conversion-only presets load and save before files, then preserve stems and originals', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'preset-before-'));
  const preset = path.join(directory, 'convert.bhp');
  const copied = path.join(directory, 'copy.bhp');
  const settings = { ...DEFAULTS, renameEnabled: false, find: 'IMG_', replace: 'must-not-rename-', convertEnabled: true, target: 'webp', quality: 75, lossless: true, destination: 'folder' };
  await fs.writeFile(preset, serializePreset(settings));
  const files = ['IMG_launch.png', 'IMG_detail.jpg'].map(name => path.join(directory, name));
  for (const file of files) await sharp({ create: { width: 8, height: 8, channels: 3, background: 'gold' } }).toFile(file);
  const originals = await Promise.all(files.map(file => fs.readFile(file)));
  await launch();
  await choosePreset(preset);
  await expect(page.locator('#preset-status')).toContainText('Image settings will be checked when files are added');
  await expect(page.locator('#notice')).toBeHidden();
  await expect(page.locator('#rename-enabled')).not.toBeChecked();
  await expect(page.locator('#convert-enabled')).toBeDisabled();
  await expect(page.locator('#hatch')).toBeDisabled();
  // Saving again before selecting files must retain the waiting conversion.
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, copied.slice(0, -4));
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toHaveText('Saved copy.bhp.');
  expect(JSON.parse(await fs.readFile(copied, 'utf8')).options).toEqual(settings);
  await chooseBatch(files);
  await expect(page.locator('.file-row')).toHaveCount(2);
  await expect(page.locator('#convert-enabled')).toBeChecked();
  await expect(page.locator('#lossless')).toBeChecked();
  await expect(page.locator('#quality')).toBeHidden();
  await expect(page.locator('.renamed .file-name')).toHaveText(['IMG_launch.webp', 'IMG_detail.webp']);
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  for (let index = 0; index < files.length; index++) {
    expect(await fs.readFile(files[index])).toEqual(originals[index]);
    expect((await sharp(path.join(directory, 'hatched', path.parse(files[index]).name + '.webp')).metadata()).format).toBe('webp');
  }
  expect(errors).toEqual([]);
});

test('rename-only presets load before and after a mixed batch with prefix and suffix actions', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'preset-rename-'));
  const preset = path.join(directory, 'rename.bhp');
  const files = ['photo.png', 'notes.md'].map(name => path.join(directory, name));
  for (const file of files) await fs.writeFile(file, 'rename only');
  const settings = { ...DEFAULTS, renameMode: 'add', add: '-final', position: 'suffix', target: 'webp' };
  await fs.writeFile(preset, serializePreset(settings));
  await launch();
  await choosePreset(preset);
  await expect(page.locator('#preset-status')).toHaveText('Loaded rename.bhp.');
  await chooseBatch(files);
  await expect(page.locator('.renamed .file-name')).toHaveText(['photo-final.png', 'notes-final.md']);
  await expect(page.locator('#notice')).toBeHidden();
  await expect(page.locator('#convert-enabled')).not.toBeChecked();
  await fs.writeFile(preset, serializePreset({ ...settings, add: 'new-', position: 'prefix' }));
  await choosePreset(preset);
  await expect(page.locator('.renamed .file-name')).toHaveText(['new-photo.png', 'new-notes.md']);
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  expect((await fs.readdir(directory)).sort()).toEqual(['new-notes.md', 'new-photo.png', 'rename.bhp']);
  expect(errors).toEqual([]);
});

test('unsupported preset conversions warn without substituting another format or dropping rename settings', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'preset-unsupported-'));
  const preset = path.join(directory, 'unsupported.bhp');
  const files = ['photo.png', 'notes.md', 'legacy.doc'].map(name => path.join(directory, name));
  for (const file of files) await fs.writeFile(file, 'preview only');
  await launch();
  for (const scenario of [
    { files: [files[0]], target: 'pdf' },
    { files: files.slice(0, 2), target: 'webp' },
    { files: files.slice(1), target: 'pdf' },
    { files: [files[0]], target: 'future' }
  ]) {
    if (await page.locator('#clear').isEnabled()) await page.locator('#clear').click();
    await chooseBatch(scenario.files);
    await expect(page.locator('.file-row')).toHaveCount(scenario.files.length);
    await fs.writeFile(preset, serializePreset({ ...DEFAULTS, renameMode: 'add', add: 'ready-', convertEnabled: true, target: scenario.target }));
    await choosePreset(preset);
    await expect(page.locator('#notice-text')).toContainText('Some conversion settings could not be applied to the current batch');
    await expect(page.locator('#notice-text')).toContainText('Convert has been turned off');
    await expect(page.locator('#convert-enabled')).not.toBeChecked();
    await expect(page.locator('#target')).toBeDisabled();
    await expect(page.locator('#rename-enabled')).toBeChecked();
    await expect(page.locator('.renamed .file-name')).toHaveText(scenario.files.map(file => 'ready-' + path.basename(file)));
  }
  // Loading while empty defers the same warning until incompatible files arrive.
  await page.locator('#clear').click();
  await choosePreset(preset);
  await expect(page.locator('#notice')).toBeHidden();
  await chooseBatch(files.slice(0, 2));
  await expect(page.locator('#notice-text')).toContainText('Some conversion settings could not be applied');
  await expect(page.locator('#convert-enabled')).not.toBeChecked();
  await page.locator('#clear').click();
  await fs.writeFile(preset, serializePreset({ ...DEFAULTS, convertEnabled: true, target: 'jpg', lossless: true }));
  await choosePreset(preset);
  await chooseBatch([files[0]]);
  await expect(page.locator('#convert-enabled')).toBeChecked();
  await expect(page.locator('#target')).toHaveValue('jpg');
  await expect(page.locator('#lossless')).not.toBeChecked();
  await expect(page.locator('#notice-text')).toContainText('Lossless compression is not available');
  expect(errors).toEqual([]);
});

test('invalid presets and cancelled dialogs leave existing settings and files untouched', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'preset-invalid-'));
  const preset = path.join(directory, 'invalid.bhp');
  const source = path.join(directory, 'photo.png');
  await fs.writeFile(source, 'preview only');
  await launch([source]);
  await expect(page.locator('.file-row')).toHaveCount(1);
  await page.locator('#rename-mode').selectOption('add');
  await page.locator('#add-text').fill('keep-');
  await page.locator('#convert-enabled').check();
  await page.locator('#quality').evaluate(input => { input.value = '61'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await expect(page.locator('.renamed .file-name')).toHaveText('keep-photo.webp');
  for (const content of ['{broken', serializePreset(DEFAULTS).replace('"version": 6', '"version": 99'), serializePreset(DEFAULTS).replace('"renameEnabled": true', '"renameEnabled": "false"')]) {
    await fs.writeFile(preset, content);
    await choosePreset(preset);
    await expect(page.locator('#notice')).toBeVisible();
    await expect(page.locator('#load-preset')).toBeEnabled();
    await expect(page.locator('#convert-enabled')).toBeChecked();
    await expect(page.locator('#quality')).toHaveValue('61');
    await expect(page.locator('.renamed .file-name')).toHaveText('keep-photo.webp');
    await page.locator('#dismiss-notice').click();
  }
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    dialog.showSaveDialog = async () => ({ canceled: true });
  });
  await page.locator('#load-preset').click();
  await expect(page.locator('#load-preset')).toBeEnabled();
  await page.locator('#save-preset').click();
  await expect(page.locator('#save-preset')).toBeEnabled();
  await expect(page.locator('#notice')).toBeHidden();
  await expect(page.locator('#preset-status')).toBeHidden();
  await expect(page.locator('.renamed .file-name')).toHaveText('keep-photo.webp');
  expect(await fs.readFile(source, 'utf8')).toBe('preview only');
  expect((await fs.readdir(directory)).sort()).toEqual(['invalid.bhp', 'photo.png']);
  expect(errors).toEqual([]);
});

test('icon controls export selected sizes from mixed image/vector sources and load their preset before files', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'icons-ui-'));
  const files = ['photo.png', 'mark.svg'].map(name => path.join(directory, name));
  await sharp({ create: { width: 100, height: 50, channels: 4, background: 'gold' } }).png().toFile(files[0]);
  await fs.writeFile(files[1], '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="gold"/></svg>');
  const preset = path.join(directory, 'icons.bhp');
  await launch(files);
  await expect(page.locator('.file-row')).toHaveCount(2);
  await page.locator('#rename-enabled').uncheck();
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('ico');
  await expect(page.locator('#icon-multiple')).toBeChecked();
  await expect(page.locator('#ico-sizes input')).toHaveCount(7);
  await expect(page.locator('#icns-size-settings')).toBeHidden();
  await expect(page.locator('#resize-enabled')).toBeDisabled();
  await expect(page.locator('#resize-toggle-tooltip')).toHaveText('Icon sizes are set in Convert.');
  for (const size of [16, 24, 48, 64]) await page.getByRole('checkbox', { name: `ICO ${size}px`, exact: true }).uncheck();
  await page.locator('#vector-ppi').fill('192');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, preset);
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toHaveText('Saved icons.bhp.');
  expect(JSON.parse(await fs.readFile(preset, 'utf8')).options.icoSizes).toEqual([32, 128, 256]);
  await page.locator('#clear').click();
  await choosePreset(preset);
  await expect(page.locator('#preset-status')).toContainText('when files are added');
  await chooseBatch(files);
  await expect(page.locator('#target')).toHaveValue('ico');
  await expect(page.locator('#vector-ppi')).toHaveValue('192');
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete', { timeout: 30000 });
  const icons = files.map(file => path.join(directory, path.parse(file).name + '.ico'));
  for (const icon of icons) expect(icoFrames(await fs.readFile(icon)).map(frame => frame.width)).toEqual([256, 128, 32]);
  await page.locator('#clear').click();
  await chooseBatch(icons);
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('icns');
  await expect(page.getByRole('checkbox', { name: 'ICNS 1024px', exact: true })).toBeVisible();
  await page.locator('#icon-multiple').uncheck();
  await page.locator('#icns-size').selectOption('512');
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  for (const icon of icons) expect([...new Set(icnsChunks(await fs.readFile(icon.replace(/\.ico$/, '.icns'))).map(frame => frame.size))]).toEqual([512]);
  expect(errors).toEqual([]);
});

test('vector rasterization and bitmap resize run together and persist through presets', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'vectors-ui-'));
  const svg = path.join(directory, 'logo.svg'), eps = path.join(directory, 'art.eps'), ai = path.join(directory, 'artboard.ai');
  await fs.writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="0.5in"><rect width="100%" height="100%" fill="red"/></svg>');
  const postscript = '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 72 36\n%%EndComments\n1 0 0 setrgbcolor 0 0 72 36 rectfill showpage\n%%EOF\n';
  await fs.writeFile(eps, postscript); await fs.writeFile(ai, postscript);
  const files = [svg, eps, ai], preset = path.join(directory, 'rasterize.bhp');
  await launch(files);
  await expect(page.locator('.file-row')).toHaveCount(3);
  await page.locator('#rename-enabled').uncheck();
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('png');
  for (const target of ['svg', 'eps', 'ai']) await expect(page.locator(`#target option[value=${target}]`)).toHaveCount(0);
  await page.locator('#vector-ppi').fill('288');
  await page.locator('#resize-enabled').check();
  await page.locator('#min-width').fill('576');
  await page.locator('#max-height').fill('300');
  await page.locator('#upscale').selectOption('nearest');
  await page.locator('#downscale').selectOption('linear');
  await page.locator('#destination').selectOption('folder');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, preset);
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toHaveText('Saved rasterize.bhp.');
  await page.locator('#resize-enabled').uncheck();
  await page.locator('#vector-ppi').fill('72');
  await choosePreset(preset);
  await expect(page.locator('#resize-enabled')).toBeChecked();
  await expect(page.locator('#min-width')).toHaveValue('576');
  await expect(page.locator('#max-height')).toHaveValue('300');
  await expect(page.locator('#upscale')).toHaveValue('nearest');
  await expect(page.locator('#downscale')).toHaveValue('linear');
  await expect(page.locator('#vector-ppi')).toHaveValue('288');
  await expect(page.locator('#hatch')).toBeEnabled();
  if (!process.env.BATCHHATCH_EXECUTABLE) {
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
    await page.locator('#resize-heading').scrollIntoViewIfNeeded();
    await expect(page.locator('#min-width')).toHaveCSS('background-color', 'rgb(255, 254, 251)');
    await page.screenshot({ path: path.join(artifacts, 'resize-preview.png') });
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark'; });
    await expect(page.locator('#min-width')).toHaveCSS('background-color', 'rgb(37, 34, 30)');
    await page.screenshot({ path: path.join(artifacts, 'resize-dark.png') });
  }
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete', { timeout: 45000 });
  for (const file of files) {
    const info = await sharp(path.join(directory, 'hatched', path.parse(file).name + '.png')).metadata();
    expect([info.width, info.height]).toEqual([576, 288]);
    expect((await fs.stat(file)).size).toBeGreaterThan(0);
  }
  expect(errors).toEqual([]);
});

test('resize rejects impossible bounds, reports aspect conflicts per file and keeps originals', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'resize-ui-'));
  const files = ['wide.png', 'tall.png'].map(name => path.join(directory, name));
  for (let i = 0; i < files.length; i++) await sharp({ create: { width: i ? 100 : 400, height: 200, channels: 3, background: 'blue' } }).png().toFile(files[i]);
  const originals = await Promise.all(files.map(file => fs.readFile(file)));
  await launch(files);
  await expect(page.locator('.file-row')).toHaveCount(2);
  await page.locator('#rename-enabled').uncheck();
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('png');
  await page.locator('#destination').selectOption('folder');
  await page.locator('#resize-enabled').check();
  await page.locator('#min-width').fill('300');
  await page.locator('#max-width').fill('100');
  await expect(page.locator('#hatch')).toBeDisabled();
  await expect(page.locator('#notice-text')).toContainText('Minimum dimensions cannot exceed maximum');
  await page.locator('#max-width').fill('');
  await page.locator('#max-height').fill('200');
  await expect(page.locator('#notice')).toBeHidden();
  await expect(page.locator('#hatch')).toBeEnabled();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640));
  await page.locator('#upscale').scrollIntoViewIfNeeded();
  await expect(page.locator('#upscale')).toBeInViewport();
  await expect(page.locator('#help')).toBeInViewport();
  await expect(page.locator('#hatch')).toBeInViewport();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('1 hatched, 1 need attention');
  await expect(page.locator('.file-row.error .renamed .file-meta')).toContainText('aspect ratio');
  const info = await sharp(path.join(directory, 'hatched', 'wide.png')).metadata();
  expect([info.width, info.height]).toEqual([400, 200]);
  expect(await fs.readdir(path.join(directory, 'hatched'))).toEqual(['wide.png']);
  for (let i = 0; i < files.length; i++) expect(await fs.readFile(files[i])).toEqual(originals[i]);
  expect(errors).toEqual([]);
});

test('obsolete presets are rejected while current settings remain intact', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'legacy-preset-ui-'));
  const file = path.join(directory, 'photo.png'), preset = path.join(directory, 'legacy.bhp');
  await sharp({ create: { width: 100, height: 50, channels: 3, background: 'green' } }).png().toFile(file);
  const old = { renameEnabled: false, convertEnabled: true, renameMode: 'replace', find: '', replace: '', caseSensitive: false, add: '', position: 'prefix', target: 'webp', quality: 75, lossless: false, destination: 'alongside' };
  await fs.writeFile(preset, JSON.stringify({ format: 'batchhatch-preset', version: 1, options: old }));
  await launch([file]);
  await expect(page.locator('.file-row')).toHaveCount(1);
  await page.locator('#convert-enabled').check();
  await page.locator('#resize-enabled').check();
  await page.locator('#min-width').fill('900');
  await choosePreset(preset);
  await expect(page.locator('#resize-enabled')).toBeChecked();
  await expect(page.locator('#min-width')).toHaveValue('900');
  await expect(page.locator('#notice-text')).toContainText('Create a new preset');
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  const info = await sharp(path.join(directory, 'photo.webp')).metadata();
  expect([info.width, info.height]).toEqual([900, 450]);
  expect(errors).toEqual([]);
});

test('Import and Export show each planned operation and per-file scaling before Hatch', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'operations-ui-'));
  const names = ['IMG_campaign-hero.png', 'IMG_product-detail.png', 'IMG_email-banner.png'];
  const sizes = [[1600, 800], [200, 100], [800, 400]];
  const files = names.map(name => path.join(directory, name));
  for (let index = 0; index < files.length; index++) await sharp({ create: { width: sizes[index][0], height: sizes[index][1], channels: 3, background: '#ffa700' } }).png().toFile(files[index]);
  await launch(files);
  await expect(page.locator('.table-heading')).toHaveText('Import Export');
  await expect(page.getByRole('list', { name: 'Import files and planned exports' })).toBeVisible();
  await page.locator('#find').fill('IMG_');
  await page.locator('#replace').fill('summer-');
  await page.locator('#convert-enabled').check();
  await page.locator('#resize-enabled').check();
  await page.locator('#min-width').fill('600');
  await page.locator('#max-width').fill('1000');
  const row = index => page.locator('.file-row').nth(index);
  await expect(row(0).locator('.source-dimensions')).toHaveText('1600 × 800 px');
  await expect(row(0).locator('[data-operation=downscale]')).toHaveText('Downscale → 1000 × 500 px');
  await expect(row(1).locator('[data-operation=upscale]')).toHaveText('Upscale → 600 × 300 px');
  await expect(row(2).locator('[data-operation=unchanged-size]')).toHaveText('Size unchanged · 800 × 400 px');
  await expect(page.locator('[data-operation=rename]')).toHaveCount(3);
  await expect(row(0).locator('[data-operation=convert]')).toHaveText('PNG → WebP · 75%');
  await expect(row(0).locator('.renamed .file-name')).toHaveText('summer-campaign-hero.webp');
  await expect(page.locator('#hatch')).toBeEnabled();
  expect((await fs.readdir(directory)).sort()).toEqual([...names].sort());
  const requests = await page.evaluate(async () => {
    const options = { renameEnabled: false, convertEnabled: true, target: 'webp', resizeEnabled: true, maxWidth: 900 };
    const old = await window.batchhatch.preview(options);
    const current = await window.batchhatch.preview({ ...options, maxWidth: 700 });
    const pending = window.batchhatch.previewDetails(current.previewToken);
    const obsolete = await window.batchhatch.previewDetails(old.previewToken);
    const latest = await pending;
    return { obsolete, output: latest.rows[0].preview.output };
  });
  expect(requests).toEqual({ obsolete: null, output: { width: 700, height: 350 } });
  if (!process.env.BATCHHATCH_EXECUTABLE) {
    for (const theme of ['light', 'dark']) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await expect(page.locator('#add-files')).toHaveCSS('background-color', theme === 'dark' ? 'rgb(37, 34, 30)' : 'rgb(255, 254, 251)');
      await expect(row(0).locator('[data-operation=downscale]')).toHaveCSS('color', theme === 'dark' ? 'rgb(255, 167, 0)' : 'rgb(128, 84, 0)');
      await page.mouse.move(700, 600);
      await page.screenshot({ path: path.join(artifacts, `operations-${theme}.png`) });
    }
  }
  await page.locator('#rename-enabled').uncheck();
  await expect(page.locator('[data-operation=rename]')).toHaveCount(0);
  await page.locator('#lossless').check();
  await expect(row(0).locator('[data-operation=convert]')).toHaveText('PNG → WebP · lossless');
  await page.locator('#resize-enabled').uncheck();
  await page.locator('#convert-enabled').uncheck();
  await expect(page.locator('[data-operation=convert]')).toHaveCount(0);
  await expect(page.locator('[data-operation=upscale], [data-operation=downscale]')).toHaveCount(0);
  await expect(page.locator('[data-operation=unchanged]')).toHaveCount(3);
  await expect(page.locator('#hatch')).toBeDisabled();
  await page.locator('#convert-enabled').check();
  await page.locator('#resize-enabled').check();
  // Change several settings before previous requests have had time to settle.
  await page.locator('#max-width').fill('1400');
  await page.locator('#min-width').fill('1200');
  await page.locator('#min-width').fill('600');
  await page.locator('#max-width').fill('1000');
  await expect(row(0).locator('[data-operation=downscale]')).toHaveText('Downscale → 1000 × 500 px');
  await expect(row(1).locator('[data-operation=upscale]')).toHaveText('Upscale → 600 × 300 px');
  await expect(page.locator('#hatch')).toBeEnabled();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640));
  const bounds = await page.locator('.file-area').boundingBox();
  for (const badge of await page.locator('.operation-chip').all()) {
    const box = await badge.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(bounds.x);
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  }
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  await expect(row(0).locator('[data-operation=downscale]')).toHaveText('Downscale → 1000 × 500 px');
  await expect(row(0).locator('.export-status')).toContainText('Hatched');
  for (let index = 0; index < files.length; index++) {
    const info = await sharp(files[index].replace(/\.png$/, '.webp')).metadata();
    expect([info.width, info.height]).toEqual([[1000, 500], [600, 300], [800, 400]][index]);
  }
  expect(errors).toEqual([]);
});

test('Export previews show icon variants, vector PPI changes and resize conflicts', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'preview-icons-ui-'));
  const png = path.join(directory, 'photo.png'), svg = path.join(directory, 'logo.svg');
  await sharp({ create: { width: 128, height: 64, channels: 3, background: 'red' } }).png().toFile(png);
  await fs.writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="0.5in"><rect width="100%" height="100%" fill="red"/></svg>');
  await launch([png, svg]);
  await page.locator('#rename-enabled').uncheck();
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('ico');
  for (const size of [16, 24, 48, 64, 128]) await page.getByRole('checkbox', { name: `ICO ${size}px`, exact: true }).uncheck();
  await expect(page.locator('[data-operation=icons]')).toHaveText(['Icon sizes · 32, 256 px', 'Icon sizes · 32, 256 px']);
  await expect(page.locator('[data-operation=resize]')).toHaveText(['Upscale + downscale', 'Upscale + downscale']);
  await expect(page.locator('[data-operation=padding]')).toHaveCount(2);
  await expect(page.locator('[data-operation=rasterize]')).toHaveText('Rasterize · 144 PPI');
  await page.locator('#target').selectOption('png');
  await page.locator('#destination').selectOption('folder');
  await page.locator('#resize-enabled').check();
  await page.locator('#min-width').fill('300');
  await page.locator('#max-width').fill('300');
  await page.locator('#vector-ppi').fill('600');
  await expect(page.locator('.file-row').nth(0).locator('[data-operation=upscale]')).toHaveText('Upscale → 300 × 150 px');
  await expect(page.locator('.file-row').nth(1).locator('[data-operation=downscale]')).toHaveText('Downscale → 300 × 150 px');
  await expect(page.locator('.file-row').nth(1).locator('.source-dimensions')).toHaveText('600 × 300 px at 600 PPI');
  await page.locator('#min-height').fill('300');
  await expect(page.locator('[data-operation=warning]')).toHaveText(['Cannot resize', 'Cannot resize']);
  await expect(page.locator('.export-status').first()).toContainText('aspect ratio');
  await expect(page.locator('[data-operation=upscale], [data-operation=downscale]')).toHaveCount(0);
  expect((await fs.readdir(directory)).sort()).toEqual(['logo.svg', 'photo.png']);
  await page.locator('#min-height').fill('');
  await expect(page.locator('[data-operation=warning]')).toHaveCount(0);
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  for (const name of ['photo.png', 'logo.png']) {
    const info = await sharp(path.join(directory, 'hatched', name)).metadata();
    expect([info.width, info.height]).toEqual([300, 150]);
  }
  expect(errors).toEqual([]);
});


test('inactive controls collapse and compression controls reflect actual encoder capabilities', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'visibility-ui-'));
  const source = path.join(directory, 'photo.png');
  await sharp({ create: { width: 64, height: 32, channels: 3, background: 'gold' } }).png().toFile(source);
  await launch();
  await expect(page.locator('#conversion-fields')).toBeHidden();
  await expect(page.locator('#resize-fields')).toBeHidden();
  await page.locator('#resize-toggle-hint').hover();
  await expect(page.locator('#resize-toggle-tooltip')).toBeVisible();
  await expect(page.locator('#resize-toggle-tooltip')).toContainText('Add bitmap');
  await chooseBatch([source]);
  await expect(page.locator('#resize-enabled')).toBeEnabled();
  await page.locator('#find').fill('photo');
  await page.locator('#rename-enabled').uncheck();
  await expect(page.locator('#rename-fields')).toBeHidden();
  await page.locator('#rename-enabled').check();
  await expect(page.locator('#find')).toHaveValue('photo');
  await page.locator('#convert-enabled').check();
  await expect(page.locator('#quality-value')).toHaveText('75% Lossy');
  await page.locator('#quality').evaluate(input => { input.value = '100'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await expect(page.locator('#quality-value')).toHaveText('100% Lossy');
  await page.locator('#lossless').check();
  await expect(page.locator('#quality-settings')).toBeHidden();
  await expect(page.locator('#lossless')).toBeVisible();
  await page.locator('#lossless').uncheck();
  await expect(page.locator('#quality-value')).toHaveText('100% Lossy');
  await page.locator('#target').selectOption('avif');
  await page.locator('#lossless').check();
  await expect(page.locator('#quality')).toBeHidden();
  await page.locator('#target').selectOption('jpg');
  await expect(page.locator('#lossless-label')).toBeHidden();
  await expect(page.locator('#quality-value')).toBeVisible();
  await expect(page.locator('#quality-value')).toHaveText('100% Lossy');
  await page.locator('#target').selectOption('png');
  await expect(page.locator('#quality-settings')).toBeHidden();
  await expect(page.locator('#metadata-settings')).toBeVisible();
  await page.locator('#target').selectOption('ico');
  await expect(page.locator('#metadata-settings')).toBeHidden();
  await expect(page.locator('#quality-settings')).toBeHidden();
  await expect(page.locator('#resize-enabled')).toBeDisabled();
  await page.locator('#resize-toggle-hint').hover();
  await expect(page.locator('#resize-toggle-tooltip')).toBeVisible();
  await expect(page.locator('#resize-toggle-tooltip')).toHaveText('Icon sizes are set in Convert.');
  await page.locator('#convert-enabled').uncheck();
  await expect(page.locator('#conversion-fields')).toBeHidden();
  await expect(page.locator('#resize-enabled')).toBeEnabled();
  expect(errors).toEqual([]);
});

test('resize-only presets load before files, retain formats and create real downsized copies on Drive', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'resize-only-ui-'));
  const files = ['hero.PNG', 'detail.JPEG'].map(name => path.join(directory, name));
  for (const file of files) await sharp({ create: { width: 240, height: 120, channels: 3, background: 'gold' } }).toFile(file);
  const originals = await Promise.all(files.map(file => fs.readFile(file)));
  const preset = path.join(directory, 'resize.bhp'), copy = path.join(directory, 'copy.bhp');
  const settings = { ...DEFAULTS, renameEnabled: false, resizeEnabled: true, maxWidth: 120, quality: 1, target: 'avif', destination: 'alongside' };
  await fs.writeFile(preset, serializePreset(settings));
  await launch();
  await choosePreset(preset);
  await expect(page.locator('#preset-status')).toContainText('when files are added');
  await expect(page.locator('#resize-fields')).toBeHidden();
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, copy);
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toHaveText('Saved copy.bhp.');
  expect(JSON.parse(await fs.readFile(copy, 'utf8')).options).toEqual(settings);
  await chooseBatch(files);
  await expect(page.locator('#resize-enabled')).toBeChecked();
  await expect(page.locator('#convert-enabled')).not.toBeChecked();
  await expect(page.locator('#conversion-fields')).toBeHidden();
  await expect(page.locator('#rename-fields')).toBeHidden();
  await expect(page.locator('#resize-destination')).toHaveValue('folder');
  await expect(page.locator('[data-operation=downscale]')).toHaveCount(2);
  await expect(page.locator('[data-operation=convert]')).toHaveCount(0);
  await expect(page.locator('.renamed .file-name')).toHaveText(['hero.PNG', 'detail.JPEG']);
  await page.locator('#resize-enabled').uncheck();
  await expect(page.locator('#resize-fields')).toBeHidden();
  await expect(page.locator('#hatch')).toBeDisabled();
  await choosePreset(preset);
  await expect(page.locator('#max-width')).toHaveValue('120');
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  for (let index = 0; index < files.length; index++) {
    const output = path.join(directory, 'hatched', path.basename(files[index]));
    const metadata = await sharp(output).metadata();
    expect([metadata.width, metadata.height]).toEqual([120, 60]);
    expect(await fs.readFile(files[index])).toEqual(originals[index]);
  }
  expect(errors).toEqual([]);
});

test('vector resizing depends on Convert and incompatible batches disable standalone Resize with a tooltip', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'resize-gating-ui-'));
  const vector = path.join(directory, 'logo.svg'), text = path.join(directory, 'notes.txt');
  await fs.writeFile(vector, '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="red"/></svg>');
  await fs.writeFile(text, 'notes');
  await launch([vector]);
  await expect(page.locator('.file-row')).toHaveCount(1);
  await expect(page.locator('#resize-enabled')).toBeDisabled();
  await page.locator('#resize-toggle-hint').hover();
  await expect(page.locator('#resize-toggle-tooltip')).toBeVisible();
  await expect(page.locator('#resize-toggle-tooltip')).toContainText('Enable Convert');
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('png');
  await expect(page.locator('#vector-settings')).toBeVisible();
  await expect(page.locator('#metadata-settings')).toBeHidden();
  await page.locator('#resize-enabled').check();
  await page.locator('#max-width').fill('60');
  await expect(page.locator('[data-operation=downscale]')).toHaveCount(1);
  await page.locator('#convert-enabled').uncheck();
  await expect(page.locator('#resize-enabled')).not.toBeChecked();
  await expect(page.locator('#resize-enabled')).toBeDisabled();
  await expect(page.locator('#resize-fields')).toBeHidden();
  await expect(page.locator('#hatch')).toBeDisabled();
  await chooseBatch([text]);
  const preset = path.join(directory, 'resize.bhp');
  await fs.writeFile(preset, serializePreset({ ...DEFAULTS, resizeEnabled: true, maxWidth: 60 }));
  await choosePreset(preset);
  await expect(page.locator('#notice-text')).toContainText('Some resize settings could not be applied');
  await expect(page.locator('#resize-enabled')).not.toBeChecked();
  await expect(page.locator('#resize-fields')).toBeHidden();
  expect(errors).toEqual([]);
});

test('Preserve metadata persists in presets, reaches exported images and renders in both themes', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'metadata-ui-'));
  const file = path.join(directory, 'IMG_hero.jpg'), preset = path.join(directory, 'metadata.bhp');
  await sharp({ create: { width: 1600, height: 800, channels: 3, background: '#ffa700' } }).withExif({ IFD0: { Copyright: 'batchhatch UI test' } }).jpeg().toFile(file);
  const small = path.join(directory, 'IMG_detail.png'), medium = path.join(directory, 'IMG_banner.png');
  await sharp({ create: { width: 200, height: 100, channels: 3, background: '#ffa700' } }).png().toFile(small);
  await sharp({ create: { width: 800, height: 400, channels: 3, background: '#ffa700' } }).png().toFile(medium);
  await launch([file, small, medium]);
  await expect(page.locator('.file-row')).toHaveCount(3);
  await page.locator('#find').fill('IMG_');
  await page.locator('#replace').fill('summer-');
  await page.locator('#convert-enabled').check();
  await page.locator('#preserve-metadata').check();
  await page.locator('#resize-enabled').check();
  await page.locator('#min-width').fill('600');
  await page.locator('#max-width').fill('1000');
  await expect(page.locator('[data-operation=metadata]')).toHaveText(['Keep metadata', 'Keep metadata', 'Keep metadata']);
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, preset);
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toHaveText('Saved metadata.bhp.');
  expect(JSON.parse(await fs.readFile(preset, 'utf8')).options.preserveMetadata).toBe(true);
  await page.locator('#preserve-metadata').uncheck();
  await choosePreset(preset);
  await expect(page.locator('#preserve-metadata')).toBeChecked();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1220, 1060));
  for (const theme of ['light', 'dark']) {
    await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, theme);
    await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
    await page.locator('#rename-heading').scrollIntoViewIfNeeded();
    await expect(page.locator('#quality-value')).toHaveText('75% Lossy');
    if (!process.env.BATCHHATCH_EXECUTABLE) await page.screenshot({ path: path.join(artifacts, 'refinements-' + theme + '.png') });
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640));
  await page.locator('#preserve-metadata').scrollIntoViewIfNeeded();
  await expect(page.locator('#preserve-metadata')).toBeInViewport();
  await page.locator('#load-preset').scrollIntoViewIfNeeded();
  await expect(page.locator('#load-preset')).toBeInViewport();
  await expect(page.locator('#help')).toBeInViewport();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  const meta = await sharp(path.join(directory, 'summer-hero.webp')).metadata();
  expect([meta.width, meta.height]).toEqual([1000, 500]);
  expect(meta.exif.includes(Buffer.from('batchhatch UI test'))).toBe(true);
  expect(errors).toEqual([]);
});


for (const method of ['ai-photo', 'ai-cartoon']) test(method + ' hatches real local AI pixels with presets, alpha, orientation and exact resize bounds', async () => {
  test.setTimeout(120000);
  const directory = await fs.mkdtemp(path.join(artifacts, method + '-ui-'));
  const file = path.join(directory, 'IMG_art.png'), preset = path.join(directory, 'ai.bhp');
  const pixels = Buffer.alloc(23 * 17 * 4);
  for (let y = 0; y < 17; y++) for (let x = 0; x < 23; x++) {
    const i = (y * 23 + x) * 4;
    pixels[i] = (x * 29 + y * 17) % 256; pixels[i + 1] = (x * 11 + y * 7) % 256; pixels[i + 2] = (x * 3 + y * 13) % 256;
    pixels[i + 3] = x < 5 ? 0 : x < 12 ? 128 : 255;
  }
  await sharp(pixels, { raw: { width: 23, height: 17, channels: 4 } }).withMetadata({ orientation: 6 }).withExifMerge({ IFD0: { Copyright: 'batchhatch AI test' } }).png().toFile(file);
  const original = await fs.readFile(file);
  const conversion = method === 'ai-cartoon';
  const settings = { ...DEFAULTS, renameEnabled: conversion, find: 'IMG_', replace: 'AI_', convertEnabled: conversion, target: conversion ? 'webp' : '', lossless: true, preserveMetadata: true, destination: 'folder', resizeEnabled: true, minWidth: 51, upscale: method };
  await fs.writeFile(preset, serializePreset(settings));
  await launch();
  await page.evaluate(() => { window.aiProgress = []; window.batchhatch.onUpdate(message => { if (message.type === 'progress' && message.progress.detail) window.aiProgress.push(message.progress.detail); }); });
  await choosePreset(preset);
  await chooseBatch([file]);
  await expect(page.locator('#upscale')).toHaveValue(method);
  await expect(page.locator('[data-operation=ai]')).toHaveText(method === 'ai-photo' ? 'AI Photo' : 'AI Cartoon');
  await expect(page.locator('#ai-note')).toBeVisible();
  await expect(page.locator('[data-operation=ai] svg')).toHaveCount(1);
  await expect(page.locator('#hatch')).toBeEnabled();
  if (!process.env.BATCHHATCH_EXECUTABLE && method === 'ai-photo') {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1220, 1060));
    for (const theme of ['light', 'dark']) {
      await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, theme);
      await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
      await page.locator('#rename-heading').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(artifacts, 'ai-' + theme + '.png') });
    }
  }
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete', { timeout: 90000 });
  expect(await page.evaluate(() => window.aiProgress.some(detail => detail.includes('tile')))).toBe(true);
  if (process.env.BATCHHATCH_EXPECT_GPU === '1') expect(await page.evaluate(() => window.aiProgress.some(detail => detail.includes('GPU')))).toBe(true);
  if (conversion) expect(await page.evaluate(() => window.aiProgress.some(detail => detail.includes('pass 2/2')))).toBe(true);
  const output = path.join(directory, 'hatched', conversion ? 'AI_art.webp' : 'IMG_art.png');
  const metadata = await sharp(output).metadata();
  expect([metadata.width, metadata.height]).toEqual([51, 69]);
  expect(!metadata.orientation || metadata.orientation === 1).toBe(true);
  expect(metadata.exif.includes(Buffer.from('batchhatch AI test'))).toBe(true);
  const alpha = await sharp(output).extractChannel('alpha').raw().toBuffer();
  expect(alpha.some(value => value === 0)).toBe(true);
  expect(alpha.some(value => value === 255)).toBe(true);
  expect(alpha.some(value => value > 0 && value < 255)).toBe(true);
  const classic = await sharp(file).rotate().resize(51, 69, { fit: 'fill', kernel: 'cubic' }).removeAlpha().raw().toBuffer();
  const ai = await sharp(output).removeAlpha().raw().toBuffer();
  expect(ai.equals(classic)).toBe(false);
  expect(await fs.readFile(file)).toEqual(original);
  expect((await fs.readdir(path.join(directory, 'hatched'))).some(name => name.startsWith('.batchhatch-'))).toBe(false);
  expect(errors).toEqual([]);
});

test('cancelling AI during tiled inference keeps originals and allows a fresh batch', async () => {
  test.setTimeout(120000);
  const directory = await fs.mkdtemp(path.join(artifacts, 'ai-cancel-ui-'));
  const file = path.join(directory, 'large.png');
  await sharp({ create: { width: 1200, height: 800, channels: 3, background: 'gold' } }).png().toFile(file);
  const original = await fs.readFile(file);
  await launch([file]);
  await expect(page.locator('.file-row')).toHaveCount(1);
  await page.locator('#rename-enabled').uncheck();
  await page.locator('#resize-enabled').check();
  await page.locator('#min-width').fill('2400');
  await page.locator('#upscale').selectOption('ai-photo');
  await page.locator('#hatch').click();
  await expect(page.locator('.export-status')).toContainText('tile', { timeout: 60000 });
  await page.locator('#cancel').click();
  await expect(page.locator('#status-title')).toHaveText('Batch cancelled', { timeout: 15000 });
  expect(await fs.readFile(file)).toEqual(original);
  expect(await fs.readdir(path.join(directory, 'hatched'))).toEqual([]);
  await page.locator('#clear').click();
  const small = path.join(directory, 'small.png');
  await sharp({ create: { width: 16, height: 8, channels: 3, background: 'green' } }).png().toFile(small);
  await chooseBatch([small]);
  await page.locator('#resize-enabled').check();
  await page.locator('#min-width').fill('32');
  await page.locator('#upscale').selectOption('ai-cartoon');
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete', { timeout: 60000 });
  expect((await sharp(path.join(directory, 'hatched', 'small.png')).metadata()).width).toBe(32);
  expect(errors).toEqual([]);
});

async function chooseOutputFolder(id, directory, change = false) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async (_window, options) => {
      if (!options.properties.includes('openDirectory') || options.properties.includes('openFile')) throw new Error('Expected folder picker');
      return { canceled: selected === null, filePaths: selected ? [selected] : [] };
    };
  }, directory);
  if (change) await page.locator('#' + id + '-browse').click();
  else await page.locator('#' + id).selectOption('custom');
}

test('collapsed panes center toggles in both themes and AI previews have sparkles', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'spacing-'));
  const file = path.join(directory, 'photo.png');
  await sharp({ create: { width: 40, height: 20, channels: 3, background: 'gold' } }).png().toFile(file);
  await launch([file]);
  await page.locator('#rename-enabled').uncheck();
  for (const size of [[1220, 920], [900, 640]]) for (const theme of ['light', 'dark']) {
    await app.evaluate(({ BrowserWindow, nativeTheme }, { size, theme }) => { BrowserWindow.getAllWindows()[0].setSize(...size); nativeTheme.themeSource = theme; }, { size, theme });
    for (const id of ['rename-section', 'conversion-section', 'resize-section']) {
      const offset = await page.locator('#' + id).evaluate(section => {
        const pane = section.getBoundingClientRect(), toggle = section.querySelector('.toggle').getBoundingClientRect();
        return Math.abs((toggle.top + toggle.bottom) / 2 - (pane.top + pane.bottom) / 2);
      });
      expect(offset).toBeLessThanOrEqual(1);
    }
  }
  await page.locator('#resize-enabled').check();
  await page.locator('#min-width').fill('80');
  for (const method of ['ai-photo', 'ai-cartoon']) {
    await page.locator('#upscale').selectOption(method);
    await expect(page.locator('[data-operation=ai] svg')).toHaveCount(1);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1220, 1060));
  for (const theme of ['light', 'dark']) {
    await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
    await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
    await page.locator('#rename-heading').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(artifacts, 'refinements-' + theme + '.png') });
  }
  expect(errors).toEqual([]);
});

test('Somewhere else conversion picker cancels safely and restores its folder through presets', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'folder-convert-'));
  const output = path.join(directory, 'chosen output'); await fs.mkdir(output);
  const file = path.join(directory, 'photo.png'), preset = path.join(directory, 'output.bhp');
  await sharp({ create: { width: 40, height: 20, channels: 3, background: 'gold' } }).withExifMerge({ IFD0: { Copyright: 'custom output' } }).png().toFile(file);
  const original = await fs.readFile(file);
  await launch([file]);
  await page.locator('#rename-enabled').uncheck();
  await page.locator('#convert-enabled').check();
  await page.locator('#target').selectOption('webp');
  await chooseOutputFolder('destination', null);
  await expect(page.locator('#destination')).toHaveValue('alongside');
  await chooseOutputFolder('destination', output);
  await expect(page.locator('#destination-path')).toHaveText(output);
  await expect(page.locator('[data-operation=folder]')).toHaveAttribute('title', output);
  await page.locator('#preserve-metadata').check();
  expect(await page.locator('#preserve-metadata').evaluate(input => !!(document.getElementById('destination').compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await chooseOutputFolder('destination', null, true);
  await expect(page.locator('#destination-path')).toHaveText(output);
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, preset);
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toHaveText('Saved output.bhp.');
  expect(JSON.parse(await fs.readFile(preset, 'utf8')).options.outputDirectory).toBe(output);
  await page.locator('#clear').click();
  await page.locator('#destination').evaluate(select => { select.value = 'alongside'; });
  await choosePreset(preset);
  await expect(page.locator('#destination')).toHaveValue('custom');
  await chooseBatch([file]);
  await expect(page.locator('#destination-path')).toHaveText(output);
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  const metadata = await sharp(path.join(output, 'photo.webp')).metadata();
  expect(metadata.exif.includes(Buffer.from('custom output'))).toBe(true);
  expect(await fs.readFile(file)).toEqual(original);
  expect(await fs.readdir(output)).toEqual(['photo.webp']);
  expect(errors).toEqual([]);
});

test('resize-only exposes metadata below output and exports to a chosen folder with metadata removed', async () => {
  const directory = await fs.mkdtemp(path.join(artifacts, 'folder-resize-'));
  const output = path.join(directory, 'chosen output'); await fs.mkdir(output);
  const file = path.join(directory, 'photo.png'), preset = path.join(directory, 'resize.bhp');
  await sharp({ create: { width: 40, height: 20, channels: 3, background: 'gold' } }).withExifMerge({ IFD0: { Copyright: 'remove me' } }).png().toFile(file);
  const original = await fs.readFile(file);
  await launch([file]);
  await page.locator('#rename-enabled').uncheck();
  await page.locator('#resize-enabled').check();
  await page.locator('#max-width').fill('20');
  await expect(page.locator('#resize-preserve-metadata')).toBeChecked();
  await page.locator('#resize-preserve-metadata').uncheck();
  await chooseOutputFolder('resize-destination', null);
  await expect(page.locator('#resize-destination')).toHaveValue('folder');
  await chooseOutputFolder('resize-destination', output);
  await expect(page.locator('#resize-destination-path')).toHaveText(output);
  await expect(page.locator('[data-operation=metadata]')).toHaveCount(0);
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, preset);
  await page.locator('#save-preset').click();
  await expect(page.locator('#preset-status')).toHaveText('Saved resize.bhp.');
  const saved = JSON.parse(await fs.readFile(preset, 'utf8')).options;
  expect(saved.resizeOutputDirectory).toBe(output); expect(saved.resizePreserveMetadata).toBe(false);
  await page.locator('#resize-preserve-metadata').check();
  await choosePreset(preset);
  await expect(page.locator('#resize-preserve-metadata')).not.toBeChecked();
  await expect(page.locator('#hatch')).toBeEnabled();
  await page.locator('#hatch').click();
  await expect(page.locator('#status-title')).toHaveText('Batch complete');
  const metadata = await sharp(path.join(output, 'photo.png')).metadata();
  expect([metadata.width, metadata.height]).toEqual([20, 10]);
  expect(metadata.exif).toBeUndefined(); expect(metadata.icc).toBeUndefined();
  expect(await fs.readFile(file)).toEqual(original);
  expect(errors).toEqual([]);
});
