param([Parameter(Mandatory=$true)][ValidateSet('Register','Unregister')][string]$Action,
  [Parameter(Mandatory=$true)][string]$InstallRoot, [string]$PortableExecutable)
$ErrorActionPreference = 'Stop'
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
$shellRoot = Join-Path $InstallRoot 'resources/shell'
$classId = '{8C10BC2D-188C-4ACA-903E-C475B1B9438D}'
$classKey = "HKCU:\Software\Classes\CLSID\$classId"
$menuKey = 'HKCU:\Software\Classes\*\shell\batchhatch.native'
if ($PortableExecutable) {
  if (!(Test-Path -LiteralPath $PortableExecutable -PathType Leaf)) { throw 'Portable executable missing.' }
  $installed = Join-Path $env:LOCALAPPDATA 'batchhatch/shell-registration.json'
  if ($Action -eq 'Register' -and (Test-Path -LiteralPath $installed)) { throw 'The installed Explorer integration is already configured. Uninstall that copy before enabling the portable shortcut.' }
  $stable = Join-Path $env:LOCALAPPDATA 'batchhatch/portable-shell/resources/shell'
  if ($Action -eq 'Register') {
    New-Item -ItemType Directory -Path $stable -Force | Out-Null
    $sourceDll = Join-Path $shellRoot 'batchhatch-shell.dll'
    $stableDll = Join-Path $stable 'batchhatch-shell.dll'
    # Explorer can hold this DLL open. Moving/re-enabling the same portable build
    # only needs to update shell.ini, so leave identical binary bytes in place.
    if (!(Test-Path -LiteralPath $stableDll) -or (Get-FileHash -LiteralPath $sourceDll).Hash -ne (Get-FileHash -LiteralPath $stableDll).Hash) {
      Copy-Item -LiteralPath $sourceDll -Destination $stableDll -Force
    }
    [IO.File]::WriteAllText((Join-Path $stable 'shell.ini'), "[Launch]`r`nExecutable=$PortableExecutable`r`n", [Text.Encoding]::Unicode)
  }
  $shellRoot = $stable
  $InstallRoot = [IO.Path]::GetFullPath((Join-Path $stable '../..'))
}
$dll = Join-Path $shellRoot 'batchhatch-shell.dll'
if ($Action -eq 'Register') {
  if (!(Test-Path -LiteralPath $dll)) { throw 'Explorer extension missing.' }
  $modern = $false
  if (!$PortableExecutable) {
    & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $shellRoot 'register-shell.ps1') -Action Register -InstallRoot $InstallRoot
    $modern = $LASTEXITCODE -eq 0
  }
  if ($modern) {
    if (Test-Path -LiteralPath $menuKey) { Remove-Item -LiteralPath $menuKey -Recurse -Force }
    Write-Output 'Add to batch is enabled in the Windows 11 context menu.'
  } else {
    New-Item -Path "$classKey\InprocServer32" -Force | Out-Null
    Set-Item -LiteralPath "$classKey\InprocServer32" -Value $dll
    New-ItemProperty -LiteralPath "$classKey\InprocServer32" -Name ThreadingModel -Value Apartment -Force | Out-Null
    New-Item -Path $menuKey -Force | Out-Null
    Set-Item -LiteralPath $menuKey -Value 'Add to batch'
    foreach ($entry in @{ ExplorerCommandHandler=$classId; MultiSelectModel='Player'; Icon="$dll,-101"; InstallRoot=$InstallRoot }.GetEnumerator()) {
      New-ItemProperty -LiteralPath $menuKey -Name $entry.Key -Value $entry.Value -Force | Out-Null
    }
    Write-Output 'Add to batch is enabled under Show more options.'
  }
} else {
  if (!$PortableExecutable) {
    & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $shellRoot 'register-shell.ps1') -Action Unregister -InstallRoot $InstallRoot
    if ($LASTEXITCODE -ne 0) { throw 'Could not remove Explorer package registration.' }
  }
  if ((Get-ItemProperty -LiteralPath $menuKey -ErrorAction SilentlyContinue).InstallRoot -eq $InstallRoot) { Remove-Item -LiteralPath $menuKey -Recurse -Force }
  $registeredClass = Get-Item -LiteralPath "$classKey\InprocServer32" -ErrorAction SilentlyContinue
  if ($registeredClass -and $registeredClass.GetValue('') -eq $dll) { Remove-Item -LiteralPath $classKey -Recurse -Force }
}
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class NativeShellNotify { [DllImport("shell32.dll")] public static extern void SHChangeNotify(uint e,uint f,IntPtr a,IntPtr b); }'
[NativeShellNotify]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
exit 0
