// 1단계(데이터 연결) 검증: npm test
// PC(LinMonitor_v9 / homepage_sync)가 보내는 payload를 서버가 빠짐없이 저장하고,
// 기존(v9) DB를 데이터 손실 없이 v12로 올리는지 확인한다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applySchema, bootstrap, cols, get, makeApp, NEW_COLS, post } from './_harness.mjs';

const SUBS = [
  { account_label: '본캐', character_id: 'c-1', character_name: '엘프1', server_name: '데포로쥬', character_class: '요정', gender_name: '여', guild_name: '서커스', level: 44, exp_total: 1000, adena: 5000000, location: '글루디오 던전 4층', login_time: '2026-11-30 10:00', logout_time: '2026-11-30 08:00', is_online: true, is_active: true },
  { account_label: '본캐', character_id: 'c-2', character_name: '창고캐', server_name: '데포로쥬', character_class: '군주', level: 12, adena: 100, location: '기란 마을', is_online: false, is_active: false },
  { account_label: '쫄법', character_id: 'c-3', character_name: '쫄법1', server_name: '데포로쥬', character_class: '마법사', level: 30, adena: 2000, is_online: false, is_active: true },
];
const charPayload = (extra = {}) => ({
  character_name: '엘프1', account_label: '본캐', is_main: true, server_name: '데포로쥬', level: 44,
  exp_total: 1000, exp_percent: 12.5, total_adena: 5000000, character_class: '요정',
  character_id: 'c-1', guild_name: '서커스', gender_name: '여', current_location: '글루디오 던전 4층',
  is_online: true, login_time: '2026-11-30 10:00', logout_time: '2026-11-30 08:00',
  now_hp: 398, max_hp: 356, now_mp: 120, max_mp: 150, align: '라우풀', align_point: 20000,
  stat_str: 12, stat_dex: 18, stat_int: 10, stat_con: 14, stat_wis: 9, stat_cha: 8,
  equip_snapshot: JSON.stringify([{ name: '+6 요정족 활', enchant: 6, bless: '축복', body_part: '무기', image_url: 'https://img/bow.png' }]),
  ...extra,
});

test('신규 설치: v12 스키마와 sub_characters 테이블이 만들어진다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app } = await bootstrap(sqlite);
  const ver = sqlite.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  assert.equal(ver.value, '12');
  for (const c of NEW_COLS) assert.ok(cols(sqlite, 'character_records').includes(c), `컬럼 누락: ${c}`);
  assert.ok(cols(sqlite, 'sub_characters').includes('adena'));
  assert.ok(app);
});

test('기존 v9 DB 업그레이드: 데이터 보존 + 컬럼/테이블 자동 추가', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  // v9 상태 재현: v12 컬럼/테이블 제거 + 버전 되돌림 + 기존 기록 1건
  for (const c of NEW_COLS) sqlite.exec(`ALTER TABLE character_records DROP COLUMN ${c}`);
  sqlite.exec('DROP TABLE sub_characters');
  sqlite.exec("INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', '9')");
  sqlite.exec("INSERT INTO users(id, username, nickname, password_hash, role, status, upload_token, agreed_at, created_at, updated_at) VALUES(1,'old','옛회원','x','user','active','tok-old-0123456789abcdefghij','2026-01-01','2026-01-01','2026-01-01')");
  sqlite.exec("INSERT INTO character_records(user_id, character_name, account_label, level, total_adena, updated_at) VALUES(1,'옛캐릭','본캐',40,777,'2026-01-01')");
  assert.ok(!cols(sqlite, 'character_records').includes('guild_name'));

  const app = makeApp(sqlite);
  await app.request('/api/auth/status'); // 첫 요청에서 자동 마이그레이션
  assert.equal(sqlite.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, '12');
  for (const c of NEW_COLS) assert.ok(cols(sqlite, 'character_records').includes(c), `컬럼 누락: ${c}`);
  const old = sqlite.prepare("SELECT level, total_adena FROM character_records WHERE character_name='옛캐릭'").get();
  assert.deepEqual({ ...old }, { level: 40, total_adena: 777 });
  assert.ok(cols(sqlite, 'sub_characters').includes('character_name'));
});

