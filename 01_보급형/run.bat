@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if exist "%~dp0CircusStandard.exe" (
  start "" "%~dp0CircusStandard.exe"
  exit /b 0
)

set "PYW_EXE="
for /f "delims=" %%P in ('where pyw 2^>nul') do if not defined PYW_EXE set "PYW_EXE=%%P"
if defined PYW_EXE (
  start "" "%PYW_EXE%" -3 "%~dp0app.py"
  exit /b 0
)

set "PYTHONW_EXE="
for /f "delims=" %%P in ('where pythonw 2^>nul') do if not defined PYTHONW_EXE set "PYTHONW_EXE=%%P"
if defined PYTHONW_EXE (
  start "" "%PYTHONW_EXE%" "%~dp0app.py"
  exit /b 0
)

echo [오류] pyw.exe / pythonw.exe 를 찾지 못했습니다.
echo Python 3 설치 후 install.bat 을 먼저 실행해 주세요.
echo 로그를 보려면 run_debug.bat 을 실행하세요.
pause
exit /b 1
