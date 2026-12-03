#!/usr/bin/env python3
"""Translate the pinned Windows ONNX graphs to Core ML without changing weights.

Build-only dependencies: scripts/coreml-requirements.txt. No Python/ONNX runtime
is shipped. Fail closed on unknown operators/attributes or numerical drift.
"""
import hashlib
import json
from pathlib import Path
import sys

import coremltools as ct
import numpy as np
import onnx
from onnx import numpy_helper, helper
import onnxruntime as ort
from coremltools.converters.mil import Builder as mb

root = Path(__file__).resolve().parent.parent
catalog = json.loads((root / "vendor/ai/models.json").read_text())
destination = root / "vendor/coreml"
destination.mkdir(parents=True, exist_ok=True)
manifest = {"version": 1, "precision": "float32", "coremltools": ct.__version__, "models": {}}


def translate(model):
    weights = {w.name: numpy_helper.to_array(w).copy() for w in model.graph.initializer}
    height, width = ct.RangeDim(1, 1024, 192), ct.RangeDim(1, 1024, 192)

    @mb.program(input_specs=[mb.TensorSpec(shape=(1, 3, height.symbol, width.symbol))], opset_version=ct.target.macOS13)
    def program(input):
        tensors = dict(weights)
        tensors[model.graph.input[0].name] = input
        for index, node in enumerate(model.graph.node):
            attrs = {a.name: helper.get_attribute_value(a) for a in node.attribute}
            args = [tensors.get(name) for name in node.input]
            name = "layer_" + str(index)
            if node.op_type == "Conv":
                assert attrs == {"dilations": [1, 1], "group": 1, "kernel_shape": [3, 3], "pads": [1, 1, 1, 1], "strides": [1, 1]}, attrs
                result = mb.conv(x=args[0], weight=args[1], bias=args[2], pad_type="custom", pad=[1, 1, 1, 1], name=name)
            elif node.op_type == "PRelu":
                assert not attrs
                result = mb.prelu(x=args[0], alpha=args[1].reshape(-1), name=name)
            elif node.op_type == "DepthToSpace":
                assert attrs == {"blocksize": 4, "mode": b"CRD"}, attrs
                result = mb.pixel_shuffle(x=args[0], upscale_factor=4, name=name)
            elif node.op_type == "Constant":
                assert set(attrs) == {"value"}
                result = numpy_helper.to_array(attrs["value"])
            elif node.op_type == "Resize":
                assert attrs == {"coordinate_transformation_mode": b"asymmetric", "cubic_coeff_a": -0.75, "mode": b"nearest", "nearest_mode": b"floor"}, attrs
                assert np.array_equal(args[2], [1, 1, 4, 4]) and args[1] is None
                result = mb.upsample_nearest_neighbor(x=args[0], scale_factor_height=4., scale_factor_width=4., name=name)
            elif node.op_type == "Add":
                assert not attrs
                result = mb.add(x=args[0], y=args[1], name="output")
            else:
                raise ValueError("Unsupported ONNX operator: " + node.op_type)
            assert len(node.output) == 1
            tensors[node.output[0]] = result
        return tensors[model.graph.output[0].name]

    return ct.convert(program, source="milinternal", convert_to="mlprogram", minimum_deployment_target=ct.target.macOS13,
                      inputs=[ct.TensorType(name="input", shape=(1, 3, height, width), dtype=np.float32)],
                      compute_precision=ct.precision.FLOAT32, compute_units=ct.ComputeUnit.ALL)


for method, info in catalog.items():
    source = root / "vendor/ai" / info["file"]
    assert hashlib.sha256(source.read_bytes()).hexdigest() == info["sha256"], "Unverified Windows weights"
    graph = onnx.load(source)
    onnx.checker.check_model(graph)
    model = translate(graph)
    model.short_description = info["name"] + " — exact Windows 0.6.0 weights"
    model.author = "Real-ESRGAN authors; Core ML graph conversion by batchhatch"
    model.license = info["license"]
    model.user_defined_metadata["source_sha256"] = info["sha256"]
    model.user_defined_metadata["source_url"] = info["url"]
    package = destination / (method + ".mlpackage")
    model.save(str(package))
    reference = ort.InferenceSession(str(source), providers=["CPUExecutionProvider"])
    measurements = []
    for width, height in [(13, 9), (35, 21)]:
        pixels = np.random.default_rng(601).random((1, 3, height, width), dtype=np.float32)
        expected = reference.run(None, {reference.get_inputs()[0].name: pixels})[0]
        actual = model.predict({"input": pixels})["output"]
        assert actual.shape == expected.shape
        difference = np.abs(np.rint(np.clip(actual, 0, 1) * 255) - np.rint(np.clip(expected, 0, 1) * 255))
        maximum, mean = float(difference.max()), float(difference.mean())
        assert maximum <= 1 and mean < .01, (method, maximum, mean)
        measurements.append({"width": width, "height": height, "maxByteError": maximum, "meanByteError": mean})
    hashes = {str(file.relative_to(package)): hashlib.sha256(file.read_bytes()).hexdigest() for file in sorted(package.rglob("*")) if file.is_file()}
    manifest["models"][method] = {"source": info, "package": package.name, "files": hashes, "onnxParity": measurements}
    print(method + ": verified exact graph/weights and Core ML vs ONNX parity", measurements, flush=True)

(destination / "provenance.json").write_text(json.dumps(manifest, indent=2) + "\n")
