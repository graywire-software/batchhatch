import SwiftUI
import UniformTypeIdentifiers

let yolk = Color(red: 1, green: 167 / 255, blue: 0)

struct AppIconView: View {
    var size: CGFloat = 32
    private var icon: NSImage {
        // Read our bundled icon directly; Finder can cache an older app icon
        // when a new build replaces the bundle at the same path.
        if let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleIconFile") as? String,
           let url = Bundle.main.url(forResource: name, withExtension: "icns"),
           let image = NSImage(contentsOf: url) { return image }
        return NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
    }
    var body: some View {
        Image(nsImage: icon)
            .resizable().scaledToFit().frame(width: size, height: size).accessibilityHidden(true)
    }
}

struct ThemeIcon: View {
    let name: String
    var width: CGFloat = 25
    var height: CGFloat = 27
    var body: some View {
        Group {
            if let url = Bundle.main.url(forResource: name, withExtension: "png", subdirectory: "art"), let image = NSImage(contentsOf: url) {
                Image(nsImage: image).resizable().interpolation(.high).scaledToFit()
            } else { Image(systemName: "oval.portrait.fill").resizable().scaledToFit().foregroundStyle(yolk) }
        }.frame(width: width, height: height).accessibilityHidden(true)
    }
}

struct BatchView: View {
    @ObservedObject var model: BatchModel
    @State private var hoveringDrop = false
    let newBatch: () -> Void
    var body: some View {
        GeometryReader { geometry in
          VStack(spacing: 0) {
            HStack(spacing: 0) {
                ScrollView {
                    // The glass compositor must belong to the scrolling
                    // document, not the window that also contains the footer.
                    GlassControls {
                      VStack(spacing: 14) {
                        SettingsCard(model: model, title: "Rename", icon: "rename", key: "renameEnabled") { rename }
                        SettingsCard(model: model, title: "Convert", icon: "convert", key: "convertEnabled", allowed: !model.targets.isEmpty, reason: model.capabilities["reason"] as? String ?? "Add files to see conversions.") { convert }
                        SettingsCard(model: model, title: "Resize", icon: "resize", key: "resizeEnabled", allowed: model.resizeAllowed, reason: model.capabilities["resizeReason"] as? String ?? "Add images to resize.") { resize }
                        VStack(alignment: .leading, spacing: 14) {
                            heading("Presets", "presets")
                            HStack { Button("Save preset") { Task { await model.preset(save: true) } }; Button("Load preset") { Task { await model.preset(save: false) } } }
                        }.padding(16).frame(maxWidth: .infinity, alignment: .leading).card()
                      }.padding(16)
                    }.padding(.top, geometry.safeAreaInsets.top)
                }.frame(width: 320).clipped().disabled(!model.editable)
                    .ignoresSafeArea(.container, edges: .top)
                workspace.padding(20)
            }
            if !model.notice.isEmpty {
                HStack(alignment: .top) {
                    Image(systemName: "info.circle").foregroundStyle(.secondary)
                    Text(model.notice).font(.callout).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    Button { model.notice = "" } label: { Image(systemName: "xmark") }.buttonStyle(.plain).help("Dismiss message")
                }.padding(.horizontal, 24).padding(.top, 12).accessibilityIdentifier("Notice")
            }
            HStack(spacing: 16) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(model.summary).accessibilityIdentifier("BatchStatus")
                    Text(model.connection).font(.caption).foregroundStyle(.secondary)
                    if model.busy { ProgressView(value: model.progress).tint(yolk) }
                }.frame(maxWidth: .infinity, alignment: .leading)
                if model.busy { Button("Cancel") { Task { await model.cancel() } } }
                hatchButton
                    .disabled(!model.canHatch || !model.editable).keyboardShortcut(.return, modifiers: .command).accessibilityIdentifier("Hatch")
            }.padding(20)
          }
        }
        .frame(minWidth: 960, minHeight: 640)
        .buttonStyle(ReadableButtonStyle())
        .tint(.primary)
        .accentColor(.primary)
        .sheet(isPresented: $model.showHelp) { HelpView(model: model) }
    }

    @ViewBuilder private var hatchButton: some View {
        let button = Button { Task { await model.hatch() } } label: {
            Text("Hatch").font(.headline).frame(width: 104, height: 28)
        }
        if #available(macOS 26.0, *) {
            button.buttonStyle(.glassProminent).tint(yolk).controlSize(.large)
        } else {
            button.buttonStyle(.borderedProminent).tint(yolk).controlSize(.large)
        }
    }

    private var workspace: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(model.rows.isEmpty ? "Your batch" : "Your batch · \(model.rows.count)").font(.system(size: 25, weight: .semibold))
                Spacer()
            }
            HStack(spacing: 10) {
                Button("Add files", action: model.browse).keyboardShortcut("o", modifiers: .command)
                Button("Remove selected") { Task { await model.remove() } }.disabled(model.selection.isEmpty)
                Button("Clear") { Task { await model.remove(clear: true) } }.disabled(model.rows.isEmpty)
                Button("New batch", action: newBatch)
            }.disabled(!model.editable)
            VStack(spacing: 0) {
                HStack {
                    Text("IMPORT").frame(maxWidth: .infinity, alignment: .leading)
                    Text("EXPORT").frame(maxWidth: .infinity, alignment: .leading)
                }.font(.system(size: 11, weight: .medium)).tracking(1.1).foregroundStyle(.secondary).padding(16)
                Divider()
                if model.rows.isEmpty {
                    VStack(spacing: 14) {
                        ThemeIcon(name: "nest", width: 136, height: 92)
                        Text("An empty nest").font(.system(size: 23, weight: .semibold))
                        Text("Drop files here to add to batch").foregroundStyle(.secondary)
                        Button("Choose files", action: model.browse).disabled(!model.editable).accessibilityIdentifier("ChooseFiles")
                    }.frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    List(selection: $model.selection) {
                        ForEach(model.rows) { row in
                            HStack(alignment: .top, spacing: 20) {
                                VStack(alignment: .leading, spacing: 5) {
                                    Text(row.name).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).help(row.path)
                                    Text(row.metadata).font(.caption).foregroundStyle(.secondary)
                                }.frame(maxWidth: .infinity, alignment: .leading)
                                VStack(alignment: .leading, spacing: 5) {
                                    Text(row.export).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).help(row.output)
                                    if !row.operations.isEmpty { Text(row.operations).font(.caption).foregroundStyle(.secondary) }
                                    if !row.status.isEmpty { Text(row.status).font(.caption).foregroundStyle(row.isError ? Color.red : Color.green) }
                                }.frame(maxWidth: .infinity, alignment: .leading)
                            }.padding(.vertical, 9).tag(row.path)
                            .contentShape(Rectangle()).onTapGesture(count: 2) { model.reveal(row) }
                            .contextMenu { Button("Show in Finder") { model.reveal(row) } }
                        }
                    }.listStyle(.inset).scrollContentBackground(.hidden)
                        .onDeleteCommand { Task { await model.remove() } }.accessibilityIdentifier("Files")
                }
            }.frame(maxWidth: .infinity, maxHeight: .infinity).modifier(ContentSurface())
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(hoveringDrop ? yolk : .clear, lineWidth: 2))
                .onDrop(of: [UTType.fileURL], isTargeted: $hoveringDrop) { providers in
                    guard model.editable else { return false }
                    Task {
                        var paths: [String] = []
                        for provider in providers {
                            let url: URL? = await withCheckedContinuation { continuation in
                                provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                                    if let url = item as? URL { continuation.resume(returning: url) }
                                    else if let data = item as? Data { continuation.resume(returning: URL(dataRepresentation: data, relativeTo: nil)) }
                                    else { continuation.resume(returning: nil) }
                                }
                            }
                            if let url, url.isFileURL { paths.append(url.path) }
                        }
                        await model.add(paths)
                    }
                    return true
                }
        }
    }
    private func heading(_ title: String, _ icon: String) -> some View { HStack(spacing: 10) { ThemeIcon(name: icon); Text(title).font(.system(size: 17, weight: .semibold)) } }
    private func hint(_ text: String) -> some View { Text(text).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
    private func text(_ title: String, _ key: String, action: Int, prompt: String = "") -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.callout)
            TextField(prompt, text: model.renameBinding(key, action: action, default: ""))
                .textFieldStyle(.roundedBorder).accessibilityIdentifier(fieldID(key, action))
        }
    }
    private func fieldID(_ key: String, _ action: Int?) -> String {
        if let action, action > 0 { return "\(key)-\(action + 1)" }
        return key
    }
    private func number(_ title: String, _ key: String, action: Int? = nil) -> some View {
        let value = action.map { model.renameBinding(key, action: $0, default: 1) } ?? model.binding(key, default: 0)
        return VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.callout)
            TextField(title, value: value, format: .number.grouping(.never))
                .textFieldStyle(.roundedBorder).accessibilityIdentifier(fieldID(key, action))
        }
    }
    private func choice(_ title: String, _ key: String, _ values: [(String, String)], action: Int? = nil) -> some View {
        let selection = action.map { model.renameBinding(key, action: $0, default: "") } ?? model.binding(key, default: "")
        return choice(title, id: fieldID(key, action), selection: selection, values: values)
    }
    private func choice(_ title: String, id: String, selection: Binding<String>, values: [(String, String)]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.callout)
            Picker(title, selection: selection) {
                if !values.contains(where: { $0.0 == selection.wrappedValue }) {
                    Text(selection.wrappedValue.isEmpty ? "Choose…" : selection.wrappedValue).tag(selection.wrappedValue)
                }
                ForEach(values, id: \.0) { value in Text(value.1).tag(value.0) }
            }.labelsHidden().modifier(ReadableControlSurface()).frame(maxWidth: .infinity).accessibilityIdentifier(id)
        }
    }
    private func check(_ title: String, _ key: String, action: Int? = nil) -> some View {
        let value = action.map { model.renameBinding(key, action: $0, default: false) } ?? model.binding(key, default: false)
        return Toggle(title, isOn: value).toggleStyle(.checkbox).accessibilityIdentifier(fieldID(key, action))
    }
    private var rename: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(0..<model.renameActionCount, id: \.self) { index in renameCard(index) }
            Button("Add Action", action: model.addRenameAction).accessibilityIdentifier("AddRenameAction")
        }
    }
    private func renameCard(_ index: Int) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            choice(model.renameActionCount == 1 ? "Action" : "Action \(index + 1)", "renameMode", [("replace", "Replace text"), ("add", "Add text"), ("remove", "Remove text")], action: index)
            switch model.renameBinding("renameMode", action: index, default: "replace").wrappedValue {
            case "add":
                text("Text", "add", action: index, prompt: "Project-$nn$")
                choice("Position", "position", [("prefix", "Prefix"), ("suffix", "Suffix"), ("rename", "Replace entire name")], action: index)
                hint("Use $nn$ for numbering or $df(yyyy-MM-dd)$ for a date. Extensions stay intact.")
            case "remove":
                number("Characters", "removeCount", action: index)
                choice("Remove from", "removeFrom", [("start", "Start"), ("end", "End")], action: index)
            default:
                text("Find", "find", action: index, prompt: "Text to replace")
                text("Replace with", "replace", action: index, prompt: "New text")
                check("Match case", "caseSensitive", action: index)
            }
            if model.renameActionCount > 1 {
                Button("Remove action") { model.removeRenameAction(index) }
                    .accessibilityLabel("Remove action \(index + 1)")
                    .accessibilityIdentifier("RemoveRenameAction-\(index + 1)")
            }
        }.padding(12).frame(maxWidth: .infinity, alignment: .leading).modifier(ContentSurface())
    }
    private var convert: some View {
        VStack(alignment: .leading, spacing: 12) {
            choice("Convert to", "target", model.targets.compactMap { item in guard let value = item["value"] as? String, let label = item["label"] as? String else { return nil }; return (value, label) })
            let target = model.string("target")
            let losslessAvailable = ["webp", "avif"].contains(target)
            let qualityAvailable = ["webp", "jpg", "avif"].contains(target) || model.capabilities["kind"] as? String == "video"
            if qualityAvailable && !(losslessAvailable && model.flag("lossless")) { number("Quality (%)", "quality") }
            if losslessAvailable { check("Lossless compression", "lossless") }
            check("Preserve metadata", "preserveMetadata")
            if model.capabilities["hasVectors"] as? Bool == true { number("Rasterization PPI", "vectorPpi") }
            if ["ico", "icns"].contains(model.string("target")) { icons }
            destination("destination", "outputDirectory")
        }
    }
    private var icons: some View {
        let kind = model.string("target"), sizes = model.string("target") == "ico" ? [16,24,32,48,64,128,256] : [16,32,64,128,256,512,1024]
        return VStack(alignment: .leading, spacing: 8) {
            check("Export multiple sizes", "iconMultiple")
            if model.flag("iconMultiple") {
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], alignment: .leading) {
                    ForEach(sizes, id: \.self) { size in
                        Toggle("\(size) px", isOn: Binding(get: { (model.options[kind + "Sizes"] as? [Int] ?? []).contains(size) }, set: { enabled in
                            var values = Set(model.options[kind + "Sizes"] as? [Int] ?? [])
                            if enabled { values.insert(size) } else { values.remove(size) }
                            model.options[kind + "Sizes"] = values.sorted(); model.settingsChanged()
                        })).toggleStyle(.checkbox)
                    }
                }
            } else { Picker("Single size", selection: model.binding(kind + "Size", default: 256)) { ForEach(sizes, id: \.self) { Text("\($0) px").tag($0) } }.modifier(ReadableControlSurface()) }
        }
    }
    private var resize: some View {
        VStack(alignment: .leading, spacing: 12) {
            hint("Keep the original aspect ratio. Leave a limit at 0 for no limit.")
            number("Minimum width (px)", "minWidth"); number("Minimum height (px)", "minHeight")
            number("Maximum width (px)", "maxWidth"); number("Maximum height (px)", "maxHeight")
            choice("Downscaling", "downscale", [("lanczos3","Lanczos 3"),("lanczos2","Lanczos 2"),("cubic","Bicubic"),("linear","Bilinear"),("nearest","Nearest neighbor"),("mitchell","Mitchell")])
            choice("Upscaling", "upscale", [("cubic","Bicubic"),("linear","Bilinear"),("nearest","Nearest neighbor"),("ai-photo","AI Photo · Real-ESRGAN"),("ai-cartoon","AI Cartoon · Real-ESRGAN")])
            hint("AI runs on this Mac using Core ML, with CPU fallback. AI can change text and fine details.")
            if !model.flag("convertEnabled") { check("Preserve metadata", "resizePreserveMetadata"); destination("resizeDestination", "resizeOutputDirectory") }
        }
    }
    private func destination(_ key: String, _ directory: String) -> some View {
        let mode = model.string(key)
        let choices = [("alongside", "Beside originals"), ("folder", "hatched subfolder")]
        let title = choices.first { $0.0 == mode }?.1 ?? "Custom folder"
        return VStack(alignment: .leading, spacing: 8) {
            Text("Save to").font(.callout)
            Menu(title) {
                ForEach(choices, id: \.0) { value in
                    Button { model.selectDestination(value.0, mode: key, directory: directory) } label: {
                        if value.0 == mode { Label(value.1, systemImage: "checkmark") }
                        else { Text(value.1) }
                    }
                }
                Button("Choose a folder…") { model.selectDestination("choose", mode: key, directory: directory) }
            }.modifier(ReadableControlSurface()).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel("Save to").accessibilityValue(title).accessibilityIdentifier(key)
            if mode == "custom" {
                Text(model.string(directory)).font(.caption).foregroundStyle(.secondary).lineLimit(2).help(model.string(directory))
            }
        }
    }
}

