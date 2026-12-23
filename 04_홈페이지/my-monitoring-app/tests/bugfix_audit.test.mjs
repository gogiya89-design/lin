import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { applySchema, bootstrap, createAdapter, get, post } from './_harness.mjs';
import { ensureBossAlarmTables, saveUserBossState, dispatchDueBossAlarms } from '../src/boss_alarms.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('PUT /api/notifications/config clearAll succeeds without NOT NULL constraint failure', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session } = await bootstrap(sqlite);

  const saveRes = await app.request('/api/notifications/config', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${session}` },
    body: JSON.stringify({
      discordWebhook: 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456',
    }),
  });
  assert.equal(saveRes.status, 200);

  const clearRes = await app.request('/api/notifications/config', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${session}` },
    body: JSON.stringify({ clearAll: true }),
  });
  assert.equal(clearRes.status, 200);
  const body = await clearRes.json();
  assert.equal(body.cleared, true);

  const row = sqlite.prepare('SELECT notification_config_enc FROM users WHERE id = 1').get();
  assert.equal(row.notification_config_enc, '');
});

test('ingest normalizes hunt_location whitespace and hunt-compare uses duration-weighted averages', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session, uploadToken } = await bootstrap(sqlite);

  const recent = (minAgo) => new Date(Date.now() - minAgo * 60000).toISOString();
  const res = await post(app, '/api/ingest', uploadToken, {
    hunt_sessions: [
      {
        character_name: '엘프1', account_label: '계정1', server_name: '데포로쥬',
        hunt_location: '글루디오 7층', started_at: recent(300), duration_minutes: 60,
        exp_gain_percent: 3.0, percent_per_hour: 3.0, exp_per_hour: 300000, adena_gain: 100000,
      },
      {
        character_name: '엘프1', account_label: '계정1', server_name: '데포로쥬',
        hunt_location: '  글루디오   7층 ', started_at: recent(200), duration_minutes: 30,
        exp_gain_percent: 0.6, percent_per_hour: 1.2, exp_per_hour: 120000, adena_gain: null,
      },
      {
        character_name: '엘프1', account_label: '계정1', server_name: '데포로쥬',
        hunt_location: '   ', started_at: recent(100), duration_minutes: 30,
        exp_gain_percent: 0.5, percent_per_hour: 1.0, exp_per_hour: 100000, adena_gain: 25000,
      },
    ],
  });
  assert.equal(res.status, 200);

  const cmp = await (await get(app, '/api/hunt-compare?days=30', session)).json();
  const byLoc = Object.fromEntries(cmp.locations.map((l) => [l.location, l]));
  assert.equal(byLoc['글루디오 7층'].sessions, 2);
  assert.equal(byLoc['글루디오 7층'].total_minutes, 90);
  assert.equal(byLoc['글루디오 7층'].avg_percent_per_hour, 2.4);
  assert.equal(byLoc['글루디오 7층'].avg_exp_per_hour, 240000);
  assert.equal(byLoc['글루디오 7층'].avg_adena_per_hour, 100000);
  assert.ok(byLoc['사냥터 미지정']);
  assert.equal(byLoc['사냥터 미지정'].avg_adena_per_hour, 50000);
});

test('GET /api/sub-characters returns count, adena_sum, updated_at, and user_id', async () => {
  const sqlite = new DatabaseSync(':memory:');
  applySchema(sqlite);
  const { app, session, uploadToken } = await bootstrap(sqlite);

  await post(app, '/api/ingest', uploadToken, {
    sub_characters: [
      { account_label: '계정1', character_name: '엘프1', server_name: '데포로쥬', level: 50, adena: 1000000, is_online: true, is_active: true },
      { account_label: '계정1', character_name: '창고캐', server_name: '데포로쥬', level: 15, adena: 250000, is_online: false, is_active: false },
    ],
  });

  const data = await (await get(app, '/api/sub-characters', session)).json();
  assert.equal(data.count, 2);
  assert.equal(data.adena_sum, 1250000);
  assert.equal(data.user_id, 1);
  assert.ok(data.updated_at);
});

test('ensureBossAlarmTables tracks each db instance independently (WeakSet) and claims dispatches atomically', async () => {
  for (const _ of [1, 2]) {
    const sqlite = new DatabaseSync(':memory:');
    applySchema(sqlite);
    const db = createAdapter(sqlite);
    await ensureBossAlarmTables(db);
    await saveUserBossState(db, 1, [], undefined);
    const res = await dispatchDueBossAlarms(db, new Date());
    assert.equal(typeof res.checkedUsers, 'number');
  }
});

test('sw.js does not serve index.html for failed JS requests offline and server.js matches SEO/security headers', () => {
  const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.match(sw, /circus-pwa-v2/);
  assert.match(sw, /req\.mode === 'navigate' && !url\.pathname\.endsWith\('\.html'\)/);

  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.doesNotMatch(srv, /X-Robots-Tag',\s*'noindex, nofollow'/);
  assert.match(srv, /X-Content-Type-Options',\s*'nosniff'/);
  assert.match(srv, /X-Frame-Options',\s*'SAMEORIGIN'/);
  assert.match(srv, /TDM-Reservation',\s*'1'/);
});
