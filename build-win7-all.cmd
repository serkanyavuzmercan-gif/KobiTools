@echo off
setlocal
cd /d "%~dp0desktop-win7-user"
call npm run dist:dir
if errorlevel 1 exit /b 1
cd /d "%~dp0desktop-win7-admin"
call npm run dist:dir
if errorlevel 1 exit /b 1
echo.
echo Tamam: desktop-win7-user\dist\win-unpacked ve desktop-win7-admin\dist\win-unpacked
endlocal
