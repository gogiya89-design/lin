// 서버 통합 테스트 공용 준비 코드 (테스트 파일이 아님)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { createApiRouter } from '../src/app.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA = fs.readFileSync(path.join(ROOT, 'schema.sql'), 'utf8');

// server.js 와 같은 D1 호환 어댑터
export function createAdapter(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      let bound = [];
      const r = {
        bind(...p) { bound = p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v)); return r; },
        async first() { return stmt.get(...bound) ?? null; },
        async all() { return { results: stmt.all(...bound) }; },
        async run() { const i = stmt.run(...bound); return { success: true, meta: { changes: Number(i.changes ?? 0), last_row_id: Number(i.lastInsertRowid ?? 0) } }; },
      };
      return r;
    },
    async exec(sql) { sqlite.exec(sql); },
  };
}

export function applySchema(sqlite) {
  const cleaned = SCHEMA.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  for (const stmt of cleaned.split(';').map((s) => s.trim()).filter(Boolean)) {
    try { sqlite.exec(stmt); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }
  }
}

export function makeApp(sqlite) {
  const db = createAdapter(sqlite);
  const app = new Hono();
  app.use('/api/*', async (c, next) => { c.set('db', db); c.set('env', {}); await next(); });
  app.route('/api', createApiRouter());
  return app;
}

export const cols = (sqlite, table) => sqlite.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
export const NEW_COLS = ['character_id', 'guild_name', 'gender_name', 'current_location', 'is_online',
  'login_time', 'logout_time', 'now_hp', 'now_mp', 'align', 'align_point'];

export async function bootstrap(sqlite) {
  const app = makeApp(sqlite);
  const res = await app.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'master1', nickname: '단장', password: 'Passw0rd!x1', passwordConfirm: 'Passw0rd!x1' }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const uploadToken = sqlite.prepare('SELECT upload_token FROM users WHERE username = ?').get('master1').upload_token;
  return { app, session: body.token, uploadToken };
}

export const post = (app, url, token, body) => app.request(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify(body),
});
export const get = (app, url, token) => app.request(url, { headers: { authorization: `Bearer ${token}` } });