test('ingest: 확장 필드와 부캐 목록을 저장하고, 빈 값/누락값은 기존 값을 덮어쓰지 않는다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session, uploadToken } = await bootstrap(sqlite);

  let res = await post(app, '/api/ingest', uploadToken, { characters: [charPayload()], sub_characters: SUBS });
  let body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.saved.characters, 1);
  assert.equal(body.saved.sub_characters, 3);

  // 캐릭터 기록에 새 필드가 들어갔는지
  const rec = (await (await get(app, '/api/records', session)).json());
  const row = (rec.records || rec.items || rec)[0];
  assert.equal(row.guild_name, '서커스');
  assert.equal(row.current_location, '글루디오 던전 4층');
  assert.equal(row.is_online, 1);
  assert.equal(row.now_hp, 398);
  assert.equal(row.now_mp, 120);
  assert.equal(row.align_point, 20000);
  assert.equal(row.character_id, 'c-1');

  // 부캐 API: 접속 중인 캐릭터가 맨 위, 계정 합계 제공
  const sub = await (await get(app, '/api/sub-characters', session)).json();
  assert.equal(sub.count, 3);
  assert.equal(sub.sub_characters[0].character_name, '엘프1');
  assert.equal(sub.sub_characters[0].is_online, 1);
  assert.equal(sub.adena_sum, 5000000 + 100 + 2000);

  // 두 번째 전송: 위치/혈맹/HP/접속여부가 비어 있거나 모름(null)으로 와도 기존 값 유지
  res = await post(app, '/api/ingest', uploadToken, {
    characters: [charPayload({ guild_name: '', current_location: '', is_online: null, now_hp: null, now_mp: null, align: '', align_point: null, level: 45 })],
    sub_characters: SUBS.map((s) => ({ ...s, location: '', is_online: null, level: s.character_name === '엘프1' ? 45 : s.level })),
  });
  assert.equal(res.status, 200);
  const rec2 = await (await get(app, '/api/records', session)).json();
  const row2 = (rec2.records || rec2.items || rec2)[0];
  assert.equal(row2.level, 45);
  assert.equal(row2.guild_name, '서커스');
  assert.equal(row2.current_location, '글루디오 던전 4층');
  assert.equal(row2.is_online, 1);
  assert.equal(row2.now_hp, 398);
  assert.equal(row2.align, '라우풀');
  const sub2 = await (await get(app, '/api/sub-characters', session)).json();
  assert.equal(sub2.count, 3, '같은 캐릭터가 중복 저장되면 안 됨');
  assert.equal(sub2.sub_characters.find((s) => s.character_name === '엘프1').level, 45);
  assert.equal(sub2.sub_characters.find((s) => s.character_name === '창고캐').location, '기란 마을');

  // 접속 -> 오프라인으로 실제 변경되면 반영
  await post(app, '/api/ingest', uploadToken, { characters: [charPayload({ is_online: false })] });
  const rec3 = await (await get(app, '/api/records', session)).json();
  assert.equal((rec3.records || rec3.items || rec3)[0].is_online, 0);
});

test('부캐 정리: 오래 갱신되지 않은 캐릭터만 지우고 다른 계정은 건드리지 않는다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session, uploadToken } = await bootstrap(sqlite);
  await post(app, '/api/ingest', uploadToken, { sub_characters: SUBS });
  const old = new Date(Date.now() - 5 * 86400000).toISOString();
  sqlite.prepare("UPDATE sub_characters SET updated_at = ? WHERE character_name IN ('창고캐', '쫄법1')").run(old);
  // 본캐 계정 목록만 다시 전송(창고캐 누락) -> 창고캐는 5일 미갱신이라 삭제, 쫄법 계정은 이번에 안 왔으니 그대로
  await post(app, '/api/ingest', uploadToken, { sub_characters: [SUBS[0]] });
  const names = (await (await get(app, '/api/sub-characters', session)).json()).sub_characters.map((s) => s.character_name).sort();
  assert.deepEqual(names, ['쫄법1', '엘프1'].sort());
});

