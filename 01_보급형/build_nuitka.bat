@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ================================================
echo  린클 서커스단 보급형 · Nuitka 원클릭 EXE 빌드
echo ================================================
echo.
echo * 최초 1회 실행 시 C 컴파일러(MinGW64)를 자동 다운로드하며
echo   PC 사양에 따라 3~10분 정도 걸릴 수 있습니다.
echo * 완료 후 dist_nuitka\서커스단_보급형.zip 이 생성됩니다.
echo.

where py >nul 2>&1
if errorlevel 1 (
  where python >nul 2>&1
  if errorlevel 1 (
    echo [오류] Python 3가 설치되어 있지 않습니다.
    echo https://www.python.org 에서 설치 시 "Add python.exe to PATH" 를 체크하세요.
    pause
    exit /b 1
  )
  set "PYCMD=python"
) else (
  set "PYCMD=py -3"
)

%PYCMD% build_nuitka.py
if errorlevel 1 (
  echo.
  echo [오류] 빌드가 실패했습니다. 위 로그를 확인해 주세요.
  pause
  exit /b 1
)

echo.
echo [성공] dist_nuitka 폴더를 엽니다...
if exist "dist_nuitka" start "" "dist_nuitka"
pause
