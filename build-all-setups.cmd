@echo off
setlocal
echo [1/4] Normal User NSIS...
cd /d "%~dp0desktop"
call npm run dist:setup:user
if errorlevel 1 exit /b 1
echo [2/4] Normal Admin NSIS...
call npm run dist:setup:admin
if errorlevel 1 exit /b 1
echo [3/4] Win7 User NSIS...
cd /d "%~dp0desktop-win7-user"
call npm run dist:setup
if errorlevel 1 exit /b 1
echo [4/4] Win7 Admin NSIS...
cd /d "%~dp0desktop-win7-admin"
call npm run dist:setup
if errorlevel 1 exit /b 1
echo.
echo Tamam.
echo   desktop\dist\setup-user\
echo   desktop\dist\setup-admin\
echo   desktop-win7-user\dist\setup\
echo   desktop-win7-admin\dist\setup\
endlocal
