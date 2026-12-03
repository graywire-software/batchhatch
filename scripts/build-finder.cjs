const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const plist = require('plist');
const root = path.resolve(__dirname, '..');
(async () => {
  if (process.platform !== 'darwin') { console.log('Finder service is only needed on macOS.'); return; }
  if (!['arm64', 'x64'].includes(process.arch)) throw new Error('Unsupported Mac architecture.');
  const version = require('../package.json').version;
  const contents = path.join(root, 'vendor/finder/batchhatch.service/Contents');
  await fs.mkdir(path.join(contents, 'MacOS'), { recursive: true });
  const executable = path.join(contents, 'MacOS/batchhatch-finder');
  execFileSync('xcrun', ['clang', '-fobjc-arc', '-O2', '-Wall', '-Wextra', '-Wno-unused-parameter', '-mmacosx-version-min=13.0', '-arch', process.arch === 'x64' ? 'x86_64' : 'arm64', '-framework', 'AppKit', '-framework', 'CoreServices', path.join(root, 'native/macos/FinderService.m'), '-o', executable], { stdio: 'inherit' });
  const info = {
    CFBundleIdentifier: 'com.batchhatch.finder', CFBundleName: 'batchhatch Finder',
    CFBundleExecutable: 'batchhatch-finder', CFBundlePackageType: 'APPL',
    CFBundleVersion: `${version}.1`, CFBundleShortVersionString: version,
    LSBackgroundOnly: true, LSUIElement: true, LSMinimumSystemVersion: '13.0', NSPrincipalClass: 'NSApplication',
    NSServices: [{ NSMenuItem: { default: 'Add to batch' }, NSMessage: 'addToBatch', NSPortName: 'batchhatch Finder',
      NSSendTypes: ['NSFilenamesPboardType', 'public.file-url'], NSSendFileTypes: ['public.item'],
      NSRequiredContext: { NSApplicationIdentifier: 'com.apple.finder' }, NSTimeout: '10000' }]
  };
  await fs.writeFile(path.join(contents, 'Info.plist'), plist.build(info));
  execFileSync('codesign', ['--force', '--sign', '-', path.dirname(contents)], { stdio: 'inherit' });
  console.log(`Built Finder service ${version} for ${process.arch}.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
