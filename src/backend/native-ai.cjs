const { spawn } = require('node:child_process');

// Loaded only for the first AI request. One private helper per backend session;
// binary RGB avoids JSON/base64 expansion and temporary image files.
class NativeAI {
  constructor(executable) { this.executable = executable; this.child = null; this.pending = null; }
  start() {
    if (this.child) return;
    const child = spawn(this.executable, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    let line = Buffer.alloc(0), body = null, offset = 0, header, diagnostics = '';
    const fail = error => { if (this.child === child) { this.cancel(error); } };
    child.on('error', fail);
    child.on('exit', code => fail(new Error(`Native AI stopped (${code}). ${diagnostics}`)));
    child.stdin.on('error', fail);
    child.stderr.on('data', data => { diagnostics = (diagnostics + data.toString()).slice(-2000); });
    child.stdout.on('data', chunk => {
      try {
        while (chunk.length) {
          if (body) {
            const count = Math.min(body.length - offset, chunk.length);
            chunk.copy(body, offset, 0, count); offset += count; chunk = chunk.subarray(count);
            if (offset === body.length) {
              const pending = this.pending; this.pending = null; clearTimeout(pending?.timer);
              pending?.resolve({ pixels: body.buffer, width: header.width, height: header.height, provider: header.provider });
              body = null; offset = 0;
            }
          } else {
            const end = chunk.indexOf(10);
            const count = end < 0 ? chunk.length : end;
            if (line.length + count > 16384) throw new Error('Invalid Native AI response.');
            line = Buffer.concat([line, chunk.subarray(0, count)]); chunk = chunk.subarray(count + (end < 0 ? 0 : 1));
            if (end < 0) continue;
            header = JSON.parse(line.toString('utf8')); line = Buffer.alloc(0);
            if (!this.pending) throw new Error('Unexpected Native AI response.');
            this.pending.timer.refresh();
            if (header.type === 'progress') this.pending.progress?.(header.detail);
            else if (header.type === 'error') { const pending = this.pending; this.pending = null; clearTimeout(pending.timer); pending.reject(new Error(header.error)); }
            else if (header.type === 'result') {
              if (header.width !== this.pending.width * 4 || header.height !== this.pending.height * 4 || header.bytes !== header.width * header.height * 3 || header.bytes > 300_000_000) throw new Error('Invalid Native AI output dimensions.');
              body = Buffer.allocUnsafeSlow(header.bytes);
            } else throw new Error('Unknown Native AI response.');
          }
        }
      } catch (error) { fail(error); }
    });
  }
  upscale(task, progress) {
    if (this.pending) return Promise.reject(new Error('Native AI is already processing an image.'));
    if (!Number.isInteger(task.width) || !Number.isInteger(task.height) || task.width <= 0 || task.height <= 0 || task.width * task.height * 16 > 100_000_000 || task.pixels.byteLength !== task.width * task.height * 3) return Promise.reject(new Error('Invalid AI image dimensions.'));
    this.start();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.cancel(new Error('Native AI timed out. Try a smaller image.')), 300000);
      this.pending = { resolve, reject, progress, timer, width: task.width, height: task.height };
      this.child.stdin.write(JSON.stringify({ width: task.width, height: task.height, method: task.method, bytes: task.pixels.byteLength }) + '\n');
      this.child.stdin.write(Buffer.from(task.pixels));
    });
  }
  cancel(error = new Error('Cancelled.')) {
    const pending = this.pending; this.pending = null; clearTimeout(pending?.timer); pending?.reject(error);
    const child = this.child; this.child = null;
    if (child) { child.stdin.destroy(); child.kill(); }
  }
  dispose() { this.cancel(new Error('The backend is closed.')); }
}
module.exports = { NativeAI };
