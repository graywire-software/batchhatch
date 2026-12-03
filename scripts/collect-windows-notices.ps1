param([Parameter(Mandatory=$true)][string]$ProjectRoot, [Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$destination = Join-Path $OutputDirectory 'licenses'
New-Item -ItemType Directory -Force -Path $destination | Out-Null
foreach ($file in @('AI-MODELS.md','Real-ESRGAN-BSD-3-Clause.txt')) {
  Copy-Item -LiteralPath (Join-Path $ProjectRoot "licenses\$file") -Destination $destination -Force
}
$collected = @{}
foreach ($name in @('Batchhatch','Batchhatch.AI')) {
  $assets = Get-Content -LiteralPath (Join-Path $ProjectRoot "native\windows\$name\obj\project.assets.json") -Raw | ConvertFrom-Json
  foreach ($library in $assets.libraries.PSObject.Properties) {
    if ($library.Value.type -ne 'package' -or $collected.ContainsKey($library.Name)) { continue }
    $collected[$library.Name] = $true
    foreach ($folder in $assets.packageFolders.PSObject.Properties.Name) {
      $directory = Join-Path $folder $library.Value.path
      if (!(Test-Path -LiteralPath $directory)) { continue }
      foreach ($notice in (Get-ChildItem -LiteralPath $directory -File | Where-Object { $_.Name -match '^(license|licence|notice|third.?party)' })) {
        $target = Join-Path $destination ($library.Name.Replace('/','-'))
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        Copy-Item -LiteralPath $notice.FullName -Destination $target -Force
      }
    }
  }
}
$sdk = Join-Path $env:LOCALAPPDATA 'batchhatch-native-tools\dotnet'
foreach ($name in @('LICENSE.txt','ThirdPartyNotices.txt')) {
  Copy-Item -LiteralPath (Join-Path $sdk $name) -Destination (Join-Path $destination ('.NET-' + $name)) -Force
}
Write-Output 'Collected model, Windows SDK/ML and .NET license notices.'
