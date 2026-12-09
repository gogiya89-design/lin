@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>&1
if errorlevel 1 (
  where python >nul 2>&1
  if errorlevel 1 (
    echo [ERROR] Python 3 was not found. Run install.bat after installing Python 3.
    pause
    exit /b 1
  )
  set "PYCMD=python"
) else (
  set "PYCMD=py -3"
)
%PYCMD% app.py
echo.
echo Exit code %ERRORLEVEL%
echo Logs: %LOCALAPPDATA%\GameLogLocal\logs
pause
