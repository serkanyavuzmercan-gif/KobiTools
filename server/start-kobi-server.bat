@echo off
setlocal EnableExtensions EnableDelayedExpansion
title KobiTools Sunucu
cd /d "%~dp0"

if not defined PORT set "PORT=4000"
set "PATH=%ProgramFiles%\nodejs;%ProgramFiles(x86)%\nodejs;%LOCALAPPDATA%\Programs\nodejs;%PATH%"

echo KobiTools API sunucusu
echo Klasor: %CD%
echo.

netstat -ano 2>nul | findstr ":%PORT%" | findstr "LISTENING" >nul
if not errorlevel 1 (
  echo [UYARI] Port %PORT% su an baska bir surec tarafindan dinleniyor olabilir.
  echo         Sunucu "adres zaten kullaniliyor" diyerek kapanirsa Gorev Yoneticisi nden
  echo         eski "node.exe" veya "KobiServer.exe" surecini sonlandirin.
  echo.
)

set "EXITCODE=0"

if exist "dist\KobiServer.exe" (
  echo dist\KobiServer.exe calistiriliyor...
  echo Adres: http://localhost:%PORT%
  echo Bu pencereyi kapatirsaniz sunucu durur.
  echo.
  "dist\KobiServer.exe"
  set "EXITCODE=!ERRORLEVEL!"
) else (
  echo dist\KobiServer.exe yok. Node ile baslatiliyor...
  echo Exe uretmek icin: npm run build:exe
  echo.
  where node >nul 2>&1
  if not errorlevel 1 (
    node src/index.js
    set "EXITCODE=!ERRORLEVEL!"
  ) else (
    where npm >nul 2>&1
    if not errorlevel 1 (
      call npm run dev
      set "EXITCODE=!ERRORLEVEL!"
    ) else (
      if exist "%ProgramFiles%\nodejs\node.exe" (
        "%ProgramFiles%\nodejs\node.exe" src/index.js
        set "EXITCODE=!ERRORLEVEL!"
      ) else (
        echo HATA: Node.js bulunamadi. https://nodejs.org adresinden LTS kurun.
        set "EXITCODE=1"
      )
    )
  )
)

echo.
if "!EXITCODE!"=="0" (
  echo Sunucu normal sekilde sonlandi.
) else (
  echo Sunucu hata kodu ile kapandi: !EXITCODE!
  echo Port cakismasi ise: baska bir konsolda  set PORT=4001  yazip bu bat dosyasini tekrar calistirin.
)
echo.
pause
endlocal
