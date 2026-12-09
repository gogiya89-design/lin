@echo off
setlocal
cd /d "%~dp0"

echo ================================================
echo   LinMonitor v9 - Nuitka One-Click EXE Build
echo ================================================
echo.
echo * Compiles LinMonitor_v9.exe + LinUpdater.exe into dist_nuitka
echo * Auto-generates update ZIP, SHA-256 manifest, and Setup.exe (if Inno Setup 6 is installed)
echo * On first run, MinGW64 C compiler downloads automatically (3-10 min).
echo.

where py >nul 2>&1
if errorlevel 1 (
  where python >nul 2>&1
  if errorlevel 1 (
    echo [ERROR] Python 3 was not found.
    echo Install from https://www.python.org and check "Add python.exe to PATH".
    pause
    exit /b 1
  )
  set "PYCMD=python"
) else (
  set "PYCMD=py -3"
)

%PYCMD% build_nuitka.py
if errorlevel 1 (
  echo.
  echo [ERROR] Build failed. Check the log output above.
  pause
  exit /b 1
)

echo.
echo [OK] Opening dist_nuitka folder...
if exist "dist_nuitka" start "" "dist_nuitka"
pause
