using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Windows.Storage.Pickers;

namespace Batchhatch;

public sealed partial class MainWindow
{
    private readonly Dictionary<string, Control> fields = new();
    private readonly Dictionary<string, FrameworkElement> conditional = new();
    private readonly Dictionary<string, List<CheckBox>> sizeChoices = new();
    private readonly Dictionary<string, (ComboBox Choice, ComboBoxItem Custom, TextBlock Path)> destinations = new();
    private StackPanel renameBody = null!, convertBody = null!, resizeBody = null!;
    private ComboBox targets = null!;
    private bool conversionBuilt, resizeBuilt;

    private void BuildSettings()
    {
        renameBody = Section("Rename", "renameEnabled");

        convertBody = Section("Convert", "convertEnabled");
        resizeBody = Section("Resize", "resizeEnabled");
        var presets = new StackPanel { Spacing = 10, Padding = new Thickness(16) };
        presets.Children.Add(SectionLabel("Presets", "presets", "PresetsHeading"));
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 }; buttons.Children.Add(ActionButton("Save preset", "SavePreset", SavePresetAsync)); buttons.Children.Add(ActionButton("Load preset", "LoadPreset", LoadPresetAsync)); presets.Children.Add(buttons); settings.Children.Add(Card(presets));
    }
    private void BuildConversionSettings()
    {
        targets = Choice("target", "Convert to"); convertBody.Children.Add(targets);
        convertBody.Children.Add(Number("quality", "Quality (%)", 1, 100, 75));
        convertBody.Children.Add(Check("lossless", "Lossless compression")); convertBody.Children.Add(Check("preserveMetadata", "Preserve metadata"));
        var vector = Group("vector"); vector.Children.Add(Number("vectorPpi", "Rasterization PPI", 36, 2400, 144)); convertBody.Children.Add(vector);
        var icons = Group("icons"); icons.Children.Add(Check("iconMultiple", "Export multiple sizes"));
        foreach (var kind in new[] { "ico", "icns" })
        {
            var allowed = kind == "ico" ? new[] { 16, 24, 32, 48, 64, 128, 256 } : new[] { 16, 32, 64, 128, 256, 512, 1024 };
            var sizes = Group(kind + "Sizes"); sizeChoices[kind] = [];
            foreach (var size in allowed)
            {
                var box = new CheckBox { Content = $"{size} px", Tag = size, IsChecked = true, MinHeight = 26 };
                void Changed(object sender, RoutedEventArgs args) { if (loadingSettings) return; options[kind + "Sizes"] = new JsonArray(sizeChoices[kind].Where(item => item.IsChecked == true).Select(item => (JsonNode?)JsonValue.Create((int)item.Tag)).ToArray()); SettingsChanged(); }
                box.Checked += Changed; box.Unchecked += Changed; sizeChoices[kind].Add(box); sizes.Children.Add(box);
            }
            icons.Children.Add(sizes);
            var single = Choice(kind + "Size", "Single size", allowed.Select(size => (size.ToString(), $"{size} px")).ToArray()); conditional[kind + "Size"] = single; icons.Children.Add(single);
        }
        convertBody.Children.Add(icons); AddDestination(convertBody, "destination", "outputDirectory");

    }
    private void BuildResizeSettings()
    {
        resizeBody.Children.Add(Hint("Keep the original aspect ratio. Leave a limit at 0 for no limit."));
        foreach (var (key, label) in new[] { ("minWidth", "Minimum width"), ("minHeight", "Minimum height"), ("maxWidth", "Maximum width"), ("maxHeight", "Maximum height") }) resizeBody.Children.Add(Number(key, label + " (px)", 0, 32768, 0));
        resizeBody.Children.Add(Choice("downscale", "Downscaling", ("lanczos3", "Lanczos 3"), ("lanczos2", "Lanczos 2"), ("cubic", "Bicubic"), ("linear", "Bilinear"), ("nearest", "Nearest neighbor"), ("mitchell", "Mitchell")));
        resizeBody.Children.Add(Choice("upscale", "Upscaling", ("cubic", "Bicubic"), ("linear", "Bilinear"), ("nearest", "Nearest neighbor"), ("ai-photo", "AI Photo · Real-ESRGAN"), ("ai-cartoon", "AI Cartoon · Real-ESRGAN")));
        resizeBody.Children.Add(Hint("AI runs on this device using available GPU/NPU acceleration, with CPU fallback. AI can change text and fine details."));
        var resizeOutput = Group("resizeOutput"); resizeOutput.Children.Add(Check("resizePreserveMetadata", "Preserve metadata")); AddDestination(resizeOutput, "resizeDestination", "resizeOutputDirectory"); resizeBody.Children.Add(resizeOutput);
    }
    private StackPanel Section(string title, string key)
    {
        var panel = new StackPanel { Spacing = 14, Padding = new Thickness(16) };
        var toggle = new ToggleSwitch { OnContent = "", OffContent = "", MinWidth = 0, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center };
        AutomationProperties.SetName(toggle, title);
        AutomationProperties.SetAutomationId(toggle, key); fields[key] = toggle;
        toggle.Toggled += (_, _) => { if (loadingSettings) return; options[key] = toggle.IsOn; SettingsChanged(); };
        var heading = new Grid(); heading.ColumnDefinitions.Add(new()); heading.ColumnDefinitions.Add(new() { Width = GridLength.Auto });
        // Align visible letterforms to the switch track, excluding the font's
        // extra ascent/descent space. This scales with DPI and text size.
        heading.Children.Add(SectionLabel(title, title.ToLowerInvariant(), key + "Heading"));
        Grid.SetColumn(toggle, 1); heading.Children.Add(toggle); panel.Children.Add(heading);
        var content = new StackPanel { Spacing = 12, Visibility = Visibility.Collapsed }; panel.Children.Add(content); settings.Children.Add(Card(panel)); return content;
    }
    private StackPanel Group(string key) { var panel = new StackPanel { Spacing = 10 }; conditional[key] = panel; return panel; }
    private static StackPanel SectionLabel(string title, string icon, string id)
    {
        var group = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10, VerticalAlignment = VerticalAlignment.Center };
        group.Children.Add(ThemeIcon(icon));
        var label = new TextBlock { Text = title, FontSize = 17, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, TextLineBounds = TextLineBounds.Tight, VerticalAlignment = VerticalAlignment.Center };
        AutomationProperties.SetAutomationId(label, id); group.Children.Add(label); return group;
    }
    private static TextBlock Hint(string text) => new() { Text = text, FontSize = 12, Opacity = 0.65, TextWrapping = TextWrapping.Wrap };
    private void RegisterField(string key, Control control, JsonObject? action, string suffix)
    {
        AutomationProperties.SetAutomationId(control, key + suffix);
        if (action == null) fields[key] = control;
        else if (action[key] is { } value) ApplyField(control, value);
    }
    private TextBox Text(string key, string label, string placeholder, JsonObject action, string suffix)
    {
        var box = new TextBox { Header = label, PlaceholderText = placeholder, MaxLength = 4096 };
        RegisterField(key, box, action, suffix);
        box.TextChanged += (_, _) => { if (loadingSettings) return; action[key] = box.Text; SettingsChanged(); };
        return box;
    }
    private NumberBox Number(string key, string label, double min, double max, double value, JsonObject? action = null, string suffix = "")
    {
        var box = new NumberBox { Header = label, Minimum = min, Maximum = max, Value = value, SmallChange = 1, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact };
        RegisterField(key, box, action, suffix);
        box.ValueChanged += (_, _) => { if (loadingSettings) return; (action ?? options)[key] = double.IsNaN(box.Value) ? 0 : box.Value; SettingsChanged(); };
        return box;
    }
    private CheckBox Check(string key, string label, JsonObject? action = null, string suffix = "")
    {
        var box = new CheckBox { Content = label };
        RegisterField(key, box, action, suffix);
        void Changed(object sender, RoutedEventArgs args) { if (loadingSettings) return; (action ?? options)[key] = box.IsChecked == true; SettingsChanged(); }
        box.Checked += Changed; box.Unchecked += Changed; return box;
    }
    private static ComboBox CreateChoice(string label, params (string Value, string Label)[] values)
    {
        var box = new ComboBox { Header = label, HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var value in values) box.Items.Add(new ComboBoxItem { Content = value.Label, Tag = value.Value });
        return box;
    }
    private ComboBox Choice(string key, string label, params (string Value, string Label)[] values) => Choice(key, label, null, "", values);
    private ComboBox Choice(string key, string label, JsonObject? action, string suffix, params (string Value, string Label)[] values)
    {
        var box = CreateChoice(label, values);
        RegisterField(key, box, action, suffix);
        box.SelectionChanged += (_, _) => { if (loadingSettings || box.SelectedItem is not ComboBoxItem item) return; (action ?? options)[key] = key is "icoSize" or "icnsSize" ? JsonValue.Create(int.Parse((string)item.Tag)) : JsonValue.Create((string)item.Tag); SettingsChanged(); };
        return box;
    }
    private void AddDestination(StackPanel panel, string mode, string directory)
    {
        var choice = CreateChoice("Save to", ("alongside", "Beside originals"), ("folder", "hatched subfolder"), ("choose", "Choose a folder…"), ("custom", "Custom folder"));
        AutomationProperties.SetAutomationId(choice, mode);
        var custom = (ComboBoxItem)choice.Items[3];
        var outputPath = Hint("");
        AutomationProperties.SetAutomationId(outputPath, directory);
        destinations[mode] = (choice, custom, outputPath);
        var updating = false;
        choice.SelectionChanged += async (_, _) =>
        {
            if (loadingSettings || updating || choice.SelectedItem is not ComboBoxItem item) return;
            if ((string)item.Tag == "choose")
            {
                // Keep the saved destination selected until the picker succeeds.
                updating = true;
                try
                {
                    ApplyDestination(mode, directory);
                    await Guard(async () =>
                    {
                        var picker = new FolderPicker();
                        WinRT.Interop.InitializeWithWindow.Initialize(picker, WinRT.Interop.WindowNative.GetWindowHandle(this));
                        picker.FileTypeFilter.Add("*");
                        var folder = await picker.PickSingleFolderAsync();
                        if (closed || folder == null) return;
                        options[directory] = folder.Path;
                        options[mode] = "custom";
                        ApplyDestination(mode, directory);
                        SettingsChanged();
                    });
                }
                finally { updating = false; }
            }
            else
            {
                options[mode] = (string)item.Tag;
                ApplyDestination(mode, directory);
                SettingsChanged();
            }
        };
        panel.Children.Add(choice);
        panel.Children.Add(outputPath);
    }
    private void ApplyDestination(string mode, string directory)
    {
        if (!destinations.TryGetValue(mode, out var destination)) return;
        var custom = options[mode]?.ToString() == "custom";
        destination.Custom.Visibility = custom ? Visibility.Visible : Visibility.Collapsed;
        if (options[mode] is { } value) ApplyField(destination.Choice, value);
        destination.Path.Text = options[directory]?.ToString() ?? "";
        destination.Path.Visibility = custom ? Visibility.Visible : Visibility.Collapsed;
    }
    private static void ApplyField(Control control, JsonNode value)
    {
        switch (control)
        {
            case ToggleSwitch toggle: toggle.IsOn = value.GetValue<bool>(); break;
            case TextBox text: text.Text = value.GetValue<string>(); break;
            case NumberBox number: number.Value = value.GetValue<double>(); break;
            case CheckBox check: check.IsChecked = value.GetValue<bool>(); break;
            case ComboBox choice: choice.SelectedItem = choice.Items.Cast<ComboBoxItem>().FirstOrDefault(item => (string)item.Tag == value.ToString()); break;
        }
    }
    private void ApplySettings()
    {
        EnsureSections();
        BuildRenameCards();
        loadingSettings = true;
        try
        {
            foreach (var (key, control) in fields)
            {
                if (options[key] is not { } value) continue;
                ApplyField(control, value);
            }
            foreach (var (kind, choices) in sizeChoices) foreach (var check in choices) check.IsChecked = options[kind + "Sizes"]!.AsArray().Any(size => size!.GetValue<int>() == (int)check.Tag);
            ApplyDestination("destination", "outputDirectory");
            ApplyDestination("resizeDestination", "resizeOutputDirectory");
        }
        finally { loadingSettings = false; }
        UpdateSections();
    }
    private void UpdateTargets()
    {
        if (!ready) return;
        loadingSettings = true;
        try
        {
            var desired = options["target"]?.GetValue<string>() ?? "";
            var available = capabilities?["targets"]?.AsArray() ?? [];
            if (desired == "" && available.Count > 0) { desired = available[0]!["value"]!.GetValue<string>(); options["target"] = desired; }
            if (targets != null)
            {
                targets.Items.Clear();
                foreach (var target in available) targets.Items.Add(new ComboBoxItem { Content = target!["label"]!.GetValue<string>(), Tag = target["value"]!.GetValue<string>() });
                targets.SelectedItem = targets.Items.Cast<ComboBoxItem>().FirstOrDefault(item => (string)item.Tag == desired);
            }
            if (!available.Any(target => target!["value"]!.GetValue<string>() == desired) && options["convertEnabled"]?.GetValue<bool>() == true && rows.Count > 0) { options["convertEnabled"] = false; ((ToggleSwitch)fields["convertEnabled"]).IsOn = false; ShowNotice("The selected conversion is unavailable for this batch. Choose a supported output to enable Convert."); }
            fields["convertEnabled"].IsEnabled = available.Count > 0 || options["convertEnabled"]?.GetValue<bool>() == true;
            ToolTipService.SetToolTip(fields["convertEnabled"], capabilities?["reason"]?.GetValue<string>() ?? "Add files to see conversions.");
        }
        finally { loadingSettings = false; }
        UpdateSections();
    }
    private void UpdateSections()
    {
        if (EnsureSections()) { ApplySettings(); UpdateTargets(); return; }
        bool Flag(string key) => options[key]?.GetValue<bool>() == true;
        string Value(string key) => options[key]?.ToString() ?? "";
        void Show(FrameworkElement element, bool visible) => element.Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
        Show(renameBody, Flag("renameEnabled")); Show(convertBody, Flag("convertEnabled")); Show(resizeBody, Flag("resizeEnabled"));
        var icon = Value("target") is "ico" or "icns";
        if (conversionBuilt)
        {
            var losslessAvailable = Value("target") is "webp" or "avif";
            var qualityAvailable = Value("target") is "webp" or "jpg" or "avif" || capabilities?["kind"]?.GetValue<string>() == "video";
            Show(fields["quality"], qualityAvailable && !(losslessAvailable && Flag("lossless")));
            Show(fields["lossless"], losslessAvailable);
            Show(conditional["icons"], icon); Show(conditional["vector"], capabilities?["hasVectors"]?.GetValue<bool>() == true);
            foreach (var kind in new[] { "ico", "icns" }) { Show(conditional[kind + "Sizes"], Value("target") == kind && Flag("iconMultiple")); Show(conditional[kind + "Size"], Value("target") == kind && !Flag("iconMultiple")); }
        }
        if (resizeBuilt) Show(conditional["resizeOutput"], !Flag("convertEnabled"));
        var resizeAllowed = capabilities?["resizeWithoutConversion"]?.GetValue<bool>() == true || (capabilities?["kind"]?.GetValue<string>() == "image" && Flag("convertEnabled") && !icon);
        fields["resizeEnabled"].IsEnabled = resizeAllowed || Flag("resizeEnabled");
        ToolTipService.SetToolTip(fields["resizeEnabled"], resizeAllowed ? "Resize while preserving aspect ratio." : capabilities?["resizeReason"]?.GetValue<string>() ?? "Add images to resize.");
    }
    private bool EnsureSections()
    {
        // Collapsed conversion/resize controls are created only when needed.
        // A loaded preset uses this same path, so every saved value is applied.
        var changed = false;
        if (!conversionBuilt && options["convertEnabled"]?.GetValue<bool>() == true) { conversionBuilt = true; BuildConversionSettings(); changed = true; }
        if (!resizeBuilt && options["resizeEnabled"]?.GetValue<bool>() == true) { resizeBuilt = true; BuildResizeSettings(); changed = true; }
        return changed;
    }
    private async Task SavePresetAsync()
    {
        if (!ready || busy) return;
        var picker = new FileSavePicker { SuggestedFileName = "preset", DefaultFileExtension = ".bhp" }; picker.FileTypeChoices.Add("batchhatch preset", new List<string> { ".bhp" }); WinRT.Interop.InitializeWithWindow.Initialize(picker, WinRT.Interop.WindowNative.GetWindowHandle(this));
        var file = await picker.PickSaveFileAsync(); if (file == null) return;
        await backend.RequestAsync("save-preset", new() { ["path"] = file.Path, ["options"] = options.DeepClone() }); ShowNotice("Preset saved.");
    }
    private async Task LoadPresetAsync()
    {
        if (!ready || busy) return;
        var picker = new FileOpenPicker(); picker.FileTypeFilter.Add(".bhp"); WinRT.Interop.InitializeWithWindow.Initialize(picker, WinRT.Interop.WindowNative.GetWindowHandle(this));
        var file = await picker.PickSingleFileAsync(); if (file == null) return;
        var result = await backend.RequestAsync("load-preset", new() { ["path"] = file.Path });
        var loaded = result["options"]!.DeepClone().AsObject();
        options = loaded; ApplySettings(); UpdateTargets(); SettingsChanged();
    }
}
