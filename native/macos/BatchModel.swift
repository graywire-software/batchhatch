import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct FileRow: Identifiable {
    var id: String { path }
    var path: String
    let name: String
    var export: String
    var output: String
    var metadata: String
    var operations: String
    var status: String
    var isError: Bool
    var resultPath: String?
    init(_ row: JSONObject) {
        path = row["path"] as? String ?? ""; name = row["name"] as? String ?? ""
        export = row["renamed"] as? String ?? name; output = row["output"] as? String ?? path
        let preview = row["preview"] as? JSONObject ?? [:]
        let bytes = ByteCountFormatter.string(fromByteCount: (row["size"] as? NSNumber)?.int64Value ?? 0, countStyle: .file)
        metadata = [((row["extension"] as? String) ?? "").uppercased(), bytes, preview["source"] as? String].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        operations = ((preview["operations"] as? [JSONObject]) ?? []).compactMap { $0["label"] as? String }.joined(separator: " · ")
        status = row["error"] as? String ?? preview["warning"] as? String ?? ""; isError = !status.isEmpty
    }
}

@MainActor final class BatchModel: ObservableObject {
    let backend = BackendClient()
    @Published var options: JSONObject = [:]
    @Published var rows: [FileRow] = []
    @Published var selection = Set<String>()
    @Published var capabilities: JSONObject = [:]
    @Published var ready = false
    @Published var busy = false
    @Published var mutating = false
    @Published var canHatch = false
    @Published var summary = "Opening your workspace…"
    @Published var connection = "Starting…"
    @Published var notice = ""
    @Published var progress = 0.0
    @Published var showHelp = false
    private var debounce: Task<Void, Never>?
    private var generation = 0
    private(set) var revision = 0
    private var closed = false
    private var initialPaths: [String] = []
    private var renameDefaults: JSONObject = [:]
    var targets: [JSONObject] { capabilities["targets"] as? [JSONObject] ?? [] }
    var editable: Bool { ready && !busy && !mutating }
    var resizeAllowed: Bool {
        capabilities["resizeWithoutConversion"] as? Bool == true ||
        (capabilities["kind"] as? String == "image" && flag("convertEnabled") && ["webp", "jpg", "png", "avif", "tiff"].contains(string("target")))
    }
    func flag(_ key: String) -> Bool { options[key] as? Bool ?? false }
    func string(_ key: String) -> String { options[key] as? String ?? "" }
    func integer(_ key: String) -> Int { options[key] as? Int ?? 0 }
    func binding<T>(_ key: String, default fallback: T) -> Binding<T> {
        Binding(get: { self.options[key] as? T ?? fallback }, set: { self.options[key] = $0; self.settingsChanged() })
    }

    private static let additionalRenameActions = "additionalRenameActions"
    private var additionalActions: [JSONObject] { options[Self.additionalRenameActions] as? [JSONObject] ?? [] }
    var renameActionCount: Int { 1 + additionalActions.count }

    func renameBinding<T>(_ key: String, action index: Int, default fallback: T) -> Binding<T> {
        if index == 0 { return binding(key, default: fallback) }
        return Binding(get: {
            let actions = self.additionalActions
            return actions.indices.contains(index - 1) ? actions[index - 1][key] as? T ?? fallback : fallback
        }, set: { value in
            var actions = self.additionalActions
            guard actions.indices.contains(index - 1) else { return }
            actions[index - 1][key] = value
            self.options[Self.additionalRenameActions] = actions
            self.settingsChanged()
        })
    }

    func addRenameAction() {
        options[Self.additionalRenameActions] = additionalActions + [renameDefaults]
        settingsChanged()
    }

    func removeRenameAction(_ index: Int) {
        var actions = additionalActions
        guard !actions.isEmpty else { return }
        if index == 0 {
            for (key, value) in actions[0] { options[key] = value }
        }
        actions.remove(at: max(0, index - 1))
        options[Self.additionalRenameActions] = actions.isEmpty ? nil : actions
        settingsChanged()
    }

