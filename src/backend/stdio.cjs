// Versioned JSON Lines over private inherited pipes; no listener or open port.
const { BackendSession } = require('./session.cjs');
const { StringDecoder } = require('node:string_decoder');
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
// Reserve stdout for protocol messages, including when a dependency logs.
console.log = (...args) => console.error(...args);
const session = new BackendSession(send);
let queue = Promise.resolve();
let closed = false;
let buffer = '';
const decoder = new StringDecoder('utf8');
async function dispatch(request) {
  try { send({ id: request.id, result: await session.request(request.method, request.params) }); }
  catch (error) { send({ id: request.id, error: error.message }); }
}
function line(text) {
  let request;
  try {
    request = JSON.parse(text);
    if (!Number.isSafeInteger(request?.id) || typeof request.method !== 'string') throw new Error('Invalid request envelope.');
  } catch (error) { send({ id: null, error: error.message }); return; }
  // Cancellation must never wait behind a slow preview or filesystem request.
  if (request.method === 'cancel' || request.method === 'preview-details') void dispatch(request);
  else queue = queue.then(() => dispatch(request));
}
async function close() {
  if (closed) return;
  closed = true;
  process.stdin.destroy();
  await queue;
  await session.dispose();
}
process.stdin.on('data', chunk => {
  buffer += decoder.write(chunk);
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const text = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (Buffer.byteLength(text, 'utf8') > 4 * 1024 * 1024) { send({ id: null, error: 'Request exceeds 4 MB.' }); void close(); return; }
    if (text.trim()) line(text);
  }
  if (Buffer.byteLength(buffer, 'utf8') > 4 * 1024 * 1024) { send({ id: null, error: 'Request exceeds 4 MB.' }); void close(); }
});
process.stdin.on('end', () => { void close(); });
process.stdout.on('error', () => { void close(); });
send({ type: 'ready', protocol: 1, ...session.state() });
