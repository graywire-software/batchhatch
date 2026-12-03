using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;

namespace Batchhatch;

internal sealed class BackendClient : IDisposable
{
    private readonly ConcurrentDictionary<int, TaskCompletionSource<JsonNode>> requests = new();
    private readonly SemaphoreSlim writer = new(1, 1);
    private readonly object lifecycle = new();
    private readonly TaskCompletionSource<JsonNode> ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private Process? process;
    private int sequence;
    private volatile bool disposed;
    private string diagnostics = "";
    public event Action<JsonNode>? Update;
    public event Action<string>? Disconnected;

    public async Task<JsonNode> StartAsync()
    {
        try
        {
            await Task.Run(() =>
            {
                var configurationPath = Path.Combine(AppContext.BaseDirectory, "backend.json");
                var configuration = File.Exists(configurationPath) ? JsonNode.Parse(File.ReadAllText(configurationPath)) : null;
                var root = Environment.GetEnvironmentVariable("BATCHHATCH_BACKEND_ROOT") ?? configuration?["backendRoot"]?.GetValue<string>() ?? AppContext.BaseDirectory;
                var node = Environment.GetEnvironmentVariable("BATCHHATCH_NODE") ?? configuration?["nodePath"]?.GetValue<string>() ?? Path.Combine(AppContext.BaseDirectory, "runtime", "node.exe");
                var entry = Path.Combine(root, "src", "backend", "stdio.cjs");
                if (!File.Exists(entry)) throw new FileNotFoundException("The conversion backend could not be found. Rebuild the Windows app.", entry);
                var start = new ProcessStartInfo(node) { WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
                start.ArgumentList.Add(entry);
                // A native app must never accidentally launch Electron as Node.
                start.Environment.Remove("ELECTRON_RUN_AS_NODE");
                start.Environment.TryAdd("BATCHHATCH_AI_EXECUTABLE", Path.Combine(AppContext.BaseDirectory, "ai", "Batchhatch.AI.exe"));
                lock (lifecycle)
                {
                    ObjectDisposedException.ThrowIf(disposed, this);
                    process = new Process { StartInfo = start, EnableRaisingEvents = true };
                    process.Start();
                    StartupTrace.Mark("backend-started", new { pid = process.Id });
                    _ = ReadErrorsAsync(process);
                    _ = ReadAsync(process);
                }
            }).ConfigureAwait(false);
            return await ready.Task.WaitAsync(TimeSpan.FromSeconds(30)).ConfigureAwait(false);
        }
        catch (Exception error) { Fail(error); Dispose(); throw; }
    }

    public async Task<JsonNode> RequestAsync(string method, JsonObject? parameters = null)
    {
        if (disposed || process == null || process.HasExited) throw new InvalidOperationException("The conversion backend is unavailable. Reopen this window to reconnect.");
        var id = Interlocked.Increment(ref sequence);
        var completion = new TaskCompletionSource<JsonNode>(TaskCreationOptions.RunContinuationsAsynchronously);
        requests[id] = completion;
        try
        {
            var message = new JsonObject { ["id"] = id, ["method"] = method, ["params"] = parameters };
            await writer.WaitAsync().ConfigureAwait(false);
            try { await process.StandardInput.WriteLineAsync(message.ToJsonString()).ConfigureAwait(false); await process.StandardInput.FlushAsync().ConfigureAwait(false); }
            finally { writer.Release(); }
            return await completion.Task.WaitAsync(TimeSpan.FromMinutes(5)).ConfigureAwait(false);
        }
        finally { requests.TryRemove(id, out _); }
    }

    private async Task ReadAsync(Process child)
    {
        try
        {
            while (await child.StandardOutput.ReadLineAsync().ConfigureAwait(false) is { } line)
            {
                var message = JsonNode.Parse(line) ?? throw new InvalidDataException("Empty backend response.");
                if (message["type"]?.GetValue<string>() == "ready")
                {
                    if (message["protocol"]?.GetValue<int>() != 1) throw new InvalidDataException("Unsupported backend protocol.");
                    StartupTrace.Mark("backend-ready");
                    ready.TrySetResult(message);
                }
                else if (message["id"] is JsonValue value && value.TryGetValue<int>(out var id) && requests.TryRemove(id, out var pending))
                {
                    if (message["error"] != null) pending.TrySetException(new InvalidOperationException(message["error"]!.GetValue<string>()));
                    else pending.TrySetResult(message["result"]?.DeepClone() ?? new JsonObject());
                }
                else if (message["type"] != null) Update?.Invoke(message);
            }
            if (!disposed) Fail(new IOException("The conversion backend stopped." + (diagnostics.Length > 0 ? " " + diagnostics : "")));
        }
        catch (Exception error) { if (!disposed) Fail(error); }
    }

    private async Task ReadErrorsAsync(Process child)
    {
        try { while (await child.StandardError.ReadLineAsync().ConfigureAwait(false) is { } line) diagnostics = line.Length > 1000 ? line[..1000] : line; }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
    }
    private void Fail(Exception error)
    {
        ready.TrySetException(error);
        foreach (var entry in requests) if (requests.TryRemove(entry.Key, out var pending)) pending.TrySetException(error);
        Disconnected?.Invoke(error.Message);
    }
    public void Dispose()
    {
        lock (lifecycle)
        {
            if (disposed) return;
            disposed = true;
            foreach (var entry in requests) if (requests.TryRemove(entry.Key, out var pending)) pending.TrySetCanceled();
            try { process?.StandardInput.Close(); } catch (Exception error) when (error is IOException or InvalidOperationException) { }
        }
        // EOF lets Node cancel workers and clean staging files; never kill a
        // process halfway through publishing or restoring a renamed file.
    }
}

internal static class StartupTrace
{
    private static readonly DateTime Started = Process.GetCurrentProcess().StartTime.ToUniversalTime();
    private static readonly object Gate = new();
    public static void Mark(string name, object? detail = null)
    {
        var file = Environment.GetEnvironmentVariable("BATCHHATCH_STARTUP_TRACE");
        if (string.IsNullOrWhiteSpace(file)) return;
        var line = System.Text.Json.JsonSerializer.Serialize(new { name, elapsedMs = (DateTime.UtcNow - Started).TotalMilliseconds, detail });
        lock (Gate) { try { File.AppendAllText(file, line + "\n"); } catch (IOException) { } }
    }
}
