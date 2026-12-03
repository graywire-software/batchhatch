param([ValidateSet('Inspect','Invoke','Absent','Close')][string]$Action = 'Inspect')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ShellProbe {
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
 [DllImport("user32.dll")] public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
}
"@
$testBase = if ($env:BATCHHATCH_TEST_DIRECTORY) { $env:BATCHHATCH_TEST_DIRECTORY } else { Join-Path $env:LOCALAPPDATA 'batchhatch-build-v1\.test-artifacts' }
$folder = Join-Path $testBase 'Explorer menu test'
New-Item -ItemType Directory -Path $folder -Force | Out-Null
Set-Content -LiteralPath (Join-Path $folder 'one.txt') -Value 'Native menu test'
Set-Content -LiteralPath (Join-Path $folder 'two.md') -Value '# Native menu test'
$shellApp = New-Object -ComObject Shell.Application
$window = @($shellApp.Windows() | Where-Object { try { $_.Document.Folder.Self.Path -eq $folder } catch { $false } }) | Select-Object -First 1
if ($Action -eq 'Close') { if ($window) { $window.Quit() }; exit 0 }
if (!$window) { $shellApp.Open($folder) }
for ($i=0; $i -lt 30; $i++) {
  $window = @($shellApp.Windows() | Where-Object { try { $_.Document.Folder.Self.Path -eq $folder } catch { $false } }) | Select-Object -First 1
  if ($window) { break }
  Start-Sleep -Milliseconds 200
}
if (!$window) { throw 'Test Explorer window did not open.' }
$window.Document.SelectItem($window.Document.Folder.ParseName('one.txt'),29)
$window.Document.SelectItem($window.Document.Folder.ParseName('two.md'),1)
[ShellProbe]::SetForegroundWindow([IntPtr]$window.HWND) | Out-Null
Start-Sleep -Milliseconds 200
[ShellProbe]::keybd_event(0x1B,0,0,[UIntPtr]::Zero)
[ShellProbe]::keybd_event(0x1B,0,2,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 600
$element = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]$window.HWND)
$condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::ListItem)
$items = $element.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)
$target = @($items | Where-Object { $_.Current.Name -in @('one','one.txt') }) | Select-Object -First 1
if (!$target) { $items | ForEach-Object { $_.Current.Name }; throw 'Selected test item was not found.' }
$rect = $target.Current.BoundingRectangle
[ShellProbe]::SetCursorPos([int]($rect.Left + 45),[int]($rect.Top + $rect.Height / 2)) | Out-Null
[ShellProbe]::mouse_event(8,0,0,0,[UIntPtr]::Zero)
[ShellProbe]::mouse_event(16,0,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 1600
$descendants = $element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
$modern = @($descendants | Where-Object { $_.Current.ControlType -eq [Windows.Automation.ControlType]::MenuItem -and $_.Current.Name -eq 'Show more options' -and ! $_.Current.IsOffscreen })
if (!$modern.Count) { throw 'The modern menu did not open; a foreground window may have intercepted the test click.' }
$menu = @($descendants | Where-Object { $_.Current.ControlType -eq [Windows.Automation.ControlType]::MenuItem -and $_.Current.Name -eq 'Add to batch' -and ! $_.Current.IsOffscreen }) | Select-Object -First 1
if ($Action -eq 'Absent') { if ($menu) { throw 'Native menu remains after unregister.' }; Write-Output 'Native menu is absent.'; exit 0 }
if (!$menu -or $menu.Current.ClassName -ne 'AppBarButton') {
  Write-Output ('Selected files: ' + $window.Document.SelectedItems().Count)
  $descendants | Where-Object { $_.Current.ControlType -eq [Windows.Automation.ControlType]::MenuItem -and ! $_.Current.IsOffscreen } | ForEach-Object { Write-Output ('Menu item: ' + $_.Current.Name) }
  throw 'Add to batch is missing from the modern Windows 11 menu.'
}
Write-Output 'Add to batch is visible in the native Windows 11 menu.'
if ($Action -eq 'Invoke') {
  $menu.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  Write-Output 'Invoked the native command for two selected files.'
}

