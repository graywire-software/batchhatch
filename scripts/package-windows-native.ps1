param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$localRoot = Join-Path $env:LOCALAPPDATA 'batchhatch-build-v1'
if (!$SkipBuild) {
  & (Join-Path $PSScriptRoot 'build-windows-ui.ps1') -Publish
}
if (!$env:BATCHHATCH_SHELL_CERT_THUMBPRINT) { $env:BATCHHATCH_DEV_SIGN = '1' }
& (Join-Path $localRoot 'scripts/build-native.ps1')
# Keep generated release staging out of the synced source tree.
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package-windows-native.cjs') -Destination (Join-Path $localRoot 'scripts/package-windows-native.cjs') -Force
& node.exe (Join-Path $localRoot 'scripts/package-windows-native.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Native release packaging failed.' }
$version = (Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json).version
$names = @("batchhatch-$version-portable.exe", "batchhatch-$version-setup.exe", 'SHA256SUMS.txt')
$artifacts = Join-Path $localRoot '.native-release/artifacts'
foreach ($name in $names) { if (!(Test-Path -LiteralPath (Join-Path $artifacts $name))) { throw "Missing artifact: $name" } }
$destination = [IO.Path]::GetFullPath((Join-Path $projectRoot 'dist/windows-native'))
$expected = [IO.Path]::GetFullPath((Join-Path $projectRoot 'dist')) + [IO.Path]::DirectorySeparatorChar
if (!$destination.StartsWith($expected, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected release destination.' }
if (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($destination + '\', [StringComparison]::OrdinalIgnoreCase) }) { throw 'Close apps and installers running from the release directory before replacing release output.' }
# This directory is exclusively generated release output.
if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Recurse -Force }
New-Item -ItemType Directory -Path $destination -Force | Out-Null
foreach ($name in $names) { Copy-Item -LiteralPath (Join-Path $artifacts $name) -Destination $destination }
Get-ChildItem -LiteralPath $destination -File | Select-Object Name, Length
