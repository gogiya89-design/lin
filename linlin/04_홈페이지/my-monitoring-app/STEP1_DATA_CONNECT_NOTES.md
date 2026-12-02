# 1단계: 서버 ↔ PC 데이터 연결 (스키마 v12)

PC(LinMonitor_v9 / GameLog)가 이미 보내고 있던 PlayNC 데이터를 서버가 저장하도록 맞춘 작업입니다.
화면(UI)은 바꾸지 않았고, 2단계(캐릭터 상태창·장비 화면)에서 이 데이터를 사용합니다.

## 바뀐 것
- `character_records`에 컬럼 추가: character_id, guild_name, gender_name, current_location, is_online,
  login_time, logout_time, now_hp, now_mp, align, align_point
- `sub_characters` 테이블 신규 (본캐/부캐/쫄법 계정의 전체 캐릭터 목록) + `GET /api/sub-characters`
- `POST /api/ingest`가 `sub_characters` 배열을 저장하고, 응답 `saved.sub_characters`에 건수를 돌려줍니다.
- 장비 이력(`equip_history`): 같은 시각 재전송, 직전과 내용이 같은 스냅샷은 저장하지 않습니다.
  (PC 프로그램을 재시작하면 최근 이력을 다시 보내기 때문에 서버에서도 걸러야 합니다)
- 장비 스냅샷이 8000자를 넘으면 아이콘 URL부터 줄여서 항상 읽을 수 있는 JSON으로 저장합니다.
  (예전에는 중간에서 잘려 화면에서 파싱이 깨질 수 있었습니다)
- `GET /api/equip-timeline`이 문자열 목록과 객체형(이름/강화/축복) 스냅샷을 모두 비교합니다.
- `GET /api/compare`에 접속 상태, 혈맹, 위치, 현재 HP/MP, 성향, 6스탯을 추가했습니다.

## 저장 규칙
- 혈맹·위치·로그인/로그아웃 시각·성향·character_id가 빈 값으로 오면 기존 값을 유지합니다.
  (그래서 혈맹을 탈퇴해도 서버에는 이전 혈맹이 남습니다. 필요하면 나중에 별도 처리)
- 접속 여부, 현재 HP/MP, 성향 점수가 null(모름)로 오면 기존 값을 유지하고, 실제 true/false·숫자가 오면 갱신합니다.
- 접속 여부는 PC가 10분마다 보내는 값입니다. 화면에서는 `updated_at`(마지막 갱신)과 함께 보여줘야 합니다.
- 부캐 목록에서 빠진 캐릭터는 3일 넘게 갱신이 없을 때만 지웁니다. 수집이 한두 번 빠져도 바로 사라지지 않습니다.
- `GET /api/sub-characters`는 본인 것만 반환하고, 마스터만 `?user_id=`로 다른 단원 것을 볼 수 있습니다.

## 업그레이드
- 로컬: 파일을 덮어쓰고 `node server.js`로 다시 시작하면 첫 요청에서 자동으로 v12가 됩니다.
- Cloudflare: 배포 후 첫 API 요청에서 같은 방식으로 자동 마이그레이션됩니다. 기존 DB의 데이터는 지우지 않으며,
  이미 일부 컬럼이 있는 DB에서 다시 실행해도 안전합니다(없는 것만 추가).
- 스키마 번호를 11이 아닌 12로 둔 이유: 이전에 다른 코드로 v11을 적용한 DB가 있어도 부족한 부분을 한 번 더 보강하기 위해서입니다.

## 테스트
`npm install` 후 `npm test` (Node 22 이상). 신규 설치, v9 DB 업그레이드, ingest 저장/보존, 부캐 정리,
장비 이력 중복 방지, 권한을 확인합니다.

## 알려진 공백
- `VISUALIZATION_UPDATE_NOTES.md`에 적힌 v10 기능(사냥 세션 축약 보관, 히트맵 장기 보관, 고급 감시 일 요약)은
  이 서버 코드에 없습니다. 1단계에서는 복원하지 않았습니다.
- `advanced_monitor`, `extended` 필드는 PC가 보내지만 서버는 아직 저장하지 않습니다(고급형 부분이라 보류).
