import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { fileURLToPath } from 'node:url';
import { createApiRouter } from '../src/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const schemaPath = path.join(__dirname, '..', 'schema.sql');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const phase2 = fs.readFileSync(path.join(__dirname, '..', 'public', 'phase2.js'), 'utf8');

function createNodeD1Adapter(sqliteDb) {
  return {
    prepare(sql) {
      const stmt = sqliteDb.prepare(sql);
      let bound = [];
      const runner = {
        bind(...params) {
          bound = params.map((p) =>
            p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p
          );
          return runner;
        },
        async first() {
          return stmt.get(...bound) ?? null;
        },
        async all() {
          return { results: stmt.all(...bound) };
        },
        async run() {
          const info = stmt.run(...bound);
          return {
            success: true,
            meta: {
              changes: Number(info.changes ?? 0),
              last_row_id: Number(info.lastInsertRowid ?? 0),
            },
          };
        },
      };
      return runner;
    },
    async exec(sql) {
      sqliteDb.exec(sql);
    },
    async batch(runners) {
      const results = [];
      sqliteDb.exec('BEGIN');
      try {
        for (const r of runners || []) {
          results.push(await r.run());
        }
        sqliteDb.exec('COMMIT');
        return results;
      } catch (err) {
        try {
          sqliteDb.exec('ROLLBACK');
        } catch {}
        throw err;
      }
    },
  };
}

function createTestServer() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(schemaPath, 'utf8'));
  const d1 = createNodeD1Adapter(sqlite);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('db', d1);
    c.set('env', {});
    await next();
  });
  app.route('/api', createApiRouter());
  return { app, sqlite, d1 };
}

async function reqJson(app, method, url, { body, headers = {}, ip = '198.51.100.1' } = {}) {
  const h = new Headers({
    'cf-connecting-ip': ip,
    ...headers,
  });
  let payload;
  if (body !== undefined) {
    h.set('Content-Type', 'application/json');
    payload = JSON.stringify(body);
  }
  const resp = await app.request(url, { method, headers: h, body: payload });
  const data = await resp.json().catch(() => ({}));
  return { status: resp.status, data };
}

