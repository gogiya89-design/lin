@echo off
setlocal
cd /d "%~dp0"

if exist "%~dp0CircusStandard.exe" (
  start "" /D "%~dp0" "%~dp0CircusStandard.exe"
  exit /b 0
)

set "PYW_EXE="
for /f "delims=" %%P in ('where pyw 2^>nul') do if not defined PYW_EXE set "PYW_EXE=%%P"
if defined PYW_EXE (
  start "" /D "%~dp0" "%PYW_EXE%" -3 "app.py"
  exit /b 0
)

set "PYTHONW_EXE="
for /f "delims=" %%P in ('where pythonw 2^>nul') do if not defined PYTHONW_EXE set "PYTHONW_EXE=%%P"
if defined PYTHONW_EXE (
  start "" /D "%~dp0" "%PYTHONW_EXE%" "app.py"
  exit /b 0
)

echo [ERROR] pyw.exe / pythonw.exe was not found.
echo Install Python 3 and run install.bat first.
echo Run run_debug.bat to view error logs.
pause
exit /b 1
