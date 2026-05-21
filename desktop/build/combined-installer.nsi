; ============================================================
;  KobiTools - Birlesik Kurulum (Win7/Win10+ x User/Admin)
;  Turkce: UTF-8 BOM + Unicode NSIS (build script BOM yazar)
; ============================================================
Unicode true
SetCompressor /SOLID zlib

!define APP_NAME    "KobiTools"
!define APP_VERSION "1.4.9"
!define PUBLISHER   "Mercan Yazılım"

!define PAYLOAD_USER    "D:\kobitools-build\payload-user"
!define PAYLOAD_ADMIN   "D:\kobitools-build\payload-admin"
!define PAYLOAD_W7USER  "D:\kobitools-build\payload-w7user"
!define PAYLOAD_W7ADMIN "D:\kobitools-build\payload-w7admin"

!define ICON_FILE   "D:\kobitools-build\build\icon.ico"
!define ADMIN_SETUP_PASSWORD "173946"

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "D:\kobitools-build\KobiTools-Setup-${APP_VERSION}.exe"
InstallDir "$PROGRAMFILES64\${APP_NAME}"
RequestExecutionLevel admin

!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_ABORTWARNING

Page custom OsSelectPage OsSelectPageLeave
Page custom RoleSelectPage RoleSelectPageLeave
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "Turkish"

; --- Turkce metinler (LangString: derleyicide kodlama sorununu onler) ---
LangString LS_OS_PROMPT ${LANG_TURKISH} "Bilgisayarınızın Windows sürümünü seçin:"
LangString LS_OS_WIN10 ${LANG_TURKISH} "Windows 10 / 11 (veya daha yeni)"
LangString LS_OS_WIN7 ${LANG_TURKISH} "Windows 7 / 8 / 8.1"
LangString LS_ROLE_PROMPT ${LANG_TURKISH} "Bu bilgisayarda hangi rol kullanılacak?"
LangString LS_ROLE_USER ${LANG_TURKISH} "Kullanıcı (User)"
LangString LS_ROLE_ADMIN ${LANG_TURKISH} "Yönetici (Admin)"
LangString LS_ADMIN_PW ${LANG_TURKISH} "Yönetici modu için kurulum şifresi:"
LangString LS_PWD_FAIL ${LANG_TURKISH} "Yönetici kurulum şifresi hatalı.$\r$\n$\r$\nKuruluma devam edilemiyor. Kullanıcı (User) seçebilir veya doğru şifreyi girebilirsiniz."
LangString LS_SC_ADMIN ${LANG_TURKISH} "KobiTools Yönetici"
LangString LS_SC_USER ${LANG_TURKISH} "KobiTools Kullanıcı"
LangString LS_SC_ADMIN_W7 ${LANG_TURKISH} "KobiTools Yönetici (Win7)"
LangString LS_SC_USER_W7 ${LANG_TURKISH} "KobiTools Kullanıcı (Win7)"
LangString LS_SEC_MAIN ${LANG_TURKISH} "Ana Dosyalar"
LangString LS_PUBLISHER ${LANG_TURKISH} "Mercan Yazılım"

Var IsWin7
Var IsAdmin
Var OsDlg
Var OsRadioWin10
Var OsRadioWin7
Var RoleDlg
Var RoleRadioUser
Var RoleRadioAdmin
Var RoleAdminPassword
Var RoleAdminPasswordLabel

Function OsSelectPage
  nsDialogs::Create 1018
  Pop $OsDlg
  ${If} $OsDlg == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 30u "$(LS_OS_PROMPT)"
  ${NSD_CreateRadioButton} 10u 35u 80% 14u "$(LS_OS_WIN10)"
  Pop $OsRadioWin10
  ${NSD_Check} $OsRadioWin10
  ${NSD_CreateRadioButton} 10u 53u 80% 14u "$(LS_OS_WIN7)"
  Pop $OsRadioWin7
  nsDialogs::Show
FunctionEnd

