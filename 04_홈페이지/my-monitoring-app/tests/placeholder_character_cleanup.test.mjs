import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applySchema, bootstrap, get, makeApp, post } from './_harness.mjs';

test('ingest는 계정계정1/기본 캐릭터 같은 임시 이름을 저장하지 않고 실캐릭터만 저장한다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session, uploadToken } = await bootstrap(sqlite);

  const res = await post(app, '/api/ingest', uploadToken, {
    characters: [
      { account_label: '계정1', character_name: '계정계정1', level: null },
      { account_label: '계정1', character_name: '기본 캐릭터', level: null },
      { account_label: '계정1', character_name: '국민의힘', server_name: '데포로쥬', level: 44, exp_percent: 35.1 },
    ],
    daily_summaries: [
      { account_label: '계정1', character_name: '계정계정1', summary_date: '2026-12-13' },
      { account_label: '계정1', character_name: '국민의힘', server_name: '데포로쥬', summary_date: '2026-12-13', end_level: 44 },
    ],
    progress_samples: [
      { account_label: '계정1', character_name: '계정계정1', captured_at: '2026-12-13T10:00:00Z' },
      { account_label: '계정1', character_name: '국민의힘', server_name: '데포로쥬', captured_at: '2026-12-13T10:00:00Z', level: 44 },
    ],
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.saved.characters, 1);
  assert.equal(body.saved.daily_summaries, 1);
  assert.equal(body.saved.progress_samples, 1);

  const recBody = await (await get(app, '/api/records', session)).json();
  assert.equal(recBody.records.length, 1);
  assert.equal(recBody.records[0].character_name, '국민의힘');
});

test('기존 DB에 남아 있던 계정계정1·기본 캐릭터 더미 행을 자동 정리한다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { session, uploadToken } = await bootstrap(sqlite);

  // 과거 버그로 오염된 행을 직접 삽입하고, 마이그레이션 플래그는 미실행 상태로 둔다
  sqlite.exec("DELETE FROM meta WHERE key = 'placeholder_cleanup_v1'");
  sqlite.prepare(
    "INSERT INTO character_records(user_id, character_name, account_label, server_name, updated_at) VALUES(1, '계정계정1', '계정1', '', '2026-12-13T09:00:00Z')"
  ).run();
  sqlite.prepare(
    "INSERT INTO character_records(user_id, character_name, account_label, server_name, level, updated_at) VALUES(1, '국민의힘', '계정1', '데포로쥬', 44, '2026-12-13T09:05:00Z')"
  ).run();
  sqlite.prepare(
    "INSERT INTO daily_summaries(user_id, character_name, summary_date, account_label, server_name, updated_at) VALUES(1, '계정계정1', '2026-12-13', '계정1', '', '2026-12-13T09:00:00Z')"
  ).run();

  const freshApp = makeApp(sqlite);
  const recBody = await (await get(freshApp, '/api/records', session)).json();
  assert.equal(recBody.records.length, 1);
  assert.equal(recBody.records[0].character_name, '국민의힘');

  const pollutedLeft = sqlite.prepare("SELECT COUNT(*) AS cnt FROM character_records WHERE character_name = '계정계정1'").get().cnt;
  const dailyLeft = sqlite.prepare("SELECT COUNT(*) AS cnt FROM daily_summaries WHERE character_name = '계정계정1'").get().cnt;
  assert.equal(pollutedLeft, 0);
  assert.equal(dailyLeft, 0);

  // 구버전 클라이언트가 다시 계정계정1만 보내도 저장되지 않는다
  const ingestRes = await post(freshApp, '/api/ingest', uploadToken, {
    characters: [{ account_label: '계정1', character_name: '계정계정1' }],
  });
  const ingestBody = await ingestRes.json();
  assert.equal(ingestRes.status, 200);
  assert.equal(ingestBody.saved.characters, 0);
});
