import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applySchema, bootstrap, get, post } from './_harness.mjs';

const appJs = fs.readFileSync(path.resolve('src/app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
const phase2Js = fs.readFileSync(path.resolve('public/phase2.js'), 'utf8');

test('src/app.js에는 중복 없는 단일 GET /api/equip-timeline 라우트만 존재한다', () => {
  const matches = appJs.match(/api\.get\(['"]\/equip-timeline['"]/g) || [];
  assert.equal(matches.length, 1);
});

test('ingest 및 /api/sub-characters는 (레벨 10 이상 또는 아데나 1,000 이상)·계정당 최대 10캐릭만 유지하고 party_name을 저장한다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session, uploadToken } = await bootstrap(sqlite);

  const subs = [
    { account_label: '계정1', character_name: '저렙캐', level: 8, server_name: '데포로쥬' },
    { account_label: '계정1', character_name: '부캐1', level: 10, server_name: '데포로쥬' },
    { account_label: '계정1', character_name: '부캐2', level: 20, server_name: '데포로쥬' },
    { account_label: '계정1', character_name: '부캐3', level: 30, server_name: '데포로쥬' },
    { account_label: '계정1', character_name: '부캐4', level: 40, server_name: '데포로쥬' },
    { account_label: '계정1', character_name: '부캐5', level: 50, server_name: '데포로쥬' },
    { account_label: '계정1', character_name: '부캐6', level: 60, server_name: '데포로쥬', is_active: true },
    { account_label: '계정1', character_name: '저렙가난', level: 9, adena: 154, server_name: '데포로쥬' },
    { account_label: '계정1', character_name: '저렙부자', level: 7, adena: 1000, server_name: '켄라우헬' },
    // 계정3: 12캐릭 모두 기준 충족 → 10캐릭까지만 유지
    ...Array.from({ length: 12 }, (_, i) => ({ account_label: '계정3', character_name: `다수${i}`, level: 10 + i, server_name: '데포로쥬' })),
  ];

  const res = await post(app, '/api/ingest', uploadToken, {
    characters: [
      {
        account_label: '계정1',
        character_name: '본캐A',
        server_name: '데포로쥬',
        party_name: '혈맹파티1',
        level: 52,
        exp_percent: 45.0,
        percent_per_hour: 1.5,
      },
      {
        account_label: '계정2',
        character_name: '본캐A',
        server_name: '데포로쥬',
        party_name: '혈맹파티2',
        level: 48,
        exp_percent: 12.0,
        percent_per_hour: 0.8,
      },
    ],
    sub_characters: subs,
  });
  assert.equal(res.status, 200);

  const subRes = await (await get(app, '/api/sub-characters', session)).json();
  const acc1 = subRes.sub_characters.filter((s) => s.account_label === '계정1');
  const acc3 = subRes.sub_characters.filter((s) => s.account_label === '계정3');
  assert.equal(acc1.length, 7); // 부캐1~6(레벨 10+) + 저렙부자(아데나 1,000)
  assert.ok(acc1.every((s) => Number(s.level) >= 10 || Number(s.adena) >= 1000));
  assert.ok(!acc1.some((s) => s.character_name === '저렙캐' || s.character_name === '저렙가난'));
  assert.ok(acc1.some((s) => s.character_name === '부캐6'));
  assert.ok(acc1.some((s) => s.character_name === '저렙부자'));
  assert.equal(acc3.length, 10);

  const recRes = await (await get(app, '/api/records', session)).json();
  const c1 = recRes.records.find((r) => r.account_label === '계정1');
  const c2 = recRes.records.find((r) => r.account_label === '계정2');
  assert.equal(c1.party_name, '혈맹파티1');
  assert.equal(c2.party_name, '혈맹파티2');

  // 동일 캐릭터명이어도 account_label에 따라 /api/prediction 분리 조회
  const pred2 = await (await get(app, `/api/prediction?character=${encodeURIComponent('본캐A')}&account_label=${encodeURIComponent('계정2')}&server_name=${encodeURIComponent('데포로쥬')}`, session)).json();
  assert.equal(pred2.account_label, '계정2');
  assert.equal(pred2.current.level, 48);
  assert.equal(pred2.latest_percent_per_hour, 0.8);
});

test('홈페이지 UI에는 무게 게이지가 없고 신기능(신선도/수지/통합검색/상세분석 연동)이 포함된다', () => {
  assert.ok(!/weightPct/.test(indexHtml), '홈페이지 상세 모달에 weightPct가 남아 있으면 안 됨');
  assert.match(indexHtml, /id="syncHealthStrip"/);
  assert.match(indexHtml, /id="todayProfitCard"/);
  assert.match(indexHtml, /id="unifiedSearchCard"/);
  assert.match(indexHtml, /id="unifiedItemSearch"/);
  assert.match(indexHtml, /상세 분석에서 전체 보기/);
  assert.match(phase2Js, /Lv\.10\+ 또는 아데나 1,000\+ · 최대 10캐릭/);

  assert.match(phase2Js, /data-tab="candles"/);
  assert.match(phase2Js, /selectCharacter:/);
  assert.match(phase2Js, /predTargetDelta/);
  assert.match(phase2Js, /data-tab="battle"/);
  assert.match(phase2Js, /battleArenaPlaceholder/);
  assert.match(phase2Js, /\/api\/character-analytics\?character=\$\{encodeURIComponent\(_selectedChar\)\}&days=\$\{(?:fetchDays|_candleDays)\}\$\{buildIdentityQuery\(\)\}/);
  assert.match(phase2Js, /\/api\/prediction\?character=\$\{encodeURIComponent\(_selectedChar\)\}\$\{buildIdentityQuery\(\)\}/);
});

test('기존 schema_version 21 DB에서 party_name 컬럼이 없어도 v22 자동 마이그레이션 후 /api/ingest 200 성공한다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  sqlite.exec('ALTER TABLE character_records DROP COLUMN party_name;');
  sqlite.exec("INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', '21');");

  const { app, uploadToken } = await bootstrap(sqlite);
  const res = await post(app, '/api/ingest', uploadToken, {
    characters: [
      {
        account_label: '계정1',
        character_name: '로그인캐릭',
        server_name: '데포로쥬',
        party_name: '자동파티',
        level: 50,
        monitor_state: 'normal',
      },
    ],
  });
  assert.equal(res.status, 200);
  const ver = sqlite.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  assert.equal(ver?.value, '23');
});

test('옛 모양의 sub_characters 테이블이어도 ingest 가 부캐를 실제로 저장하고, 저장 실패는 응답으로 알려준다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  // 운영 DB 사고 재현: adena/character_id 등의 컬럼과 UNIQUE 가 없는 예전 테이블
  sqlite.exec('DROP TABLE sub_characters;');
  sqlite.exec(`CREATE TABLE sub_characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    account_label TEXT NOT NULL DEFAULT '계정1',
    character_name TEXT NOT NULL DEFAULT '',
    server_name TEXT NOT NULL DEFAULT '',
    character_class TEXT NOT NULL DEFAULT '',
    level INTEGER,
    location TEXT NOT NULL DEFAULT '',
    login_time TEXT NOT NULL DEFAULT '',
    logout_time TEXT NOT NULL DEFAULT '',
    is_online INTEGER,
    is_active INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );`);

  const { app, session, uploadToken } = await bootstrap(sqlite);
  const chars = [{ account_label: '계정1', character_name: '본캐A', server_name: '데포로쥬', level: 52 }];
  const res = await post(app, '/api/ingest', uploadToken, {
    characters: chars,
    sub_characters: [
      { account_label: '계정1', character_id: 'c-1', character_name: '그림자신전', level: 11, adena: 107, server_name: '아덴' },
      { account_label: '계정2', character_id: 'c-2', character_name: '지휘부', level: 30, adena: 5000, server_name: '데포로쥬' },
    ],
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.saved.sub_characters, 2); // 실제로 저장된 개수
  assert.equal(body.saved.sub_characters_failed, undefined);
  const subRes = await (await get(app, '/api/sub-characters', session)).json();
  assert.equal(subRes.sub_characters.length, 2);
  const idx = sqlite.prepare("PRAGMA index_list('sub_characters')").all();
  assert.ok(idx.some((i) => Number(i.unique) === 1), 'ON CONFLICT 대상 UNIQUE 가 보장되어야 한다');

  // 저장 자체가 막히면 '성공 N건'으로 가려지지 않고 실패 건수/사유가 응답에 나온다
  sqlite.exec("CREATE TRIGGER block_sub_insert BEFORE INSERT ON sub_characters BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
  const res2 = await post(app, '/api/ingest', uploadToken, {
    characters: chars,
    sub_characters: [{ account_label: '계정1', character_id: 'c-3', character_name: '새부캐', level: 40, server_name: '데포로쥬' }],
  });
  assert.equal(res2.status, 200);
  const body2 = await res2.json();
  assert.equal(body2.saved.sub_characters, 0);
  assert.ok(body2.saved.sub_characters_failed >= 1);
  assert.ok(String(body2.saved.sub_characters_error || '').length > 0);
});

