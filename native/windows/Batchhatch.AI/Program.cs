using System.Text;
using System.Text.Json;
using System.Security.Cryptography;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;
using Microsoft.Windows.AI.MachineLearning;

namespace Batchhatch.AI;

// Private, single-flight protocol: UTF-8 JSON line, followed by exactly `bytes`
// raw RGB bytes. Never writes input files and never opens a listening socket.
internal static class Program
{
    private static readonly Stream Input = Console.OpenStandardInput();
    private static readonly Stream Output = Console.OpenStandardOutput();
    internal static void Send(object value, byte[]? data = null)
    {
        Output.Write(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(value) + "\n"));
        if (data != null) Output.Write(data);
        Output.Flush();
    }
    private static string? ReadHeader()
    {
        var bytes = new List<byte>();
        while (Input.ReadByte() is var b && b >= 0)
        {
            if (b == 10) return Encoding.UTF8.GetString(bytes.ToArray());
            if (bytes.Count == 16384) throw new InvalidDataException("AI header too large.");
            bytes.Add((byte)b);
        }
        if (bytes.Count != 0) throw new EndOfStreamException();
        return null;
    }
    public static async Task<int> Main()
    {
        try
        {
            using var engine = new Upscaler();
            while (ReadHeader() is { } line)
            {
                using var header = JsonDocument.Parse(line);
                var request = header.RootElement;
                int width = request.GetProperty("width").GetInt32(), height = request.GetProperty("height").GetInt32();
                int bytes = request.GetProperty("bytes").GetInt32();
                string method = request.GetProperty("method").GetString() ?? "";
                if (width <= 0 || height <= 0 || (long)width * height * 16 > 100_000_000 || (long)width * height * 3 != bytes)
                    throw new InvalidDataException("Invalid AI image dimensions.");
                var pixels = new byte[bytes]; Input.ReadExactly(pixels);
                try
                {
                    var result = await engine.RunAsync(pixels, width, height, method);
                    Send(new { type = "result", width = width * 4, height = height * 4, bytes = result.Length, provider = engine.Provider }, result);
                }
                catch (Exception error) { Send(new { type = "error", error = error.Message }); }
            }
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
}

internal sealed class Upscaler : IDisposable
{
    private const int Halo = 40, Scale = 4;
    // Override is for numerical tiling verification, never exposed as a user setting.
    private static readonly int Tile = int.TryParse(Environment.GetEnvironmentVariable("BATCHHATCH_AI_TILE"), out var tile) ? Math.Clamp(tile, 96, 1024) : 192;
    private static readonly int Core = Tile - Halo * 2;
    private InferenceSession? session;
    private string sessionKey = "";
    private readonly HashSet<string> verified = [];
    private readonly HashSet<string> failedProviders = [];
    private List<(string Name, Action<SessionOptions> Configure)>? providers;
    internal string Provider { get; private set; } = "CPU";
    private static void Progress(string detail) => Program.Send(new { type = "progress", detail });

    private async Task DiscoverAsync()
    {
        providers = [];
        var forced = Environment.GetEnvironmentVariable("BATCHHATCH_AI_DEVICE") ?? "auto";
        if (forced != "cpu")
        {
            Progress("Preparing Windows ML acceleration…");
            try
            {
                // Windows manages vendor EP installation. This is deferred until
                // the first AI job; an unavailable catalog/network is optional.
                foreach (var provider in ExecutionProviderCatalog.GetDefault().FindAllProviders())
                {
                    try
                    {
                        var operation = provider.EnsureReadyAsync();
                        var result = await operation.AsTask().WaitAsync(TimeSpan.FromSeconds(15));
                        if (result.Status == ExecutionProviderReadyResultState.Success) provider.TryRegister();
                    }
                    catch (Exception error) { Console.Error.WriteLine($"Windows ML provider: {error.Message}"); }
                }
            }
            catch (Exception error) { Console.Error.WriteLine($"Windows ML catalog: {error.Message}"); }
            var env = OrtEnv.Instance();
            try
            {
                foreach (var device in env.GetEpDevices().Where(d => d.HardwareDevice.Type is OrtHardwareDeviceType.NPU or OrtHardwareDeviceType.GPU)
                    .OrderBy(d => d.HardwareDevice.Type == OrtHardwareDeviceType.NPU ? 0 : 1))
                {
                    var kind = device.HardwareDevice.Type.ToString();
                    if (forced != "auto" && !kind.Equals(forced, StringComparison.OrdinalIgnoreCase)) continue;
                    providers.Add(($"{kind} · {device.EpName}", options =>
                    {
                        // Reject unsupported NPU graphs rather than labelling a
                        // silently CPU-only session as NPU-accelerated.
                        if (device.HardwareDevice.Type == OrtHardwareDeviceType.NPU) options.AddSessionConfigEntry("session.disable_cpu_ep_fallback", "1");
                        options.AppendExecutionProvider(env, new[] { device }, new Dictionary<string, string>());
                    }));
                }
            }
            catch (Exception error) { Console.Error.WriteLine($"Windows ML devices: {error.Message}"); }
            if (forced is "auto" or "gpu") providers.Add(("GPU · DirectML", options => options.AppendExecutionProvider_DML(0)));
        }
        if (forced is "auto" or "cpu") providers.Add(("CPU", _ => { }));
    }
    private string ModelPath(string method)
    {
        var directory = Path.Combine(AppContext.BaseDirectory, "models");
        using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory, "models.json")));
        if (!manifest.RootElement.TryGetProperty(method, out var model)) throw new InvalidDataException("Unknown AI model.");
        string name = model.GetProperty("file").GetString()!;
        if (Path.GetFileName(name) != name || model.GetProperty("scale").GetInt32() != Scale) throw new InvalidDataException("Invalid model manifest.");
        var path = Path.Combine(directory, name);
        if (verified.Add(path))
        {
            try
            {
                using var stream = File.OpenRead(path);
                if (stream.Length != model.GetProperty("bytes").GetInt64() || !Convert.ToHexString(SHA256.HashData(stream)).Equals(model.GetProperty("sha256").GetString(), StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("AI model checksum mismatch. Rebuild the Windows app.");
            }
            catch { verified.Remove(path); throw; }
        }
        return path;
    }
    internal async Task<byte[]> RunAsync(byte[] pixels, int width, int height, string method)
    {
        string model = ModelPath(method);
        if (providers == null) await DiscoverAsync();
        int tw = Math.Min(width, Tile), th = Math.Min(height, Tile);
        string key = $"{method}:{tw}:{th}";
        Exception? failure = null;
        foreach (var provider in providers!)
        {
            string failureKey = key + ":" + provider.Name;
            if (failedProviders.Contains(failureKey)) continue;
            try
            {
                if (sessionKey != key || Provider != provider.Name || session == null)
                {
                    session?.Dispose(); session = null;
                    Progress($"Loading {method[3..]} model · {provider.Name}…");
                    using var options = new SessionOptions { EnableMemoryPattern = false, ExecutionMode = ExecutionMode.ORT_SEQUENTIAL, IntraOpNumThreads = Math.Clamp(Environment.ProcessorCount / 2, 1, 8), LogSeverityLevel = OrtLoggingLevel.ORT_LOGGING_LEVEL_ERROR };
                    options.AddFreeDimensionOverrideByName("batch", 1);
                    options.AddFreeDimensionOverrideByName("height", th);
                    options.AddFreeDimensionOverrideByName("width", tw);
                    if (provider.Name != "CPU" && Environment.GetEnvironmentVariable("BATCHHATCH_AI_TEST_FAIL_ACCELERATION") == "1")
                        throw new InvalidOperationException("Simulated acceleration failure for integration testing.");
                    provider.Configure(options);
                    session = new InferenceSession(model, options); sessionKey = key; Provider = provider.Name;
                }
                return Upscale(pixels, width, height, tw, th);
            }
            catch (Exception error)
            {
                failure = error; Console.Error.WriteLine($"{provider.Name}: {error.Message}");
                if (provider.Name != "CPU") failedProviders.Add(failureKey);
                session?.Dispose(); session = null;
                Progress($"{provider.Name} unavailable; trying the next device…");
            }
        }
        throw new InvalidOperationException("AI inference failed on the available devices: " + failure?.Message);
    }
    private byte[] Upscale(byte[] pixels, int width, int height, int tw, int th)
    {
        var output = new byte[checked(width * height * Scale * Scale * 3)];
        var input = new float[tw * th * 3];
        var tensor = new DenseTensor<float>(input, [1, 3, th, tw]);
        var inputs = new[] { NamedOnnxValue.CreateFromTensor(session!.InputNames[0], tensor) };
        int total = ((width + Core - 1) / Core) * ((height + Core - 1) / Core), done = 0;
        for (int y = 0; y < height; y += Core)
        for (int x = 0; x < width; x += Core)
        {
            // Keep a full receptive-field halo. Shift edge tiles inside the
            // image so padding is applied only at the actual image boundary.
            int tx = Math.Clamp(x - Halo, 0, width - tw), ty = Math.Clamp(y - Halo, 0, height - th);
            for (int c = 0; c < 3; c++)
            for (int iy = 0; iy < th; iy++)
            for (int ix = 0; ix < tw; ix++) input[c * tw * th + iy * tw + ix] = pixels[((ty + iy) * width + tx + ix) * 3 + c] / 255f;
            using var result = session.Run(inputs);
            var values = result.First().AsTensor<float>();
            int ow = tw * Scale, oh = th * Scale;
            if (!values.Dimensions.SequenceEqual(new[] { 1, 3, oh, ow })) throw new InvalidDataException("Unexpected AI output shape.");
            var data = values.ToArray();
            for (int iy = 0; iy < Math.Min(Core, height - y) * Scale; iy++)
            for (int ix = 0; ix < Math.Min(Core, width - x) * Scale; ix++)
            for (int c = 0; c < 3; c++)
            {
                float value = data[c * ow * oh + ((y - ty) * Scale + iy) * ow + (x - tx) * Scale + ix];
                if (!float.IsFinite(value)) throw new InvalidDataException("AI returned non-finite pixels.");
                output[((y * Scale + iy) * width * Scale + x * Scale + ix) * 3 + c] = (byte)Math.Clamp((int)MathF.Round(value * 255), 0, 255);
            }
            Progress($"AI upscaling · {Provider} · tile {++done}/{total}");
        }
        return output;
    }
    public void Dispose() => session?.Dispose();
}
