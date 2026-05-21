@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
if not defined PORT set "PORT=4000"
set "PATH=%ProgramFiles%\nodejs;%ProgramFiles(x86)%\nodejs;%LOCALAPPDATA%\Programs\nodejs;%PATH%"

where node >nul 2>&1
if not errorlevel 1 (
  node src/index.js
) else (
  where npm >nul 2>&1
  if not errorlevel 1 (
    call npm run dev
  ) else (
    if exist "%ProgramFiles%\nodejs\node.exe" (
      "%ProgramFiles%\nodejs\node.exe" src/index.js
    ) else (
      echo Node.js bulunamadi. start-kobi-server.bat dosyasini kullanin veya Node kurun.
      pause
      exit /b 1
    )
  )
)

echo.
pause
endlocal
