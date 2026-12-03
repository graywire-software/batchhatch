import AppKit
import SwiftUI
import CoreServices

enum FinderIntegration {
    static func refresh() throws {
        let fm = FileManager.default
        let legacy = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Services/batchhatch.service")
        if fm.fileExists(atPath: legacy.path) {
            let info = try legacy.resourceValues(forKeys: [.isSymbolicLinkKey, .isDirectoryKey])
            guard info.isSymbolicLink != true, info.isDirectory == true, Bundle(url: legacy)?.bundleIdentifier == "com.batchhatch.finder" else { throw BatchError("Another item occupies the old batchhatch service location.") }
            try fm.removeItem(at: legacy)
        }
        let config = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/batchhatch/finder-service.json")
        if fm.fileExists(atPath: config.path) { try fm.removeItem(at: config) }
        let service = Bundle.main.resourceURL!.appendingPathComponent("finder/batchhatch.service")
        guard fm.fileExists(atPath: service.path) else { throw BatchError("The bundled Finder service is missing. Reinstall the complete app.") }
        for app in NSRunningApplication.runningApplications(withBundleIdentifier: "com.batchhatch.finder") { app.terminate() }
        guard LSRegisterURL(service as CFURL, true) == noErr else { throw BatchError("macOS could not register the Finder service.") }
        NSUpdateDynamicServices()
    }
}

