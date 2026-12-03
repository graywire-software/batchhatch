import * as ort from './runtime/ort.webgpu.min.mjs';
import { tiles, tensorInput, stitch } from './tiles.mjs';
ort.env.wasm.wasmPaths = { mjs: new URL('./runtime/ort-wasm-simd-threaded.asyncify.mjs', location.href).href, wasm: new URL('./runtime/ort-wasm-simd-threaded.asyncify.wasm', location.href).href };
ort.env.wasm.numThreads = 1;
let session, modelKey, weights, backend, device;
async function load(model, method, id, cpu = false) {
  if (session && modelKey === method && (!cpu || backend === 'wasm')) return;
  if (session) await session.release();
  session = null;
  if (device) { device.destroy(); device = null; }
  window.aiHost.progress(id, `Loading ${model.label}…`);
  if (modelKey !== method || !weights) {
    const response = await fetch(model.file);
    if (!response.ok) throw new Error('The bundled AI model is missing. Reinstall batchhatch.');
    weights = new Uint8Array(await response.arrayBuffer());
    if (weights.length !== model.bytes) throw new Error('The bundled AI model is damaged. Reinstall batchhatch.');
  }
  modelKey = method;
  if (!cpu && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (adapter) {
        device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize, maxBufferSize: adapter.limits.maxBufferSize } });
        ort.env.webgpu.device = device;
        session = await ort.InferenceSession.create(weights, { executionProviders: [{ name: 'webgpu', preferredLayout: 'NCHW' }], graphOptimizationLevel: 'all' });
        backend = 'webgpu';
      }
    } catch (error) { console.warn('WebGPU unavailable; using local CPU inference.', error); device?.destroy(); device = null; }
  }
  if (!session) {
    window.aiHost.progress(id, `${model.label} · CPU fallback…`);
    session = await ort.InferenceSession.create(weights, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    backend = 'wasm';
  }
}
window.aiHost.onTask(async task => {
  try {
    const { id, model, method, width, height } = task;
    if (!model || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height * model.scale ** 2 > 100_000_000) throw new Error('Invalid AI image dimensions.');
    const source = new Uint8Array(task.pixels);
    if (source.length !== width * height * 3) throw new Error('Invalid AI input pixels.');
    await load(model, method, id, task.forceCpu === true);
    const outputWidth = width * model.scale, outputHeight = height * model.scale;
    const output = new Uint8Array(outputWidth * outputHeight * 3), regions = tiles(width, height);
    for (let index = 0; index < regions.length; index++) {
      const tile = regions[index], input = tensorInput(source, width, height, tile, model.even);
      const tensor = new ort.Tensor('float32', input.data, [1, 3, input.h, input.w]);
      let result;
      try {
        window.aiHost.progress(id, `${model.label} · ${backend === 'webgpu' ? 'GPU' : 'CPU'} · tile ${index + 1}/${regions.length}`);
        try { result = await session.run({ [session.inputNames[0]]: tensor }); }
        catch (error) {
          if (backend !== 'webgpu') throw error;
          console.warn('GPU inference failed; retrying this tile on CPU.', error);
          await load(model, method, id, true);
          result = await session.run({ [session.inputNames[0]]: tensor });
        }
        const prediction = result[session.outputNames[0]];
        stitch(output, outputWidth, prediction.data, input.w, input.h, tile, model.scale);
      } finally { tensor.dispose(); if (result) Object.values(result).forEach(value => value.dispose()); }
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    window.aiHost.result({ id, pixels: output.buffer, width: outputWidth, height: outputHeight, backend });
  } catch (error) { window.aiHost.result({ id: task.id, error: String(error.message || error) }); }
});
window.aiHost.ready();
