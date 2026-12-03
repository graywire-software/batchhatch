using System.Collections.ObjectModel;
using System.Diagnostics;
using System.Text.Json.Nodes;
using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Markup;
using Windows.ApplicationModel.DataTransfer;
using Windows.Storage.Pickers;
using Windows.System;

namespace Batchhatch;

public sealed partial class MainWindow : Window
{
    private readonly BackendClient backend = new();
    private readonly ContentControl settingsHost = new() { IsEnabled = false, HorizontalContentAlignment = HorizontalAlignment.Stretch };
    private readonly ContentControl toolbarHost = new() { HorizontalContentAlignment = HorizontalAlignment.Stretch };
    private readonly Grid root = new();
    private readonly ObservableCollection<FileRow> rows = new();
    private readonly ListView fileList = new() { SelectionMode = ListViewSelectionMode.Extended, HorizontalContentAlignment = HorizontalAlignment.Stretch };
    private readonly TextBlock countLabel = new() { FontSize = 24, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Text = "Your batch" };
    private readonly TextBlock summary = new() { Text = "Opening your workspace…", TextWrapping = TextWrapping.Wrap };
    private readonly TextBlock connection = new() { Text = "Starting…", FontSize = 12, Opacity = 0.7 };
    private readonly ProgressBar progress = new() { Height = 3, Visibility = Visibility.Collapsed, Minimum = 0, Maximum = 100 };
    private readonly InfoBar notice = new() { IsClosable = true, Margin = new Thickness(20, 0, 20, 8) };
    private readonly Button hatch = new() { Content = "Hatch", MinWidth = 132, Height = 42, IsEnabled = false, Background = new SolidColorBrush(ColorHelper.FromArgb(255, 255, 167, 0)), Foreground = new SolidColorBrush(Colors.Black), FontWeight = Microsoft.UI.Text.FontWeights.SemiBold };
    private readonly Button cancel = new() { Content = "Cancel", Visibility = Visibility.Collapsed };
    private readonly StackPanel settings = new() { Spacing = 14, Padding = new Thickness(20, 12, 14, 24) };
    private readonly StackPanel toolbar = new() { Orientation = Orientation.Horizontal, Spacing = 8 };
    private readonly StackPanel empty = new() { Spacing = 12, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    private readonly DispatcherTimer debounce = new() { Interval = TimeSpan.FromMilliseconds(180) };
    private JsonObject options = new();
    private JsonNode? capabilities;
    private int editVersion, revision;
    private bool ready, busy, loadingSettings, mutating, closed;
    private readonly TaskCompletionSource<bool> connected = new();
    private readonly Task<JsonNode> backendReady;

    public MainWindow()
    {
        StartupTrace.Mark("window-constructing");
        // The lightweight Node handshake overlaps layout on a background
        // thread. Conversion libraries and AI remain unloaded until requested.
        backendReady = backend.StartAsync();
        Title = "batchhatch";
        AppWindow.Resize(new Windows.Graphics.SizeInt32(1240, 900));
        AppWindow.Changed += (_, args) =>
        {
            if (!args.DidSizeChange) return;
            var scale = root.XamlRoot?.RasterizationScale ?? 1;
            var width = Math.Max(AppWindow.Size.Width, (int)(920 * scale));
            var height = Math.Max(AppWindow.Size.Height, (int)(620 * scale));
            if (width != AppWindow.Size.Width || height != AppWindow.Size.Height) AppWindow.Resize(new Windows.Graphics.SizeInt32(width, height));
        };
        var icon = Path.Combine(AppContext.BaseDirectory, "Assets", "windows", "icon.ico");
        if (File.Exists(icon)) AppWindow.SetIcon(icon);
        StartupTrace.Mark("window-configured");
        settingsHost.Content = settings; BuildLayout(); StartupTrace.Mark("layout-built");
        BuildSettings(); ApplySettings(); StartupTrace.Mark("settings-built"); Content = root;
        AutomationProperties.SetAutomationId(root, "BatchhatchRoot");
        AutomationProperties.SetAutomationId(hatch, "Hatch");
        AutomationProperties.SetAutomationId(summary, "BatchStatus");
        AutomationProperties.SetAutomationId(connection, "BackendStatus");
        AutomationProperties.SetAutomationId(fileList, "Files");
        hatch.Click += async (_, _) => await HatchAsync();
        cancel.Click += async (_, _) => await Guard(async () => { await backend.RequestAsync("cancel"); summary.Text = "Cancelling after the current file is safe…"; });
        debounce.Tick += async (_, _) => { debounce.Stop(); await RefreshPreviewAsync(editVersion); };
        backend.Update += message => DispatcherQueue.TryEnqueue(() => HandleUpdate(message));
        backend.Disconnected += error => DispatcherQueue.TryEnqueue(() => { if (closed) return; ready = false; SetBusy(false); settingsHost.IsEnabled = false; connection.Text = "Backend unavailable"; ShowError(error); });
        root.Loaded += (_, _) => { StartupTrace.Mark("window-loaded"); CompositionTarget.Rendering += FirstFrame; };
        AppWindow.Closing += (_, args) => { if (busy || mutating) { args.Cancel = true; ShowNotice("A batch is active. Let it finish or use Cancel before closing."); } };
        Closed += (_, _) => { closed = true; debounce.Stop(); backend.Dispose(); };
        Shortcut(VirtualKey.O, BrowseAsync); Shortcut(VirtualKey.Enter, HatchAsync);
        Shortcut(VirtualKey.N, () => { NewWindow(); return Task.CompletedTask; });
    }
    private void FirstFrame(object? sender, object args)
    {
        CompositionTarget.Rendering -= FirstFrame;
        StartupTrace.Mark("first-frame");
        // The window stays usable even if the backend is missing or slow.
        // A fast handshake may already be complete. Apply its state after the
        // rendering callback, when the visual tree can be changed safely.
        DispatcherQueue.TryEnqueue(async () => await ConnectAsync());
        // Acrylic composition is decorative work; let the first usable frame
        // render before initializing it. Windows still manages its fallback.
        DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () =>
        {
            if (closed) return;
            SystemBackdrop = new DesktopAcrylicBackdrop(); StartupTrace.Mark("backdrop-configured");
        });
    }
    private void BuildLayout()
    {
        root.RowDefinitions.Add(new() { Height = new GridLength(48) });
        root.RowDefinitions.Add(new() { Height = new GridLength(1, GridUnitType.Star) });
        root.RowDefinitions.Add(new() { Height = GridLength.Auto }); root.RowDefinitions.Add(new() { Height = GridLength.Auto });
        var title = new Grid { Padding = new Thickness(20, 0, 150, 0) };
        var branding = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10, VerticalAlignment = VerticalAlignment.Center };
        branding.Children.Add(Egg(23, 28));
        branding.Children.Add(new TextBlock { Text = "batchhatch", FontSize = 15, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center });
        branding.Children.Add(new TextBlock { Text = "0.6.1", FontSize = 12, Opacity = 0.6, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 0, 0) });
        var help = new Button { Content = ThemeIcon("help", 24, 24), Width = 32, Height = 32, Padding = new Thickness(4), Background = new SolidColorBrush(Colors.Transparent), BorderThickness = new Thickness(0), VerticalAlignment = VerticalAlignment.Center };
        AutomationProperties.SetName(help, "Help"); AutomationProperties.SetAutomationId(help, "Help"); ToolTipService.SetToolTip(help, "Help (F1)");
        help.Click += async (_, _) => await Guard(ShowHelpAsync); branding.Children.Add(help);
        title.ColumnDefinitions.Add(new() { Width = GridLength.Auto }); title.ColumnDefinitions.Add(new());
        var dragArea = new Grid { Background = new SolidColorBrush(Colors.Transparent) }; Grid.SetColumn(dragArea, 1);
        title.Children.Add(branding); title.Children.Add(dragArea); root.Children.Add(title); ExtendsContentIntoTitleBar = true; SetTitleBar(dragArea);
        var helpShortcut = new KeyboardAccelerator { Key = VirtualKey.F1 };
        helpShortcut.Invoked += async (_, args) => { args.Handled = true; await Guard(ShowHelpAsync); }; root.KeyboardAccelerators.Add(helpShortcut);
        var body = new Grid(); body.ColumnDefinitions.Add(new() { Width = new GridLength(340) }); body.ColumnDefinitions.Add(new() { Width = new GridLength(1, GridUnitType.Star) });
        body.Children.Add(new ScrollViewer { Content = settingsHost, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });
        var batch = new Grid { Margin = new Thickness(6, 12, 20, 16), RowSpacing = 16 };
        batch.RowDefinitions.Add(new() { Height = GridLength.Auto }); batch.RowDefinitions.Add(new() { Height = GridLength.Auto }); batch.RowDefinitions.Add(new() { Height = new GridLength(1, GridUnitType.Star) });
        batch.Children.Add(countLabel);
        toolbar.Children.Add(ActionButton("Add files", "AddFiles", BrowseAsync)); toolbar.Children.Add(ActionButton("Remove selected", "RemoveFiles", RemoveAsync));
        toolbar.Children.Add(ActionButton("Clear", "ClearFiles", ClearAsync)); toolbar.Children.Add(ActionButton("New batch", "NewBatch", () => { NewWindow(); return Task.CompletedTask; }));
        toolbarHost.Content = toolbar; Grid.SetRow(toolbarHost, 1); batch.Children.Add(toolbarHost);
        var surface = new Grid(); surface.RowDefinitions.Add(new() { Height = GridLength.Auto }); surface.RowDefinitions.Add(new() { Height = new GridLength(1, GridUnitType.Star) });
        var headings = new Grid { Padding = new Thickness(16, 12, 16, 12) }; headings.ColumnDefinitions.Add(new()); headings.ColumnDefinitions.Add(new());
        headings.Children.Add(new TextBlock { Text = "IMPORT", FontSize = 11, CharacterSpacing = 100, Opacity = 0.6 });
        var export = new TextBlock { Text = "EXPORT", FontSize = 11, CharacterSpacing = 100, Opacity = 0.6 }; Grid.SetColumn(export, 1); headings.Children.Add(export); surface.Children.Add(headings);
        fileList.ItemsSource = rows;

        fileList.DoubleTapped += (_, _) => { if (fileList.SelectedItem is FileRow row) Reveal(row.ResultPath ?? row.Path); };
        fileList.KeyDown += async (_, args) => { if (args.Key == VirtualKey.Delete) { args.Handled = true; await RemoveAsync(); } };
        var menu = new MenuFlyout(); var reveal = new MenuFlyoutItem { Text = "Show in Explorer" };
        reveal.Click += (_, _) => { if (fileList.SelectedItem is FileRow row) Reveal(row.ResultPath ?? row.Path); }; menu.Items.Add(reveal); fileList.ContextFlyout = menu;
        Grid.SetRow(fileList, 1); surface.Children.Add(fileList);
        empty.Children.Add(ThemeIcon("nest", 136, 92));
        empty.Children.Add(new TextBlock { Text = "An empty nest", FontSize = 22, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, HorizontalAlignment = HorizontalAlignment.Center });
        empty.Children.Add(new TextBlock { Text = "Drop files here to add to batch", Opacity = 0.65, TextAlignment = TextAlignment.Center });
        var chooseFiles = ActionButton("Choose files", "ChooseFiles", BrowseAsync); chooseFiles.HorizontalAlignment = HorizontalAlignment.Center;
        empty.Children.Add(chooseFiles); Grid.SetRow(empty, 1); surface.Children.Add(empty);
        var card = Card(surface); card.AllowDrop = true;
        card.DragOver += (_, args) => { args.AcceptedOperation = !busy && args.DataView.Contains(StandardDataFormats.StorageItems) ? DataPackageOperation.Copy : DataPackageOperation.None; args.DragUIOverride.Caption = "Add to batch"; };
        card.Drop += async (_, args) => await Guard(async () => { if (busy) return; var items = await args.DataView.GetStorageItemsAsync(); await AddAsync(items.Select(item => item.Path)); });
        Grid.SetRow(card, 2); batch.Children.Add(card); Grid.SetColumn(batch, 1); body.Children.Add(batch); Grid.SetRow(body, 1); root.Children.Add(body);
        Grid.SetRow(notice, 2); root.Children.Add(notice);
        var footer = new Grid { Padding = new Thickness(24, 14, 24, 18), ColumnSpacing = 16 };
        footer.ColumnDefinitions.Add(new() { Width = new GridLength(1, GridUnitType.Star) }); footer.ColumnDefinitions.Add(new() { Width = GridLength.Auto }); footer.ColumnDefinitions.Add(new() { Width = GridLength.Auto });
        var status = new StackPanel { Spacing = 5, VerticalAlignment = VerticalAlignment.Center }; status.Children.Add(summary); status.Children.Add(connection); status.Children.Add(progress); footer.Children.Add(status);
        Grid.SetColumn(cancel, 1); footer.Children.Add(cancel); Grid.SetColumn(hatch, 2); footer.Children.Add(hatch); Grid.SetRow(footer, 3); root.Children.Add(footer);
    }
    private static Image Egg(double width, double height) => new() { Source = new Microsoft.UI.Xaml.Media.Imaging.SvgImageSource(new Uri("ms-appx:///Assets/egg-yolk.svg")), Width = width, Height = height };
    private static Image ThemeIcon(string name, double width = 24, double height = 26)
    {
        var icon = new Image { Source = new Microsoft.UI.Xaml.Media.Imaging.SvgImageSource(new Uri($"ms-appx:///Assets/{name}.svg")), Width = width, Height = height, VerticalAlignment = VerticalAlignment.Center };
        AutomationProperties.SetAccessibilityView(icon, Microsoft.UI.Xaml.Automation.Peers.AccessibilityView.Raw); return icon;
    }
    private async Task ConnectAsync()
    {
        try
        {
            var state = await backendReady; if (closed) return;
            options = state["defaults"]!.DeepClone().AsObject(); ready = true; settingsHost.IsEnabled = true;
            ApplySettings(); ApplyState(state); connection.Text = "Ready · Files stay on this device"; summary.Text = "Add files to start your batch."; connected.TrySetResult(true);
            StartupTrace.Mark("ui-ready");
            var shellRequest = Environment.GetCommandLineArgs().FirstOrDefault(arg => arg.StartsWith("--shell-request=", StringComparison.Ordinal));
            if (shellRequest != null) {
                try { var selection = await backend.RequestAsync("shell-selection", new() { ["token"] = shellRequest["--shell-request=".Length..] }); await AddAsync(selection["paths"]!.AsArray().Select(item => item!.GetValue<string>())); }
                catch (Exception error) { ShowError(error.Message); }
            }
            var paths = Environment.GetCommandLineArgs().Skip(1).Where(Path.IsPathFullyQualified).ToArray(); if (paths.Length > 0) await AddAsync(paths);
        }
        catch (Exception error) { connected.TrySetResult(false); connection.Text = "Backend unavailable"; summary.Text = "The window is ready; the conversion backend could not start."; ShowError(error.Message); }
    }
    private async Task BrowseAsync() => await Guard(async () =>
    {
        if (busy || mutating) return;
        var picker = new FileOpenPicker(); WinRT.Interop.InitializeWithWindow.Initialize(picker, WinRT.Interop.WindowNative.GetWindowHandle(this)); picker.FileTypeFilter.Add("*");
        var files = await picker.PickMultipleFilesAsync(); if (files.Count > 0) await AddAsync(files.Select(file => file.Path));
    });
    private async Task AddAsync(IEnumerable<string> paths)
    {
        if (busy || mutating || !await connected.Task) return;
        mutating = true; toolbarHost.IsEnabled = false; hatch.IsEnabled = false;
        try { var state = await backend.RequestAsync("add", new() { ["paths"] = ArrayOf(paths) }); ApplyState(state); if (state["rejected"] is JsonArray rejected && rejected.Count > 0) ShowNotice(string.Join("\n", rejected.Select(item => item!.GetValue<string>()))); SettingsChanged(); }
        finally { mutating = false; toolbarHost.IsEnabled = !busy; }
    }
    private async Task RemoveAsync() => await Guard(async () => { if (!ready || busy || mutating || fileList.SelectedItems.Count == 0) return; await MutateAsync("remove", new() { ["paths"] = ArrayOf(fileList.SelectedItems.Cast<FileRow>().Select(row => row.Path)) }); });
    private async Task ClearAsync() => await Guard(async () => { if (ready && !busy && !mutating) await MutateAsync("clear"); });
    private async Task MutateAsync(string method, JsonObject? parameters = null)
    {
        mutating = true; toolbarHost.IsEnabled = false; hatch.IsEnabled = false;
        try { ApplyState(await backend.RequestAsync(method, parameters)); SettingsChanged(); } finally { mutating = false; toolbarHost.IsEnabled = !busy; }
    }
    private void EnsureFileTemplate()
    {
        // Keep the runtime binding template lazy; empty startup pays no parse cost.
        fileList.ItemTemplate = (DataTemplate)XamlReader.Load("""
            <DataTemplate xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation">
            <Grid Padding="4,12" ColumnSpacing="20" MinHeight="82">
            <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
            <StackPanel Spacing="5">
            <TextBlock Text="{Binding Name}" TextWrapping="Wrap" IsTextSelectionEnabled="True" FontWeight="SemiBold" ToolTipService.ToolTip="{Binding Path}"/>
            <TextBlock Text="{Binding Metadata}" FontSize="12" Opacity="0.6" TextWrapping="Wrap"/>
            </StackPanel>
            <StackPanel Grid.Column="1" Spacing="5">
            <TextBlock Text="{Binding Export}" TextWrapping="Wrap" IsTextSelectionEnabled="True" FontWeight="SemiBold" ToolTipService.ToolTip="{Binding Output}"/>
            <TextBlock Text="{Binding Operations}" FontSize="12" Opacity="0.75" TextWrapping="Wrap"/>
            <TextBlock Text="{Binding Status}" FontSize="12" Foreground="{Binding StatusBrush}" TextWrapping="Wrap"/>
            </StackPanel>
            </Grid>
            </DataTemplate>
            """);
    }
    private void ApplyState(JsonNode state)
    {
        if (state["files"]!.AsArray().Count > 0 && fileList.ItemTemplate == null) EnsureFileTemplate();
        capabilities = state["capabilities"]?.DeepClone(); rows.Clear(); foreach (var file in state["files"]!.AsArray()) rows.Add(FileRow.From(file!));
        empty.Visibility = rows.Count == 0 ? Visibility.Visible : Visibility.Collapsed; countLabel.Text = rows.Count == 0 ? "Your batch" : $"Your batch · {rows.Count:N0} file{(rows.Count == 1 ? "" : "s")}"; UpdateTargets();
    }
    private void SettingsChanged()
    {
        if (loadingSettings || !ready || busy) return; editVersion++; hatch.IsEnabled = false; UpdateSections();
        summary.Text = rows.Count > 0 ? "Updating preview…" : "Add files to start your batch."; debounce.Stop(); debounce.Start();
    }
    private async Task RefreshPreviewAsync(int version)
    {
        if (!ready || busy || closed) return;
        if (rows.Count == 0) { hatch.IsEnabled = false; summary.Text = "Add files to start your batch."; return; }
        try { var plan = await backend.RequestAsync("preview", new() { ["options"] = options.DeepClone() }); if (version != editVersion || busy || closed) return; revision = plan["revision"]!.GetValue<int>(); ApplyPlan(plan); _ = EnrichAsync(revision, version); }
        catch (Exception error) { if (version == editVersion && !busy && !closed) { hatch.IsEnabled = false; summary.Text = error.Message; } }
    }
    private async Task EnrichAsync(int token, int version)
    {
        try { var plan = await backend.RequestAsync("preview-details", new() { ["revision"] = token }); if (plan["rows"] != null && version == editVersion && revision == token && !busy && !closed) ApplyPlan(plan); }
        catch (Exception error) { if (!closed && ready && version == editVersion) ShowNotice("Image details could not be loaded: " + error.Message); }
    }
    private void ApplyPlan(JsonNode plan)
    {
        var selected = fileList.SelectedItems.Cast<FileRow>().Select(row => row.Path).ToHashSet(); rows.Clear();
        foreach (var row in plan["rows"]!.AsArray()) { var item = FileRow.From(row!); rows.Add(item); if (selected.Contains(item.Path)) fileList.SelectedItems.Add(item); }
        var errors = plan["errors"]!.GetValue<int>(); var changes = plan["changed"]!.GetValue<int>();
        hatch.IsEnabled = ready && !busy && !mutating && changes > 0 && errors == 0;
        summary.Text = errors > 0 ? $"Resolve {errors} filename conflict{(errors == 1 ? "" : "s")}." : changes > 0 ? $"{changes:N0} file{(changes == 1 ? "" : "s")} ready to hatch." : rows.Count == 0 ? "Add files to start your batch." : "No changes. Adjust your settings to hatch.";
    }
    private async Task HatchAsync()
    {
        if (!hatch.IsEnabled || busy || mutating) return; debounce.Stop(); editVersion++; SetBusy(true); notice.IsOpen = false;
        try { await backend.RequestAsync("hatch", new() { ["options"] = options.DeepClone(), ["revision"] = revision }); }
        catch (Exception error) { SetBusy(false); ShowError(error.Message); SettingsChanged(); }
    }
    private void SetBusy(bool value)
    {
        busy = value; settingsHost.IsEnabled = ready && !value; toolbarHost.IsEnabled = !value; hatch.IsEnabled = false; cancel.Visibility = value ? Visibility.Visible : Visibility.Collapsed; progress.Visibility = value ? Visibility.Visible : Visibility.Collapsed;
        if (value) { progress.Value = 0; summary.Text = "Hatching…"; }
    }
    private void HandleUpdate(JsonNode message)
    {
        if (closed) return;
        switch (message["type"]?.GetValue<string>())
        {
            case "progress":
                var data = message["progress"]!; var total = data["total"]!.GetValue<int>(); progress.Value = total == 0 ? 0 : 100.0 * data["completed"]!.GetValue<int>() / total;
                summary.Text = data["detail"]?.GetValue<string>() is { Length: > 0 } detail ? $"{data["name"]} · {detail}" : $"Hatching {data["name"]} · {data["completed"]}/{total}"; if (data["result"] != null) ApplyResult(data["result"]!); break;
            case "complete":
                SetBusy(false); var results = message["result"]!["results"]!.AsArray(); foreach (var result in results) ApplyResult(result!);
                var done = results.Count(result => result?["status"]?.GetValue<string>() == "done"); var failed = results.Count(result => result?["status"]?.GetValue<string>() == "error");
                summary.Text = $"{(message["result"]!["cancelled"]!.GetValue<bool>() ? "Batch cancelled" : "Batch complete")} · {done} hatched" + (failed > 0 ? $" · {failed} failed" : ""); StartupTrace.Mark("batch-complete", new { done, failed }); break;
            case "failure": SetBusy(false); ShowError(message["error"]!.GetValue<string>()); summary.Text = "Batch stopped. Review the error before trying again."; break;
        }
    }
    private void ApplyResult(JsonNode result)
    {
        var index = rows.ToList().FindIndex(row => row.Path == result["path"]!.GetValue<string>()); if (index < 0) return;
        var row = rows[index]; var state = result["status"]!.GetValue<string>();
        var source = state == "done" && result["action"]?.GetValue<string>() == "rename" ? result["output"]!.GetValue<string>() : row.Path;
        rows[index] = new FileRow(source, row.Name, row.Export, row.Output, row.Metadata, row.Operations, state == "done" ? "Hatched" : result["error"]?.GetValue<string>() ?? state, state == "error", state == "done" ? result["output"]!.GetValue<string>() : null);
    }
    private void Shortcut(VirtualKey key, Func<Task> action) { var shortcut = new KeyboardAccelerator { Key = key, Modifiers = VirtualKeyModifiers.Control }; shortcut.Invoked += async (_, args) => { args.Handled = true; await action(); }; root.KeyboardAccelerators.Add(shortcut); }
    private void NewWindow() { Process.Start(new ProcessStartInfo(Environment.GetEnvironmentVariable("PORTABLE_EXECUTABLE_FILE") ?? Environment.ProcessPath!) { UseShellExecute = true }); }
    private void Reveal(string path) { if (File.Exists(path)) Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{path}\"") { UseShellExecute = true }); }
    private async Task Guard(Func<Task> action) { try { await action(); } catch (Exception error) { ShowError(error.Message); } }
    private void ShowError(string text) { notice.Severity = InfoBarSeverity.Error; notice.Message = text; notice.IsOpen = true; }
    private void ShowNotice(string text) { notice.Severity = InfoBarSeverity.Informational; notice.Message = text; notice.IsOpen = true; }
    private static JsonArray ArrayOf(IEnumerable<string> values) => new(values.Select(value => (JsonNode?)JsonValue.Create(value)).ToArray());
    private static Border Card(UIElement child) => new() { Style = (Style)Application.Current.Resources["CardStyle"], Child = child };
    private Button ActionButton(string label, string id, Func<Task> action) { var button = new Button { Content = label, HorizontalAlignment = HorizontalAlignment.Left }; AutomationProperties.SetAutomationId(button, id); button.Click += async (_, _) => await Guard(action); return button; }
}

