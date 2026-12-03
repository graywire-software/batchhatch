$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$nativeTools = Join-Path $env:LOCALAPPDATA 'batchhatch-native-tools'
& node (Join-Path $PSScriptRoot 'fetch-native.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Native tool download failed.' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$compilerRoot = Join-Path $nativeTools 'llvm-mingw-20261006-ucrt-x86_64'
$sdkRoot = Join-Path $nativeTools 'sdk'
if (!(Test-Path -LiteralPath (Join-Path $compilerRoot 'bin\clang++.exe'))) { [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $nativeTools 'llvm.zip'), $nativeTools) }
if (!(Test-Path -LiteralPath (Join-Path $sdkRoot 'bin\10.0.28000.0\x64\makeappx.exe'))) { [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $nativeTools 'sdk.zip'), $sdkRoot) }
$compiler = Join-Path $compilerRoot 'bin\x86_64-w64-mingw32-clang++.exe'
$resourceCompiler = Join-Path $compilerRoot 'bin\x86_64-w64-mingw32-windres.exe'
$makeAppx = Join-Path $sdkRoot 'bin\10.0.28000.0\x64\makeappx.exe'
$signTool = Join-Path $sdkRoot 'bin\10.0.28000.0\x64\signtool.exe'
$output = Join-Path $projectRoot 'vendor\shell'
$work = Join-Path $projectRoot '.test-artifacts\native-build'
New-Item -ItemType Directory -Force -Path $output,$work,(Join-Path $work 'package\Assets') | Out-Null
$version = (Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json).version + '.0'
$thumbprint = $env:BATCHHATCH_SHELL_CERT_THUMBPRINT
$development = $env:BATCHHATCH_DEV_SIGN -eq '1'
if ($development -and !$thumbprint) {
  $signingDirectory = Join-Path $env:LOCALAPPDATA 'batchhatch-signing'
  New-Item -ItemType Directory -Force -Path $signingDirectory | Out-Null
  $record = Join-Path $signingDirectory 'development-thumbprint.txt'
  $cert = $null
  if (Test-Path -LiteralPath $record) { $saved = (Get-Content -LiteralPath $record -Raw).Trim(); $cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$saved" -ErrorAction SilentlyContinue }
  if (!$cert -or !$cert.HasPrivateKey -or $cert.NotAfter -lt (Get-Date).AddDays(30)) {
    $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=batchhatch development' -FriendlyName 'batchhatch local development signing' -CertStoreLocation 'Cert:\CurrentUser\My' -NotAfter (Get-Date).AddYears(1) -KeyAlgorithm RSA -KeyLength 3072 -HashAlgorithm SHA256 -KeyExportPolicy NonExportable
    [IO.File]::WriteAllText($record, $cert.Thumbprint)
  }
  $thumbprint = $cert.Thumbprint
}
if (!$thumbprint) { throw 'Set BATCHHATCH_SHELL_CERT_THUMBPRINT to a signing certificate, or BATCHHATCH_DEV_SIGN=1 for a local testing build. No certificate is automatically trusted.' }
$cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$thumbprint"
if (!$cert.HasPrivateKey) { throw 'The signing certificate has no private key.' }
$publisher = [Security.SecurityElement]::Escape($cert.Subject)
& node (Join-Path $PSScriptRoot 'native-assets.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Native icon generation failed.' }
$utf8 = [Text.UTF8Encoding]::new($false)
$iconPath = (Join-Path $output 'menu.ico').Replace('\','/')
[IO.File]::WriteAllText((Join-Path $work 'command.rc'), "101 ICON `"$iconPath`"", $utf8)
$applicationManifest = @"
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly manifestVersion="1.0" xmlns="urn:schemas-microsoft-com:asm.v1">
  <assemblyIdentity version="$version" name="batchhatch.shell.host" type="win32"/>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security></trustInfo>
  <msix xmlns="urn:schemas-microsoft-com:msix.v1" publisher="$publisher" packageName="Batchhatch.Desktop.Shell" applicationId="Batchhatch"/>
</assembly>
"@
[IO.File]::WriteAllText((Join-Path $work 'host.manifest'), $applicationManifest, $utf8)
$manifestPath = (Join-Path $work 'host.manifest').Replace('\','/')
[IO.File]::WriteAllText((Join-Path $work 'host.rc'), "1 24 `"$manifestPath`"", $utf8)
& $resourceCompiler (Join-Path $work 'command.rc') -O coff -o (Join-Path $work 'command.res')
if ($LASTEXITCODE -ne 0) { throw 'Menu resource compilation failed.' }
& $resourceCompiler (Join-Path $work 'host.rc') -O coff -o (Join-Path $work 'host.res')
if ($LASTEXITCODE -ne 0) { throw 'Identity resource compilation failed.' }
$common = @('-std=c++17','-O2','-Wall','-Wextra','-static','-mguard=cf','-DUNICODE','-D_UNICODE','-Wl,--nxcompat,--dynamicbase')
& $compiler @common -shared (Join-Path $projectRoot 'native\windows\ExplorerCommand.cpp') (Join-Path $projectRoot 'native\windows\ExplorerCommand.def') (Join-Path $work 'command.res') -o (Join-Path $output 'batchhatch-shell.dll') -lole32 -lshell32 -lshlwapi -luuid
if ($LASTEXITCODE -ne 0) { throw 'Explorer command compilation failed.' }
& $compiler @common -municode -mwindows (Join-Path $projectRoot 'native\windows\ShellHost.cpp') (Join-Path $work 'host.res') -o (Join-Path $output 'batchhatch-shell-host.exe')
if ($LASTEXITCODE -ne 0) { throw 'Shell host compilation failed.' }
$packageManifest = @"
<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10" xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10" xmlns:uap10="http://schemas.microsoft.com/appx/manifest/uap/windows10/10" xmlns:desktop4="http://schemas.microsoft.com/appx/manifest/desktop/windows10/4" xmlns:desktop5="http://schemas.microsoft.com/appx/manifest/desktop/windows10/5" xmlns:com="http://schemas.microsoft.com/appx/manifest/com/windows10" xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities" IgnorableNamespaces="uap uap10 desktop4 desktop5 com rescap">
  <Identity Name="Batchhatch.Desktop.Shell" Publisher="$publisher" Version="$version" ProcessorArchitecture="x64"/>
  <Properties><DisplayName>batchhatch</DisplayName><PublisherDisplayName>batchhatch</PublisherDisplayName><Logo>Assets\icon.png</Logo><uap10:AllowExternalContent>true</uap10:AllowExternalContent></Properties>
  <Resources><Resource Language="en-us"/></Resources>
  <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.22000.0" MaxVersionTested="10.0.26200.0"/></Dependencies>
  <Applications><Application Id="Batchhatch" Executable="resources\shell\batchhatch-shell-host.exe" uap10:RuntimeBehavior="win32App" uap10:TrustLevel="mediumIL">
    <uap:VisualElements AppListEntry="none" DisplayName="batchhatch" Description="Add selected files to a new batch" BackgroundColor="transparent" Square150x150Logo="Assets\icon.png" Square44x44Logo="Assets\icon.png"/>
    <Extensions>
      <com:Extension Category="windows.comServer"><com:ComServer><com:SurrogateServer DisplayName="batchhatch"><com:Class Id="8C10BC2D-188C-4ACA-903E-C475B1B9438D" Path="resources\shell\batchhatch-shell.dll" ThreadingModel="STA"/></com:SurrogateServer></com:ComServer></com:Extension>
      <desktop4:Extension Category="windows.fileExplorerContextMenus"><desktop4:FileExplorerContextMenus><desktop5:ItemType Type="*"><desktop5:Verb Id="AddToBatch" Clsid="8C10BC2D-188C-4ACA-903E-C475B1B9438D"/></desktop5:ItemType></desktop4:FileExplorerContextMenus></desktop4:Extension>
    </Extensions>
  </Application></Applications>
  <Capabilities><rescap:Capability Name="runFullTrust"/><rescap:Capability Name="unvirtualizedResources"/></Capabilities>
</Package>
"@
[IO.File]::WriteAllText((Join-Path $work 'package\AppxManifest.xml'), $packageManifest, $utf8)
Copy-Item -LiteralPath (Join-Path $projectRoot 'assets\icon.png') -Destination (Join-Path $work 'package\Assets\icon.png') -Force
& $makeAppx pack /o /d (Join-Path $work 'package') /nv /p (Join-Path $output 'batchhatch-shell.msix')
if ($LASTEXITCODE -ne 0) { throw 'Identity package creation failed.' }
foreach ($name in @('batchhatch-shell.dll','batchhatch-shell-host.exe','batchhatch-shell.msix')) {
  & $signTool sign /fd SHA256 /sha1 $thumbprint /s My (Join-Path $output $name)
  if ($LASTEXITCODE -ne 0) { throw "Signing failed: $name" }
}
Export-Certificate -Cert $cert -FilePath (Join-Path $output 'signing.cer') -Force | Out-Null
$info = @{ name='Batchhatch.Desktop.Shell'; version=$version; publisher=$cert.Subject; thumbprint=$thumbprint; development=$development }
[IO.File]::WriteAllText((Join-Path $output 'identity.json'), ($info | ConvertTo-Json), $utf8)
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'register-shell.ps1') -Destination $output -Force
Write-Output "Native shell package built and signed. Certificate trust has not been changed. Thumbprint: $thumbprint"
