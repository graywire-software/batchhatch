import Foundation
import CoreML
import CryptoKit

struct AIError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

final class Upscaler {
    private var models: [String: MLModel] = [:]
    private var verified = Set<String>()
    private var failed = Set<String>()
    private let directory = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
    private let tile = min(1024, max(96, Int(ProcessInfo.processInfo.environment["BATCHHATCH_AI_TILE"] ?? "192") ?? 192))
    private let halo = 40
    private let forced = ProcessInfo.processInfo.environment["BATCHHATCH_AI_DEVICE"] ?? "auto"

    private func model(_ method: String, cpu: Bool) throws -> MLModel {
        let key = method + (cpu ? "-cpu" : "-auto")
        if let model = models[key] { return model }
        guard ["ai-photo", "ai-cartoon"].contains(method) else { throw AIError("Unknown AI upscaler.") }
        if !verified.contains(method) {
            let manifest = try JSONSerialization.jsonObject(with: Data(contentsOf: directory.appendingPathComponent("compiled-models.json"))) as? [String: [String: String]]
            guard let files = manifest?[method], !files.isEmpty else { throw AIError("The bundled Core ML model manifest is missing.") }
            for (name, expected) in files {
                guard !name.contains(".."), !name.hasPrefix("/") else { throw AIError("Invalid model manifest.") }
                let file = directory.appendingPathComponent(method + ".mlmodelc").appendingPathComponent(name)
                let data = try Data(contentsOf: file, options: .mappedIfSafe)
                let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
                guard hash == expected else { throw AIError("The bundled AI model checksum does not match. Reinstall batchhatch.") }
            }
            verified.insert(method)
        }
        let configuration = MLModelConfiguration()
        configuration.computeUnits = cpu ? .cpuOnly : forced == "gpu" ? .cpuAndGPU : .all
        let result = try MLModel(contentsOf: directory.appendingPathComponent(method + ".mlmodelc"), configuration: configuration)
        models[key] = result
        return result
    }

    func run(_ pixels: Data, width: Int, height: Int, method: String) throws -> (Data, String) {
        let tw = min(width, tile), th = min(height, tile)
        let failureKey = "\(method)-\(tw)-\(th)"
        for cpu in forced == "cpu" ? [true] : forced == "gpu" ? [false] : [false, true] {
            if !cpu && failed.contains(failureKey) { continue }
            let provider = cpu ? "Core ML · CPU" : forced == "gpu" ? "Core ML · CPU/GPU" : "Core ML · automatic"
            do {
                send(["type": "progress", "detail": "Preparing \(provider)…"])
                if !cpu && ProcessInfo.processInfo.environment["BATCHHATCH_AI_TEST_FAIL_ACCELERATION"] == "1" { throw AIError("Injected acceleration failure.") }
                let model = try model(method, cpu: cpu)
                let output = try upscale(pixels, width: width, height: height, tw: tw, th: th, model: model, provider: provider)
                return (output, provider)
            } catch {
                if cpu || forced == "gpu" { throw error }
                failed.insert(failureKey); models.removeValue(forKey: method + "-auto")
                send(["type": "progress", "detail": "Core ML acceleration unavailable; trying CPU…"])
                fputs("Core ML: \(error.localizedDescription)\n", stderr)
            }
        }
        throw AIError("Core ML could not process this image.")
    }

