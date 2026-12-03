// Real-ESRGAN SRVGGNetCompact weights: BSD-3-Clause, including commercial use.
// Pinned FP32 ONNX exports preserve CPU, Windows ML and WebGPU compatibility.
const AI_MODELS = Object.freeze({
  'ai-photo': { label: 'AI Photo', scale: 4, even: false, file: 'photo.onnx', bytes: 4866428,
    url: 'https://huggingface.co/skillsafe-ai/realesr-general-x4v3/resolve/042a40bc4c918349ad3e2e607a68ae509a4c27b5/model.onnx',
    sha256: 'a946f7a9397021b9b6b7e71df3d2821b04cc09ff244423b7ca79cb191ce4a00e',
    name: 'Real-ESRGAN General x4 v3', license: 'BSD-3-Clause', upstream: 'https://github.com/xinntao/Real-ESRGAN', revision: '042a40bc4c918349ad3e2e607a68ae509a4c27b5' },
  'ai-cartoon': { label: 'AI Cartoon', scale: 4, even: false, file: 'cartoon.onnx', bytes: 2492908,
    url: 'https://huggingface.co/skillsafe-ai/realesr-animevideov3/resolve/185e9142d439d17e3fb99395600fb7d08af09de5/model.onnx',
    sha256: '78baa685a1a92cac6e14ab2af2a8ad0ef56fa48629563b1414e3a7acc54d86e2',
    name: 'Real-ESRGAN Anime Video v3', license: 'BSD-3-Clause', upstream: 'https://github.com/xinntao/Real-ESRGAN', revision: '185e9142d439d17e3fb99395600fb7d08af09de5' }
});
function isAi(method) { return Object.hasOwn(AI_MODELS, method); }
function aiPasses(width, height, targetWidth, targetHeight, method) {
  if (!isAi(method)) throw new Error('Unknown AI upscaler.');
  const result = [];
  while (width < targetWidth || height < targetHeight) {
    width *= AI_MODELS[method].scale; height *= AI_MODELS[method].scale;
    if (width * height > 100_000_000 || width > 100000 || height > 100000) throw new Error('AI upscaling would exceed the 100 megapixel intermediate limit. Use a smaller source or a conventional upscaling method.');
    result.push({ width, height });
  }
  return result;
}
module.exports = { AI_MODELS, isAi, aiPasses };
