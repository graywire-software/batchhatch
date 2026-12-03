using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace Batchhatch;

public sealed partial class MainWindow
{
    private bool helpOpen;

    private async Task ShowHelpAsync()
    {
        if (helpOpen || closed) return;
        helpOpen = true;
        try
        {
            // Help is built on demand and works even when the backend is absent.
            var content = new StackPanel { Spacing = 18, MaxWidth = 620 };
            content.Children.Add(new TextBlock { Text = "A little guidance for your next batch. Files are processed on this device.", TextWrapping = TextWrapping.Wrap });
            void Topic(string heading, string text)
            {
                var section = new StackPanel { Spacing = 6 };
                section.Children.Add(new TextBlock { Text = heading, FontSize = 17, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
                section.Children.Add(new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true });
                content.Children.Add(section);
            }
            Topic("Start a batch", "Drop files into the nest or choose Add files. Review the Import and Export columns, enable the operations you want, then select Hatch. Rename works with any regular file; available conversion options depend on the files in your batch. Existing output files are never overwritten. Resolve highlighted conflicts before hatching.");
            Topic("Rename", "Select and copy filename text in Import or Export. Choose Add Action to chain replacements, additions, or removals. Cards run from top to bottom and Export shows the final result. Extensions stay intact when only renaming.");
            Topic("Numbering and dates", "In Add text, use $nn$ for 01, 02, 03… or $nnn(14)$ to begin at 014. Use $df(yyyy-MM-dd)$ for today's local date or $df(yyyy-MM-dd, a1d)$ for tomorrow. Keep both dollar signs. Numbering follows batch order, and date values stay fixed from preview through Hatch. Use hyphens rather than slashes or colons in filenames.");
            Topic("Convert", "Images and icons can be converted to WebP, JPEG, PNG, AVIF, TIFF, ICO or ICNS. HEIC is input-only. SVG, EPS and supported Illustrator files can be rasterized; Rasterization PPI controls resolution, and only the first artboard/page is used. Icon sizes belong to Convert and use transparent square padding. Video and document batches offer their supported formats. Preserve metadata retains supported embedded tags; conversion can change document layout.");
            Topic("Resize", "Set minimum dimensions to enlarge and maximum dimensions to reduce. Leave a limit at 0 for no limit. Aspect ratio is preserved; conflicting limits must be adjusted. PNG, JPEG, WebP, TIFF and AVIF can be resized without Convert. Vectors, icons and HEIC need conversion to a bitmap first. Resize-only copies go to a hatched subfolder by default. JPEG remains lossy, even at 100% quality.");
            Topic("AI upscaling", "Choose AI Photo or AI Cartoon under Upscaling and set a minimum dimension larger than the source. The bundled Real-ESRGAN models run locally using available Windows ML NPU/GPU acceleration, with CPU fallback. Both use 4× passes and a final resize to your requested dimensions. Transparency is resized separately. AI can change text, faces and fine details; inspect the results. Models use BSD-3-Clause and total 7.36 MB. Windows may prepare a vendor acceleration provider on first use; images are not uploaded.");
            Topic("Presets", "Save your current settings as a .bhp preset, then load it for another batch. Presets contain settings, not files. Output folder selections are saved too. Existing schema-v6 presets are supported.");
            Topic("Review and cancel", "Select files and use Remove selected, or Clear to empty the batch. Double-click a file row or use its context menu to show it in Explorer. Cancel stops remaining work and cleans incomplete output; files already completed stay completed. Let a running batch finish or cancel it before closing its window.");
            Topic("Keyboard shortcuts", "Ctrl+O — Add files\nCtrl+Enter — Hatch\nCtrl+N — New batch window\nDelete — Remove selected rows when the file list has focus\nF1 — Help\nEscape — Close Help");
            Topic("PDF export", "Convert Markdown, plain text, Word (.docx), RTF and OpenDocument files to PDF using the bundled Pandoc and Typst engines. Layout can change; inspect the output. PDF and legacy .doc input support text extraction only. Scanned PDFs require OCR, which is not included.");
            Topic("Explorer", "Right-click a file selection and choose Add to batch to open the entire selection in a new window. The installer enables the Windows 11 menu when its package signer is trusted; otherwise the command is under Show more options. Portable users can enable that shortcut below. If you move the portable EXE, enable it again from its new location.");
            content.Children.Add(ActionButton("Enable Explorer shortcut", "EnableExplorer", EnableExplorerAsync));
            content.Children.Add(ActionButton("Remove Explorer shortcut", "RemoveExplorer", () => ConfigureExplorerAsync("Unregister")));
            var scroll = new ScrollViewer { Content = content, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, MaxHeight = Math.Clamp(root.ActualHeight - 220, 260, 520) };
            var dialog = new ContentDialog { Title = "batchhatch Help", Content = scroll, CloseButtonText = "Close", DefaultButton = ContentDialogButton.Close, XamlRoot = root.XamlRoot };
            AutomationProperties.SetAutomationId(dialog, "HelpDialog");
            await dialog.ShowAsync();
        }
        finally { helpOpen = false; }
    }
    private Task EnableExplorerAsync() => ConfigureExplorerAsync("Register");
    private async Task ConfigureExplorerAsync(string action)
    {
        var script = Path.Combine(AppContext.BaseDirectory, "resources", "shell", "configure-native-shell.ps1");
        if (!File.Exists(script)) throw new FileNotFoundException("Explorer integration is included in the portable and installer releases. Build a release to use it.");
        var start = new System.Diagnostics.ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        foreach (var arg in new[] { "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Action", action, "-InstallRoot", AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar) }) start.ArgumentList.Add(arg);
        if (Environment.GetEnvironmentVariable("PORTABLE_EXECUTABLE_FILE") is { Length: > 0 } portable) { start.ArgumentList.Add("-PortableExecutable"); start.ArgumentList.Add(portable); }
        using var process = System.Diagnostics.Process.Start(start)!;
        var output = process.StandardOutput.ReadToEndAsync(); var errors = process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync();
        var message = (await output).Trim(); var error = (await errors).Trim();
        if (process.ExitCode != 0) throw new InvalidOperationException(error.Length > 0 ? error : message);
        ShowNotice(action == "Unregister" ? "Explorer shortcut removed." : message.Split('\n').Last());
    }
}
