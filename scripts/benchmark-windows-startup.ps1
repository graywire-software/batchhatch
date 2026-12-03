param([int]$Runs = 5, [int]$Warmups = 2, [string]$BaselineNative = "",
  [string]$Native = (Join-Path $env:LOCALAPPDATA 'batchhatch-build-v1\dist\windows-native\Batchhatch.exe'),
  [string]$Electron = (Join-Path $env:LOCALAPPDATA 'batchhatch-build-v1\dist\win-unpacked\batchhatch.exe'))
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$output = Join-Path $root ('.test-artifacts\windows-0.5.1\startup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force -Path $output | Out-Null
$results = @()
for ($run = 1 - $Warmups; $run -le $Runs; $run++) {
  $kinds = if ($BaselineNative) { @('baseline','native') } else { @('native','electron') }
  if ($run % 2 -eq 0) { [Array]::Reverse($kinds) }
  foreach ($kind in $kinds) {
    $trace = Join-Path $output "$kind-$run.jsonl"
    $env:BATCHHATCH_STARTUP_TRACE = $trace
    $parameters = @{ FilePath=$(if ($kind -eq 'native') { $Native } elseif ($kind -eq 'baseline') { $BaselineNative } else { $Electron }); PassThru=$true }
    if ($kind -eq 'electron') { $parameters.ArgumentList = '--force-renderer-accessibility' }
    $app = Start-Process @parameters
    $window = $null
    try {
      $label = if ($kind -ne 'electron') { 'Ready ' + [char]0xB7 + ' Files stay on this device' } else { 'Add files to prepare a batch.' }
      $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$label)
      $ready = $false
      $deadline = (Get-Date).AddSeconds(20)
      while ((Get-Date) -lt $deadline) {
        $app.Refresh()
        if ($app.HasExited) { throw "$kind exited before readiness." }
        if ($app.MainWindowHandle -ne [IntPtr]::Zero) {
          $window = [Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
          if ($window.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)) { $ready = $true; break }
        }
        Start-Sleep -Milliseconds 15
      }
      if (!$ready) { throw "$kind did not become ready." }
      $record = [ordered]@{ kind=$kind; run=$run; interactiveMs=[Math]::Round(([DateTime]::UtcNow - $app.StartTime.ToUniversalTime()).TotalMilliseconds,1) }
      if ($kind -ne 'electron') {
        $events = Get-Content -LiteralPath $trace | ForEach-Object { $_ | ConvertFrom-Json }
        $record.firstFrameMs = [Math]::Round(($events | Where-Object name -eq 'first-frame').elapsedMs,1)
        $record.backendReadyMs = [Math]::Round(($events | Where-Object name -eq 'backend-ready').elapsedMs,1)
      }
      if ($run -gt 0) { $results += [pscustomobject]$record; Write-Output ($record | ConvertTo-Json -Compress) }
    } finally {
      if ($window -and !$app.HasExited) { $window.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Close(); if (!$app.WaitForExit(10000)) { throw "$kind did not close." } }
    }
  }
}
Remove-Item Env:BATCHHATCH_STARTUP_TRACE -ErrorAction SilentlyContinue
$results | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $output 'results.json') -Encoding UTF8
Write-Output "Repeated launches with warm filesystem caches; readiness observed through Windows UI Automation. Results: $output"
