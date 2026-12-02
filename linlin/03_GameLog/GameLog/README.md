# GameLog 공통 엔진

보급형과 고급형이 함께 사용하는 단일 GameLog 엔진입니다.

## 주요 파일

- `app.py`: PlayNC 수집기, 로컬 API, 대시보드 서버
- `process_manager.py`: 보급형·고급형·관리창 공통 계정 워커 실행/종료 관리
- `homepage_sync.py`: 홈페이지 증분 동기화
- `plaync_parser.py`: PlayNC API 응답 파싱
- `retention.py`: 로컬 기록 보존 정책
- `web/index.html`: 로컬 대시보드

## 계정별 자원

| 계정 | 포트 | Chrome 프로필 | SQLite |
|---|---:|---|---|
| 계정1 · 기존 계정 | 8765 | `chrome-profile` | `gamelog.sqlite3` |
| 계정2 | 8766 | `chrome-profile-2` | `gamelog-account2.sqlite3` |

모든 개인 데이터는 `%LOCALAPPDATA%\\GameLogLocal` 아래에 저장됩니다.

## 실행

- `run.bat`: 공통 GameLog 계정 관리창
- `install.bat`: Playwright 등 공통 실행 의존성 설치

보급형과 고급형의 UI도 동일한 `process_manager.py`를 사용합니다. UI를 종료해도 독립 GameLog 워커는 계속 실행되며, 수집기 자체를 멈출 때는 계정별 종료 기능을 사용하세요.

## 테스트

```bash
python -m unittest discover -s tests -v
```
