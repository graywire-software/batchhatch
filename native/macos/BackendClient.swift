import Foundation

typealias JSONObject = [String: Any]

struct BatchError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// Each window owns a backend and private pipes. No server or shared batch state.
@MainActor final class BackendClient {
    private var process: Process?
    private var input: FileHandle?
    private var sequence = 0
    private var pending: [Int: CheckedContinuation<JSONObject, Error>] = [:]
    private var handshake: CheckedContinuation<JSONObject, Error>?
    private var closed = false
    private let writer = DispatchQueue(label: "com.batchhatch.backend.writer")
    var update: ((JSONObject) -> Void)?

    func start() async throws -> JSONObject {
        let resources = Bundle.main.resourceURL!
        let env = ProcessInfo.processInfo.environment
        let root = URL(fileURLWithPath: env["BATCHHATCH_BACKEND_ROOT"] ?? resources.appendingPathComponent("backend").path)
        let executable = env["BATCHHATCH_NODE"] ?? resources.appendingPathComponent("runtime/node").path
        guard FileManager.default.isExecutableFile(atPath: executable) else { throw BatchError("The bundled conversion engine is missing. Reinstall the complete batchhatch app.") }
        let child = Process(), stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
        child.executableURL = URL(fileURLWithPath: executable)
        child.arguments = [root.appendingPathComponent("src/backend/stdio.cjs").path]
        child.currentDirectoryURL = root
        var environment = env
        environment["BATCHHATCH_RESOURCE_ROOT"] = root.appendingPathComponent("vendor").path
        environment["BATCHHATCH_AI_EXECUTABLE"] = env["BATCHHATCH_AI_EXECUTABLE"] ?? resources.appendingPathComponent("ai/batchhatch-ai").path
        environment.removeValue(forKey: "NODE_OPTIONS")
        environment.removeValue(forKey: "NODE_PATH")
        child.environment = environment
        child.standardInput = stdin; child.standardOutput = stdout; child.standardError = stderr
        process = child; input = stdin.fileHandleForWriting
        child.terminationHandler = { [weak self] process in
            Task { @MainActor in self?.failed(BatchError("The conversion engine stopped (\(process.terminationStatus)). Reopen this batch to reconnect.")) }
        }
        // Blocking reads run off the main thread, including large selection responses.
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var buffer = Data()
            do {
                while true {
                    let data = stdout.fileHandleForReading.availableData
                    if data.isEmpty { break }
                    buffer.append(data)
                    while let end = buffer.firstIndex(of: 10) {
                        let line = Data(buffer[..<end]); buffer.removeSubrange(...end)
                        guard let object = try JSONSerialization.jsonObject(with: line) as? JSONObject else { throw BatchError("Invalid engine response.") }
                        Task { @MainActor in self?.receive(object) }
                    }
                    if buffer.count > 64 * 1024 * 1024 { throw BatchError("Engine response exceeded the limit.") }
                }
            } catch { Task { @MainActor in self?.failed(error) } }
        }
        DispatchQueue.global(qos: .utility).async {
            while true {
                let data = stderr.fileHandleForReading.availableData
                if data.isEmpty { break }
                try? FileHandle.standardError.write(contentsOf: data)
            }
        }
        return try await withCheckedThrowingContinuation { continuation in
            handshake = continuation
            do { try child.run() } catch { failed(error) }
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                if let self, self.handshake != nil { self.failed(BatchError("The conversion engine did not start in time.")); self.close() }
            }
        }
    }

    func request(_ method: String, _ params: JSONObject = [:]) async throws -> JSONObject {
        guard !closed, process?.isRunning == true, let input else { throw BatchError("The conversion engine is unavailable.") }
        sequence += 1
        let id = sequence
        var data = try JSONSerialization.data(withJSONObject: ["id": id, "method": method, "params": params], options: [.sortedKeys])
        guard data.count <= 4 * 1024 * 1024 else { throw BatchError("This selection exceeds the engine's 4 MB request limit.") }
        data.append(10)
        return try await withCheckedThrowingContinuation { continuation in
            pending[id] = continuation
            writer.async { [weak self] in
                do { try input.write(contentsOf: data) }
                catch { Task { @MainActor in self?.failed(error) } }
            }
        }
    }

    private func receive(_ object: JSONObject) {
        if object["type"] as? String == "ready" {
            guard (object["protocol"] as? Int) == 1 else { failed(BatchError("Incompatible conversion engine.")); close(); return }
            let continuation = handshake; handshake = nil; continuation?.resume(returning: object)
        } else if let id = object["id"] as? Int, let continuation = pending.removeValue(forKey: id) {
            if let error = object["error"] as? String { continuation.resume(throwing: BatchError(error)) }
            else { continuation.resume(returning: object["result"] as? JSONObject ?? [:]) }
        } else if object["type"] != nil { update?(object) }
    }

    private func failed(_ error: Error) {
        let continuation = handshake; handshake = nil; continuation?.resume(throwing: error)
        let waiting = pending; pending.removeAll()
        for continuation in waiting.values { continuation.resume(throwing: error) }
        if !closed { update?(["type": "failure", "error": error.localizedDescription, "disconnected": true]) }
    }

    func close() {
        guard !closed else { return }; closed = true
        // EOF asks the engine to cancel and clean staging, including if the host dies.
        try? input?.close(); input = nil
        failed(BatchError("The batch window closed."))
    }
}
