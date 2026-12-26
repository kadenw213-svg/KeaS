; Registers Kea with Windows so it appears under "Open with" and in Settings > Default apps.
; electron-builder creates the Kea.<ext> ProgIDs; this adds the capability records Windows needs.

; Ask Explorer to draw every Kea shortcut in a folder again (see customInstall: the icon of a pinned shortcut).
!macro keaRefreshPinned ID DIR
  Push $0
  Push $1
  FindFirst $0 $1 "${DIR}\Kea*.lnk"
  kea_pin_loop_${ID}:
    StrCmp $1 "" kea_pin_done_${ID}
    System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x1005, w "${DIR}\$1", p 0)'
    FindNext $0 $1
    Goto kea_pin_loop_${ID}
  kea_pin_done_${ID}:
  FindClose $0
  Pop $1
  Pop $0
!macroend

!macro customInstall
  ; Kea's earlier install ID put it in Programs\Slate Office (until 0.46). Once this copy is in place, that one goes
  ; with its uninstall entry: only when that folder really is Kea, and never the user's data (%APPDATA%\Kea).
  IfFileExists "$LOCALAPPDATA\Programs\Slate Office\Kea.exe" 0 old_done
    StrCmp "$INSTDIR" "$LOCALAPPDATA\Programs\Slate Office" old_done
    RMDir /r "$LOCALAPPDATA\Programs\Slate Office"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\bc898bdc-6a6b-520e-b4f4-79b3dd076ef4"
    DeleteRegKey HKCU "Software\bc898bdc-6a6b-520e-b4f4-79b3dd076ef4"
  old_done:
  ; The earlier name's update downloads and (empty) data folder.
  RMDir /r "$LOCALAPPDATA\slate-office-updater"
  RMDir "$APPDATA\Slate Office"
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe" "FriendlyAppName" "Kea"
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\shell\open\command" "" '"$INSTDIR\Kea.exe" "%1"'
  WriteRegStr HKCU "Software\Kea\Capabilities" "ApplicationName" "Kea"
  WriteRegStr HKCU "Software\Kea\Capabilities" "ApplicationDescription" "Offline office suite: PDFs, documents, spreadsheets and presentations."
  WriteRegStr HKCU "Software\RegisteredApplications" "Kea" "Software\Kea\Capabilities"
  WriteRegStr HKCU "Software\Classes\.pdf\OpenWithProgids" "Kea.pdf" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".pdf" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".pdf" "Kea.pdf"
  WriteRegStr HKCU "Software\Classes\.docx\OpenWithProgids" "Kea.docx" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".docx" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".docx" "Kea.docx"
  WriteRegStr HKCU "Software\Classes\.doc\OpenWithProgids" "Kea.doc" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".doc" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".doc" "Kea.doc"
  WriteRegStr HKCU "Software\Classes\.odt\OpenWithProgids" "Kea.odt" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".odt" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".odt" "Kea.odt"
  WriteRegStr HKCU "Software\Classes\.rtf\OpenWithProgids" "Kea.rtf" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".rtf" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".rtf" "Kea.rtf"
  WriteRegStr HKCU "Software\Classes\.html\OpenWithProgids" "Kea.html" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".html" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".html" "Kea.html"
  WriteRegStr HKCU "Software\Classes\.xlsx\OpenWithProgids" "Kea.xlsx" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".xlsx" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".xlsx" "Kea.xlsx"
  WriteRegStr HKCU "Software\Classes\.xls\OpenWithProgids" "Kea.xls" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".xls" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".xls" "Kea.xls"
  WriteRegStr HKCU "Software\Classes\.ods\OpenWithProgids" "Kea.ods" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".ods" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".ods" "Kea.ods"
  WriteRegStr HKCU "Software\Classes\.csv\OpenWithProgids" "Kea.csv" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".csv" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".csv" "Kea.csv"
  WriteRegStr HKCU "Software\Classes\.tsv\OpenWithProgids" "Kea.tsv" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".tsv" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".tsv" "Kea.tsv"
  WriteRegStr HKCU "Software\Classes\.pptx\OpenWithProgids" "Kea.pptx" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".pptx" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".pptx" "Kea.pptx"
  WriteRegStr HKCU "Software\Classes\.txt\OpenWithProgids" "Kea.txt" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".txt" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".txt" "Kea.txt"
  WriteRegStr HKCU "Software\Classes\.md\OpenWithProgids" "Kea.md" ""
  WriteRegStr HKCU "Software\Classes\Applications\Kea.exe\SupportedTypes" ".md" ""
  WriteRegStr HKCU "Software\Kea\Capabilities\FileAssociations" ".md" "Kea.md"
  ; Kea's icon changed (the Wingbeat mark, 0.207). An update replaces Kea.exe but leaves the shortcuts as they are,
  ; and Explorer keeps drawing the icon it cached for each one: the taskbar pin, Start and the desktop went on
  ; showing the old line-drawn kea. The "associations changed" notice below does not refresh a pinned shortcut;
  ; SHCNE_UPDATEITEM (0x2000) for the shortcut itself does (0x1005: the item is a path, and wait until it is done).
  ; So after every install and update: Kea.exe, the Start and desktop shortcuts, and every Kea shortcut pinned to
  ; the taskbar or Start.
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x1005, w "$INSTDIR\Kea.exe", p 0)'
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x1005, w "$newStartMenuLink", p 0)'
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x1005, w "$newDesktopLink", p 0)'
  !insertmacro keaRefreshPinned taskbar "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
  !insertmacro keaRefreshPinned start "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\StartMenu"
  !insertmacro keaRefreshPinned quick "$APPDATA\Microsoft\Internet Explorer\Quick Launch"
  ; Tell Explorer the associations changed.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\Applications\Kea.exe"
  DeleteRegKey HKCU "Software\Kea"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Kea"
  DeleteRegValue HKCU "Software\Classes\.pdf\OpenWithProgids" "Kea.pdf"
  DeleteRegValue HKCU "Software\Classes\.docx\OpenWithProgids" "Kea.docx"
  DeleteRegValue HKCU "Software\Classes\.doc\OpenWithProgids" "Kea.doc"
  DeleteRegValue HKCU "Software\Classes\.odt\OpenWithProgids" "Kea.odt"
  DeleteRegValue HKCU "Software\Classes\.rtf\OpenWithProgids" "Kea.rtf"
  DeleteRegValue HKCU "Software\Classes\.html\OpenWithProgids" "Kea.html"
  DeleteRegValue HKCU "Software\Classes\.xlsx\OpenWithProgids" "Kea.xlsx"
  DeleteRegValue HKCU "Software\Classes\.xls\OpenWithProgids" "Kea.xls"
  DeleteRegValue HKCU "Software\Classes\.ods\OpenWithProgids" "Kea.ods"
  DeleteRegValue HKCU "Software\Classes\.csv\OpenWithProgids" "Kea.csv"
  DeleteRegValue HKCU "Software\Classes\.tsv\OpenWithProgids" "Kea.tsv"
  DeleteRegValue HKCU "Software\Classes\.pptx\OpenWithProgids" "Kea.pptx"
  DeleteRegValue HKCU "Software\Classes\.txt\OpenWithProgids" "Kea.txt"
  DeleteRegValue HKCU "Software\Classes\.md\OpenWithProgids" "Kea.md"
!macroend
