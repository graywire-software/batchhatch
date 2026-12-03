const fs = require('node:fs/promises');
const path = require('node:path');
const MAX_BYTES = 8 * 1024 * 1024;
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requestToken(args) { return args.find(arg => arg.startsWith('--shell-request='))?.slice('--shell-request='.length); }
function requestDirectory() {
  const root = process.platform === 'darwin' ? path.join(require('node:os').homedir(), 'Library/Application Support') : process.env.LOCALAPPDATA || '';
  return path.join(root, 'batchhatch', 'shell-requests');
}
async function readShellRequest(token, directory = requestDirectory()) {
  if (!TOKEN.test(token || '')) throw new Error('Invalid Explorer batch request.');
  const file = path.join(directory, token + '.json');
  const entry = await fs.lstat(file);
  if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Explorer batch request is not a regular file.');
  try {
    const handle = await fs.open(file, 'r');
    let text;
    try {
      const stat = await handle.stat();
      if (stat.size > MAX_BYTES || Date.now() - stat.mtimeMs > 10 * 60 * 1000) throw new Error('Explorer batch request is too large or has expired. Select the files again.');
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const result = await handle.read(buffer, length, buffer.length - length, null);
        if (!result.bytesRead) break;
        length += result.bytesRead;
      }
      if (length > MAX_BYTES) throw new Error('Explorer batch request is too large.');
      text = buffer.subarray(0, length).toString('utf8');
    } finally { await handle.close(); }
    const data = JSON.parse(text);
    if (data?.format !== 'batchhatch-shell-selection' || data.version !== 1 || !Array.isArray(data.files) || !data.files.length || data.files.length > 10000 || data.files.some(file => typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0') || file.length > 32767)) throw new Error('Invalid files in Explorer batch request.');
    return data.files;
  } finally { await fs.unlink(file).catch(() => {}); }
}
module.exports = { requestToken, requestDirectory, readShellRequest };