Function OsSelectPageLeave
  ${NSD_GetState} $OsRadioWin7 $IsWin7
  ${If} $IsWin7 == ${BST_CHECKED}
    StrCpy $IsWin7 "1"
  ${Else}
    StrCpy $IsWin7 "0"
  ${EndIf}
FunctionEnd

Function RoleSelectPage
  nsDialogs::Create 1018
  Pop $RoleDlg
  ${If} $RoleDlg == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 30u "$(LS_ROLE_PROMPT)"
  ${NSD_CreateRadioButton} 10u 35u 80% 14u "$(LS_ROLE_USER)"
  Pop $RoleRadioUser
  ${NSD_Check} $RoleRadioUser
  ${NSD_CreateRadioButton} 10u 53u 80% 14u "$(LS_ROLE_ADMIN)"
  Pop $RoleRadioAdmin
  ${NSD_CreateLabel} 0 72u 100% 12u "$(LS_ADMIN_PW)"
  Pop $RoleAdminPasswordLabel
  ${NSD_CreatePassword} 10u 86u 55% 12u ""
  Pop $RoleAdminPassword
  nsDialogs::Show
FunctionEnd

Function RoleSelectPageLeave
  ${NSD_GetState} $RoleRadioAdmin $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $IsAdmin "1"
    ${NSD_GetText} $RoleAdminPassword $1
    StrCmp $1 "${ADMIN_SETUP_PASSWORD}" admin_password_ok
    MessageBox MB_ICONSTOP|MB_OK "$(LS_PWD_FAIL)"
    Abort
  admin_password_ok:
  ${Else}
    StrCpy $IsAdmin "0"
  ${EndIf}
FunctionEnd

Section "$(LS_SEC_MAIN)" SecMain
  SetOutPath "$INSTDIR"
  ${If} $IsWin7 == "1"
    ${If} $IsAdmin == "1"
      File /r "${PAYLOAD_W7ADMIN}\*.*"
      StrCpy $0 "KobiTools-Admin-Win7.exe"
      StrCpy $1 "$(LS_SC_ADMIN_W7)"
    ${Else}
      File /r "${PAYLOAD_W7USER}\*.*"
      StrCpy $0 "KobiTools-User-Win7.exe"
      StrCpy $1 "$(LS_SC_USER_W7)"
    ${EndIf}
  ${Else}
    ${If} $IsAdmin == "1"
      File /r "${PAYLOAD_ADMIN}\*.*"
      StrCpy $0 "KobiTools-Admin.exe"
      StrCpy $1 "$(LS_SC_ADMIN)"
    ${Else}
      File /r "${PAYLOAD_USER}\*.*"
      StrCpy $0 "KobiTools-User.exe"
      StrCpy $1 "$(LS_SC_USER)"
    ${EndIf}
  ${EndIf}
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\$1.lnk" "$INSTDIR\$0" "" "$INSTDIR\$0" 0
  CreateShortCut "$DESKTOP\$1.lnk" "$INSTDIR\$0" "" "$INSTDIR\$0" 0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayName" "${APP_NAME} ${APP_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "UninstallString" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayIcon" "$INSTDIR\$0"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "Publisher" "$(LS_PUBLISHER)"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayVersion" "${APP_VERSION}"
SectionEnd

Section "Uninstall"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir /r "$INSTDIR"
  RMDir /r "$SMPROGRAMS\${APP_NAME}"
  Delete "$DESKTOP\$(LS_SC_ADMIN).lnk"
  Delete "$DESKTOP\$(LS_SC_USER).lnk"
  Delete "$DESKTOP\$(LS_SC_ADMIN_W7).lnk"
  Delete "$DESKTOP\$(LS_SC_USER_W7).lnk"
  Delete "$DESKTOP\KobiTools Admin.lnk"
  Delete "$DESKTOP\KobiTools User.lnk"
  Delete "$DESKTOP\KobiTools Admin (Win7).lnk"
  Delete "$DESKTOP\KobiTools User (Win7).lnk"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}"
SectionEnd
