@echo off
setlocal
cd /d "%~dp0"

if exist "%~dp0LinMonitor_v9.exe" (
  start "" /D "%~dp0" "%~dp0LinMonitor_v9.exe"
  exit /b 0
)

set "PYW_EXE="
for /f "delims=" %%P in ('where pyw 2^>nul') do if not defined PYW_EXE set "PYW_EXE=%%P"
if defined PYW_EXE (
  start "" /D "%~dp0" "%PYW_EXE%" -3 "LinMonitor_v9.py"
  exit /b 0
)

set "PYTHONW_EXE="
for /f "delims=" %%P in ('where pythonw 2^>nul') do if not defined PYTHONW_EXE set "PYTHONW_EXE=%%P"
if defined PYTHONW_EXE (
  start "" /D "%~dp0" "%PYTHONW_EXE%" "LinMonitor_v9.py"
  exit /b 0
)

echo [ERROR] pyw.exe / pythonw.exe was not found.
echo Run INSTALL_REQUIREMENTS_v9.bat first, or build an EXE with BUILD_EXE_v9.bat.
pause
exit /b 1
