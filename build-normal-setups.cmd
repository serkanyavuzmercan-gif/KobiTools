@echo off
setlocal
REM NSIS / electron-builder: Temp ve onbellek ASCII yolda olsun (Turkce karakterli proje yolu sorunlarini azaltir)
set "TMP=C:\Windows\Temp"
set "TEMP=C:\Windows\Temp"
set "ELECTRON_BUILDER_CACHE=C:\eb-cache-kobi"
if not exist "%ELECTRON_BUILDER_CACHE%" mkdir "%ELECTRON_BUILDER_CACHE%"
cd /d "%~dp0desktop"
call npm run dist:setup:all
if errorlevel 1 exit /b 1
echo.
echo Tamam: desktop\dist\setup-user\ ve desktop\dist\setup-admin\  (NSIS *.exe)
echo NSIS hata verirse projeyi C:\ gibi ASCII yoluna kopyalayip orada derleyin (ornek: C:\MercanYazilim).
endlocal
