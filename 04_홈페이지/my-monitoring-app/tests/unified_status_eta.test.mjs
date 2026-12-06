import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { applySchema, bootstrap, get, post } from './_harness.mjs';

const html = fs.readFileSync(path.resolve('public/index.html'), 'utf8');

function extractLinStatus() {
  const start = html.indexOf('function isTownLocation(');
  const end = html.indexOf('window.LinStatus = {', start);
  const tail = html.indexOf('};', end) + 2;
  assert.ok(start > 0 && end > start);
  const snippet = html.slice(start, tail);
  const sandbox = {
    window: {},
    escHtml: (s) => String(s ?? ''),
    fmtNum: (v) => (v == null ? '-' : Math.round(Number(v)).toLocaleString('ko-KR')),
    Date,
    Number,
    Math,
    String,
    Boolean,
    Array,
    Set,
    Map,
  };
  vm.runInNewContext(snippet, sandbox);
  return sandbox.window.LinStatus;
}

test('통합 상태 판정(LinStatus)은 4단계 접속·확인 지연·사냥/휴식·오프라인 일관성을 유지한다', () => {
  const L = extractLinStatus();
  const NOW = Date.parse('2026-12-03T12:00:00.000Z');
  const ago = (m) => new Date(NOW - m * 60000).toISOString();

  // 접속 중 + 경험치 상승 + 사냥터 -> 사냥중
  const hunting = L.evaluateCharacterActivityState({
    character_name: '국민의힘',
    account_label: '계정1',
    server_name: '데포로쥬',
    is_online: 1,
    current_location: '용의 계곡',
    exp_per_hour: 12000,
    updated_at: ago(5),
  }, [], NOW);
  assert.equal(hunting.kind, 'online');
  assert.equal(hunting.activityKind, 'hunt');
  assert.match(hunting.locBadgeText, /^⚔ 사냥중 · 용의 계곡$/);

  // 접속 중 + 마을 -> 🏠 기란 마을 (중복 '마을/대기 ·' 없음)
  const town = L.evaluateCharacterActivityState({
    character_name: '국민의힘',
    is_online: 1,
    current_location: '기란 마을',
    exp_per_hour: 5000,
    updated_at: ago(3),
  }, [], NOW);
  assert.equal(town.kind, 'online');
  assert.equal(town.activityKind, 'rest');
  assert.equal(town.locBadgeText, '🏠 기란 마을');

  // 기본 30분 주기 기준 30분 경과 -> 여전히 online (30 + 15 = 45분 이내)
  const stillOnline = L.evaluateCharacterActivityState({
    character_name: '국민의힘',
    is_online: 1,
    current_location: '용의 계곡',
    exp_per_hour: 12000,
    updated_at: ago(30),
  }, [], NOW);
  assert.equal(stillOnline.kind, 'online');
  assert.equal(stillOnline.activityKind, 'hunt');

  // 45~75분 -> stale (확인 지연)
  const stale = L.evaluateCharacterActivityState({
    character_name: '국민의힘',
    is_online: 1,
    current_location: '용의 계곡',
    exp_per_hour: 12000,
    updated_at: ago(50),
  }, [], NOW);
  assert.equal(stale.kind, 'stale');
  assert.equal(stale.dotClass, 'is-stale');
  assert.equal(stale.onlineLabel, '확인 지연 (50분 전)');
  assert.doesNotMatch(stale.locBadgeText, /^⚔ 사냥중/);

  // 55분 초과 (확인 지연 + 30분) -> 오프라인 / 미수집 (회색)
  const uncollected = L.evaluateCharacterActivityState({
    character_name: '국민의힘',
    is_online: 1,
    current_location: '용의 계곡',
    exp_per_hour: 12000,
    updated_at: ago(686),
  }, [], NOW);
  assert.equal(uncollected.kind, 'offline');
  assert.equal(uncollected.isUncollected, true);
  assert.equal(uncollected.dotClass, 'is-off');
  assert.equal(uncollected.onlineLabel, '오프라인 / 미수집 (11시간 26분 전)');
  assert.equal(uncollected.locBadgeText, '📍 용의 계곡 (미수집)');

  // 오프라인 + 과거 사냥터 -> 미접속 (사냥중으로 표기 금지)
  const off = L.evaluateCharacterActivityState({
    character_name: '국민의힘',
    is_online: 0,
    current_location: '용의 계곡',
    exp_per_hour: 12000,
    updated_at: ago(3),
  }, [], NOW);
  assert.equal(off.kind, 'offline');
  assert.equal(off.locBadgeText, '📍 용의 계곡 (미접속)');
});

