param([string]$Executable = (Join-Path $env:LOCALAPPDATA 'batchhatch-build-v1\dist\windows-native\Batchhatch.exe'), [switch]$Portable, [switch]$Bundled)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NativePickerTest {
 [DllImport("user32.dll", EntryPoint="SendMessageW")] public static extern IntPtr HitTest(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wParam, string text);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
}
'@
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$artifacts = Join-Path $projectRoot '.test-artifacts\windows-0.6.1'
New-Item -ItemType Directory -Force -Path $artifacts | Out-Null
$testDirectory = Join-Path $artifacts ('ui-' + [Guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $testDirectory | Out-Null
$utf8 = [Text.UTF8Encoding]::new($false)
$inputFile = Join-Path $testDirectory 'alpha.txt'
[IO.File]::WriteAllText($inputFile, 'Native UI preserves these bytes.', $utf8)
$env:BATCHHATCH_STARTUP_TRACE = Join-Path $testDirectory 'startup.jsonl'
$script:app = $null
$script:window = $null
function Wait-Until([scriptblock]$Condition, [string]$Message, [int]$Seconds = 15) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  while ($watch.Elapsed.TotalSeconds -lt $Seconds) { if (& $Condition) { return }; Start-Sleep -Milliseconds 80 }
  if ($script:window) {
    $script:window.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) |
      ForEach-Object { "$($_.Current.AutomationId): $($_.Current.Name) [enabled=$($_.Current.IsEnabled)]" } |
      Set-Content -LiteralPath (Join-Path $testDirectory 'failure-ui.txt')
  }
  throw $Message
}
function Element([string]$Id) {
  $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty, $Id)
  return $script:window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}
