@echo off
setlocal
where py >nul 2>nul
if not errorlevel 1 (
  set "PYCMD=py -3"
) else (
  set "PYCMD=python"
)

echo Installing LinMonitor v9 dependencies...
%PYCMD% -m pip install --upgrade pip
if errorlevel 1 goto failed
%PYCMD% -m pip install --upgrade pyinstaller pyautogui pillow numpy opencv-python pywin32 windows-capture
if errorlevel 1 goto failed

echo.
echo LinMonitor dependencies installed.
echo For GameLog, run GameLog\install.bat once to install Playwright Chromium.
pause
exit /b 0

:failed
echo.
echo Dependency installation failed. Review the error above.
pause
exit /b 1