@MainActor final class BatchWindow: NSWindowController, NSWindowDelegate, NSToolbarDelegate {
    let model = BatchModel()
    var onClose: (() -> Void)?
    init(newBatch: @escaping () -> Void) {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 850), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        super.init(window: window)
        window.title = "batchhatch"
        // The native toolbar sits over the within-window blur installed below.
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.titlebarSeparatorStyle = .none
        window.isOpaque = false; window.backgroundColor = .clear
        window.toolbarStyle = .unified
        let toolbar = NSToolbar(identifier: "BatchhatchToolbar")
        toolbar.delegate = self; toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        window.toolbar = toolbar
        window.minSize = NSSize(width: 960, height: 680)
        window.isReleasedWhenClosed = false; window.delegate = self
        // One behind-window material continues underneath the native title bar.
        // A SwiftUI Material alone only samples content inside an opaque window.
        let backdrop = NSVisualEffectView()
        backdrop.identifier = NSUserInterfaceItemIdentifier("WindowBackdrop")
        backdrop.material = .underWindowBackground
        backdrop.blendingMode = .behindWindow
        backdrop.state = .active
        window.contentView = backdrop
        let content = NSHostingView(rootView: BatchView(model: model, newBatch: newBatch))
        content.translatesAutoresizingMaskIntoConstraints = false
        backdrop.addSubview(content)
        // Let SwiftUI receive the native title-bar safe area. Scroll content may
        // extend beneath the title bar, while controls start below it.
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: backdrop.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: backdrop.trailingAnchor),
            content.topAnchor.constraint(equalTo: backdrop.topAnchor),
            content.bottomAnchor.constraint(equalTo: backdrop.bottomAnchor)
        ])
        // The window backdrop samples the desktop. The title bar needs a
        // separate, foreground material to blur scrolling content in this window.
        let titlebarBackdrop = NSVisualEffectView()
        titlebarBackdrop.identifier = NSUserInterfaceItemIdentifier("TitlebarBackdrop")
        titlebarBackdrop.material = .titlebar
        titlebarBackdrop.blendingMode = .withinWindow
        titlebarBackdrop.state = .active
        titlebarBackdrop.translatesAutoresizingMaskIntoConstraints = false
        backdrop.addSubview(titlebarBackdrop, positioned: .above, relativeTo: content)
        let layout = window.contentLayoutGuide as! NSLayoutGuide
        NSLayoutConstraint.activate([
            titlebarBackdrop.leadingAnchor.constraint(equalTo: backdrop.leadingAnchor),
            titlebarBackdrop.trailingAnchor.constraint(equalTo: backdrop.trailingAnchor),
            titlebarBackdrop.topAnchor.constraint(equalTo: backdrop.topAnchor),
            titlebarBackdrop.bottomAnchor.constraint(equalTo: layout.topAnchor)
        ])
        window.center()
        // Layout checks resize windows without changing the user's saved frame.
        if !CommandLine.arguments.contains(where: { $0.hasPrefix("--test-script=") }) {
            window.setFrameAutosaveName("BatchhatchWindow")
        }
    }
    required init?(coder: NSCoder) { fatalError("Not implemented") }
    private let brandingID = NSToolbarItem.Identifier("BatchhatchBranding")
    private let helpID = NSToolbarItem.Identifier("BatchhatchHelp")
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { [brandingID, .flexibleSpace, helpID] }
    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarAllowedItemIdentifiers(toolbar) }
    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier identifier: NSToolbarItem.Identifier, willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        let item = NSToolbarItem(itemIdentifier: identifier)
        if identifier == brandingID {
            item.label = "batchhatch 0.6.1"
            item.view = NSHostingView(rootView: HStack(spacing: 9) {
                ThemeIcon(name: "egg-yolk", width: 26, height: 26)
                Text("batchhatch").font(.system(size: 14, weight: .semibold))
                Text("0.6.1").font(.system(size: 11)).foregroundStyle(.secondary).padding(.leading, 3)
            }.padding(.horizontal, 4).frame(height: 32))
            // Branding is a label, so it should sit directly on the title bar.
            item.isBordered = false
        } else if identifier == helpID {
            item.label = "Help"; item.toolTip = "batchhatch Help"
            item.image = NSImage(systemSymbolName: "questionmark.circle", accessibilityDescription: "Help")
            item.target = self; item.action = #selector(showHelp)
        } else { return nil }
        return item
    }
    @objc private func showHelp() { model.showHelp = true }
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if model.busy { model.notice = "Cancel the active batch and wait for cleanup before closing this window."; return false }
        return true
    }
    func windowWillClose(_ notification: Notification) { model.close(); onClose?() }
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate {
    var windows: [BatchWindow] = []
    private var launched = false
    private var pendingURLs: [URL] = []
    var active: BatchWindow? { windows.first { $0.window === NSApp.keyWindow } ?? windows.last }
    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenus(); launched = true
        let arguments = Array(CommandLine.arguments.dropFirst())
        let token = arguments.first { $0.hasPrefix("--shell-request=") }.map { String($0.dropFirst("--shell-request=".count)) }
        let paths = arguments.filter { $0.hasPrefix("/") } + pendingURLs.map(\.path)
        pendingURLs = []
        let controller = newWindow(paths: paths, token: token)
        // A service invocation must leave the active provider alive while it returns.
        if token == nil { do { try FinderIntegration.refresh() } catch { controller.model.notice = error.localizedDescription } }
        NSApp.activate(ignoringOtherApps: true)
        if let script = arguments.first(where: { $0.hasPrefix("--test-script=") }) {
            Task { await NativeSmoke.run(path: String(script.dropFirst("--test-script=".count)), controller: controller, app: self) }
        }
        if let report = ProcessInfo.processInfo.environment["BATCHHATCH_TEST_REPORT"] {
            Task {
                for _ in 0..<300 {
                    if controller.model.ready && (token == nil || !controller.model.rows.isEmpty) {
                        let object: JSONObject = ["pid": ProcessInfo.processInfo.processIdentifier, "paths": controller.model.rows.map(\.path), "notice": controller.model.notice]
                        try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]).write(to: URL(fileURLWithPath: report + "-\(ProcessInfo.processInfo.processIdentifier).json"), options: .atomic)
                        break
                    }
                    try? await Task.sleep(nanoseconds: 100_000_000)
                }
            }
        }
    }
    @discardableResult func newWindow(paths: [String] = [], token: String? = nil) -> BatchWindow {
        let controller = BatchWindow { [weak self] in self?.newWindow() }
        windows.append(controller)
        controller.onClose = { [weak self, weak controller] in self?.windows.removeAll { $0 === controller } }
        controller.showWindow(nil)
        Task { await controller.model.start(paths: paths, token: token) }
        return controller
    }
    func application(_ application: NSApplication, open urls: [URL]) {
        let files = urls.filter(\.isFileURL)
        guard !files.isEmpty else { return }
        // Dock/Finder drops arrive as an open-documents event, even on a cold
        // launch. Queue those files until the first batch has its backend.
        if !launched { pendingURLs += files; return }
        newWindow(paths: files.map(\.path))
        NSApp.activate(ignoringOtherApps: true)
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { if !flag { newWindow() }; return true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if let working = windows.first(where: { $0.model.busy }) {
            working.showWindow(nil); working.model.notice = "Cancel the active batch and wait for cleanup before quitting."; return .terminateCancel
        }
        windows.forEach { $0.model.close() }; return .terminateNow
    }
    @objc func newBatch() { newWindow() }
    @objc func addFiles() { active?.model.browse() }
    @objc func hatch() { if let model = active?.model { Task { await model.hatch() } } }
    @objc func help() { active?.model.showHelp = true }
    @objc func savePreset() { if let model = active?.model { Task { await model.preset(save: true) } } }
    @objc func loadPreset() { if let model = active?.model { Task { await model.preset(save: false) } } }
    @objc func refreshFinder() { do { try FinderIntegration.refresh(); active?.model.notice = "Finder service refreshed." } catch { active?.model.notice = error.localizedDescription } }
    private func installMenus() {
        let main = NSMenu()
        func menu(_ title: String) -> NSMenu { let item = NSMenuItem(); let result = NSMenu(title: title); item.submenu = result; main.addItem(item); return result }
        func item(_ menu: NSMenu, _ title: String, _ action: Selector, _ key: String = "", target: AnyObject? = nil) {
            let entry = NSMenuItem(title: title, action: action, keyEquivalent: key); entry.target = target; menu.addItem(entry)
        }
        let app = menu("batchhatch")
        item(app, "About batchhatch", #selector(help), target: self)
        app.addItem(.separator()); let services = NSMenu(title: "Services"), entry = NSMenuItem(title: "Services", action: nil, keyEquivalent: ""); entry.submenu = services; app.addItem(entry); NSApp.servicesMenu = services
        app.addItem(.separator()); item(app, "Hide batchhatch", #selector(NSApplication.hide(_:)), "h")
        item(app, "Show All", #selector(NSApplication.unhideAllApplications(_:)))
        app.addItem(.separator()); item(app, "Quit batchhatch", #selector(NSApplication.terminate(_:)), "q")
        let file = menu("File")
        item(file, "New batch", #selector(newBatch), "n", target: self); item(file, "Add files…", #selector(addFiles), "o", target: self)
        item(file, "Hatch", #selector(hatch), "\r", target: self); file.addItem(.separator())
        item(file, "Save preset…", #selector(savePreset), target: self); item(file, "Load preset…", #selector(loadPreset), target: self)
        file.addItem(.separator()); item(file, "Close window", #selector(NSWindow.performClose(_:)), "w")
        let edit = menu("Edit")
        item(edit, "Undo", Selector(("undo:")), "z"); item(edit, "Cut", #selector(NSText.cut(_:)), "x"); item(edit, "Copy", #selector(NSText.copy(_:)), "c"); item(edit, "Paste", #selector(NSText.paste(_:)), "v"); item(edit, "Select All", #selector(NSText.selectAll(_:)), "a")
        let window = menu("Window"); item(window, "Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"); item(window, "Zoom", #selector(NSWindow.performZoom(_:))); NSApp.windowsMenu = window
        let help = menu("Help"); item(help, "batchhatch Help", #selector(self.help), "?", target: self); item(help, "Refresh Finder service", #selector(refreshFinder), target: self); NSApp.helpMenu = help
        NSApp.mainMenu = main
    }
}

@main struct BatchhatchApplication {
    @MainActor static func main() {
        signal(SIGPIPE, SIG_IGN)
        let app = NSApplication.shared; let delegate = AppDelegate(); app.delegate = delegate
        app.setActivationPolicy(.regular); app.run(); withExtendedLifetime(delegate) {}
    }
}
