# Bundled AI models - 0.6.0

Both models are Real-ESRGAN SRVGGNetCompact networks by Xintao Wang, published under **BSD-3-Clause**. This permits commercial use and redistribution subject to its notice and no-endorsement conditions; it has no non-commercial restriction. The complete upstream license is [included here](Real-ESRGAN-BSD-3-Clause.txt), copied from [Real-ESRGAN commit a4abfb2979a7bbff3f69f58f58ae324608821e27](https://github.com/xinntao/Real-ESRGAN/blob/a4abfb2979a7bbff3f69f58f58ae324608821e27/LICENSE).

| Choice | Model | Scale | Bundled bytes | ONNX SHA-256 |
| --- | --- | --- | ---: | --- |
| AI Photo | Real-ESRGAN General x4 v3 | 4x | 4,866,428 | `a946f7a9397021b9b6b7e71df3d2821b04cc09ff244423b7ca79cb191ce4a00e` |
| AI Cartoon | Real-ESRGAN Anime Video v3 | 4x | 2,492,908 | `78baa685a1a92cac6e14ab2af2a8ad0ef56fa48629563b1414e3a7acc54d86e2` |

Total model weights: **7,359,336 bytes (7.36 MB / 7.02 MiB)**, below the 200 MB budget. Runtime libraries are additional. Both are FP32, opset 17, dynamic NCHW RGB input/output; no quantization is applied by batchhatch. Inference uses overlapping tiles, followed by the requested final resize. Models can change text, faces and details; inspect results for your intended use.

## Export provenance

SkillSafe AI publishes the ONNX conversions and identifies both weights and architecture as BSD-3-Clause. Its pinned cards/manifests document the exact official checkpoints, conversion recipes, toolchains and numerical comparisons against PyTorch:

- [General export, revision 042a40bc4c918349ad3e2e607a68ae509a4c27b5](https://huggingface.co/skillsafe-ai/realesr-general-x4v3/tree/042a40bc4c918349ad3e2e607a68ae509a4c27b5). [Official checkpoint](https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth), SHA-256 `8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292`.
- [Cartoon export, revision 185e9142d439d17e3fb99395600fb7d08af09de5](https://huggingface.co/skillsafe-ai/realesr-animevideov3/tree/185e9142d439d17e3fb99395600fb7d08af09de5). [Official checkpoint](https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-animevideov3.pth), SHA-256 `b8a8376811077954d82ca3fcf476f1ac3da3e8a68a4f4d71363008000a18b75d`.

Builds fetch immutable revision URLs, verify exact sizes and SHA-256, and reject model totals over 200,000,000 bytes. The native helper verifies each model again before its first use. No weights are downloaded while opening or using the app. Windows ML may provision a vendor execution provider on the first AI request; CPU and DirectML ship locally.

These models replace the UltraSharpV2 Lite / AnimeSharpV3 non-commercial models used in 0.4.x. Preset names `ai-photo` and `ai-cartoon` remain compatible, but Cartoon now uses 4x passes and visual results change. The old weights are overwritten during setup and are not shipped in the native output. The shared model catalog also updates the retained Electron frontend; its inference host remains WebGPU/WASM.

## macOS Core ML export

The SwiftUI 0.6.0 build translates these exact ONNX graphs and FP32 weights to Core ML ML Programs using `scripts/convert-coreml.py` (coremltools 8.3). No retraining or quantization is applied. Conversion verifies the pinned source hashes, rejects unknown operators/attributes and checks Core ML output against ONNX Runtime. The app bundles compiled models, source provenance, numerical measurements and a SHA-256 manifest verified by the native helper. Python, ONNX Runtime and the original ONNX files are build inputs only. The Real-ESRGAN BSD-3-Clause notice remains bundled. See [macOS native](../docs/macos-native.md).
