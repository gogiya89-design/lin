@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
  where python >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] Python 3 was not found. Install Python 3 first.
    pause
    exit /b 1
  )
  set "PYTHON_CMD=python"
) else (
  set "PYTHON_CMD=py -3"
)
echo [1/2] Installing Python packages...
%PYTHON_CMD% -m pip install -r requirements.txt
if errorlevel 1 goto :failed
echo [2/2] Installing Playwright Chromium...
%PYTHON_CMD% -m playwright install chromium
if errorlevel 1 goto :failed
echo.
echo Installation complete. Run run.bat.
pause
exit /b 0
:failed
echo.
echo Installation failed. Review the error above.
pause
exit /b 1