struct SettingsCard<Content: View>: View {
    @ObservedObject var model: BatchModel
    let title: String
    let icon: String
    let key: String
    var allowed = true
    var reason = ""
    @ViewBuilder let content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                ThemeIcon(name: icon); Text(title).font(.system(size: 17, weight: .semibold)); Spacer()
                Toggle(title, isOn: model.binding(key, default: false)).labelsHidden().toggleStyle(SwitchToggleStyle(tint: yolk)).controlSize(.small)
                    .disabled(!allowed && !model.flag(key)).help(reason).accessibilityIdentifier(key)
            }
            if model.flag(key) { content() }
        }.padding(16).frame(maxWidth: .infinity, alignment: .leading).card()
    }
}
private extension View {
    func card() -> some View { modifier(GlassCard()) }
}

// Secondary controls need their own visible surface over both the window and
// glass cards. Reserve the yellow tint for the main action and status accents.
private struct ReadableControlSurface: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme
    func body(content: Content) -> some View {
        content
            .background(colorScheme == .dark ? Color(white: 0.36) : Color(white: 0.98), in: RoundedRectangle(cornerRadius: 6))
            .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(.primary.opacity(0.25), lineWidth: 0.75).allowsHitTesting(false))
    }
}

private struct ReadableButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(.primary)
            .padding(.horizontal, 12).padding(.vertical, 5)
            .modifier(ReadableControlSurface())
            .overlay(RoundedRectangle(cornerRadius: 6).fill(.primary.opacity(configuration.isPressed ? 0.12 : 0)).allowsHitTesting(false))
            .contentShape(RoundedRectangle(cornerRadius: 6))
            .opacity(isEnabled ? 1 : 0.5)
    }
}

