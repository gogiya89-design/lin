@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem 배포 EXE가 있으면 EXE를 우선 실행한다.
if exist "%~dp0LinMonitor_v9.exe" (
  start "" "%~dp0LinMonitor_v9.exe"
  exit /b 0
)

rem Python Launcher의 windowed 실행 파일을 실제 경로로 찾아 실행한다.
set "PYW_EXE="
for /f "delims=" %%P in ('where pyw 2^>nul') do if not defined PYW_EXE set "PYW_EXE=%%P"
if defined PYW_EXE (
  start "" "%PYW_EXE%" -3 "%~dp0LinMonitor_v9.py"
  exit /b 0
)

set "PYTHONW_EXE="
for /f "delims=" %%P in ('where pythonw 2^>nul') do if not defined PYTHONW_EXE set "PYTHONW_EXE=%%P"
if defined PYTHONW_EXE (
  start "" "%PYTHONW_EXE%" "%~dp0LinMonitor_v9.py"
  exit /b 0
)

echo [ERROR] pyw.exe / pythonw.exe 를 찾지 못했습니다.
echo INSTALL_REQUIREMENTS_v9.bat 실행 후 다시 시도하거나 BUILD_EXE_v9.bat로 EXE를 만드세요.
pause
exit /b 1
