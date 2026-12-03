# 6단계: 홈페이지 캐릭터 상세 조회 연결

캐릭터 상세 조회의 모든 이력은 `user_id + account_label + server_name + character_name` 범위를 유지해야 한다.

- 성장/사냥 표본: `/api/character-analytics`
- 장비 변경/강화 이력: `/api/equip-timeline`
- 마스터가 타 사용자 데이터를 볼 때만 `user_id`를 허용하며, 일반 사용자의 임의 `user_id`는 무시한다.
- 서버명이 비어 있으면 빈 서버명에 저장된 데이터만 조회한다. 다른 서버를 와일드카드로 합치지 않는다.
- 상세 모달의 장비 탭에서 최근 스냅샷과 추가/해제 항목, 강화 이벤트를 표시한다.
