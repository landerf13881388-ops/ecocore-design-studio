; Registers the .studio project file type for the current user so Windows
; Explorer shows the EcoCore Design Studio icon and opens files on double-click,
; then notifies the shell immediately so no reboot or cache reset is needed.

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\.studio" "" "EcoCore.DesignStudio.Project"
  WriteRegStr HKCU "Software\Classes\.studio" "Content Type" "application/x-ecocore-studio"
  WriteRegStr HKCU "Software\Classes\.studio\OpenWithProgids" "EcoCore.DesignStudio.Project" ""

  WriteRegStr HKCU "Software\Classes\EcoCore.DesignStudio.Project" "" "EcoCore Design Studio Project"
  WriteRegStr HKCU "Software\Classes\EcoCore.DesignStudio.Project\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\EcoCore.DesignStudio.Project\shell\open" "" "Open with EcoCore Design Studio"
  WriteRegStr HKCU "Software\Classes\EcoCore.DesignStudio.Project\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'

  ; SHCNE_ASSOCCHANGED (0x08000000), SHCNF_IDLIST (0)
  System::Call 'shell32.dll::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ReadRegStr $0 HKCU "Software\Classes\.studio" ""
  StrCmp $0 "EcoCore.DesignStudio.Project" 0 +2
    DeleteRegValue HKCU "Software\Classes\.studio" ""
  DeleteRegValue HKCU "Software\Classes\.studio\OpenWithProgids" "EcoCore.DesignStudio.Project"
  DeleteRegKey HKCU "Software\Classes\EcoCore.DesignStudio.Project"

  ; SHCNE_ASSOCCHANGED (0x08000000), SHCNF_IDLIST (0)
  System::Call 'shell32.dll::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
!macroend