test('일반 유저에게는 타인 캐릭터명을 단원명+계정 표기로 대체하고 위치·로그인/로그아웃·장비 제작자 닉네임을 제거하며 마스터에게는 원본을 공개한다', async () => {
  const { app, sqlite } = createTestServer();

  const masterSetup = await reqJson(app, 'POST', '/api/auth/setup', {
    body: {
      username: 'master1',
      nickname: '서커스단장',
      password: 'password123',
      passwordConfirm: 'password123',
    },
  });
  assert.equal(masterSetup.status, 200);
  const masterToken = masterSetup.data.token;
  const masterId = masterSetup.data.user.id;

  await reqJson(app, 'POST', '/api/admin/settings', {
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { signupApprovalRequired: false, rankingPublic: true },
  });

  const regA = await reqJson(app, 'POST', '/api/auth/register', {
    body: {
      username: 'user_a',
      nickname: '유저에이',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '서울',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  assert.equal(regA.status, 200);
  const loginA = await reqJson(app, 'POST', '/api/auth/login', {
    body: { username: 'user_a', password: 'password123' },
  });
  assert.equal(loginA.status, 200);
  const tokenA = loginA.data.token;
  const userAId = loginA.data.user.id;

  const regB = await reqJson(app, 'POST', '/api/auth/register', {
    body: {
      username: 'user_b',
      nickname: '유저비',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '부산',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  assert.equal(regB.status, 200);
  const loginB = await reqJson(app, 'POST', '/api/auth/login', {
    body: { username: 'user_b', password: 'password123' },
  });
  assert.equal(loginB.status, 200);
  const userBId = loginB.data.user.id;

  const equipB = JSON.stringify([
    { name: '+6 홍길동의 사냥꾼의 활', base_name: '홍길동의 사냥꾼의 활', enchant: 6 },
    { name: '외부제작자의 사냥꾼의 활', base_name: '외부제작자의 사냥꾼의 활' },
    { name: '+7 홍길동의 일본도', base_name: '홍길동의 일본도', enchant: 7 },
    { name: '+6 마족의 검', base_name: '마족의 검', enchant: 6 },
    { name: '사냥꾼의 활', base_name: '사냥꾼의 활' },
  ]);

  const insertChar = sqlite.prepare(
    `INSERT INTO character_records (
       user_id, character_id, character_name, account_label, is_main, server_name,
       level, exp_total, exp_percent, inven_adena, warehouse_adena, total_adena, today_adena_gain,
       hunt_location, current_location, login_time, logout_time, character_created_at,
       equip_snapshot, equip_enhance_sum, is_hidden, updated_at
     ) VALUES (?, ?, ?, ?, 1, '데포로쥬', ?, ?, 50.0, 1000, 2000, 3000, 500000, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'))`
  );
  const idM = Number(insertChar.run(masterId, 'cid_m', '단장본캐', '계정1', 60, 900000, '용의 계곡', '용의 계곡', '2026-12-09T08:00:00Z', '2026-12-09T02:00:00Z', '2026-04-01', '[]', 30).lastInsertRowid);
  const idA = Number(insertChar.run(userAId, 'cid_a', '내전사캐릭', '계정1', 55, 700000, '기란 감옥', '기란 감옥', '2026-12-09T08:10:00Z', '2026-12-09T01:00:00Z', '2026-04-02', JSON.stringify([{ name: '+6 내전사캐릭의 일본도' }]), 20).lastInsertRowid);
  const idB = Number(insertChar.run(userBId, 'cid_b', '홍길동', '계정1', 52, 500000, '엘모어 격전지', '엘모어 격전지', '2026-12-09T08:52:00Z', '2026-12-09T02:25:00Z', '2026-04-05', equipB, 15).lastInsertRowid);
  sqlite.prepare(
    `INSERT INTO character_records (
       user_id, character_id, character_name, account_label, is_main, server_name,
       level, exp_total, exp_percent, inven_adena, warehouse_adena, total_adena,
       hunt_location, current_location, login_time, logout_time, character_created_at,
       equip_enhance_sum, is_hidden, updated_at
     ) VALUES (?, ?, ?, ?, 1, '데포로쥬', 48, 300000, 10.0, 500, 500, 1000, '화룡의 둥지', '화룡의 둥지', '2026-12-09T07:00:00Z', '2026-12-09T03:00:00Z', '2026-04-06', 10, 0, datetime('now'))`
  ).run(userBId, 'cid_b2', '기사', '계정2');

  // 1) 일반 유저(user_a)가 /api/rankings 조회
  const rankA = await reqJson(app, 'GET', '/api/rankings?sort=level', {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(rankA.status, 200);
  const byOwnerA = new Map();
  for (const e of rankA.data.entries) {
    if (!byOwnerA.has(e.user_id)) byOwnerA.set(e.user_id, []);
    byOwnerA.get(e.user_id).push(e);
  }
  const ownRowA = byOwnerA.get(userAId)[0];
  const masterRowForA = byOwnerA.get(masterId)[0];
  const bRowsForA = byOwnerA.get(userBId);

  // 본인 캐릭터는 원본 유지
  assert.equal(ownRowA.character_name, '내전사캐릭');
  assert.equal(ownRowA.character_name_masked, false);
  assert.equal(ownRowA.character_id, 'cid_a');
  assert.equal(ownRowA.character_created_at, '2026-04-02');
  assert.equal(ownRowA.total_adena, 3000);
  assert.equal(ownRowA.today_adena_gain, 500000);
  assert.equal(ownRowA.adena_distribution.acc1_name, '내전사캐릭');

  // 타인(마스터, 유저B)은 '단원명 계정1/2' 표기 + 위치/로그인/로그아웃/생성일/아데나/상세아이템분해 제거
  assert.equal(masterRowForA.character_name, '서커스단장 계정1');
  assert.equal(masterRowForA.character_name_masked, true);
  assert.equal(masterRowForA.character_id, '');
  assert.equal(masterRowForA.hunt_location, null);
  assert.equal(masterRowForA.current_location, '');
  assert.equal(masterRowForA.login_time, '');
  assert.equal(masterRowForA.logout_time, '');
  assert.equal(masterRowForA.character_created_at, '');
  assert.equal(masterRowForA.inven_adena, null);
  assert.equal(masterRowForA.warehouse_adena, null);
  assert.equal(masterRowForA.total_adena, null);
  assert.equal(masterRowForA.today_adena_gain, null);
  assert.equal(masterRowForA.adena_distribution, null);

  const bNamesForA = bRowsForA.map((x) => x.character_name).sort();
  assert.deepEqual(bNamesForA, ['유저비 계정1', '유저비 계정2']);
  const bRow1ForA = bRowsForA.find((x) => x.account_label === '계정1');
  assert.equal(bRow1ForA.adena_distribution, null);
  assert.equal(bRow1ForA.total_adena, null);
  assert.equal(bRow1ForA.today_adena_gain, null);
  assert.equal(bRow1ForA.character_created_at, '');
  assert.deepEqual(bRow1ForA.item_breakdown, []);
  assert.equal(bRow1ForA.hunt_location, null);
  assert.equal(bRow1ForA.current_location, '');
  assert.equal(bRow1ForA.login_time, '');
  assert.equal(bRow1ForA.logout_time, '');

  // 타인 장비에서 'xxx의 ' 제작자 닉네임 제거, 일반 '사냥꾼의 활'/'마족의 검' 유지
  const parsedEquipBForA = JSON.parse(bRow1ForA.equip_snapshot).map((it) => it.name);
  assert.deepEqual(parsedEquipBForA, [
    '+6 사냥꾼의 활',
    '사냥꾼의 활',
    '+7 일본도',
    '+6 마족의 검',
    '사냥꾼의 활',
  ]);

  // 2) 마스터가 /api/rankings 조회 -> 전체 캐릭터명, 생성일, 아데나 분포, 장비명 원본 노출
  const rankM = await reqJson(app, 'GET', '/api/rankings?sort=level', {
    headers: { Authorization: `Bearer ${masterToken}` },
  });
  assert.equal(rankM.status, 200);
  const allMasterNames = rankM.data.entries.map((x) => x.character_name);
  assert.ok(allMasterNames.includes('단장본캐'));
  assert.ok(allMasterNames.includes('내전사캐릭'));
  assert.ok(allMasterNames.includes('홍길동'));
  assert.ok(allMasterNames.includes('기사'));
  const bRowForMaster = rankM.data.entries.find((x) => x.character_name === '홍길동');
  assert.equal(bRowForMaster.character_created_at, '2026-04-05');
  assert.equal(bRowForMaster.today_adena_gain, 500000);
  assert.equal(bRowForMaster.adena_distribution.acc1_name, '홍길동');
  const parsedEquipBForMaster = JSON.parse(bRowForMaster.equip_snapshot).map((it) => it.name);
  assert.equal(parsedEquipBForMaster[0], '+6 홍길동의 사냥꾼의 활');

  // 3) /api/compare: 일반 유저는 본인만 원본, 타인은 단원명+계정 + 장비 닉네임/위치/생성일/아데나 제거; 마스터는 원본
  const cmpA = await reqJson(app, 'GET', `/api/compare?ids=${idM},${idA},${idB}`, {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(cmpA.status, 200);
  const cmpMapA = new Map(cmpA.data.characters.map((c) => [c.id, c]));
  assert.equal(cmpMapA.get(idA).character_name, '내전사캐릭');
  assert.equal(cmpMapA.get(idA).today_adena_gain, 500000);
  assert.equal(cmpMapA.get(idM).character_name, '서커스단장 계정1');
  assert.equal(cmpMapA.get(idB).character_name, '유저비 계정1');
  assert.equal(cmpMapA.get(idB).character_created_at, '');
  assert.equal(cmpMapA.get(idB).total_adena, null);
  assert.equal(cmpMapA.get(idB).today_adena_gain, null);
  assert.equal(cmpMapA.get(idB).hunt_location, null);
  assert.equal(cmpMapA.get(idB).current_location, '');
  assert.deepEqual(
    JSON.parse(cmpMapA.get(idB).equip_snapshot).map((it) => it.name),
    ['+6 사냥꾼의 활', '사냥꾼의 활', '+7 일본도', '+6 마족의 검', '사냥꾼의 활']
  );

  const cmpM = await reqJson(app, 'GET', `/api/compare?ids=${idM},${idA},${idB}`, {
    headers: { Authorization: `Bearer ${masterToken}` },
  });
  assert.equal(cmpM.status, 200);
  const cmpMapM = new Map(cmpM.data.characters.map((c) => [c.id, c.character_name]));
  assert.equal(cmpMapM.get(idA), '내전사캐릭');
  assert.equal(cmpMapM.get(idM), '단장본캐');
  assert.equal(cmpMapM.get(idB), '홍길동');

  // 4) /api/golden-goblin: 일반 유저는 본인만 원본, 타인은 단원명+계정; 마스터는 원본
  const gobA = await reqJson(app, 'GET', '/api/golden-goblin', {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(gobA.status, 200);
  const gobMapA = new Map(gobA.data.entries.map((c) => [c.user_id, c.character_name]));
  assert.equal(gobMapA.get(userAId), '내전사캐릭');
  assert.equal(gobMapA.get(masterId), '서커스단장 계정1');
  assert.equal(gobMapA.get(userBId), '유저비 계정1');

  const gobM = await reqJson(app, 'GET', '/api/golden-goblin', {
    headers: { Authorization: `Bearer ${masterToken}` },
  });
  assert.equal(gobM.status, 200);
  const gobMapM = new Map(gobM.data.entries.map((c) => [c.user_id, c.character_name]));
  assert.equal(gobMapM.get(userAId), '내전사캐릭');
  assert.equal(gobMapM.get(masterId), '단장본캐');
  assert.equal(gobMapM.get(userBId), '홍길동');

  // 5) 마스터 관리에서 '단원명만 공개(나머지 비공개)' 토글 시 일반 유저에게는 단원명 외 전부 비공개, 마스터는 정상 조회
  const deniedToggle = await reqJson(app, 'POST', '/api/admin/settings', {
    headers: { Authorization: `Bearer ${tokenA}` },
    body: { rankingMembersOnly: true },
  });
  assert.equal(deniedToggle.status, 403);

  const onPrivate = await reqJson(app, 'POST', '/api/admin/settings', {
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { rankingMembersOnly: true },
  });
  assert.equal(onPrivate.status, 200);
  assert.equal(onPrivate.data.rankingMembersOnly, true);

  const privRankA = await reqJson(app, 'GET', '/api/rankings?sort=level', {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(privRankA.status, 200);
  assert.equal(privRankA.data.rankingMembersOnly, true);
  assert.equal(privRankA.data.detailsPrivate, true);
  assert.equal(privRankA.data.entries.length, 3);
  assert.deepEqual(
    privRankA.data.entries.map((e) => e.nickname),
    ['서커스단장', '유저비', '유저에이']
  );
  for (const row of privRankA.data.entries) {
    assert.equal(row.details_private, true);
    assert.equal(row.character_name, null);
    assert.equal(row.level, null);
    assert.equal(row.points, null);
    assert.equal(row.helmet_level, null);
    assert.equal(row.server_name, null);
    assert.equal(row.updated_at, null);
    assert.equal(row.equip_snapshot, '');
  }

  // 마스터에게는 비공개 모드 중에도 전체 랭킹과 캐릭터명이 정상 노출
  const privRankM = await reqJson(app, 'GET', '/api/rankings?sort=level', {
    headers: { Authorization: `Bearer ${masterToken}` },
  });
  assert.equal(privRankM.status, 200);
  assert.equal(privRankM.data.rankingMembersOnly, true);
  assert.equal(privRankM.data.detailsPrivate, false);
  assert.ok(privRankM.data.entries.some((x) => x.character_name === '홍길동' && x.level === 52));

  // 비공개 모드 중 /api/compare 타인 제외 & /api/golden-goblin 단원명 외 비공개
  const privCmpA = await reqJson(app, 'GET', `/api/compare?ids=${idM},${idA},${idB}`, {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(privCmpA.status, 200);
  assert.deepEqual(privCmpA.data.characters.map((c) => c.id), [idA]);

  const privGobA = await reqJson(app, 'GET', '/api/golden-goblin', {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(privGobA.status, 200);
  assert.equal(privGobA.data.detailsPrivate, true);
  assert.ok(privGobA.data.entries.every((e) => e.details_private === true && e.score === null && e.character_name === ''));

  // 다시 정상 공개 전환
  const offPrivate = await reqJson(app, 'POST', '/api/admin/settings', {
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { rankingMembersOnly: false, rankingPublic: true },
  });
  assert.equal(offPrivate.status, 200);
  assert.equal(offPrivate.data.rankingMembersOnly, false);

  const restoredA = await reqJson(app, 'GET', '/api/rankings?sort=level', {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(restoredA.status, 200);
  assert.equal(restoredA.data.detailsPrivate, false);
  assert.ok(restoredA.data.entries.some((x) => x.character_name === '유저비 계정1'));

  sqlite.close();
});

test('프론트엔드 단원랭킹·상세프로필·나 vs 전투 UI는 위치·로그인/로그아웃·생성일·아데나분포를 숨기고 단원명+계정 표기 및 장비 닉네임 제거를 적용한다', () => {
  assert.match(html, /el\('th', \{ text: '서버' \}\)/);
  assert.doesNotMatch(html, /el\('th', \{ text: '서버 · 위치' \}\)/);
  assert.match(html, /const locLabel = e\.server_name \|\| '-';/);
  assert.match(html, /!isOtherPublic && r\.login_time/);
  assert.match(html, /!isOtherPublic && r\.logout_time/);
  assert.match(html, /!isOtherPublic && !hidePrivateIdentity && ageDays != null/);
  assert.match(html, /!isOtherPublic && !hidePrivateIdentity \? onBadge : ''/);
  assert.match(html, /!isOtherPublic && !hidePrivateIdentity \? buildCompactAdenaDistHtml\(\) : ''/);
  assert.doesNotMatch(html, /fmtSignedNum\(e\.today_adena_gain\)\}\s*아데나/);
  assert.match(html, /function formatMemberAccountCharLabel\(/);
  assert.match(html, /function stripCrafterNamePrefix\(/);
  assert.match(html, /hidePrivateIdentity \? stripCrafterNamePrefix\(it\.name, r\) : it\.name/);
  assert.match(html, /id="adminRankingPrivacyBar"/);
  assert.match(html, /data-ranking-members-only="true"/);
  assert.match(html, /const detailsPrivateForViewer =/);
  assert.match(html, /🔒 비공개/);

  assert.match(phase2, /function formatMemberAccountCharLabelP2\(/);
  assert.match(phase2, /function stripCrafterNamePrefixP2\(/);
  assert.match(phase2, /isMaskedBattleChar\(c, isMasterEff, curUid, isMe\)/);
  assert.match(phase2, /stripCrafterNamePrefixP2\(it\.name, c\)/);
  assert.match(phase2, /e\.details_private/);
});
