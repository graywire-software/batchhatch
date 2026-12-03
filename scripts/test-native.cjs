// Direct COM test. Does not register a package, trust a certificate or touch Explorer.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { readShellRequest, requestToken } = require('../src/core/shell-request.cjs');
const root = path.resolve(__dirname, '..');
(async () => {
  const fixture = await fs.mkdtemp(path.join(root, '.test-artifacts/native-command-'));
  const shell = path.join(fixture, 'resources/shell'); await fs.mkdir(shell, { recursive: true });
  const dll = path.join(shell, 'batchhatch-shell.dll'); await fs.copyFile(path.join(root, 'vendor/shell/batchhatch-shell.dll'), dll);
  const compiler = path.join(process.env.LOCALAPPDATA, 'batchhatch-native-tools/llvm-mingw-20261006-ucrt-x86_64/bin/x86_64-w64-mingw32-clang++.exe');
  const executable = path.join(fixture, 'batchhatch.exe');
  execFileSync(compiler, ['-std=c++17', '-O2', '-static', '-municode', path.join(root, 'test/native-command.cpp'), '-o', executable, '-lole32', '-lshell32', '-luuid'], { stdio: 'inherit' });
  const files = ['space & punctuation.txt', 'café 日本語 🥚.png', 'renameable.zip'].map(name => path.join(fixture, name));
  for (const file of files) await fs.writeFile(file, 'untouched');
  execFileSync(executable, [dll, fixture, ...files], { cwd: fixture, stdio: 'inherit' });
  const capture = path.join(fixture, 'capture.txt');
  let args;
  for (let i=0; i<50; i++) { try { args = await fs.readFile(capture, 'utf16le'); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); } }
  assert.ok(args, 'Invoke launches the app');
  assert.deepEqual(await readShellRequest(requestToken([args])), files);
  for (const file of files) assert.equal(await fs.readFile(file, 'utf8'), 'untouched');
  console.log('Native selection handoff preserves Unicode paths and source files. No registration needed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
