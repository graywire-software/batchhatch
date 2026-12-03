const path = require('node:path');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const { DEFAULTS, inspectFiles, planBatch, capabilities, pathKey } = require('../core/model.cjs');
const { PreviewInspector } = require('../core/preview-inspector.cjs');
const { readPreset, writePreset } = require('../core/presets.cjs');

// This module intentionally does not import the engine or any image/AI runtime.
// Windows and macOS hosts share this protocol.
class BackendSession {
  constructor(emit = () => {}) {
    this.emit = emit;
    this.files = [];
    this.worker = null;
    this.inspector = new PreviewInspector();
    this.preview = null;
    this.revision = 0;
    this.disposed = false;
    const vendor = process.env.BATCHHATCH_RESOURCE_ROOT || path.resolve(__dirname, '../../vendor');
    this.pandoc = path.join(vendor, 'pandoc', process.platform === 'win32' ? 'pandoc.exe' : 'pandoc');
    this.typst = path.join(vendor, 'typst', process.platform === 'win32' ? 'typst.exe' : 'typst');
    let video = false;
    try { video = fs.existsSync(require('ffmpeg-static')); } catch { /* optional tool */ }
    this.aiExecutable = process.env.BATCHHATCH_AI_EXECUTABLE;
    this.engines = { images: true, video, documents: fs.existsSync(this.pandoc), pdf: fs.existsSync(this.typst) && fs.existsSync(this.pandoc), ai: !!this.aiExecutable && fs.existsSync(this.aiExecutable) };
  }
  state() {
    return { files: this.files, busy: !!this.worker, engines: this.engines, capabilities: capabilities(this.files, this.engines), defaults: DEFAULTS, version: require('../../package.json').version };
  }
  idle() { if (this.worker) throw new Error('Wait for this batch to finish.'); }
  invalidate() { this.preview = null; this.revision++; this.inspector.cancel(); }
  checkOptions(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Invalid batch settings.');
    if (options.convertEnabled && options.target === 'pdf' && !this.engines.pdf) throw new Error('The bundled PDF compiler is missing. Reinstall batchhatch to restore PDF export.');
    if (!this.engines.ai && options.resizeEnabled && (!options.convertEnabled || ['webp', 'jpg', 'png', 'avif', 'tiff'].includes(options.target)) && /^ai-/.test(options.upscale)) throw new Error('The native AI helper is missing. Reinstall the complete app to enable AI upscaling.');
  }
  async request(method, params = {}) {
    if (this.disposed) throw new Error('The backend is closed.');
    switch (method) {
      case 'state': return this.state();
      case 'shell-selection': return { paths: await require('../core/shell-request.cjs').readShellRequest(params.token) };
      case 'add': {
        this.idle();
        if (!Array.isArray(params.paths) || params.paths.length > 10000) throw new Error('A batch can contain up to 10,000 files.');
        const { files, rejected } = await inspectFiles(params.paths);
        const existing = new Set(this.files.map(file => pathKey(file.path)));
        const additions = files.filter(file => !existing.has(pathKey(file.path)));
        if (this.files.length + additions.length > 10000) throw new Error('A batch can contain up to 10,000 files.');
        this.invalidate();
        this.files.push(...additions);
        return { ...this.state(), rejected };
      }
      case 'remove': {
        this.idle();
        if (!Array.isArray(params.paths)) throw new Error('Invalid selection.');
        const selected = new Set(params.paths);
        this.invalidate();
        this.files = this.files.filter(file => !selected.has(file.path));
        return this.state();
      }
      case 'clear': this.idle(); this.invalidate(); this.files = []; return this.state();
      case 'preview': {
        this.idle();
        this.invalidate();
        this.checkOptions(params.options);
        const revision = this.revision;
        const plan = await planBatch(this.files, params.options, this.engines);
        if (revision !== this.revision) throw new Error('The batch changed. Refresh the preview.');
        this.preview = { plan, input: JSON.stringify(params.options), revision };
        return { ...plan, revision };
      }
      case 'preview-details': {
        if (!this.preview || this.preview.revision !== params.revision) return null;
        const preview = this.preview;
        const plan = await this.inspector.inspect(preview.plan);
        return this.preview === preview && plan ? { ...plan, revision: preview.revision } : null;
      }
      case 'load-preset': this.idle(); return { options: await readPreset(params.path) };
      case 'save-preset': this.idle(); await writePreset(params.path, params.options); return { saved: true };
      case 'hatch': return this.hatch(params);
      case 'cancel': this.cancelling = true; this.worker?.postMessage({ type: 'cancel' }); this.ai?.cancel(); return { cancelling: !!this.worker };
      default: throw new Error(`Unknown backend method: ${method}`);
    }
  }
  async hatch({ options, revision }) {
    this.idle();
    this.checkOptions(options);
    if (!this.preview || revision !== this.preview.revision || this.preview.input !== JSON.stringify(options)) throw new Error('Refresh the preview before hatching.');
    const plan = await planBatch(this.files, options, this.engines, this.preview.plan.renameContext);
    if (plan.errors || !plan.changed) throw new Error(plan.errors ? 'Resolve the highlighted filename conflicts.' : 'There are no changes to hatch.');
    this.invalidate();
    const worker = new Worker(path.join(__dirname, '../worker.cjs'), { workerData: { files: this.files, options: plan.options, renameContext: plan.renameContext, engines: this.engines, pandoc: this.pandoc, typst: this.typst }, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    this.worker = worker;
    this.cancelling = false;
    let finished = false;
    const failure = error => {
      if (finished) return;
      finished = true;
      this.ai?.cancel();
      this.worker = null;
      this.emit({ type: 'failure', error });
    };
    worker.on('message', async message => {
      if (message.type === 'complete') {
        finished = true;
        try {
          const renamed = new Map(message.result.results.filter(row => row.status === 'done' && row.action === 'rename').map(row => [row.path, row.output]));
          if (renamed.size) this.files = (await inspectFiles(this.files.map(file => renamed.get(file.path) || file.path))).files;
          this.worker = null;
          if (!this.disposed) this.emit({ ...message, files: this.files });
        } catch (error) { this.worker = null; this.emit({ type: 'failure', error: error.message }); }
      } else if (message.type === 'failure') failure(message.error);
      else if (message.type === 'ai') {
        try {
          if (this.disposed || this.cancelling || this.worker !== worker) throw new Error('Cancelled.');
          this.ai ??= new (require('./native-ai.cjs').NativeAI)(this.aiExecutable);
          const result = await this.ai.upscale(message.task, detail => worker.postMessage({ type: 'ai-progress', detail }));
          if (this.worker === worker) worker.postMessage({ type: 'ai-result', result }, [result.pixels]);
        } catch (error) { if (this.worker === worker) worker.postMessage({ type: 'ai-result', error: error.message }); }
      }
      else if (message.type === 'pdf') worker.postMessage({ type: 'pdf-result', error: 'The PDF compiler is unavailable. Reinstall batchhatch to restore PDF export.' });
      else if (!this.disposed) this.emit(message);
    });
    worker.on('error', error => failure(error.message));
    worker.on('exit', code => { if (!finished) failure(`The conversion worker stopped unexpectedly (${code}).`); });
    return { started: true };
  }
  async dispose() {
    this.disposed = true;
    this.ai?.dispose();
    await this.inspector.dispose();
    // Normal hosts refuse to close while work is active. If a host dies, ask
    // the worker to cancel and clean its staging files before the process exits.
    if (this.worker) {
      const worker = this.worker;
      worker.postMessage({ type: 'cancel' });
      await new Promise(resolve => worker.once('exit', resolve));
    }
  }
}
module.exports = { BackendSession };
