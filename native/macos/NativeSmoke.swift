import AppKit
import ScreenCaptureKit

/// Opt-in integration runner: drives the same model/actions as native controls.
/// Only explicit --test-script runs it; normal app launches never read a script.
@MainActor enum NativeSmoke {
    private static func descendants(of view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants(of: $0) }
    }
    private static func screenshot(_ window: NSWindow, to destination: String) async throws {
        window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
        try await Task.sleep(nanoseconds: 500_000_000)
        let rep: NSBitmapImageRep
        if #available(macOS 14.4, *) {
            // Capture only this process's test window. Unlike cacheDisplay, this
            // includes the compositor's glass, clipping and blur, without asking
            // for permission to record the desktop or other applications.
            let content = try await SCShareableContent.currentProcess
            guard let ownWindow = content.windows.first(where: {
                $0.windowID == CGWindowID(window.windowNumber) && $0.owningApplication?.processID == getpid()
            }) else { throw BatchError("The test window is not available for capture.") }
            let filter = SCContentFilter(desktopIndependentWindow: ownWindow)
            let config = SCStreamConfiguration()
            config.width = Int(window.frame.width * window.backingScaleFactor)
            config.height = Int(window.frame.height * window.backingScaleFactor)
            config.showsCursor = false; config.ignoreShadowsSingleWindow = true
            config.captureResolution = .best
            rep = NSBitmapImageRep(cgImage: try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config))
        } else {
            guard let view = window.contentView?.superview,
                  let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { throw BatchError("Could not capture the test window.") }
            view.cacheDisplay(in: view.bounds, to: bitmap); rep = bitmap
        }
        guard let png = rep.representation(using: .png, properties: [:]) else { throw BatchError("Could not encode the test screenshot.") }
        try png.write(to: URL(fileURLWithPath: destination))
    }
    static func wait(_ condition: () -> Bool) async throws {
        for _ in 0..<1200 {
            if condition() { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw BatchError("Native integration test timed out.")
    }
    static func run(path: String, controller: BatchWindow, app: AppDelegate) async {
        let model = controller.model
        do {
            let script = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: path))) as! JSONObject
            try await wait { model.ready || model.connection == "Backend unavailable" }
            if script["expectMissingBackend"] as? Bool == true {
                guard !model.ready, !model.notice.isEmpty, controller.window?.isVisible == true else { throw BatchError("Missing-backend window did not remain usable.") }
            } else {
                guard model.ready else { throw BatchError(model.notice) }
                for action in script["actions"] as? [JSONObject] ?? [] {
                    switch action["action"] as? String {
                    case "add": await model.add(action["paths"] as? [String] ?? [])
                    case "settings":
                        for (key, value) in action["options"] as? JSONObject ?? [:] { model.options[key] = value }
                        await model.refresh()
                    case "hatch":
                        guard model.canHatch else { throw BatchError("Hatch unavailable: \(model.summary) \(model.notice)") }
                        await model.hatch(); try await wait { !model.busy }
                        guard !model.rows.contains(where: { $0.isError }) else { throw BatchError(model.rows.map(\.status).joined(separator: "; ")) }
                    case "clear": await model.remove(clear: true)
                    case "remove": model.selection = Set(action["paths"] as? [String] ?? []); await model.remove()
                    case "save": await model.preset(save: true, path: action["path"] as? String)
                    case "load": await model.preset(save: false, path: action["path"] as? String)
                    case "help": model.showHelp = true
                    case "appearance":
                        controller.window?.appearance = NSAppearance(named: action["value"] as? String == "light" ? .aqua : .darkAqua)
                    case "window-size":
                        guard let window = controller.window, let width = action["width"] as? Double, let height = action["height"] as? Double else { throw BatchError("Missing test window size.") }
                        var frame = window.frame; frame.size = NSSize(width: width, height: height)
                        window.setFrame(frame, display: true); window.center()
                    case "notice": model.notice = action["text"] as? String ?? ""
                    case "scroll-settings":
                        try await Task.sleep(nanoseconds: 300_000_000)
                        guard let content = controller.window?.contentView,
                              let scroll = descendants(of: content).compactMap({ $0 as? NSScrollView }).first(where: { $0.frame.width > 250 && $0.frame.width <= 320 }),
                              let document = scroll.documentView else { throw BatchError("Could not find the settings scroll view.") }
                        let maximum = max(0, document.frame.height - scroll.contentView.bounds.height)
                        let offset = min(maximum, max(0, action["offset"] as? Double ?? maximum))
                        scroll.contentView.scroll(to: NSPoint(x: 0, y: offset)); scroll.reflectScrolledClipView(scroll.contentView)
                    case "new":
                        let other = app.newWindow(); try await wait { other.model.ready }
                        guard other.model.rows.isEmpty else { throw BatchError("New batch shared input state.") }; other.close()
                    case "await-batches":
                        guard let batches = action["paths"] as? [[String]] else { throw BatchError("Missing expected batches.") }
                        try await wait {
                            app.windows.count == batches.count && zip(app.windows, batches).allSatisfy { window, paths in
                                window.model.ready && !window.model.mutating && window.model.notice.isEmpty &&
                                    window.model.rows.map { $0.path.precomposedStringWithCanonicalMapping }.sorted() == paths.map { $0.precomposedStringWithCanonicalMapping }.sorted()
                            }
                        }
                    case "close-windows":
                        for window in app.windows { window.close() }
                        guard app.windows.isEmpty else { throw BatchError("Batch windows did not close.") }
                    case "checkpoint":
                        guard let destination = action["path"] as? String else { throw BatchError("Missing checkpoint destination.") }
                        let snapshot: JSONObject = ["pid": ProcessInfo.processInfo.processIdentifier, "batches": app.windows.map { $0.model.rows.map(\.path) }]
                        try JSONSerialization.data(withJSONObject: snapshot, options: [.sortedKeys]).write(to: URL(fileURLWithPath: destination), options: .atomic)
                    case "assert":
                        if let count = action["count"] as? Int, model.rows.count != count { throw BatchError("Expected \(count) rows, got \(model.rows.count).") }
                        if let hatch = action["canHatch"] as? Bool, model.canHatch != hatch { throw BatchError("Unexpected Hatch state: \(model.summary)") }
                        if let names = action["exports"] as? [String], model.rows.map(\.export) != names { throw BatchError("Unexpected filenames: \(model.rows.map(\.export))") }
                    case "screenshot":
                        guard let window = controller.window, let destination = action["path"] as? String else { throw BatchError("Missing test screenshot destination.") }
                        try await screenshot(window, to: destination)
                    default: throw BatchError("Unknown integration action.")
                    }
                }
            }
            let result: JSONObject = ["passed": true, "summary": model.summary, "rows": model.rows.map { ["path": $0.path, "export": $0.export, "status": $0.status] }]
            try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: URL(fileURLWithPath: path + ".result.json"))
            // Dismiss the help sheet before asking AppKit to terminate.
            model.showHelp = false
            try await Task.sleep(nanoseconds: 300_000_000)
            NSApp.terminate(nil)
        } catch {
            let result: JSONObject = ["passed": false, "error": error.localizedDescription]
            try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted]).write(to: URL(fileURLWithPath: path + ".result.json"))
            model.close(); exit(1)
        }
    }
}
