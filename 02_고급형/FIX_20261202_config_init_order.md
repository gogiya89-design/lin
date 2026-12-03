# 2026-12-02 실행 오류 수정

## 증상

`AttributeError: 'LineageMonitorApp' object has no attribute 'config'`

## 원인

`LineageMonitorApp.__init__()`에서 `self.config` 기본값을 만들고 `load_config()`를 호출하기 전에 `_find_gamelog_dir()`를 호출했습니다. `_find_gamelog_dir()`는 `self.config.get(...)`을 읽으므로 초기화 순서가 잘못되어 있었습니다.

## 수정

- 초기화 초반에는 `self.gamelog_dir = ''`로 두도록 변경
- 기본 설정 딕셔너리 생성 및 `load_config()`가 끝난 직후 `_find_gamelog_dir()`를 호출
- `RUN_LinMonitor_v9.bat`에서 `pyw.exe` / `pythonw.exe`를 `where`로 찾아 전체 경로로 실행하도록 보강

## 확인 범위

Python 구문 검사와 초기화 순서 회귀 검사를 수행했습니다. 실제 Windows GUI, PlayNC 로그인, EXE 실행은 사용자 PC에서 확인해야 합니다.