    func start(paths: [String] = [], token: String? = nil) async {
        backend.update = { [weak self] in self?.handle($0) }
        do {
            let state = try await backend.start()
            guard !closed else { backend.close(); return }
            options = state["defaults"] as? JSONObject ?? [:]
            let renameKeys: Set<String> = ["renameMode", "find", "replace", "caseSensitive", "add", "position", "removeCount", "removeFrom"]
            renameDefaults = options.filter { renameKeys.contains($0.key) }
            ready = true
            apply(state); connection = "Ready · Files stay on this device"; summary = "Add files to start your batch."
            if let token {
                let response = try await backend.request("shell-selection", ["token": token])
                initialPaths += response["paths"] as? [String] ?? []
            }
            initialPaths += paths
            if !initialPaths.isEmpty { let pending = initialPaths; initialPaths = []; await add(pending) }
        } catch { notice = error.localizedDescription; connection = "Backend unavailable"; summary = "The conversion engine could not start." }
    }

    func add(_ paths: [String]) async {
        if !ready { initialPaths += paths; return }
        guard editable else { return }; mutating = true; invalidate()
        do {
            let state = try await backend.request("add", ["paths": paths]); apply(state)
            if let rejected = state["rejected"] as? [String], !rejected.isEmpty { notice = rejected.joined(separator: "\n") }
            mutating = false; await refresh()
        } catch { mutating = false; notice = error.localizedDescription }
    }
    func browse() {
        guard editable else { return }
        let panel = NSOpenPanel(); panel.canChooseDirectories = false; panel.allowsMultipleSelection = true; panel.prompt = "Add to batch"
        if panel.runModal() == .OK { Task { await add(panel.urls.map(\.path)) } }
    }
    func remove(clear: Bool = false) async {
        guard editable else { return }; mutating = true; invalidate()
        do { apply(try await backend.request(clear ? "clear" : "remove", clear ? [:] : ["paths": Array(selection)])); selection = []; mutating = false; await refresh() }
        catch { mutating = false; notice = error.localizedDescription }
    }
    private func apply(_ state: JSONObject) {
        rows = (state["files"] as? [JSONObject] ?? []).map(FileRow.init)
        capabilities = state["capabilities"] as? JSONObject ?? [:]
        updateTargets()
    }
    private func updateTargets() {
        if string("target").isEmpty, let first = targets.first?["value"] as? String { options["target"] = first }
        if !rows.isEmpty && flag("convertEnabled") && !targets.contains(where: { $0["value"] as? String == string("target") }) {
            options["convertEnabled"] = false
            notice = "The selected conversion is unavailable for this batch. Choose a supported output to enable Convert."
        }
    }
    private func invalidate() { debounce?.cancel(); debounce = nil; generation += 1; canHatch = false }
    func settingsChanged() {
        guard editable else { return }; invalidate()
        debounce = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: 180_000_000) } catch { return }
            await self?.refresh()
        }
    }
    func refresh() async {
        guard editable else { return }
        canHatch = false; generation += 1; let edit = generation
        do {
            let plan = try await backend.request("preview", ["options": options])
            guard generation == edit, !busy, !closed else { return }
            revision = plan["revision"] as? Int ?? 0; applyPlan(plan)
            let details = try await backend.request("preview-details", ["revision": revision])
            guard generation == edit, !busy, !closed, !details.isEmpty else { return }
            applyPlan(details)
        } catch { if generation == edit && !busy { notice = error.localizedDescription; summary = "Review your settings before hatching." } }
    }
    private func applyPlan(_ plan: JSONObject) {
        rows = (plan["rows"] as? [JSONObject] ?? []).map(FileRow.init)
        let errors = plan["errors"] as? Int ?? 0, changes = plan["changed"] as? Int ?? 0
        canHatch = errors == 0 && changes > 0
        summary = errors > 0 ? "Resolve \(errors) filename conflict\(errors == 1 ? "" : "s")." : changes > 0 ? "\(changes) file\(changes == 1 ? "" : "s") ready to hatch." : rows.isEmpty ? "Add files to start your batch." : "No changes. Adjust your settings to hatch."
    }
    func hatch() async {
        guard editable, canHatch else { return }; invalidate(); busy = true; notice = ""; progress = 0; summary = "Hatching…"
        do { _ = try await backend.request("hatch", ["options": options, "revision": revision]) }
        catch { busy = false; notice = error.localizedDescription; await refresh() }
    }
    func cancel() async {
        guard busy else { return }
        do { _ = try await backend.request("cancel"); summary = "Cancelling after the current file is safe…" }
        catch { notice = error.localizedDescription }
    }
    private func handle(_ message: JSONObject) {
        guard !closed else { return }
        switch message["type"] as? String {
        case "progress":
            let data = message["progress"] as? JSONObject ?? [:]
            progress = Double(data["completed"] as? Int ?? 0) / Double(max(1, data["total"] as? Int ?? 1))
            summary = [data["name"] as? String, data["detail"] as? String].compactMap { $0 }.joined(separator: " · ")
            if let result = data["result"] as? JSONObject { applyResult(result) }
        case "complete":
            busy = false; let result = message["result"] as? JSONObject ?? [:]; let results = result["results"] as? [JSONObject] ?? []
            results.forEach(applyResult)
            let done = results.filter { $0["status"] as? String == "done" }.count, failed = results.filter { $0["status"] as? String == "error" }.count
            summary = "\(result["cancelled"] as? Bool == true ? "Batch cancelled" : "Batch complete") · \(done) hatched" + (failed > 0 ? " · \(failed) failed" : "")
        case "failure":
            busy = false; canHatch = false; notice = message["error"] as? String ?? "The batch stopped."; summary = "Batch stopped. Review the error before trying again."
            if message["disconnected"] as? Bool == true { ready = false; connection = "Backend unavailable" }
        default: break
        }
    }
    private func applyResult(_ result: JSONObject) {
        guard let path = result["path"] as? String, let index = rows.firstIndex(where: { $0.path == path }) else { return }
        let done = result["status"] as? String == "done"
        rows[index].status = done ? "Hatched" : result["error"] as? String ?? result["status"] as? String ?? ""
        rows[index].isError = result["status"] as? String == "error"
        if done {
            rows[index].resultPath = result["output"] as? String
            if result["action"] as? String == "rename", let output = result["output"] as? String { rows[index].path = output }
        }
        selection = selection.intersection(Set(rows.map(\.path)))
    }
    func selectDestination(_ value: String, mode: String, directory: String) {
        if value == "choose" {
            let panel = NSOpenPanel()
            panel.canChooseFiles = false
            panel.canChooseDirectories = true
            panel.canCreateDirectories = true
            panel.prompt = "Choose output folder"
            if !string(directory).isEmpty { panel.directoryURL = URL(fileURLWithPath: string(directory), isDirectory: true) }
            guard panel.runModal() == .OK, let url = panel.url else { return }
            options[directory] = url.path
            options[mode] = "custom"
        } else {
            options[mode] = value
        }
        settingsChanged()
    }
    func preset(save: Bool, path: String? = nil) async {
        guard editable else { return }
        var selected = path
        if selected == nil {
            let panel: NSSavePanel = save ? NSSavePanel() : NSOpenPanel()
            panel.allowedContentTypes = [UTType(filenameExtension: "bhp") ?? .json]; panel.nameFieldStringValue = "preset.bhp"
            if panel.runModal() == .OK { selected = panel.url?.path }
        }
        guard let selected else { return }
        do {
            if save { _ = try await backend.request("save-preset", ["path": selected, "options": options]); notice = "Preset saved." }
            else {
                let result = try await backend.request("load-preset", ["path": selected])
                guard let loaded = result["options"] as? JSONObject else { throw BatchError("Invalid preset.") }
                invalidate(); options = loaded; updateTargets(); await refresh()
            }
        } catch { notice = error.localizedDescription }
    }
    func reveal(_ row: FileRow) { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: row.resultPath ?? row.path)]) }
    func close() { closed = true; invalidate(); backend.close() }
}
