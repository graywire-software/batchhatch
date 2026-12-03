!macro customInstall
  nsExec::ExecToStack /TIMEOUT=120000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\resources\shell\configure-native-shell.ps1" -Action Register -InstallRoot "$INSTDIR"'
  Pop $0
  Pop $1
  DetailPrint "$1"
  ${If} $0 != 0
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "batchhatch was installed, but the Explorer shortcut could not be enabled. Retry from Help.$\r$\n$1"
  ${EndIf}
!macroend
!macro customUnInstall
  nsExec::ExecToStack /TIMEOUT=120000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\resources\shell\configure-native-shell.ps1" -Action Unregister -InstallRoot "$INSTDIR"'
  Pop $0
  Pop $1
  ${If} $0 != 0
    DetailPrint "$1"
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "Explorer integration could not be removed. Uninstallation has stopped so its files remain available.$\r$\n$1"
    SetErrorLevel 1
    Abort
  ${EndIf}
!macroend
