const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { describeOperations, needsImageDetails } = require('./operation-preview.cjs');
class PreviewInspector {
  constructor() { this.sequence = 0; this.worker = null; this.pending = null; }
  cancel() {
    this.pending?.resolve(null);
    this.pending = null;
    this.worker?.postMessage({ type: 'cancel' });
  }
  async inspect(plan) {
    this.cancel();
    const files = plan.rows.filter(row => needsImageDetails(row, plan.options));
    if (!files.length) return plan;
    if (!this.worker) {
      this.worker = new Worker(path.join(__dirname, '../preview-worker.cjs'), { resourceLimits: { maxOldGenerationSizeMb: 512 } });
      const worker = this.worker;
      const failed = () => {
        if (this.worker !== worker) return;
        const pending = this.pending;
        this.pending = null;
        this.worker = null;
        if (pending) pending.resolve(this.decorate(pending.plan, {}, 'Image dimensions could not be read. Try changing a setting to refresh the preview.'));
      };
      worker.on('error', failed);
      worker.on('exit', failed);
      worker.on('message', message => {
        if (message.id !== this.pending?.id) return;
        const pending = this.pending;
        this.pending = null;
        pending.resolve(this.decorate(pending.plan, message.images));
      });
    }
    return new Promise(resolve => {
      const id = ++this.sequence;
      this.pending = { id, resolve, plan };
      this.worker.postMessage({ id, files, options: plan.options });
    });
  }
  decorate(plan, images, error) {
    return { ...plan, rows: plan.rows.map(row => ({ ...row, preview: describeOperations(row, plan.options, images[row.path] || (error ? { error } : undefined)) })) };
  }
  dispose() {
    this.cancel();
    const worker = this.worker;
    this.worker = null;
    return worker?.terminate();
  }
}
module.exports = { PreviewInspector };