test('장비 이력: 재전송 중복 방지 + 객체형 스냅샷 타임라인 비교 + 긴 스냅샷도 유효한 JSON', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session, uploadToken } = await bootstrap(sqlite);
  const snap = (items) => JSON.stringify(items);
  const h1 = { character_name: '엘프1', captured_at: '2026-11-30 10:00:00', enhance_sum: 6, snapshot_json: snap([{ name: '요정족 활', enchant: 6, bless: '일반' }]) };
  const h2 = { character_name: '엘프1', captured_at: '2026-11-30 11:00:00', enhance_sum: 7, snapshot_json: snap([{ name: '요정족 활', enchant: 7, bless: '일반' }]) };

  let body = await (await post(app, '/api/ingest', uploadToken, { equip_history: [h2, h1] })).json();
  assert.equal(body.saved.equip_history, 2);
  body = await (await post(app, '/api/ingest', uploadToken, { equip_history: [h1, h2] })).json();
  assert.equal(body.saved.equip_history, 0, 'PC 재시작 후 같은 이력을 다시 보내도 중복 저장되면 안 됨');
  // 시각만 다르고 내용이 직전과 같은 스냅샷도 저장하지 않음
  body = await (await post(app, '/api/ingest', uploadToken, { equip_history: [{ ...h2, captured_at: '2026-11-30 12:00:00' }] })).json();
  assert.equal(body.saved.equip_history, 0);

  const tl = await (await get(app, '/api/equip-timeline?character=' + encodeURIComponent('엘프1'), session)).json();
  const text = JSON.stringify(tl);
  assert.ok(text.includes('+7 요정족 활'), '객체형 장비가 사람이 읽는 이름으로 비교되어야 함: ' + text.slice(0, 400));

  // 8000자를 넘는 장비 스냅샷은 아이콘 URL부터 줄여 항상 유효한 JSON으로 저장
  const big = Array.from({ length: 40 }, (_, i) => ({ name: `+${i % 9} 아주 긴 이름의 장비 ${i}`, enchant: i % 9, body_part: '무기', image_url: 'https://img.example/' + 'x'.repeat(250) + i }));
  assert.ok(JSON.stringify(big).length > 8000);
  await post(app, '/api/ingest', uploadToken, { characters: [charPayload({ equip_snapshot: JSON.stringify(big) })] });
  const stored = sqlite.prepare("SELECT equip_snapshot FROM character_records WHERE character_name = '엘프1'").get().equip_snapshot;
  assert.ok(stored.length <= 8000);
  assert.ok(Array.isArray(JSON.parse(stored)), '잘린 JSON이면 화면에서 읽을 수 없음');
});

test('다른 회원의 부캐는 일반 회원이 볼 수 없다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session, uploadToken } = await bootstrap(sqlite);
  await post(app, '/api/ingest', uploadToken, { sub_characters: SUBS });
  // 일반 회원 세션 직접 생성
  const { sha256Hex } = await import('../src/crypto.js');
  sqlite.exec("INSERT INTO users(id, username, nickname, password_hash, role, status, upload_token, agreed_at, created_at, updated_at) VALUES(50,'mem','회원','x','user','active','tok-mem-0123456789abcdefghijkl','2026-01-01','2026-01-01','2026-01-01')");
  const raw = 'm'.repeat(40);
  sqlite.prepare('INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES(?,?,?,?)').run(await sha256Hex(raw), 50, '2099-01-01T00:00:00.000Z', '2026-01-01');
  const mine = await (await get(app, '/api/sub-characters?user_id=1', raw)).json();
  assert.equal(mine.user_id, 50, '일반 회원은 user_id 파라미터를 써도 본인 것만');
  assert.equal(mine.count, 0);
  const master = await (await get(app, '/api/sub-characters?user_id=50', session)).json();
  assert.equal(master.user_id, 50);
});
