param([ValidateSet('install', 'start', 'test', 'test:ui', 'test:ai', 'test:native', 'test:backend', 'test:windows', 'start:windows', 'build:windows', 'build:native', 'check', 'assets', 'build', 'dist:win', 'licenses')][string]$Task = 'start')
$ErrorActionPreference = 'Stop'
$sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ($Task -in @('build:windows', 'dist:win')) {
  & (Join-Path $PSScriptRoot 'package-windows-native.ps1')
  return
}
$buildRoot = Join-Path $env:LOCALAPPDATA 'batchhatch-build-v1'
New-Item -ItemType Directory -Force -Path $buildRoot | Out-Null
# Google Drive's virtual filesystem can fail npm's parallel writes. Keep source in
# Drive, but install native modules and build on the local NTFS volume.
& robocopy $sourceRoot $buildRoot /E /XD node_modules dist .native-release .git .test-artifacts test-results playwright-report bin obj /XF '*.log' /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw 'Could not synchronize source into the local build folder.' }
Push-Location $buildRoot
try {
  if ($Task -eq 'install') {
    $ErrorActionPreference = 'Continue'
    & npm.cmd install --cache (Join-Path $env:LOCALAPPDATA 'batchhatch-npm-cache') --loglevel error
    $ErrorActionPreference = 'Stop'
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
    & npm.cmd run assets
    if ($LASTEXITCODE -ne 0) { throw 'Icon generation failed.' }
    & npm.cmd run setup:tools
    if ($LASTEXITCODE -ne 0) { throw 'Converter setup failed.' }
    Copy-Item -LiteralPath (Join-Path $buildRoot 'package-lock.json') -Destination $sourceRoot -Force
    Copy-Item -LiteralPath (Join-Path $buildRoot 'assets\icon.png') -Destination (Join-Path $sourceRoot 'assets') -Force
    Copy-Item -LiteralPath (Join-Path $buildRoot 'assets\windows\icon.ico') -Destination (Join-Path $sourceRoot 'assets\windows') -Force
  } else {
    & npm.cmd run $Task
    if ($LASTEXITCODE -ne 0) { throw "Task failed: $Task" }
    if ($Task -in @('assets', 'build', 'dist:win')) {
      Copy-Item -LiteralPath (Join-Path $buildRoot 'assets\icon.png') -Destination (Join-Path $sourceRoot 'assets') -Force
      Copy-Item -LiteralPath (Join-Path $buildRoot 'assets\windows\icon.ico') -Destination (Join-Path $sourceRoot 'assets\windows') -Force
    }
    if ($Task -in @('licenses', 'build', 'dist:win')) {
      Copy-Item -LiteralPath (Join-Path $buildRoot 'README.md') -Destination $sourceRoot -Force
      Copy-Item -LiteralPath (Join-Path $buildRoot 'THIRD_PARTY_NOTICES.md') -Destination $sourceRoot -Force
      & robocopy (Join-Path $buildRoot 'licenses') (Join-Path $sourceRoot 'licenses') /E /NFL /NDL /NJH /NJS /NP | Out-Null
      if ($LASTEXITCODE -ge 8) { throw 'Could not copy license notices back to source.' }
    }
  }
} finally { Pop-Location }
