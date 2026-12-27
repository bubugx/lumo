!macro NSIS_HOOK_POSTINSTALL
  ; Tauri copies secondary binaries beside the desktop executable.
  ; The separate directory lets both entry points use the name lumo.exe.
  CreateDirectory "$INSTDIR\cli"
  Delete "$INSTDIR\cli\lumo.exe"
  ClearErrors
  Rename "$INSTDIR\lumo-cli.exe" "$INSTDIR\cli\lumo.exe"
  ${If} ${Errors}
    DetailPrint "Could not install the Lumo console command."
  ${Else}
    nsExec::ExecToLog '"$INSTDIR\cli\lumo.exe" --register-user-path'
    Pop $0
    ${If} $0 != 0
      DetailPrint "Could not add the Lumo console command to the user PATH."
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIf} ${FileExists} "$INSTDIR\cli\lumo.exe"
    nsExec::ExecToLog '"$INSTDIR\cli\lumo.exe" --unregister-user-path'
    Pop $0
    ${If} $0 != 0
      DetailPrint "Could not remove the Lumo console command from the user PATH."
    ${EndIf}
  ${EndIf}
  Delete "$INSTDIR\cli\lumo.exe"
  RMDir "$INSTDIR\cli"
  RMDir "$INSTDIR"
!macroend
