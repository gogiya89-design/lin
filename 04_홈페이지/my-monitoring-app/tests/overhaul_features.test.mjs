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

test('ingest 및 /api/sub-characters는 레벨 10 이상·계정당 최대 5캐릭만 유지하고 party_name을 저장한다', async () => {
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
  assert.equal(subRes.sub_characters.length, 5);
  assert.ok(subRes.sub_characters.every((s) => Number(s.level) >= 10));
  assert.ok(!subRes.sub_characters.some((s) => s.character_name === '저렙캐'));
  assert.ok(subRes.sub_characters.some((s) => s.character_name === '부캐6'));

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
  assert.match(indexHtml, /Lv\.10\+ · 최대 5캐릭/);

  assert.match(phase2Js, /data-tab="assets"/);
  assert.match(phase2Js, /selectCharacter:/);
  assert.match(phase2Js, /predTargetDelta/);
  assert.match(phase2Js, /compareSelectBox/);
  assert.match(phase2Js, /\/api\/character-analytics\?character=\$\{encodeURIComponent\(_selectedChar\)\}&days=\$\{_candleDays\}\$\{buildIdentityQuery\(\)\}/);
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
  assert.equal(ver?.value, '22');
});

