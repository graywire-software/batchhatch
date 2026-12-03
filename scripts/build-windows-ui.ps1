param([switch]$Launch, [switch]$Publish)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$localRoot = Join-Path $env:LOCALAPPDATA 'batchhatch-build-v1'
# Match the existing Windows build workflow: Google Drive cannot reliably
# host native package installs or the WinUI resource compiler's output files.
if ($projectRoot -ne $localRoot) {
  New-Item -ItemType Directory -Force -Path $localRoot | Out-Null
  & robocopy $projectRoot $localRoot /E /XD node_modules dist .native-release .git .test-artifacts test-results playwright-report bin obj /XF '*.log' /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw 'Could not stage native app sources on the local disk.' }
  $projectRoot = $localRoot
}
if (!(Test-Path -LiteralPath (Join-Path $projectRoot 'node_modules\sharp\package.json'))) {
  Push-Location $projectRoot
  try { & npm.cmd ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'Backend dependency installation failed.' } }
  finally { Pop-Location }
}
$toolsDirectory = Join-Path $env:LOCALAPPDATA 'batchhatch-native-tools'
$sdkDirectory = Join-Path $toolsDirectory 'dotnet'
$dotnet = Join-Path $sdkDirectory 'dotnet.exe'
$sdkVersion = '10.0.402'
if (!(Test-Path -LiteralPath (Join-Path $sdkDirectory "sdk\$sdkVersion"))) {
  New-Item -ItemType Directory -Force -Path $sdkDirectory | Out-Null
  $archive = Join-Path $toolsDirectory 'dotnet-sdk.zip'
  $hash = 'ae4fd528cb7e9f6af6aaf7de36715a69f761f183744f1bb3025d19f5a92447090ec561410e46266c1d10a63781ed6f3de771760bc76c876d87daabc367b898cd'
  if (!(Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive -Algorithm SHA512).Hash -ne $hash) {
    Write-Output "Downloading local .NET SDK $sdkVersion..."
    Invoke-WebRequest -UseBasicParsing -Uri "https://builds.dotnet.microsoft.com/dotnet/Sdk/$sdkVersion/dotnet-sdk-$sdkVersion-win-x64.zip" -OutFile $archive
  }
  if ((Get-FileHash -LiteralPath $archive -Algorithm SHA512).Hash -ne $hash) { throw 'The .NET SDK checksum did not match.' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($archive, $sdkDirectory)
}
$env:DOTNET_ROOT = $sdkDirectory
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_NOLOGO = '1'
$project = Join-Path $projectRoot 'native\windows\Batchhatch\Batchhatch.csproj'
$output = Join-Path $projectRoot 'dist\windows-native'
# Publish into a clean generated directory so removed runtime dependencies or
# superseded model files cannot remain in a release from an earlier build.
if ($Publish -and (Test-Path -LiteralPath $output)) {
  $resolved = [IO.Path]::GetFullPath($output)
  $expected = [IO.Path]::GetFullPath((Join-Path $localRoot 'dist\windows-native'))
  if ($resolved -ne $expected) { throw 'Refusing to clean an unexpected output directory.' }
  if (Get-Process -Name Batchhatch -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path $resolved 'Batchhatch.exe') }) { throw 'Close the native app before publishing.' }
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
$action = if ($Publish) { 'publish' } else { 'build' }
& $dotnet $action $project -c Release -p:Platform=x64 -o $output --nologo
if ($LASTEXITCODE -ne 0) { throw 'Native Windows UI build failed.' }
& node.exe (Join-Path $projectRoot 'scripts\fetch-ai.cjs') --models-only
if ($LASTEXITCODE -ne 0) { throw 'AI model verification failed.' }
& node.exe (Join-Path $projectRoot 'scripts\fetch-typst.cjs')
if ($LASTEXITCODE -ne 0) { throw 'PDF compiler verification failed.' }
$aiOutput = Join-Path $output 'ai'
& $dotnet $action (Join-Path $projectRoot 'native\windows\Batchhatch.AI\Batchhatch.AI.csproj') -c Release -o $aiOutput --nologo
if ($LASTEXITCODE -ne 0) { throw 'Windows AI helper build failed.' }
New-Item -ItemType Directory -Force -Path (Join-Path $aiOutput 'models') | Out-Null
foreach ($name in @('photo.onnx','cartoon.onnx','models.json')) { Copy-Item -LiteralPath (Join-Path $projectRoot "vendor\ai\$name") -Destination (Join-Path $aiOutput "models\$name") -Force }
& (Join-Path $projectRoot 'scripts\collect-windows-notices.ps1') -ProjectRoot $projectRoot -OutputDirectory $output
# A development build resolves the existing engine and tools from this checkout.
# This is deliberately separate from the Electron installer and shell package.
$configuration = @{ backendRoot=$projectRoot; nodePath=(Get-Command node.exe).Source }
$json = $configuration | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $output 'backend.json'), $json, [Text.UTF8Encoding]::new($false))
Write-Output "Native Windows app: $output\Batchhatch.exe"
if ($Launch) { Start-Process -FilePath (Join-Path $output 'Batchhatch.exe') -WorkingDirectory $projectRoot }
