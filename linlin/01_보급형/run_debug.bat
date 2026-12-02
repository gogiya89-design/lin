@echo off
cd /d "%~dp0"
python app.py
echo.
echo Exit code %ERRORLEVEL%
echo Logs: %LOCALAPPDATA%\GameLogLocal\logs
pause