test('24시간 타임라인은 오프라인 표본을 사냥으로 칠하지 않고 과거 마을 체류도 주황색으로 구분한다', () => {
  const L = extractLinStatus();
  const NOW = Date.parse('2026-12-03T12:00:00.000Z');
  const hAgo = (h) => new Date(NOW - h * 3600_000 + 600_000).toISOString();

  const samples = [
    { captured_at: hAgo(4), is_online: 0, location: '용의 계곡' },
    { captured_at: hAgo(3), is_online: 1, location: '기란 마을' },
    { captured_at: hAgo(2), is_online: 1, location: '용의 계곡' },
  ];
  const slots = L.build24hActivitySlots(samples, [], null, NOW);
  assert.equal(slots.length, 24);
  assert.equal(slots[20].st, 'offline');
  assert.equal(slots[21].st, 'town');
  assert.equal(slots[22].st, 'hunt');
});

test('통합 ETA와 /api/prediction은 0% 일별 기록을 포함하고 기록 부족 시 today_exp_percent로 폴백한다', async () => {
  const L = extractLinStatus();
  const NOW = Date.parse('2026-12-03T12:00:00.000Z');

  // 0% 일별 기록 포함 평균: (0 + 4) / 2 = 2%/일 -> 잔여 50% -> 25일
  const eta1 = L.calcUnifiedEta([
    { character_name: '본캐A', account_label: '계정1', server_name: '데포로쥬', summary_date: '2026-12-01', exp_gain_percent: 0 },
    { character_name: '본캐A', account_label: '계정1', server_name: '데포로쥬', summary_date: '2026-12-02', exp_gain_percent: 4 },
  ], { character_name: '본캐A', account_label: '계정1', server_name: '데포로쥬', exp_percent: 50 }, 3, NOW);
  assert.equal(eta1.rate, 2);
  assert.equal(eta1.usedDays, 2);
  assert.equal(eta1.days, 25);

  // 일별 기록 없음 -> today_exp_percent(5%/일) 폴백
  const eta2 = L.calcUnifiedEta([], {
    character_name: '본캐A', account_label: '계정1', server_name: '데포로쥬', exp_percent: 50, today_exp_percent: 5,
  }, 3, NOW);
  assert.equal(eta2.rate, 5);
  assert.equal(eta2.isTodayFallback, true);
  assert.equal(eta2.days, 10);

  // 백엔드 /api/prediction 동일 동작 검증
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session, uploadToken } = await bootstrap(sqlite);
  const ingestRes = await post(app, '/api/ingest', uploadToken, {
    characters: [{
      account_label: '계정1',
      character_name: '본캐A',
      server_name: '데포로쥬',
      level: 50,
      exp_percent: 50.0,
      today_exp_percent: 5.0,
    }],
  });
  assert.equal(ingestRes.status, 200);

  const predToday = await (await get(app, '/api/prediction?character=' + encodeURIComponent('본캐A') + '&account_label=' + encodeURIComponent('계정1') + '&server_name=' + encodeURIComponent('데포로쥬'), session)).json();
  assert.equal(predToday.avg_3d, 5);
  assert.equal(predToday.eta_3d.days, 10);
  assert.equal(predToday.used_today_fallback, true);

  // 0% + 4% 일별 요약 추가 시 평균 2%/일 -> 25일
  await post(app, '/api/ingest', uploadToken, {
    characters: [{
      account_label: '계정1',
      character_name: '본캐A',
      server_name: '데포로쥬',
      level: 50,
      exp_percent: 50.0,
      today_exp_percent: 5.0,
    }],
    daily_summaries: [
      { character_name: '본캐A', account_label: '계정1', server_name: '데포로쥬', summary_date: '2026-12-01', exp_gain_percent: 0 },
      { character_name: '본캐A', account_label: '계정1', server_name: '데포로쥬', summary_date: '2026-12-02', exp_gain_percent: 4 },
    ],
  });
  const predDaily = await (await get(app, '/api/prediction?character=' + encodeURIComponent('본캐A') + '&account_label=' + encodeURIComponent('계정1') + '&server_name=' + encodeURIComponent('데포로쥬'), session)).json();
  assert.equal(predDaily.avg_3d, 2);
  assert.equal(predDaily.eta_3d.days, 25);
  assert.equal(predDaily.samples_used, 2);
  assert.equal(predDaily.used_today_fallback, false);
});