function Invoke-Button([string]$Id) { (Element $Id).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
function Set-Text([string]$Id, [string]$Value) { (Element $Id).GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($Value) }
function Toggle([string]$Id) { (Element $Id).GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Toggle() }
function Confirm-FilePicker([string]$Path, [switch]$Folder) {
  $dialogCondition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty,'#32770')
  Wait-Until { $script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$dialogCondition) } 'Native file picker did not open.'
  $dialog = $script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$dialogCondition)
  $editId = if ($Folder) { '1152' } else { '1148' }
  $condition = [Windows.Automation.AndCondition]::new([Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,$editId),[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty,'Edit'))
  $edit = $dialog.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)
  if (!$edit) {
    $hostControl = $dialog.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,'FileNameControlHost'))
    if ($hostControl) { $edit = $hostControl.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty,'Edit')) }
  }
  if (!$edit) {
    $dialog.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) |
      ForEach-Object { "$($_.Current.AutomationId): $($_.Current.ClassName) $($_.Current.Name)" } |
      Set-Content -LiteralPath (Join-Path $testDirectory 'failure-picker.txt')
    throw 'Native picker filename control was not found.'
  }
  [NativePickerTest]::SendMessage([IntPtr]$edit.Current.NativeWindowHandle,0x000C,[IntPtr]::Zero,$Path) | Out-Null
  [NativePickerTest]::PostMessage([IntPtr]$dialog.Current.NativeWindowHandle,0x0111,[IntPtr]1,[IntPtr]::Zero) | Out-Null
  if ($Folder) {
    $address = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,"Address: $Path")
    Wait-Until { $dialog.FindFirst([Windows.Automation.TreeScope]::Descendants,$address) } 'Native picker did not navigate to the test folder.'
    [NativePickerTest]::PostMessage([IntPtr]$dialog.Current.NativeWindowHandle,0x0111,[IntPtr]1,[IntPtr]::Zero) | Out-Null
  }
  Wait-Until { !$script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$dialogCondition) } 'Native file picker did not accept the test path.'
}
function Choose([string]$Id, [string]$Label) {
  $control = Element $Id
  $control.SetFocus()
  $control.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
  Start-Sleep -Milliseconds 120
  $condition = [Windows.Automation.AndCondition]::new([Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$Label),[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::ListItem))
  $item = $script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)
  if (!$item) {
    $owned = [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,$script:app.Id))
    foreach ($surface in $owned) { $item = $surface.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition); if ($item) { break } }
  }
  if (!$item) { throw "Choice missing: $Id / $Label" }
  $item.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
}
function Start-App([string]$Arguments = '') {
  $start = @{ FilePath=$Executable; PassThru=$true }
  if ($Arguments) { $start.ArgumentList = $Arguments }
  $script:app = Start-Process @start
  if ($Portable) {
    $script:launcher = $script:app
    Wait-Until {
      $child = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($script:launcher.Id) AND Name='Batchhatch.exe'" | Select-Object -First 1
      if ($child) { $script:app = Get-Process -Id $child.ProcessId; return $true }
      if ($script:launcher.HasExited) { throw 'Portable launcher exited before opening the app.' }
      return $false
    } 'Portable extraction did not complete.' 120
  }
  Wait-Until { $script:app.Refresh(); $script:app.MainWindowHandle -ne [IntPtr]::Zero } 'Native app did not open.'
  $script:window = [Windows.Automation.AutomationElement]::FromHandle($script:app.MainWindowHandle)
}
function Close-App {
  if ($script:app -and !$script:app.HasExited) {
    $dialog = $script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty,'#32770'))
    if ($dialog) { $dialog.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Close(); Start-Sleep -Milliseconds 150 }
    $script:window.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Close()
    if (!$script:app.WaitForExit(10000)) { throw 'Native app did not close cleanly.' }
  }
  if ($Portable -and $script:launcher -and !$script:launcher.WaitForExit(30000)) { throw 'Portable launcher did not finish cleanup.' }
}
try {
  Start-App ('"' + $inputFile + '"')
  Wait-Until { (Element 'BackendStatus').Current.Name -like 'Ready*' } 'Backend did not become ready.'
  foreach ($key in @('renameEnabled','convertEnabled','resizeEnabled')) {
    $labelBounds = (Element ($key + 'Heading')).Current.BoundingRectangle
    $switchBounds = (Element $key).Current.BoundingRectangle
    if ([Math]::Abs(($labelBounds.Top + $labelBounds.Height / 2) - ($switchBounds.Top + $switchBounds.Height / 2)) -gt 1) { throw "Section heading is not vertically centered: $key" }
  }
  Write-Output 'PASS: all section headings align vertically with their switches.'
  $helpBounds = (Element 'Help').Current.BoundingRectangle
  $hitPoint = ([int]($helpBounds.Top + $helpBounds.Height / 2) -shl 16) -bor ([int]($helpBounds.Left + $helpBounds.Width / 2) -band 65535)
  $hit = [NativePickerTest]::HitTest($script:app.MainWindowHandle,0x0084,[IntPtr]::Zero,[IntPtr]$hitPoint)
  if ($hit.ToInt32() -ne 1) { throw 'Help button is inside a title-bar drag region.' }
  Invoke-Button 'Help'
  Wait-Until { Element 'HelpDialog' } 'Help did not open.'
  $closeCondition = [Windows.Automation.AndCondition]::new([Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'Close'),[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button))
  (Element 'HelpDialog').FindFirst([Windows.Automation.TreeScope]::Descendants,$closeCondition).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  Wait-Until { !(Element 'HelpDialog') } 'Help did not close.'
  Write-Output 'PASS: title-bar Help is clickable and its dialog opens and closes.'
  Wait-Until { (Element 'Files').FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::ListItem)).Count -eq 1 } 'Command-line file import failed.'
  Wait-Until { (Element 'BatchStatus').Current.Name -eq 'No changes. Adjust your settings to hatch.' } 'Initial import preview did not settle.'
  $importNameCondition = [Windows.Automation.AndCondition]::new([Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'alpha.txt'),[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Text))
  $importName = (Element 'Files').FindFirst([Windows.Automation.TreeScope]::Descendants,$importNameCondition)
  $nameText = $importName.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern)
  if ($nameText.SupportedTextSelection -eq [Windows.Automation.SupportedTextSelection]::None) { throw 'Imported filename text is not selectable.' }
  Set-Text 'find' 'alpha'; Set-Text 'replace' 'intermediate'
  Invoke-Button 'AddRenameAction'
  Wait-Until { Element 'find-2' } 'The second rename card did not appear.'
  Set-Text 'find-2' 'intermediate'; Set-Text 'replace-2' 'renamed'
  Wait-Until { (Element 'Hatch').Current.IsEnabled } 'Rename preview did not enable Hatch.'
  $expectedExport = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'renamed.txt')
  Wait-Until { (Element 'Files').FindFirst([Windows.Automation.TreeScope]::Descendants,$expectedExport) } 'Rename preview did not show the requested filename.'
  Invoke-Button 'Hatch'
  Wait-Until { (Element 'BatchStatus').Current.Name -like 'Batch complete*' } 'Rename did not complete.'
  $renamed = Join-Path $testDirectory 'renamed.txt'
  if ([IO.File]::ReadAllText($renamed) -ne 'Native UI preserves these bytes.' -or (Test-Path -LiteralPath $inputFile)) { throw 'Native rename did not preserve contents.' }
  $textCondition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'Hatched')
  if (!$script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$textCondition)) { throw 'Per-file result was not rendered.' }
  Write-Output 'PASS: selectable filename text, chained rename preview, Hatch and per-file results.'
  # A fresh preview must use the post-rename path returned by the backend.
  Invoke-Button 'RemoveRenameAction-1'
  Wait-Until { !(Element 'find-2') } 'The second rename card did not disappear.'
  if ((Element 'find').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -ne 'intermediate') { throw 'Removing the first action did not keep the next action.' }
  Set-Text 'find' 'renamed'; Set-Text 'replace' 'second'
  Wait-Until { (Element 'Hatch').Current.IsEnabled } 'Second preview did not use the renamed source.'
  Invoke-Button 'Hatch'; Wait-Until { Test-Path -LiteralPath (Join-Path $testDirectory 'second.txt') } 'Second rename failed.'
  Wait-Until { (Element 'BatchStatus').Current.Name -like 'Batch complete*' } 'Second rename did not settle.'
  $listItem = (Element 'Files').FindFirst([Windows.Automation.TreeScope]::Children,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::ListItem))
  $listItem.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
  Invoke-Button 'RemoveFiles'
  Wait-Until { (Element 'BatchStatus').Current.Name -eq 'Add files to start your batch.' } 'Clear failed.'
  Write-Output 'PASS: second operation and Remove selected use current source paths.'
  $preset = Join-Path $testDirectory 'native-preset.bhp'
  Invoke-Button 'SavePreset'; Confirm-FilePicker $preset
  Wait-Until { (Test-Path -LiteralPath $preset) -and (Get-Item -LiteralPath $preset).Length -gt 0 } 'Preset was not saved.'
  $saved = [IO.File]::ReadAllText($preset) | ConvertFrom-Json
  if ($saved.version -ne 6 -or $saved.options.find -ne 'renamed') { throw 'Saved preset settings are incorrect.' }
  Set-Text 'find' 'different'
  Invoke-Button 'LoadPreset'; Confirm-FilePicker $preset
  Wait-Until { (Element 'find').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -eq 'renamed' } 'Preset did not restore the settings.'
  Invoke-Button 'AddFiles'; Confirm-FilePicker (Join-Path $testDirectory 'second.txt')
  Wait-Until { (Element 'Files').FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::ListItem)).Count -eq 1 } 'Native file picker did not import its selection.'
  Write-Output 'PASS: native file pickers add files and save/load schema-v6 presets.'
  $trace = Get-Content -LiteralPath $env:BATCHHATCH_STARTUP_TRACE | ForEach-Object { $_ | ConvertFrom-Json }
  $frame = ($trace | Where-Object name -eq 'first-frame').elapsedMs
  $backend = ($trace | Where-Object name -eq 'backend-started').elapsedMs
  if (!$frame -or !$backend) { throw 'Startup trace is incomplete.' }
  if (Get-Process -Name Batchhatch.AI -ErrorAction SilentlyContinue) { throw 'AI runtime loaded before it was requested.' }
  Write-Output "PASS: native frame at $frame ms; lightweight backend starts independently at $backend ms; AI stays unloaded."
  $backendPid = ($trace | Where-Object name -eq 'backend-started').detail.pid
  if ($Bundled) {
    $bundledNode = Join-Path (Split-Path $script:app.Path) 'runtime/node.exe'
    if ((Get-Process -Id $backendPid).Path -ne $bundledNode) { throw 'Release used a Node runtime outside its package.' }
    if (Test-Path -LiteralPath (Join-Path (Split-Path $script:app.Path) 'backend.json')) { throw 'Release contains development backend configuration.' }
    Write-Output 'PASS: release uses its bundled Node runtime without development backend configuration.'
  }
  Close-App
  Wait-Until { !(Get-Process -Id $backendPid -ErrorAction SilentlyContinue) } 'Backend remained after closing its window.'
  Write-Output 'PASS: closing the native window shuts down its backend.'
  Add-Type -AssemblyName System.Drawing
  $imagePath = Join-Path $testDirectory 'image.png'
  $bitmap = New-Object Drawing.Bitmap 120,80
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $graphics.Clear([Drawing.Color]::Orange)
  $bitmap.Save($imagePath,[Drawing.Imaging.ImageFormat]::Png)
  $graphics.Dispose(); $bitmap.Dispose()
  $env:BATCHHATCH_STARTUP_TRACE = Join-Path $testDirectory 'startup-image.jsonl'
  Start-App ('"' + $imagePath + '"')
  Wait-Until { (Element 'BackendStatus').Current.Name -like 'Ready*' } 'Bundled backend did not become ready.'
  Wait-Until { (Element 'BatchStatus').Current.Name -eq 'No changes. Adjust your settings to hatch.' } 'Initial image preview did not settle.'
  Wait-Until { (Element 'convertEnabled').Current.IsEnabled } 'Image capabilities did not load.'
  Toggle 'renameEnabled'; Toggle 'convertEnabled'
  Wait-Until { (Element 'quality') -and !(Element 'quality').Current.IsOffscreen } 'Lossy quality did not appear.'
  Toggle 'lossless'
  Wait-Until { !(Element 'quality') -or (Element 'quality').Current.IsOffscreen } 'Quality is visible for lossless conversion.'
  Toggle 'lossless'
  Wait-Until { (Element 'quality') -and !(Element 'quality').Current.IsOffscreen } 'Lossy quality did not return.'
  $folderDialog = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty,'#32770')
  Choose 'destination' ('Choose a folder' + [char]0x2026)
  Wait-Until { $script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$folderDialog) } 'Selecting Choose a folder did not open the folder picker.'
  $script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$folderDialog).GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Close()
  Wait-Until { !$script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$folderDialog) } 'Folder picker did not close after cancellation.'
  if (Element 'outputDirectory') { throw 'Cancelling the folder picker changed the destination.' }
  Write-Output 'PASS: choosing a custom destination opens the folder picker immediately, and cancellation preserves the destination.'
  $conversionDirectory = Join-Path $testDirectory 'converted'
  New-Item -ItemType Directory -Path $conversionDirectory | Out-Null
  Choose 'destination' ('Choose a folder' + [char]0x2026)
  Confirm-FilePicker $conversionDirectory -Folder
  Wait-Until { (Element 'outputDirectory').Current.Name -eq $conversionDirectory } 'Chosen destination did not appear in settings.'
  Choose 'destination' ('Choose a folder' + [char]0x2026)
  Wait-Until { $script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$folderDialog) } 'The folder picker could not be reopened.'
  $script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$folderDialog).GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Close()
  Wait-Until { !$script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,$folderDialog) } 'Reopened folder picker did not close.'
  if ((Element 'outputDirectory').Current.Name -ne $conversionDirectory) { throw 'Cancelling changed the previously chosen folder.' }
  Wait-Until { (Element 'Hatch').Current.IsEnabled } 'Image conversion preview did not enable Hatch.'
  Invoke-Button 'Hatch'
  Wait-Until { (Element 'BatchStatus').Current.Name -like 'Batch complete*' } 'Image conversion did not complete.'
  $output = Join-Path $conversionDirectory 'image.webp'
  if (!(Test-Path -LiteralPath $output) -or !(Test-Path -LiteralPath $imagePath)) { throw 'Native image conversion failed to preserve the source.' }
  if ([IO.File]::ReadAllBytes($output).Length -eq 0) { throw 'Native image conversion produced an empty file.' }
  Write-Output 'PASS: native Convert writes WebP to the chosen folder and preserves the original PNG.'
  # Reusing the same output must disable Hatch before any overwrite can occur.
  Toggle 'renameEnabled'
  Wait-Until { (Element 'BatchStatus').Current.Name -like '*conflict*' } 'Existing output conflict was not displayed.'
  if ((Element 'Hatch').Current.IsEnabled) { throw 'Hatch remained enabled for an occupied destination.' }
  Write-Output 'PASS: native preview disables Hatch for an existing destination.'
  $saved.options.renameEnabled = $false; $saved.options.convertEnabled = $true; $saved.options.target = 'png'
  $saved.options.resizeEnabled = $true; $saved.options.maxWidth = 60; $saved.options.destination = 'folder'
  $resizePreset = Join-Path $testDirectory 'resize.bhp'
  [IO.File]::WriteAllText($resizePreset,($saved | ConvertTo-Json -Depth 8),$utf8)
  Invoke-Button 'LoadPreset'; Confirm-FilePicker $resizePreset
  Wait-Until { (Element 'Hatch').Current.IsEnabled } 'Resize preset did not create a valid preview.'
  Invoke-Button 'Hatch'
  Wait-Until { (Element 'BatchStatus').Current.Name -like 'Batch complete*' } 'Resize did not complete.'
  $resized = [Drawing.Image]::FromFile((Join-Path $testDirectory 'hatched\image.png'))
  try { if ($resized.Width -ne 60 -or $resized.Height -ne 40) { throw 'Native resize did not preserve the aspect ratio.' } } finally { $resized.Dispose() }
  Write-Output 'PASS: loaded resize settings create a 60 x 40 PNG with aspect ratio preserved.'
  $aiDirectory = Join-Path $testDirectory 'ai-output'
  New-Item -ItemType Directory -Path $aiDirectory | Out-Null
  $saved.options.convertEnabled = $false; $saved.options.minWidth = 240; $saved.options.maxWidth = 0
  $saved.options.upscale = 'ai-photo'; $saved.options.resizeDestination = 'custom'; $saved.options.resizeOutputDirectory = $aiDirectory
  $aiPreset = Join-Path $testDirectory 'ai.bhp'
  [IO.File]::WriteAllText($aiPreset,($saved | ConvertTo-Json -Depth 8),$utf8)
  Invoke-Button 'LoadPreset'; Confirm-FilePicker $aiPreset
  Wait-Until { (Element 'Hatch').Current.IsEnabled } 'AI preset was not accepted.'
  Choose 'upscale' ('AI Cartoon ' + [char]0xB7 + ' Real-ESRGAN')
  Wait-Until { (Element 'Hatch').Current.IsEnabled } 'AI dropdown did not create a preview.'
  Invoke-Button 'Hatch'
  Wait-Until { (Element 'BatchStatus').Current.Name -like 'Batch complete*' } 'Native AI upscale did not complete.' 120
  $upscaled = [Drawing.Image]::FromFile((Join-Path $aiDirectory 'image.png'))
  try { if ($upscaled.Width -ne 240 -or $upscaled.Height -ne 160) { throw 'Native AI output dimensions are incorrect.' } } finally { $upscaled.Dispose() }
  Write-Output 'PASS: AI preset, native upscaler dropdown and Hatch produce a 240 x 160 PNG.'
  Invoke-Button 'ClearFiles'
  Wait-Until { (Element 'BatchStatus').Current.Name -eq 'Add files to start your batch.' } 'Clear failed.'
  $choose = (Element 'ChooseFiles').Current.BoundingRectangle
  $nestText = $script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'An empty nest')).Current.BoundingRectangle
  if ([Math]::Abs(($choose.Left + $choose.Width / 2) - ($nestText.Left + $nestText.Width / 2)) -gt 1) { throw 'Choose files is not horizontally centered under the nest.' }
  if (!$script:window.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'0.6.1'))) { throw 'Title bar does not show the simplified version.' }
  $documentPath = Join-Path $testDirectory 'document.md'
  [IO.File]::WriteAllText($documentPath, "# Native PDF`n`nA fresh batch of documents.",$utf8)
  Invoke-Button 'AddFiles'; Confirm-FilePicker $documentPath
  $pdfDirectory = Join-Path $testDirectory 'pdf-output'; New-Item -ItemType Directory -Path $pdfDirectory | Out-Null
  $saved.options.renameEnabled = $false; $saved.options.convertEnabled = $true; $saved.options.resizeEnabled = $false
  $saved.options.target = 'pdf'; $saved.options.destination = 'custom'; $saved.options.outputDirectory = $pdfDirectory
  $pdfPreset = Join-Path $testDirectory 'pdf.bhp'
  [IO.File]::WriteAllText($pdfPreset,($saved | ConvertTo-Json -Depth 8),$utf8)
  Invoke-Button 'LoadPreset'; Confirm-FilePicker $pdfPreset
  Wait-Until { (Element 'Hatch').Current.IsEnabled } 'PDF preset did not enable Hatch.'
  Invoke-Button 'Hatch'
  Wait-Until { (Element 'BatchStatus').Current.Name -like 'Batch complete*' } 'PDF conversion did not finish.' 60
  $pdfBytes = [IO.File]::ReadAllBytes((Join-Path $pdfDirectory 'document.pdf'))
  if ([Text.Encoding]::ASCII.GetString($pdfBytes,0,5) -ne '%PDF-' -or !(Test-Path -LiteralPath $documentPath)) { throw 'PDF output is invalid or the original was removed.' }
  Write-Output 'PASS: Choose files is centered, title is 0.6.1, and a loaded PDF preset exports a real PDF.'
  Invoke-Button 'ClearFiles'
  Wait-Until { (Element 'BatchStatus').Current.Name -eq 'Add files to start your batch.' } 'Clear after PDF failed.'
  if ($Portable) {
    $firstDirectory = Split-Path $script:app.Path
    $firstAppId = $script:app.Id
    Invoke-Button 'NewBatch'
    $portableName = [IO.Path]::GetFileName($Executable)
    Wait-Until {
      $script:nextLauncher = Get-CimInstance Win32_Process -Filter "ParentProcessId=$firstAppId AND Name='$portableName'" | Select-Object -First 1
      if (!$script:nextLauncher) { return $false }
      $script:nextChild = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($script:nextLauncher.ProcessId) AND Name='Batchhatch.exe'" | Select-Object -First 1
      return !!$script:nextChild
    } 'New batch did not start its own portable instance.' 120
    $secondApp = Get-Process -Id $script:nextChild.ProcessId
    if ((Split-Path $secondApp.Path) -eq $firstDirectory) { throw 'Portable windows share an extraction directory.' }
    Close-App
    $script:app = $secondApp
    $script:launcher = Get-Process -Id $script:nextLauncher.ProcessId
    Wait-Until { $script:app.Refresh(); $script:app.MainWindowHandle -ne [IntPtr]::Zero } 'Second portable window did not open.'
    $script:window = [Windows.Automation.AutomationElement]::FromHandle($script:app.MainWindowHandle)
    Wait-Until { (Element 'BackendStatus').Current.Name -like 'Ready*' } 'Closing the first window interrupted the second portable batch.'
    Invoke-Button 'Help'
    Wait-Until { Element 'HelpDialog' } 'Second portable window lost its resources.'
    $close = (Element 'HelpDialog').FindFirst([Windows.Automation.TreeScope]::Descendants,$closeCondition)
    $close.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    Write-Output 'PASS: portable New batch remains usable after its original window closes.'
  }
  Close-App
  $env:BATCHHATCH_NODE = Join-Path $testDirectory 'missing-node.exe'
  $env:BATCHHATCH_STARTUP_TRACE = Join-Path $testDirectory 'startup-without-backend.jsonl'
  Start-App
  Wait-Until { (Element 'BackendStatus').Current.Name -eq 'Backend unavailable' } 'Missing backend was not reported.'
  if (!(Element 'AddFiles').Current.IsEnabled -or (Element 'Hatch').Current.IsEnabled) { throw 'Backend failure left an invalid UI state.' }
  Write-Output 'PASS: native window opens and remains responsive when Node is missing.'
  Close-App
  Remove-Item Env:BATCHHATCH_NODE -ErrorAction SilentlyContinue
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    $env:BATCHHATCH_STARTUP_TRACE = Join-Path $testDirectory "startup-close-$attempt.jsonl"
    Start-App
    Close-App
    if (Test-Path -LiteralPath $env:BATCHHATCH_STARTUP_TRACE) {
      $events = Get-Content -LiteralPath $env:BATCHHATCH_STARTUP_TRACE | ForEach-Object { $_ | ConvertFrom-Json }
      $started = $events | Where-Object name -eq 'backend-started' | Select-Object -First 1
      if ($started) { Wait-Until { !(Get-Process -Id $started.detail.pid -ErrorAction SilentlyContinue) } 'Closing during startup left a backend running.' }
    }
  }
  Write-Output 'PASS: closing during startup does not leave an orphaned backend.'
  Write-Output "Native UI smoke tests passed. Artifacts: $testDirectory"
} finally {
  if ($secondApp -and !$secondApp.HasExited -and $secondApp.Id -ne $script:app.Id) {
    $secondApp.CloseMainWindow() | Out-Null
    $secondApp.WaitForExit(10000) | Out-Null
  }
  Close-App
  Remove-Item Env:BATCHHATCH_NODE -ErrorAction SilentlyContinue
  Remove-Item Env:BATCHHATCH_STARTUP_TRACE -ErrorAction SilentlyContinue
}
