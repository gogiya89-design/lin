import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applySchema, bootstrap, get, post } from './_harness.mjs';

async function anonGet(app, path) {
  return app.request(`http://localhost${path}`, { method: 'GET' });
}

async function anonPost(app, path, body = {}) {
  return app.request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('폐쇄형/오픈형 전환이 권한 검증과 비회원 읽기 전용 제한을 정확히 지킨다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session: masterSession, uploadToken } = await bootstrap(sqlite);

  // 테스트용 공지글, 캐릭터(공개/숨김) 생성
  const postRes = await post(app, '/api/posts', masterSession, {
    board_type: 'notice',
    title: '오픈형 테스트 공지',
    content: '공지 본문입니다.',
    pinned: true,
  });
  assert.equal(postRes.status, 200);
  const postId = (await postRes.json()).id;

  const ingestRes = await post(app, '/api/ingest', uploadToken, {
    characters: [
      { account_label: '계정1', character_name: '공개궁수', server_name: '데포로쥬', level: 55, exp_percent: 12.3, total_adena: 1234567, today_adena_gain: 50000 },
      { account_label: '계정2', character_name: '숨김기사', server_name: '데포로쥬', level: 60, exp_percent: 45.6, total_adena: 9999999, today_adena_gain: 80000 },
    ],
  });
  assert.equal(ingestRes.status, 200);
  sqlite.prepare("UPDATE character_records SET is_hidden = 1 WHERE character_name = '숨김기사'").run();
  const visibleCharId = sqlite.prepare("SELECT id FROM character_records WHERE character_name = '공개궁수'").get().id;
  const hiddenCharId = sqlite.prepare("SELECT id FROM character_records WHERE character_name = '숨김기사'").get().id;

  // 1) 기본값은 폐쇄형(siteOpenMode = false)
  const initStatus = await (await anonGet(app, '/api/auth/status')).json();
  assert.equal(initStatus.siteOpenMode, false);
  assert.equal(initStatus.canViewRankings, false);

  for (const path of ['/api/posts?type=notice', `/api/posts/${postId}`, '/api/rankings', '/api/golden-goblin', `/api/compare?ids=${visibleCharId}`, '/api/downloads', '/api/records']) {
    const res = await anonGet(app, path);
    assert.equal(res.status, 401, `폐쇄형에서 ${path}는 401이어야 함`);
  }
  assert.equal((await anonPost(app, '/api/admin/settings', { siteOpenMode: true })).status, 401);

  // 2) 마스터가 오픈형 + 랭킹 공개로 전환
  const toggleRes = await post(app, '/api/admin/settings', masterSession, {
    siteOpenMode: true,
    rankingPublic: true,
    rankingMembersOnly: false,
  });
  assert.equal(toggleRes.status, 200);
  const toggleBody = await toggleRes.json();
  assert.equal(toggleBody.siteOpenMode, true);

  const openStatus = await (await anonGet(app, '/api/auth/status')).json();
  assert.equal(openStatus.siteOpenMode, true);
  assert.equal(openStatus.canViewRankings, true);

  // 3) 오픈형 비회원 공개 GET 허용 + 개인정보/아이디/숨김 캐릭터 마스킹 확인
  const listRes = await anonGet(app, '/api/posts?type=notice');
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.ok(listBody.posts.some((p) => p.id === postId && p.title === '오픈형 테스트 공지'));
  assert.ok(listBody.posts.every((p) => p.author_username === null));

  const detailRes = await anonGet(app, `/api/posts/${postId}`);
  assert.equal(detailRes.status, 200);
  const detailBody = await detailRes.json();
  assert.equal(detailBody.post.title, '오픈형 테스트 공지');
  assert.equal(detailBody.post.author_username, null);

  const rankRes = await anonGet(app, '/api/rankings?sort=level');
  assert.equal(rankRes.status, 200);
  const rankBody = await rankRes.json();
  assert.equal(rankBody.isMaster, false);
  const exposedNames = rankBody.entries.map((e) => e.character_name);
  assert.ok(!exposedNames.includes('공개궁수'), '비회원에게 실제 캐릭터명이 노출되면 안 됨');
  assert.ok(!exposedNames.includes('숨김기사'), '숨김 캐릭터가 노출되면 안 됨');
  assert.ok(rankBody.entries.every((e) => e.username === null && e.today_adena_gain === null));

  const goblinRes = await anonGet(app, '/api/golden-goblin');
  assert.equal(goblinRes.status, 200);
  const goblinBody = await goblinRes.json();
  assert.ok(goblinBody.entries.every((e) => e.username === null && e.character_name !== '공개궁수' && e.character_name !== '숨김기사'));

  const compareRes = await anonGet(app, `/api/compare?ids=${visibleCharId},${hiddenCharId}`);
  assert.equal(compareRes.status, 200);
  const compareBody = await compareRes.json();
  assert.equal(compareBody.characters.length, 1);
  assert.equal(compareBody.characters[0].username, null);
  assert.equal(compareBody.characters[0].total_adena, null);
  assert.notEqual(compareBody.characters[0].character_name, '공개궁수');

  // 4) 오픈형에서도 단원명만 공개(rankingMembersOnly) 규칙이 그대로 유지됨
  await post(app, '/api/admin/settings', masterSession, { rankingMembersOnly: true });
  const membersOnlyRank = await (await anonGet(app, '/api/rankings')).json();
  assert.equal(membersOnlyRank.detailsPrivate, true);
  assert.ok(membersOnlyRank.entries.every((e) => e.level === null && e.character_name === null));
  const membersOnlyCompare = await (await anonGet(app, `/api/compare?ids=${visibleCharId}`)).json();
  assert.equal(membersOnlyCompare.characters.length, 0);

  // 5) 오픈형에서도 다운로드·토큰·개인 기록·관리자·모든 쓰기 API는 401 유지
  for (const path of [
    '/api/downloads',
    '/api/downloads/r2',
    '/api/records',
    '/api/daily',
    '/api/sessions',
    '/api/goals',
    '/api/badges',
    '/api/notifications/config',
    '/api/admin/users',
  ]) {
    const res = await anonGet(app, path);
    assert.equal(res.status, 401, `오픈형에서도 ${path}는 401이어야 함`);
  }
  assert.equal((await anonPost(app, '/api/posts', { board_type: 'free', title: '무단', content: '글' })).status, 401);
  assert.equal((await anonPost(app, `/api/posts/${postId}/comments`, { content: '무단 댓글' })).status, 401);
  assert.equal((await anonPost(app, '/api/admin/settings', { siteOpenMode: false })).status, 401);

  // 6) 다시 폐쇄형으로 되돌리면 비회원 공개 GET도 즉시 401로 잠김
  const relockRes = await post(app, '/api/admin/settings', masterSession, { siteOpenMode: false });
  assert.equal(relockRes.status, 200);
  assert.equal((await relockRes.json()).siteOpenMode, false);

  assert.equal((await anonGet(app, '/api/posts?type=notice')).status, 401);
  assert.equal((await anonGet(app, '/api/rankings')).status, 401);
  assert.equal((await anonGet(app, '/api/golden-goblin')).status, 401);
  assert.equal((await anonGet(app, `/api/compare?ids=${visibleCharId}`)).status, 401);

  // 7) 마스터는 폐쇄형에서도 계속 정상 접근 가능
  assert.equal((await get(app, '/api/admin/users', masterSession)).status, 200);
  assert.equal((await get(app, '/api/posts?type=notice', masterSession)).status, 200);
});