private struct GlassControls<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View {
        if #available(macOS 26.0, *) { GlassEffectContainer(spacing: 8) { content() } }
        else { content() }
    }
}

private struct GlassCard: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    func body(content: Content) -> some View {
        if reduceTransparency {
            content.background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 16))
        } else if #available(macOS 26.0, *) {
            content.glassEffect(.regular, in: .rect(cornerRadius: 16))
        } else {
            content.background(.thinMaterial, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(.white.opacity(0.18), lineWidth: 0.5))
        }
    }
}

// Keep long file lists quieter than the raised glass controls around them.
private struct ContentSurface: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    func body(content: Content) -> some View {
        content.background(Color(nsColor: .controlBackgroundColor).opacity(reduceTransparency ? 1 : 0.22), in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(.primary.opacity(0.09), lineWidth: 0.5))
    }
}

struct HelpView: View {
    @ObservedObject var model: BatchModel
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack { AppIconView(); Text("batchhatch 0.6.1").font(.title2.bold()); Spacer(); Button("Done") { model.showHelp = false }.keyboardShortcut(.cancelAction) }
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    guide("Your batch", "Drop files or choose Add files (⌘O). Dropping files onto batchhatch in Finder or the Dock opens a new batch, even when the app is closed. Review Import and Export, then Hatch (⌘Return). New batch (⌘N) opens an independent window. Double-click a file to show it in Finder.")
                    guide("Rename", "Select and copy filename text in Import or Export. Choose Add Action to chain replacements, additions, or removals. Cards run from top to bottom and Export shows the final result. Use $nn$ for numbering, $nn(14)$ to start at 14, and $df(yyyy-MM-dd)$ for dates.")
                    guide("Convert and resize", "Outputs depend on every file in the batch. Images, icons, vectors, videos and documents use bundled tools. PDF export uses Pandoc and Typst. Resize preserves aspect ratio; 0 means no limit. AI Photo and AI Cartoon use the same Real-ESRGAN models as Windows, running locally through Core ML. Alpha is preserved. AI can alter fine details.")
                    guide("Keep your originals", "Conversions and resized files never overwrite originals. Choose Beside originals, the hatched subfolder, or a custom folder. Rename changes the original filename. Cancellation preserves completed files and cleans unfinished output.")
                    guide("Presets", "Save and load .bhp settings shared with Windows 0.6.1. Presets include output folder paths, but no input files. Choose a Mac destination when loading a preset that contains a Windows path.")
                    guide("Finder · Add to batch", "Move the app to Applications. Select files in Finder and choose Services → Add to batch. Each selection opens a new batch, even before first launch. If hidden, enable Add to batch in System Settings → Keyboard → Keyboard Shortcuts → Services.")
                    Button("Refresh Finder service") {
                        do { try FinderIntegration.refresh(); model.notice = "Finder service refreshed." } catch { model.notice = error.localizedDescription }
                    }
                    Button("Third-party notices") { if let url = Bundle.main.url(forResource: "THIRD_PARTY_NOTICES", withExtension: "md") { NSWorkspace.shared.open(url) } }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }.padding(24).frame(width: 610, height: 590)
    }
    private func guide(_ title: String, _ text: String) -> some View { VStack(alignment: .leading, spacing: 6) { Text(title).font(.headline); Text(text).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) } }
}
