// Real Electron/WebGPU and WebAssembly tests. No Python or server is required.
if (!process.versions.electron) {
  const { spawn } = require('node:child_process');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename], { env, stdio: 'inherit', windowsHide: true });
  child.on('error', error => { console.error(error); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code || 0; });
} else {
  const { app } = require('electron');
  const path = require('node:path');
  const assert = require('node:assert/strict');
  const { AiService } = require('../src/core/ai-service.cjs');
  app.setPath('userData', path.join(app.getPath('temp'), `batchhatch-ai-test-${process.pid}`));
  // Destroying a test inference window must not end the remaining test cases.
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const service = new AiService(path.resolve(__dirname, '../vendor/ai'));
    try {
      for (const method of ['ai-photo', 'ai-cartoon']) {
        const width = 23, height = 17;
        const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 31) % 256);
        const task = { method, width, height, pixels: pixels.buffer };
        const gpu = await service.run(task);
        if (process.env.BATCHHATCH_EXPECT_GPU === '1') assert.equal(gpu.backend, 'webgpu');
        const cpu = await service.run({ ...task, forceCpu: true });
        assert.equal(cpu.backend, 'wasm');
        assert.equal(gpu.width, width * 4);
        const a = new Uint8Array(gpu.pixels), b = new Uint8Array(cpu.pixels);
        assert.equal(a.length, b.length);
        let maxError = 0;
        for (let i = 0; i < a.length; i++) maxError = Math.max(maxError, Math.abs(a[i] - b[i]));
        assert.ok(maxError <= 2, `${method}: GPU/CPU mismatch ${maxError}`);
        console.log(`${method}: ${gpu.backend} and CPU outputs agree within ${maxError}/255 on odd-sized input.`);
      }
      service.dispose();
      const abort = new AbortController();
      const cancelled = service.run({ method: 'ai-photo', width: 128, height: 128, pixels: new Uint8Array(128 * 128 * 3).buffer }, abort.signal, () => abort.abort());
      await assert.rejects(cancelled, /cancelled|stopped|abort/i);
      const recovered = await service.run({ method: 'ai-cartoon', width: 8, height: 8, pixels: new Uint8Array(8 * 8 * 3).buffer });
      assert.equal(recovered.width, 32);
      console.log('Cancellation stops inference; a fresh local engine runs successfully afterward.');
      service.dispose(); app.exit(0);
    } catch (error) { console.error(error); service.dispose(); app.exit(1); }
  });
}
