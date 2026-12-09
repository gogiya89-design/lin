@echo off
setlocal
cd /d "%~dp0"

echo ================================================
echo   Circus Standard - Nuitka One-Click EXE Build
echo ================================================
echo.
echo * On first run, MinGW64 C compiler downloads automatically
echo   and may take 3-10 minutes depending on PC specs.
echo * Output archive will be created in dist_nuitka folder.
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
