; Guncelleme/kurulum: calisan EXE kapatilir (dosya kilitlenmesin).
; Varsayilan NSIS: kullaniciya sor; bu makro ile dogrudan kapat.
!macro customCheckAppRunning
  DetailPrint "KobiTools calisiyorsa kapatiliyor..."
  !ifdef INSTALL_MODE_PER_ALL_USERS
    nsExec::Exec `taskkill /F /IM "${APP_EXECUTABLE_FILENAME}" /T`
  !else
    nsExec::Exec `"$SYSDIR\cmd.exe" /c taskkill /F /IM "${APP_EXECUTABLE_FILENAME}" /T /FI "USERNAME eq %USERNAME%"`
  !endif
  Sleep 1200
!macroend
