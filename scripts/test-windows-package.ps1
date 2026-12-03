param([string]$ReleaseDirectory = (Join-Path $PSScriptRoot '../dist/windows-native'), [switch]$ShellOnly)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$version = (Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json).version
$ReleaseDirectory = [IO.Path]::GetFullPath($ReleaseDirectory)
$expectedNames = @("batchhatch-$version-portable.exe", "batchhatch-$version-setup.exe", 'SHA256SUMS.txt')
$actualNames = @(Get-ChildItem -LiteralPath $ReleaseDirectory | Select-Object -ExpandProperty Name)
if (@(Compare-Object $expectedNames $actualNames).Count) { throw 'Release directory must contain exactly the two EXEs and SHA256SUMS.txt.' }
foreach ($line in (Get-Content -LiteralPath (Join-Path $ReleaseDirectory 'SHA256SUMS.txt'))) {
  $hash, $name = $line -split '\s+', 2
  if ((Get-FileHash -LiteralPath (Join-Path $ReleaseDirectory $name) -Algorithm SHA256).Hash -ne $hash) { throw "Checksum mismatch: $name" }
}
Write-Output 'PASS: release contains exactly three files and both SHA-256 checksums match.'
# Test a per-user installation in an isolated directory without replacing an existing installation or shortcut.
$registryRoot = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
if (Get-ChildItem $registryRoot | Get-ItemProperty | Where-Object DisplayName -eq 'batchhatch') { throw 'An existing batchhatch installation must not be replaced by the installer test.' }
foreach ($folder in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) {
  if (Test-Path -LiteralPath (Join-Path $folder 'batchhatch.lnk')) { throw 'An existing batchhatch shortcut must not be replaced by the installer test.' }
}
$testBase = Join-Path $env:LOCALAPPDATA 'batchhatch-release-tests'
$installRoot = Join-Path $testBase ('native install ' + [Guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $testBase -Force | Out-Null
$originalPath = $env:PATH
try {
  $installer = Start-Process -FilePath (Join-Path $ReleaseDirectory "batchhatch-$version-setup.exe") -ArgumentList @('/S', "/D=$installRoot") -WindowStyle Hidden -PassThru
  if (!$installer.WaitForExit(180000) -or $installer.ExitCode -ne 0) { throw 'Silent installation failed.' }
  $installedExe = Join-Path $installRoot 'Batchhatch.exe'
  if (!(Test-Path -LiteralPath $installedExe)) { throw 'Installer did not create the native executable.' }
  $registration = Get-ChildItem $registryRoot | Get-ItemProperty | Where-Object { $_.UninstallString -and $_.UninstallString.Contains($installRoot) }
  if (!$registration) { throw 'Installer did not register its uninstaller.' }
  $shell = New-Object -ComObject WScript.Shell
  foreach ($folder in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) {
    $shortcut = Join-Path $folder 'batchhatch.lnk'
    if (!(Test-Path -LiteralPath $shortcut) -or $shell.CreateShortcut($shortcut).TargetPath -ne $installedExe) { throw 'Installed shortcut does not target the native app.' }
  }
  Write-Output 'PASS: installer supports a custom path with spaces, registers removal and creates native shortcuts.'
  # System Node and developer tools are absent from PATH throughout packaged UI tests.
  $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
  $powershell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
  & $powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'test-windows-shell.ps1') -InstallRoot $installRoot
  if ($LASTEXITCODE -ne 0) { throw 'Installed Explorer integration tests failed.' }
  if (!$ShellOnly) {
    & $powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'test-windows-ui.ps1') -Executable $installedExe -Bundled
    if ($LASTEXITCODE -ne 0) { throw 'Installed app UI tests failed.' }
    & $powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'test-windows-ui.ps1') -Executable (Join-Path $ReleaseDirectory "batchhatch-$version-portable.exe") -Portable -Bundled
    if ($LASTEXITCODE -ne 0) { throw 'Portable app UI tests failed.' }
  }
} finally {
  $env:PATH = $originalPath
  $uninstaller = Join-Path $installRoot 'Uninstall batchhatch.exe'
  if (Test-Path -LiteralPath $uninstaller) {
    $removal = Start-Process -FilePath $uninstaller -ArgumentList '/S' -WindowStyle Hidden -PassThru
    if (!$removal.WaitForExit(90000) -or $removal.ExitCode -ne 0) { throw 'Test uninstall failed.' }
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
      $remaining = (Test-Path -LiteralPath $installedExe) -or
        (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('Desktop')) 'batchhatch.lnk')) -or
        (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('Programs')) 'batchhatch.lnk')) -or
        @(Get-ChildItem $registryRoot | Get-ItemProperty -ErrorAction SilentlyContinue | Where-Object { $_.UninstallString -and $_.UninstallString.Contains($installRoot) }).Count
      if ($remaining) { Start-Sleep -Milliseconds 200 }
    } while ($remaining -and [DateTime]::UtcNow -lt $deadline)
    if (Test-Path -LiteralPath $installedExe) { throw 'Uninstaller left the app installed.' }
    if (Get-ChildItem $registryRoot | Get-ItemProperty | Where-Object { $_.UninstallString -and $_.UninstallString.Contains($installRoot) }) { throw 'Uninstaller left its registration.' }
    foreach ($folder in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) {
      if (Test-Path -LiteralPath (Join-Path $folder 'batchhatch.lnk')) { throw 'Uninstaller left its shortcut.' }
    }
    Write-Output 'PASS: uninstaller removes the native app, registration and shortcuts.'
    $shellRecord = Join-Path $env:LOCALAPPDATA 'batchhatch/shell-registration.json'
    if ((Test-Path -LiteralPath $shellRecord) -and (Get-Content -LiteralPath $shellRecord -Raw | ConvertFrom-Json).installRoot -eq $installRoot) { throw 'Uninstaller left its Explorer package registration.' }
  }
}
& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'test-windows-portable-shell.ps1') -Executable (Join-Path $ReleaseDirectory "batchhatch-$version-portable.exe")
if ($LASTEXITCODE -ne 0) { throw 'Portable Explorer Help tests failed.' }