    private func upscale(_ pixels: Data, width: Int, height: Int, tw: Int, th: Int, model: MLModel, provider: String) throws -> Data {
        let core = tile - halo * 2, ow = width * 4
        var output = Data(count: width * height * 16 * 3)
        let total = ((width + core - 1) / core) * ((height + core - 1) / core)
        var done = 0
        try pixels.withUnsafeBytes { sourceRaw in
            let source = sourceRaw.bindMemory(to: UInt8.self)
            try output.withUnsafeMutableBytes { outputRaw in
                let destination = outputRaw.bindMemory(to: UInt8.self)
                for y in stride(from: 0, to: height, by: core) {
                    for x in stride(from: 0, to: width, by: core) {
                        try autoreleasepool {
                            // Shift edge tiles inward: zero padding only at true image edges.
                            let tx = min(max(x - halo, 0), width - tw), ty = min(max(y - halo, 0), height - th)
                            let input = try MLMultiArray(shape: [1, 3, NSNumber(value: th), NSNumber(value: tw)], dataType: .float32)
                            let values = input.dataPointer.bindMemory(to: Float.self, capacity: 3 * tw * th)
                            let strides = input.strides.map(\.intValue)
                            for c in 0..<3 { for iy in 0..<th { for ix in 0..<tw {
                                values[c * strides[1] + iy * strides[2] + ix * strides[3]] = Float(source[((ty + iy) * width + tx + ix) * 3 + c]) / 255
                            } } }
                            let prediction = try model.prediction(from: MLDictionaryFeatureProvider(dictionary: ["input": MLFeatureValue(multiArray: input)]))
                            guard let result = prediction.featureValue(for: "output")?.multiArrayValue, result.dataType == .float32, result.shape.map(\.intValue) == [1, 3, th * 4, tw * 4] else { throw AIError("Invalid Core ML output dimensions.") }
                            let samples = result.dataPointer.bindMemory(to: Float.self, capacity: result.count), s = result.strides.map(\.intValue)
                            for iy in 0..<(min(core, height - y) * 4) { for ix in 0..<(min(core, width - x) * 4) { for c in 0..<3 {
                                let value = samples[c * s[1] + ((y - ty) * 4 + iy) * s[2] + ((x - tx) * 4 + ix) * s[3]]
                                guard value.isFinite else { throw AIError("Core ML returned a non-finite pixel.") }
                                destination[((y * 4 + iy) * ow + x * 4 + ix) * 3 + c] = UInt8(min(255, max(0, (value * 255).rounded(.toNearestOrEven))))
                            } } }
                        }
                        done += 1; send(["type": "progress", "detail": "AI upscaling · \(provider) · tile \(done)/\(total)"])
                    }
                }
            }
        }
        return output
    }
}

private let inputHandle = FileHandle.standardInput
private let outputHandle = FileHandle.standardOutput
private func send(_ object: [String: Any], body: Data? = nil) {
    do {
        var data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]); data.append(10)
        try outputHandle.write(contentsOf: data)
        if let body { try outputHandle.write(contentsOf: body) }
    } catch { exit(0) } // Parent closed the pipe (cancellation/window exit).
}
private func header() throws -> Data? {
    var line = Data()
    while let byte = try inputHandle.read(upToCount: 1), !byte.isEmpty {
        if byte[0] == 10 { return line }
        line.append(byte); if line.count > 16384 { throw AIError("AI header too large.") }
    }
    if !line.isEmpty { throw AIError("Incomplete AI header.") }; return nil
}

@main enum CoreMLHelper {
    static func main() {
        signal(SIGPIPE, SIG_IGN)
        let engine = Upscaler()
        do {
            while let line = try header() {
                guard let request = try JSONSerialization.jsonObject(with: line) as? [String: Any],
                      let width = request["width"] as? Int, let height = request["height"] as? Int,
                      let bytes = request["bytes"] as? Int, let method = request["method"] as? String,
                      width > 0, height > 0, width <= 100000, height <= 100000,
                      width * height <= 6_250_000, bytes == width * height * 3 else { throw AIError("Invalid AI image dimensions.") }
                var pixels = Data(); pixels.reserveCapacity(bytes)
                while pixels.count < bytes {
                    guard let part = try inputHandle.read(upToCount: bytes - pixels.count), !part.isEmpty else { throw AIError("Incomplete AI image.") }
                    pixels.append(part)
                }
                do {
                    let (output, provider) = try engine.run(pixels, width: width, height: height, method: method)
                    send(["type": "result", "width": width * 4, "height": height * 4, "bytes": output.count, "provider": provider], body: output)
                } catch { send(["type": "error", "error": error.localizedDescription]) }
            }
        } catch { fputs("\(error.localizedDescription)\n", stderr); exit(1) }
    }
}
