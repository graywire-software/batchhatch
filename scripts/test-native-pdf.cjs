const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const { BackendSession } = require(path.join(root, 'src/backend/session.cjs'));
const { DEFAULTS } = require(path.join(root, 'src/core/model.cjs'));
const sharp = require(path.join(root, 'node_modules/sharp'));
const pdfjs = () => import(require('node:url').pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'batchhatch-pdf-'));
  const session = new BackendSession();
  try {
    assert.equal(session.engines.pdf, true);
    const source = path.join(directory, 'document.md');
    await sharp({ create: { width: 30, height: 20, channels: 3, background: '#ffa700' } }).png().toFile(path.join(directory, 'image.png'));
    await fs.writeFile(source, '# Native PDF\n\nCaf\u00e9 and Greek \u03b1\u03b2.\n\n- First item\n- Second item\n\n| Name | Count |\n|------|------:|\n| Eggs | 3 |\n\n![Bird](image.png)\n');
    for (const format of ['docx','rtf','odt']) execFileSync(session.pandoc, ['--from', 'gfm', '--to', format, source, '-o', path.join(directory, `document.${format}`)], { cwd: directory, windowsHide: true });
    await fs.writeFile(path.join(directory, 'document.txt'), 'Native PDF\nLiteral **stars**, #hash and [brackets].\n');
    for (const format of ['md','txt','docx','rtf','odt']) {
      await fs.mkdir(path.join(directory, format));
      const input = path.join(directory, `document.${format}`); const original = await fs.readFile(input);
      await session.request('clear'); await session.request('add', { paths: [input] });
      const options = { ...DEFAULTS, renameEnabled: false, convertEnabled: true, target: 'pdf', destination: 'custom', outputDirectory: path.join(directory, format) };
      const preview = await session.request('preview', { options }); assert.equal(preview.errors, 0);
      const completion = new Promise((resolve, reject) => {
        session.emit = message => { if (message.type === 'complete') resolve(message.result); if (message.type === 'failure') reject(new Error(message.error)); };
      });
      await session.request('hatch', { options, revision: preview.revision });
      const result = await completion; assert.equal(result.results[0].status, 'done', JSON.stringify(result.results));
      const file = path.join(directory, format, 'document.pdf');
      const { getDocument, OPS } = await pdfjs();
      const task = getDocument({ data: new Uint8Array(await fs.readFile(file)), isEvalSupported: false });
      const document = await task.promise; let text = '', images = 0;
      for (let index = 1; index <= document.numPages; index++) {
        const page = await document.getPage(index); text += (await page.getTextContent()).items.map(item => item.str || '').join(' ');
        images += (await page.getOperatorList()).fnArray.filter(op => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject).length;
      }
      await task.destroy(); assert.match(text, /Native PDF/);
      if (format === 'txt') assert.match(text, /Literal \*\*stars\*\*/);
      if (['md','docx','odt'].includes(format)) assert.ok(images > 0, `${format}: embedded image missing`);
      assert.deepEqual(await fs.readFile(input), original);
      console.log(`PASS: ${format.toUpperCase()} to PDF: text, layout elements, images where supported, and original preserved.`);
    }
    const outputDirectory = path.join(directory, 'failure-and-recovery'); await fs.mkdir(outputDirectory);
    const input = path.join(directory, 'guard.md');
    const options = { ...DEFAULTS, renameEnabled: false, convertEnabled: true, target: 'pdf', destination: 'custom', outputDirectory };
    async function run(text, cancel = false) {
      await fs.writeFile(input, text);
      await session.request('clear'); await session.request('add', { paths: [input] });
      const preview = await session.request('preview', { options }); assert.equal(preview.errors, 0);
      const completion = new Promise((resolve, reject) => {
        session.emit = message => {
          if (cancel && message.type === 'progress' && message.progress.state === 'working') session.request('cancel').catch(reject);
          if (message.type === 'complete') resolve(message.result);
          if (message.type === 'failure') reject(new Error(message.error));
        };
      });
      await session.request('hatch', { options, revision: preview.revision });
      const result = await completion; assert.equal(await fs.readFile(input, 'utf8'), text); return result;
    }
    for (const reference of ['../outside.png', 'https://example.invalid/image.png', path.join(directory, 'image.png').replaceAll('\\', '/')]) {
      const result = await run(`![External image](${reference})`);
      assert.equal(result.results[0].status, 'error');
      assert.deepEqual(await fs.readdir(outputDirectory), [], 'Failed PDF left temporary or partial output');
    }
    const cancelled = await run('# Cancel this document\n\n' + 'A paragraph of text.\n\n'.repeat(500), true);
    assert.equal(cancelled.cancelled, true); assert.equal(cancelled.results[0].status, 'cancelled');
    assert.deepEqual(await fs.readdir(outputDirectory), [], 'Cancelled PDF left temporary or partial output');
    assert.equal((await run('# Recovered PDF\n\nA new batch works.')).results[0].status, 'done');
    assert.deepEqual(await fs.readdir(outputDirectory), ['guard.pdf']);
    console.log('PASS: external images are rejected; failed/cancelled PDF jobs clean up, preserve originals, and recover.');
    console.log(`PDF fixtures: ${directory}`);
  } finally { await session.dispose(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
