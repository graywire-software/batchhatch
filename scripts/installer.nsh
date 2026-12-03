!macro customInstall
  ; Native integration is embedded only in the installer, never the portable EXE.
  SetOutPath "$INSTDIR\resources\shell"
  File "${BUILD_RESOURCES_DIR}\..\vendor\shell\batchhatch-shell.dll"
  File "${BUILD_RESOURCES_DIR}\..\vendor\shell\batchhatch-shell-host.exe"
  File "${BUILD_RESOURCES_DIR}\..\vendor\shell\batchhatch-shell.msix"
  File "${BUILD_RESOURCES_DIR}\..\vendor\shell\register-shell.ps1"
  File "${BUILD_RESOURCES_DIR}\..\vendor\shell\identity.json"
  File "${BUILD_RESOURCES_DIR}\..\vendor\shell\signing.cer"
  SetOutPath "$INSTDIR"
  nsExec::ExecToStack /TIMEOUT=120000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\resources\shell\register-shell.ps1" -Action Register -InstallRoot "$INSTDIR"'
  Pop $0
  Pop $1
  ${If} $0 == 0
    DeleteRegKey HKCU "Software\Classes\*\shell\batchhatch"
  ${Else}
    WriteRegStr HKCU "Software\Classes\*\shell\batchhatch" "" "Add to batch"
    WriteRegStr HKCU "Software\Classes\*\shell\batchhatch" "Icon" '"$INSTDIR\batchhatch.exe",0'
    WriteRegStr HKCU "Software\Classes\*\shell\batchhatch" "MultiSelectModel" "Player"
    WriteRegStr HKCU "Software\Classes\*\shell\batchhatch\command" "" '"$INSTDIR\batchhatch.exe" --shell "%1"'
    DetailPrint "Native Explorer registration failed: $1"
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "batchhatch was installed, but Windows could not enable the native context menu.$\r$\n$\r$\n$1$\r$\n$\r$\nThe classic shortcut remains under Show more options. Retry from Help after resolving this."
  ${EndIf}
!macroend
!macro customUnInstall
  IfFileExists "$INSTDIR\resources\shell\register-shell.ps1" 0 native_uninstall_done
  nsExec::ExecToStack /TIMEOUT=120000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\resources\shell\register-shell.ps1" -Action Unregister -InstallRoot "$INSTDIR"'
  Pop $0
  Pop $1
  ${If} $0 != 0
    DetailPrint "Could not remove Explorer registration: $1"
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "Windows could not remove the Explorer extension. Uninstallation has stopped so its files remain available.$\r$\n$1"
    SetErrorLevel 1
    Abort
  ${EndIf}
  native_uninstall_done:
  DeleteRegKey HKCU "Software\Classes\*\shell\batchhatch"
!macroend
