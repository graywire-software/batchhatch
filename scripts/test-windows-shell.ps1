param([Parameter(Mandatory=$true)][string]$InstallRoot, [string]$PortableExecutable)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$fixture = Join-Path $env:LOCALAPPDATA ('batchhatch-release-tests/Explorer ' + [Guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $fixture -Force | Out-Null
$compiler = Join-Path $env:LOCALAPPDATA 'batchhatch-native-tools/llvm-mingw-20261006-ucrt-x86_64/bin/x86_64-w64-mingw32-clang++.exe'
$harness = Join-Path $fixture 'invoke.exe'
& $compiler -std=c++17 -O2 -static -municode (Join-Path $projectRoot 'test/native-command.cpp') -o $harness -lole32 -lshell32 -luuid
if ($LASTEXITCODE -ne 0) { throw 'Explorer test harness did not compile.' }
$files = @('one & two.txt', ('caf' + [char]0xE9 + ' ' + [char]0x65E5 + [char]0x672C + '.png'), 'archive.zip') | ForEach-Object { Join-Path $fixture $_ }
foreach ($file in $files) { [IO.File]::WriteAllText($file, 'Keep these original bytes.'); }
$exe = Join-Path $InstallRoot 'Batchhatch.exe'
$dll = Join-Path $InstallRoot 'resources/shell/batchhatch-shell.dll'
$apps = @()
function Wait-Until([scriptblock]$Condition, [string]$Message) {
  $deadline = [DateTime]::UtcNow.AddSeconds($(if ($PortableExecutable) { 120 } else { 30 }))
  while ([DateTime]::UtcNow -lt $deadline) { if (& $Condition) { return }; Start-Sleep -Milliseconds 120 }
  throw $Message
}
try {
  $package = $null
  if (!$PortableExecutable) {
    $identity = Get-Content -LiteralPath (Join-Path $InstallRoot 'resources/shell/identity.json') -Raw | ConvertFrom-Json
    $package = Get-AppxPackage -Name Batchhatch.Desktop.Shell | Where-Object { $_.Version.ToString() -eq $identity.version }
  } else {
    $dll = Join-Path $env:LOCALAPPDATA 'batchhatch/portable-shell/resources/shell/batchhatch-shell.dll'
  }
  if (!$package -and !(Test-Path -LiteralPath 'HKCU:\Software\Classes\*\shell\batchhatch.native')) { throw 'No Explorer registration exists.' }
  if ($package) { Write-Output 'PASS: the Windows 11 Explorer package is registered for this release.' }
  else { Write-Output 'PASS: the classic Explorer command is registered.' }
  for ($invocation = 0; $invocation -lt 2; $invocation++) {
    $previous = @(Get-CimInstance Win32_Process -Filter "Name='Batchhatch.exe'" | Select-Object -ExpandProperty ProcessId)
    & $harness $dll $fixture @files
    if ($LASTEXITCODE -ne 0) { throw 'Native Explorer command invocation failed.' }
    Wait-Until {
      $script:launched = Get-CimInstance Win32_Process -Filter "Name='Batchhatch.exe'" | Where-Object { ($PortableExecutable -or $_.ExecutablePath -eq $exe) -and $_.ProcessId -notin $previous -and $_.CommandLine -like '*--shell-request=*' } | Select-Object -First 1
      return !!$script:launched
    } 'Explorer did not launch a native window.'
    $app = Get-Process -Id $script:launched.ProcessId; $apps += $app
    if ($PortableExecutable) {
      $launcher = Get-CimInstance Win32_Process -Filter "ProcessId=$($script:launched.ParentProcessId)"
      if ($launcher.ExecutablePath -ne [IO.Path]::GetFullPath($PortableExecutable)) { throw 'Explorer did not use the original portable EXE.' }
      if ($invocation -and (Split-Path $apps[0].Path) -eq (Split-Path $app.Path)) { throw 'Portable Explorer batches share an extraction directory.' }
    }
    Wait-Until { $app.Refresh(); $app.MainWindowHandle -ne [IntPtr]::Zero } 'Explorer batch window did not open.'
    $window = [Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
    Wait-Until {
      $status = $window.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,'BatchStatus'))
      return $status -and $status.Current.Name -eq 'No changes. Adjust your settings to hatch.'
    } 'Explorer selection did not finish importing.'
    $list = $window.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,'Files'))
    if ($list.FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::ListItem)).Count -ne 3) { throw 'Selection was split or incomplete.' }
    foreach ($file in $files) {
      if (!$list.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,[IO.Path]::GetFileName($file)))) { throw 'Unicode filename was lost.' }
      if ([IO.File]::ReadAllText($file) -ne 'Keep these original bytes.') { throw 'Explorer invocation modified a source.' }
    }
    $token = [regex]::Match($script:launched.CommandLine, '(?i)--shell-request=([0-9a-f-]{36})').Groups[1].Value
    if (!$token -or (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA "batchhatch/shell-requests/$token.json"))) { throw 'Selection request was not consumed.' }
  }
  Write-Output 'PASS: Explorer opens one new native window per selection, imports every Unicode path and consumes each request once.'
} finally {
  foreach ($app in $apps) { if (!$app.HasExited) { $app.CloseMainWindow() | Out-Null; if (!$app.WaitForExit(10000)) { throw 'Explorer test window did not close.' } } }
}
