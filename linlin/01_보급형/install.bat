@echo off
cd /d "%~dp0"
where python >nul 2>&1
if errorlevel 1 (
  echo Python was not found.
  echo Install Python 3 from https://www.python.org and check "Add python.exe to PATH".
  pause
  exit /b 1
)
echo Installing Python packages...
python -m pip install -r requirements.txt
if errorlevel 1 (
  echo pip install failed.
  pause
  exit /b 1
)
echo Installing Playwright Chromium...
python -m playwright install chromium
if errorlevel 1 (
  echo playwright install failed.
  pause
  exit /b 1
)
echo.
echo Install finished. Run run_debug.bat
echo Google Chrome on this PC is used when it is installed.
pause
