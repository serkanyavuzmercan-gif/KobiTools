@echo off
setlocal
cd /d "%~dp0desktop"
call npm run ensure:icon-ico
if errorlevel 1 exit /b 1
if not exist ..\desktop-win7-user\build mkdir ..\desktop-win7-user\build
if not exist ..\desktop-win7-admin\build mkdir ..\desktop-win7-admin\build
copy /Y build\icon.ico ..\desktop-win7-user\build\icon.ico >nul
copy /Y build\icon.ico ..\desktop-win7-admin\build\icon.ico >nul
copy /Y build\icon.png ..\desktop-win7-user\build\icon.png >nul
copy /Y build\icon.png ..\desktop-win7-admin\build\icon.png >nul
copy /Y build\icon.png ..\desktop-win7-user\electron\app-icon.png >nul
copy /Y build\icon.png ..\desktop-win7-user\electron\tray-icon.png >nul
copy /Y build\icon.png ..\desktop-win7-admin\electron\app-icon.png >nul
copy /Y build\icon.png ..\desktop-win7-admin\electron\tray-icon.png >nul
echo [1/2] Win7 User NSIS...
cd /d "%~dp0desktop-win7-user"
call npm run dist:setup
if errorlevel 1 exit /b 1
echo [2/2] Win7 Admin NSIS...
cd /d "%~dp0desktop-win7-admin"
call npm run dist:setup
if errorlevel 1 exit /b 1
echo.
echo Tamam: desktop-win7-user\dist\setup\ ve desktop-win7-admin\dist\setup\ (NSIS *.exe)
endlocal
