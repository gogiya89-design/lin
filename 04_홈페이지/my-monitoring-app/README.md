# 서커스단장의 린클세계 (Cloudflare Workers + D1 비공개 서버)

비공개 회원제(서커스단장 승인제), 공지사항(영구 보관), 자유게시판(30일 후 글·댓글 자동 삭제), 마스터 전체 기록 열람/수정 및 PC 수집기 요약 연동 API를 제공하는 서버입니다.

## 로컬 및 AI Studio 실행 (Node.js 22)
- `npm install`
- `npm run dev` (포트 `3000`, `node:sqlite` 기반 로컬 DB 자동 초기화)

## Cloudflare Workers + D1 무료 배포 순서

1. **D1 데이터베이스 생성**
   ```bash
   npx wrangler login
   npx wrangler d1 create circus-db
   ```
   출력된 `database_id` 값을 `wrangler.toml`의 `REPLACE_WITH_YOUR_D1_DATABASE_ID` 자리에 넣습니다.

2. **테이블 생성 (`schema.sql` 적용)**
   ```bash
   npx wrangler d1 execute circus-db --remote --file=./schema.sql
   ```

3. **(선택) 마스터 계정 환경변수 고정**
   Cloudflare 대시보드 또는 Wrangler Secret으로 등록하면 첫 접속 설정 없이 바로 로그인할 수 있습니다. (설정하지 않으면 첫 접속 화면에서 마스터 계정을 직접 생성합니다.)
   ```bash
   npx wrangler secret put MASTER_USERNAME
   npx wrangler secret put MASTER_PASSWORD
   ```

4. **배포**
   ```bash
   npx wrangler deploy
   ```

## PC 통합 프로그램 연동 API (`POST /api/ingest`)
- Header: `Authorization: Bearer <웹에서 발급된 개인 업로드 토큰>`
- Body (JSON):
  ```json
  {
    "character_name": "데포로쥬기사",
    "server_name": "데포로쥬",
    "level": 44,
    "exp_total": 152400000,
    "exp_percent": 18.42,
    "total_adena": 14800000,
    "hunt_location": "말하는 섬 북쪽",
    "exp_per_hour": 3100000,
    "summary_memo": "사냥 요약"
  }
  ```


## 외부 알림 연동 (Discord / Telegram)

Discord Webhook 및 Telegram Bot Token / Chat ID는 D1에 일반 JSON 문자열로 저장됩니다 (암호화 저장하지 않음). 마이페이지에서 연동 정보를 최초 등록 후 24시간 동안 변경할 수 없도록 제한합니다. 화면 보기 설정(자동/항상 PC/항상 모바일)은 브라우저에 저장되며 자동이 기본값입니다.
