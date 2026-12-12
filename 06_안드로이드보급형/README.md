# 서커스단 모바일 보급형 (Android APK)

- **접근성 권한 불필요**: 앱 내부의 자체 WebView 브라우저로 `lineageclassic.plaync.com`에 로그인해 데이터를 수집합니다.
- **수동 1회 수집 + 선택적 자동 주기 수집**:
  - `지금 수집 · 전송`: 버튼 1회로 캐릭터·아데나·장비·인벤토리·일반창고·부캐를 즉시 수집해 홈페이지 `/api/ingest`로 전송합니다.
  - `자동 주기 수집`: Android 포그라운드 서비스로 10~60분 주기로 백그라운드 수집하며, PlayNC 세션 만료 시 즉시 재로그인 알림을 띄웁니다.
- **계정 분리 (계정1 ~ 계정6)**: 계정 슬롯 전환 시 PlayNC 쿠키를 슬롯별로 암호화 스냅샷 저장·복원합니다.

## APK 빌드 방법
1. GitHub 리포지토리의 **Actions → Build Android Standard APK** 워크플로우가 자동/수동 실행되면 `CircusStandard_Mobile_v1.0.0.apk` 아티팩트가 생성됩니다.
2. 또는 Android Studio에서 `06_안드로이드보급형` 폴더를 열어 **Build → Build APK(s)** 로 빌드할 수 있습니다.
3. 빌드된 `.apk` 파일(`CircusStandard_Mobile_v1.0.0.apk`)을 홈페이지 **마스터 관리 → 앱 릴리즈 관리**에서 `보급형 (CircusStandard)`으로 등록하면 **다운** 탭에 즉시 노출됩니다.
