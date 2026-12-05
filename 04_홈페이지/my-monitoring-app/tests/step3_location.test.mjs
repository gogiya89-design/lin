// 3단계(위치 = 사냥터) 검증: npm test
// PlayNC가 준 위치를 그대로 사냥터로 집계하고, 시간당 경험치는 %/h 로만 다룬다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applySchema, bootstrap, get, post } from './_harness.mjs';

const session = (extra) => ({
  character_name: '엘프1', account_label: '본캐', server_name: '데포로쥬',
  started_at: '2026-11-30T10:00:00.000Z', ended_at: '2026-11-30T11:00:00.000Z',
  duration_minutes: 60, exp_gain_percent: 3.0, exp_per_hour: 3.0, adena_gain: 100000,
  hunt_location: '글루디오 7층', ...extra,
});
const recent = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString();

async function setup() {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const ctx = await bootstrap(sqlite);
  return { sqlite, ...ctx };
}
const compare = async (app, token) => (await (await get(app, '/api/hunt-compare?days=30', token)).json()).locations;

test('위치는 받은 값 그대로 사냥터가 되고, 공백만 다른 같은 장소는 하나로 모인다', async () => {
  const { app, session: tok, uploadToken } = await setup();
  const res = await post(app, '/api/ingest', uploadToken, {
    hunt_sessions: [
      session({ started_at: recent(500), hunt_location: '글루디오 7층' }),
      session({ started_at: recent(400), hunt_location: '  글루디오   7층 ' }),
      session({ started_at: recent(300), hunt_location: '타락한 축복의 땅의 겨울' }),
      session({ started_at: recent(200), hunt_location: '' }),
    ],
  });
  assert.equal(res.status, 200);
  const locs = await compare(app, tok);
  const byName = Object.fromEntries(locs.map((l) => [l.location, l]));
  assert.equal(byName['글루디오 7층'].sessions, 2, '공백이 달라도 같은 사냥터');
  assert.ok(byName['타락한 축복의 땅의 겨울']);
  assert.ok(byName['사냥터 미지정'], '위치가 비어 있으면 미지정으로 따로 집계');
  assert.equal(locs.length, 3);
});

test('사냥 구간이 진행되며 위치가 갱신되어도 같은 구간으로 합쳐진다', async () => {
  const { sqlite, app, uploadToken } = await setup();
  const start = recent(120);
  await post(app, '/api/ingest', uploadToken, { hunt_sessions: [session({ started_at: start, hunt_location: '글루디오 6층', duration_minutes: 20 })] });
  await post(app, '/api/ingest', uploadToken, { hunt_sessions: [session({ started_at: start, hunt_location: '글루디오 7층', duration_minutes: 50 })] });
  const rows = sqlite.prepare('SELECT hunt_location, duration_minutes FROM hunt_sessions').all();
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0] }, { hunt_location: '글루디오 7층', duration_minutes: 50 });
});

test('시간당 값은 구간 길이를 반영하고, 값이 없는 구간은 분모에서도 뺀다', async () => {
  const { app, session: tok, uploadToken } = await setup();
  await post(app, '/api/ingest', uploadToken, {
    hunt_sessions: [
      session({ started_at: recent(900), duration_minutes: 60, exp_gain_percent: 3.0, adena_gain: 100000 }),
      session({ started_at: recent(700), duration_minutes: 30, exp_gain_percent: 0.6, adena_gain: null }),
      // 사냥 중 레벨업: 퍼센트 계산 불가(null) -> 경험치 계산에서 제외, 시간 합계에는 포함
      session({ started_at: recent(500), duration_minutes: 120, exp_gain_percent: null, adena_gain: null }),
    ],
  });
  const [loc] = await compare(app, tok);
  assert.equal(loc.sessions, 3);
  assert.equal(loc.total_hours, 3.5);
  // (3.0 + 0.6)% / 1.5h = 2.4%/h  (구간별 비율의 단순 평균이면 2.1 이 되어 틀림)
  assert.equal(loc.exp_percent_per_hour, 2.4);
  // 아데나 100000 / 1h (아데나 값이 있는 구간 60분만)
  assert.equal(loc.avg_adena_per_hour, 100000);
});

test('원시 경험치(예: 12000/h)는 %/h 로 저장하지 않는다', async () => {
  const { sqlite, app, uploadToken } = await setup();
  await post(app, '/api/ingest', uploadToken, {
    characters: [{ character_name: '엘프1', account_label: '본캐', is_main: true, level: 44, exp_per_hour: 12000 }],
    hunt_sessions: [session({ exp_per_hour: 12000 })],
  });
  assert.equal(sqlite.prepare('SELECT exp_per_hour FROM character_records').get().exp_per_hour, null);
  assert.equal(sqlite.prepare('SELECT exp_per_hour FROM hunt_sessions').get().exp_per_hour, null);

  await post(app, '/api/ingest', uploadToken, {
    characters: [{ character_name: '엘프1', account_label: '본캐', is_main: true, level: 44, exp_per_hour: 1.25 }],
  });
  assert.equal(sqlite.prepare('SELECT exp_per_hour FROM character_records').get().exp_per_hour, 1.25);
});

test('장비 아이콘 주소는 저장하지 않는다', async () => {
  const { sqlite, app, uploadToken } = await setup();
  const items = [{ name: '+6 요정족 활', enchant: 6, bless: '축복', body_part: '무기', image_url: 'https://assets.plaync.com/items/elven_bow.png', icon_url: 'https://assets.plaync.com/x.png' }];
  await post(app, '/api/ingest', uploadToken, {
    characters: [{ character_name: '엘프1', account_label: '본캐', is_main: true, level: 44, equip_snapshot: JSON.stringify(items) }],
    equip_history: [{ character_name: '엘프1', captured_at: '2026-11-30 10:00:00', enhance_sum: 6, items }],
  });
  const snap = sqlite.prepare('SELECT equip_snapshot FROM character_records').get().equip_snapshot;
  const hist = sqlite.prepare('SELECT snapshot_json FROM equip_snapshots_history').get().snapshot_json;
  for (const text of [snap, hist]) {
    assert.ok(!/image_url|icon_url|plaync\.com/.test(text), '아이콘 주소가 남아 있음: ' + text);
    assert.equal(JSON.parse(text)[0].name, '+6 요정족 활');
    assert.equal(JSON.parse(text)[0].bless, '축복');
  }
});
