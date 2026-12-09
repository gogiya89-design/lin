@echo off
setlocal
where py >nul 2>nul
if errorlevel 1 (
  where python >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] Python 3 was not found. Install Python 3 first.
    pause
    exit /b 1
  )
  set "PYCMD=python"
) else (
  set "PYCMD=py -3"
)

echo Installing LinMonitor v9 dependencies...
%PYCMD% -m pip install --upgrade pip
if errorlevel 1 goto failed
%PYCMD% -m pip install --upgrade pyinstaller pyautogui pillow numpy opencv-python pywin32 windows-capture
if errorlevel 1 goto failed

echo.
echo LinMonitor dependencies installed.
echo For GameLog, run ..\03_GameLog\GameLog\install.bat once to install Playwright Chromium.
pause
exit /b 0

:failed
echo.
echo Dependency installation failed. Review the error above.
pause
exit /b 1
