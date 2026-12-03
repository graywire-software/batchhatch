using Microsoft.UI.Xaml;

namespace Batchhatch;

public partial class App : Application
{
    private Window? window;
    public App()
    {
        UnhandledException += (_, args) => StartupTrace.Mark("unhandled-error", args.Exception.ToString());
        InitializeComponent();
    }
    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        window = new MainWindow();
        window.Activate();
    }
}
