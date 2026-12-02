# 정리 및 업데이트 보고서

## 유지한 핵심 파일
- LinMonitor_v9.py / LinMonitor_v9.spec / BUILD_EXE_v9.bat
- GameLog/app.py / plaync_parser.py / retention.py / web/index.html
- GameLog/launcher.py, run/install 스크립트, requirements.txt
- 기존 GameLog 테스트와 펫 감지 관련 설명

## 반영한 업데이트
- GameLog/app.py와 plaync_parser.py를 2026-12-02 최신 GameLog 수집기 버전으로 갱신
- 아이템 템플릿 ID(item_id)와 개별 인스턴스 ID(instance_id) 보존
- 인벤토리/창고 전체 스캔 스냅샷을 사용하고 페이지 누락 방지
- LinMonitor 홈페이지 payload의 인벤토리/창고 60개·11KB 제한 제거
- 완료된 빈 스캔만 빈 배열로 전송해 서버 목록을 비우도록 처리
- 계정 2의 독립 GameLog 실행기 표시명을 쫄군주로 정리
- v9 실행 BAT와 설치 BAT를 현재 파일명에 맞게 교체

## 정리한 불필요 파일
- GameLog/__pycache__ 및 .pyc
- 빈 GameLog/python 파일
- 실행 중 생성된 linmonitor_error.log
- 비어 있던 pet_debug 폴더
- 구형 RUN_LinMonitor_v8.bat / INSTALL_REQUIREMENTS_v8.bat
- 사용하지 않는 GameLog/homepage_sync.py 레거시 수동 업로더와 그 전용 테스트
- 진단 스크립트는 삭제하지 않고 tools/diag_capture.py로 이동

## 보안 처리
- 설정 파일에 포함되어 있던 홈페이지 업로드 토큰을 비우고 자동 전송을 껐습니다.
- 소스 ZIP에는 토큰을 저장하지 않습니다. 홈페이지에서 새 토큰을 발급받아 프로그램 설정 화면에 다시 입력해야 합니다.
- 모니터링 영역, 창 연결 정보, 사용자 설정은 유지했습니다. 홈페이지 토큰만 제거하고 자동 전송을 껐습니다.

## 검증
- Python 주요 파일 구문 검사 통과
- GameLog 테스트 13개 통과
- 아이템 135개 전체 직렬화 및 ID 보존 테스트 통과
- 테스트 중 SQLite ResourceWarning이 출력되지만 테스트 결과는 모두 통과했습니다.

## 아직 하지 않은 구조 변경
이 ZIP은 현재 LinMonitor 폴더 안에 GameLog가 있는 기존 실행 구조를 유지합니다.
다음 통합 단계에서 GameLog를 보급형/고급형 바깥의 공통 폴더로 이동하고 LinMonitor의 경로 탐색 및 실행 관리를 함께 수정해야 합니다. 이번 정리에서 폴더를 먼저 옮기면 기존 실행기가 GameLog를 찾지 못하므로 아직 이동하지 않았습니다.