[Microsoft.UI.Xaml.Data.Bindable]
public sealed class FileRow(string path, string name, string export, string output, string metadata, string operations, string status, bool isError, string? resultPath = null)
{
    public string Path { get; } = path;
    public string Name { get; } = name;
    public string Export { get; } = export;
    public string Output { get; } = output;
    public string Metadata { get; } = metadata;
    public string Operations { get; } = operations;
    public string Status { get; } = status;
    public bool IsError { get; } = isError;
    public string? ResultPath { get; } = resultPath;
    public Brush StatusBrush => new SolidColorBrush(IsError ? ColorHelper.FromArgb(255, 210, 75, 65) : ColorHelper.FromArgb(255, 66, 150, 93));
    public static FileRow From(JsonNode row)
    {
        var size = row["size"]!.GetValue<long>(); var bytes = size < 1024 ? $"{size} B" : size < 1048576 ? $"{size / 1024.0:0.#} KB" : $"{size / 1048576.0:0.#} MB";
        var detail = row["preview"]; var source = detail?["source"]?.GetValue<string>(); var operations = detail?["operations"]?.AsArray().Select(item => item!["label"]!.GetValue<string>()) ?? [];
        var error = row["error"]?.GetValue<string>() ?? detail?["warning"]?.GetValue<string>() ?? "";
        return new(row["path"]!.GetValue<string>(), row["name"]!.GetValue<string>(), row["renamed"]?.GetValue<string>() ?? row["name"]!.GetValue<string>(), row["output"]?.GetValue<string>() ?? "", $"{row["extension"]?.GetValue<string>().ToUpperInvariant()} · {bytes}" + (source == null ? "" : $" · {source}"), string.Join(" · ", operations), error, error.Length > 0);
    }
}
