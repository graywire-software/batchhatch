param([string]$Executable = (Join-Path $PSScriptRoot '../dist/windows-native/batchhatch-0.6.0-portable.exe'))
$ErrorActionPreference = 'Stop'
$Executable = [IO.Path]::GetFullPath($Executable)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PortableShellTest {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr LoadLibrary(string name);
 [DllImport("kernel32.dll")] public static extern bool FreeLibrary(IntPtr handle);
}
'@
$menu = 'HKCU:\Software\Classes\*\shell\batchhatch.native'
$stable = Join-Path $env:LOCALAPPDATA 'batchhatch/portable-shell/resources/shell'
if ((Test-Path -LiteralPath $menu) -or (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'batchhatch/shell-registration.json'))) { throw 'This test will not replace existing Explorer integration.' }
function Wait-Until([scriptblock]$Condition, [string]$Message) {
  $deadline = [DateTime]::UtcNow.AddSeconds(120)
  while ([DateTime]::UtcNow -lt $deadline) { if (& $Condition) { return }; Start-Sleep -Milliseconds 150 }
  throw $Message
}
function Element([string]$Id) {
  return $window.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,$Id))
}
function Invoke-Button([string]$Id) { (Element $Id).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
$launcher = $null; $app = $null; $library = [IntPtr]::Zero; $installRoot = $null
try {
  $launcher = Start-Process -FilePath $Executable -WindowStyle Hidden -PassThru
  Wait-Until {
    $script:child = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($launcher.Id) AND Name='Batchhatch.exe'" | Select-Object -First 1
    return !!$script:child
  } 'Portable extraction failed.'
  $app = Get-Process -Id $script:child.ProcessId
  $installRoot = Split-Path $script:child.ExecutablePath
  Wait-Until { $app.Refresh(); $app.MainWindowHandle -ne [IntPtr]::Zero } 'Portable window did not open.'
  $window = [Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
  Wait-Until { Element 'Help' } 'Help is unavailable.'
  Invoke-Button 'Help'
  Wait-Until { Element 'EnableExplorer' } 'Explorer controls are missing from Help.'
  Invoke-Button 'EnableExplorer'
  Wait-Until { Test-Path -LiteralPath $menu } 'Help did not enable the portable Explorer shortcut.'
  if (![IO.File]::ReadAllText((Join-Path $stable 'shell.ini')).Contains($Executable)) { throw 'Portable shortcut does not retain the original EXE path.' }
  Write-Output 'PASS: portable Help enables a persistent shortcut targeting the original portable EXE.'
  # Simulate Explorer holding the DLL while setup is requested again after a move.
  $library = [PortableShellTest]::LoadLibrary((Join-Path $stable 'batchhatch-shell.dll'))
  if ($library -eq [IntPtr]::Zero) { throw 'Could not load the portable shell extension.' }
  $script = Join-Path $installRoot 'resources/shell/configure-native-shell.ps1'
  & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script -Action Register -InstallRoot $installRoot -PortableExecutable $Executable
  if ($LASTEXITCODE -ne 0) { throw 'Portable registration is not idempotent while Explorer holds the DLL.' }
  [PortableShellTest]::FreeLibrary($library) | Out-Null; $library = [IntPtr]::Zero
  & (Join-Path $PSScriptRoot 'test-windows-shell.ps1') -InstallRoot $installRoot -PortableExecutable $Executable
  Invoke-Button 'RemoveExplorer'
  Wait-Until { !(Test-Path -LiteralPath $menu) } 'Help did not remove the portable shortcut.'
  Write-Output 'PASS: portable Explorer selections open independent batches and Help removes the shortcut.'
} finally {
  if ($library -ne [IntPtr]::Zero) { [PortableShellTest]::FreeLibrary($library) | Out-Null }
  if ($installRoot -and (Test-Path -LiteralPath $menu)) {
    & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $installRoot 'resources/shell/configure-native-shell.ps1') -Action Unregister -InstallRoot $installRoot -PortableExecutable $Executable
    if ($LASTEXITCODE -ne 0) { throw 'Portable test shortcut cleanup failed.' }
  }
  if ($app -and !$app.HasExited) { $app.CloseMainWindow() | Out-Null; $app.WaitForExit(15000) | Out-Null }
  if ($launcher -and !$launcher.HasExited) { $launcher.WaitForExit(30000) | Out-Null }
}
