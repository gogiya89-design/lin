@echo off
setlocal
cd /d "%~dp0"

echo ==========================================
echo   LinMonitor v9 - Build EXE (GameLog Sync)
echo ==========================================
echo.

where py >nul 2>nul
if errorlevel 1 (
  where python >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] Python 3 was not found. Install Python 3 first.
    goto FAILED
  )
  set "PYCMD=python"
) else (
  set "PYCMD=py -3"
)

echo [1/3] Installing build dependencies...
%PYCMD% -m pip install --upgrade pip
if errorlevel 1 goto FAILED
%PYCMD% -m pip install --upgrade pyinstaller pyautogui pillow numpy opencv-python pywin32 windows-capture
if errorlevel 1 goto FAILED

echo.
echo [2/3] Building EXE (1~3 min)...
%PYCMD% -m PyInstaller --noconfirm --clean --onefile --windowed ^
  --name LinMonitor_v9 ^
  --collect-all windows_capture ^
  --hidden-import win32gui ^
  --hidden-import win32process ^
  --hidden-import win32api ^
  --hidden-import win32com.client ^
  --hidden-import PIL.Image ^
  --hidden-import PIL.ImageTk ^
  --hidden-import numpy ^
  --hidden-import cv2 ^
  --hidden-import pyautogui ^
  LinMonitor_v9.py
if errorlevel 1 goto FAILED

echo.
echo [3/3] Copying result...
if not exist "dist\LinMonitor_v9.exe" goto FAILED
copy /y "dist\LinMonitor_v9.exe" "%~dp0LinMonitor_v9.exe" >nul
if errorlevel 1 goto FAILED

echo.
echo ==========================================
echo   [OK] Build Successful!
echo ==========================================
echo   EXE: %~dp0LinMonitor_v9.exe
echo.
echo Notes:
echo   1) Keep the sibling folder ..\03_GameLog\GameLog intact
echo   2) pythonw.exe must be installed (for GameLog worker)
echo   3) First run: execute ..\03_GameLog\GameLog\install.bat once
echo.
pause
exit /b 0

:FAILED
echo.
echo [ERROR] Build failed. Copy the message above to check.
pause
exit /b 1