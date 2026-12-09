@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>&1
if errorlevel 1 (
  where python >nul 2>&1
  if errorlevel 1 (
    echo Python was not found.
    echo Install Python 3 from https://www.python.org and check "Add python.exe to PATH".
    pause
    exit /b 1
  )
  set "PYCMD=python"
) else (
  set "PYCMD=py -3"
)
echo Installing Python packages...
%PYCMD% -m pip install -r requirements.txt
if errorlevel 1 (
  echo pip install failed.
  pause
  exit /b 1
)
echo Installing Playwright Chromium...
%PYCMD% -m playwright install chromium
if errorlevel 1 (
  echo playwright install failed.
  pause
  exit /b 1
)
echo.
echo Install finished. Run run.bat (or run_debug.bat for logs).
echo Google Chrome on this PC is used when it is installed.
pause
