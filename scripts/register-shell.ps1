param([Parameter(Mandatory=$true)][ValidateSet('Register','Unregister','Status')][string]$Action, [Parameter(Mandatory=$true)][string]$InstallRoot)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$identity = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'identity.json') -Raw | ConvertFrom-Json
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
$recordDirectory = Join-Path $env:LOCALAPPDATA 'batchhatch'
$recordPath = Join-Path $recordDirectory 'shell-registration.json'
$record = $null
if (Test-Path -LiteralPath $recordPath) { try { $record = Get-Content -LiteralPath $recordPath -Raw | ConvertFrom-Json } catch {} }
function Packages { @(Get-AppxPackage -Name 'Batchhatch.Desktop.Shell' -ErrorAction SilentlyContinue) }
function RefreshShell {
  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class BatchhatchShellRefresh { [DllImport("shell32.dll")] public static extern void SHChangeNotify(uint change, uint flags, IntPtr one, IntPtr two); }'
  [BatchhatchShellRefresh]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
}
try {
  if ($Action -eq 'Status') {
    $present = @()
    if ($record -and $record.installRoot -eq $InstallRoot) { $present = @(Packages | Where-Object { $_.Publisher -eq $identity.publisher -and $_.Version.ToString() -eq $identity.version }) }
    @{ enabled=($present.Count -gt 0 -and $record.installRoot -eq $InstallRoot); development=$identity.development; thumbprint=$identity.thumbprint } | ConvertTo-Json -Compress
    exit 0
  }
  if ($Action -eq 'Unregister') {
    # An older installation must not unregister a newer installation elsewhere.
    if ($record -and $record.installRoot -eq $InstallRoot) {
      Packages | Where-Object { $_.PackageFullName -eq $record.packageFullName } | ForEach-Object { Remove-AppxPackage -Package $_.PackageFullName }
      Remove-Item -LiteralPath $recordPath -Force
      RefreshShell
    }
    exit 0
  }
  if ([Environment]::OSVersion.Version.Build -lt 22000) { throw 'The native context menu requires Windows 11.' }
  if (!(Test-Path -LiteralPath (Join-Path $InstallRoot 'batchhatch.exe') -PathType Leaf)) { throw 'The batchhatch executable is missing.' }
  $package = Join-Path $PSScriptRoot 'batchhatch-shell.msix'
  # Do not silently add certificate trust. Development users explicitly trust the
  # exported public certificate; production packages use an already trusted signer.
  $trustedLeaf = Test-Path -LiteralPath "Cert:\LocalMachine\TrustedPeople\$($identity.thumbprint)"
  if (!$trustedLeaf -and (Get-AuthenticodeSignature -LiteralPath $package).Status -ne 'Valid') {
    throw "Windows does not trust this build's signing certificate. For a development build, an administrator must explicitly trust resources\shell\signing.cer in Local Computer / Trusted People, then enable the Explorer shortcut again in Help. Do not use Trusted Root. Thumbprint: $($identity.thumbprint)"
  }
  $previous = $record
  $installed = @(Packages)
  # Re-registering the same version/location is a no-op; updates are handled by
  # deployment. A same-version relocation needs the old registration removed.
  $current = @($installed | Where-Object { $_.Publisher -eq $identity.publisher -and $_.Version.ToString() -eq $identity.version })
  if ($current.Count -gt 0 -and $record.installRoot -eq $InstallRoot) { RefreshShell; exit 0 }
  foreach ($old in $installed) { Remove-AppxPackage -Package $old.PackageFullName }
  try { Add-AppxPackage -Path $package -ExternalLocation $InstallRoot }
  catch {
    if ($previous -and (Test-Path -LiteralPath (Join-Path $previous.installRoot 'resources\shell\batchhatch-shell.msix'))) {
      Add-AppxPackage -Path (Join-Path $previous.installRoot 'resources\shell\batchhatch-shell.msix') -ExternalLocation $previous.installRoot -ErrorAction SilentlyContinue
    }
    throw
  }
  $registered = @(Packages | Where-Object Publisher -EQ $identity.publisher)[0]
  if (!$registered) { throw 'Windows did not retain the Explorer package registration.' }
  New-Item -ItemType Directory -Force -Path $recordDirectory | Out-Null
  $value = @{ installRoot=$InstallRoot; packageFullName=$registered.PackageFullName; version=$identity.version }
  [IO.File]::WriteAllText($recordPath, ($value | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
  RefreshShell
  Write-Output 'Native Windows 11 Explorer integration enabled.'
} catch { Write-Output $_.Exception.Message; exit 1 }
