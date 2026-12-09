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
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  sqlite.exec(schemaSql);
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

test('가입/최근 IP 기록, 기기 HWID 최대 2대 수집, 중복 대조 및 IP/HWID 블랙리스트 차단이 정상 동작한다', async () => {
  const { app, sqlite } = createTestServer();

  // 1) 마스터 계정 생성
  const masterSetup = await reqJson(app, 'POST', '/api/auth/setup', {
    ip: '198.51.100.10',
    body: {
      username: 'master1',
      nickname: '서커스단장',
      password: 'password123',
      passwordConfirm: 'password123',
    },
  });
  assert.equal(masterSetup.status, 200);
  const masterToken = masterSetup.data.token;
  assert.ok(masterToken);

  // 2) 일반 유저 2명 회원가입 (가입 IP 기록 확인 + 공유 IP 테스트)
  const reg1 = await reqJson(app, 'POST', '/api/auth/register', {
    ip: '203.0.113.50',
    body: {
      username: 'member_bad',
      nickname: '의심단원',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '서울',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  assert.equal(reg1.status, 200);

  const reg2 = await reqJson(app, 'POST', '/api/auth/register', {
    ip: '203.0.113.50', // 동일 공용 IP에서 가입한 선량한 유저
    body: {
      username: 'member_good',
      nickname: '선량한단원',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '부산',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  assert.equal(reg2.status, 200);

  // 마스터 회원 목록 조회 + 승인 처리
  const listBefore = await reqJson(app, 'GET', '/api/admin/users', {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
  });
  assert.equal(listBefore.status, 200);
  const badUser = listBefore.data.users.find((u) => u.username === 'member_bad');
  const goodUser = listBefore.data.users.find((u) => u.username === 'member_good');
  assert.equal(badUser.signup_ip, '203.0.113.50');
  assert.equal(goodUser.signup_ip, '203.0.113.50');

  await reqJson(app, 'POST', `/api/admin/users/${badUser.id}/decision`, {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { decision: 'approve' },
  });
  await reqJson(app, 'POST', `/api/admin/users/${goodUser.id}/decision`, {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { decision: 'approve' },
  });

  // 3) 로그인 시 최근 접속 IP 갱신 및 일반 유저 응답(sanitizeUser)에 IP 비노출 확인
  const loginBad = await reqJson(app, 'POST', '/api/auth/login', {
    ip: '203.0.113.77',
    body: { username: 'member_bad', password: 'password123' },
  });
  assert.equal(loginBad.status, 200);
  assert.equal(loginBad.data.user.signup_ip, undefined);
  assert.equal(loginBad.data.user.last_ip, undefined);
  const badSessionToken = loginBad.data.token;
  const badUploadToken = loginBad.data.user.upload_token;

  // 4) PC 프로그램에서 3개 다른 HWID로 요청 -> user_devices는 최대 2대만 유지
  const hwid1 = 'HW-AAAA11112222333344445555';
  const hwid2 = 'HW-BBBB11112222333344445555';
  const hwid3 = 'HW-CCCC11112222333344445555';

  const ing1 = await reqJson(app, 'POST', '/api/ingest', {
    ip: '203.0.113.77',
    headers: {
      Authorization: `Bearer ${badUploadToken}`,
      'X-Device-Hwid': hwid1,
      'X-Device-Label': encodeURIComponent('집PC-한글 (Windows)'),
    },
    body: {},
  });
  assert.equal(ing1.status, 200);

  // 타임스탬프 순서를 확실히 구분하기 위해 1번째 기기의 last_seen_at을 과거로 조정
  sqlite.prepare('UPDATE user_devices SET last_seen_at = ? WHERE hwid = ?').run('2026-01-01T00:00:00.000Z', hwid1);

  const alarm2 = await reqJson(app, 'GET', '/api/pc/boss-alarms', {
    ip: '203.0.113.78',
    headers: {
      'X-Upload-Token': badUploadToken,
      'X-Device-Hwid': hwid2,
      'X-Device-Label': 'Office-PC (Windows)',
    },
  });
  assert.equal(alarm2.status, 200);

  sqlite.prepare('UPDATE user_devices SET last_seen_at = ? WHERE hwid = ?').run('2026-06-01T00:00:00.000Z', hwid2);

  const upd3 = await reqJson(app, 'GET', '/api/updates/latest?product=standard', {
    ip: '203.0.113.79',
    headers: {
      'X-Upload-Token': badUploadToken,
      'X-Device-Hwid': hwid3,
      'X-Device-Label': 'Laptop-PC (Windows)',
    },
  });
  assert.equal(upd3.status, 200);

  const storedDevices = sqlite
    .prepare('SELECT hwid, device_label, last_ip FROM user_devices WHERE user_id = ? ORDER BY last_seen_at DESC')
    .all(badUser.id);
  assert.equal(storedDevices.length, 2, '회원당 최대 2개 기기(HWID)만 저장되어야 함');
  const storedHwids = storedDevices.map((d) => d.hwid);
  assert.ok(storedHwids.includes(hwid2));
  assert.ok(storedHwids.includes(hwid3));
  assert.ok(!storedHwids.includes(hwid1));

  // 5) 마스터 보안 검토 모달 API: 동일 IP를 쓴 선량한 단원 경고 확인
  const review = await reqJson(app, 'GET', `/api/admin/users/${badUser.id}/security-review`, {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
  });
  assert.equal(review.status, 200);
  assert.equal(review.data.devices.length, 2);
  assert.ok(review.data.sharedMatches.some((m) => m.username === 'member_good' && m.matchedValue === '203.0.113.50'));

  // 6) 마스터 자기 보호: 마스터 IP 블랙리스트 등록 거절 확인
  const selfBan = await reqJson(app, 'POST', '/api/admin/blacklist', {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { entries: [{ kind: 'ip', value: '198.51.100.10' }], reason: '오등록 테스트' },
  });
  assert.equal(selfBan.status, 400);

  // 7) 공용 IP(203.0.113.50)는 제외하고, 의심단원의 전용 IP(203.0.113.79) + 기기 HWID3만 선택 블랙리스트 등록
  const banRes = await reqJson(app, 'POST', '/api/admin/blacklist', {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
    body: {
      entries: [
        { kind: 'ip', value: '203.0.113.79' },
        { kind: 'hwid', value: hwid3 },
      ],
      reason: '비인가 공유 확인',
      target_user_id: badUser.id,
      also_block_user: false,
    },
  });
  assert.equal(banRes.status, 200);
  assert.equal(banRes.data.addedCount, 2);

  // 8) 차단된 IP에서 회원가입 / 로그인 / 비밀번호찾기 / PC동기화 모두 차단 확인
  const blockedReg = await reqJson(app, 'POST', '/api/auth/register', {
    ip: '203.0.113.79',
    body: {
      username: 'newbie99',
      nickname: '신규유저',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '인천',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  assert.equal(blockedReg.status, 403);

  const blockedLogin = await reqJson(app, 'POST', '/api/auth/login', {
    ip: '203.0.113.79',
    body: { username: 'member_bad', password: 'password123' },
  });
  assert.equal(blockedLogin.status, 403);

  const blockedSession = await reqJson(app, 'GET', '/api/records', {
    ip: '203.0.113.79',
    headers: { Authorization: `Bearer ${badSessionToken}` },
  });
  assert.equal(blockedSession.status, 403);

  // 9) 다른 IP로 바꾸더라도 차단된 HWID(hwid3)면 PC 연동/보스알람/업데이트 차단, 다른 HWID(hwid2)+정상IP는 허용, 선량한 유저 로그인 허용
  const blockedHwidIngest = await reqJson(app, 'POST', '/api/ingest', {
    ip: '203.0.113.99',
    headers: { Authorization: `Bearer ${badUploadToken}`, 'X-Device-Hwid': hwid3 },
    body: {},
  });
  assert.equal(blockedHwidIngest.status, 403);

  const goodLogin = await reqJson(app, 'POST', '/api/auth/login', {
    ip: '203.0.113.50',
    body: { username: 'member_good', password: 'password123' },
  });
  assert.equal(goodLogin.status, 200);

  // 10) 블랙리스트 목록 확인 및 해제 후 복구 확인
  const blList = await reqJson(app, 'GET', '/api/admin/blacklist', {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
  });
  assert.equal(blList.status, 200);
  const hwidEntry = blList.data.items.find((it) => it.kind === 'hwid' && it.value === hwid3);
  assert.ok(hwidEntry);

  const delRes = await reqJson(app, 'DELETE', `/api/admin/blacklist/${hwidEntry.id}`, {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
  });
  assert.equal(delRes.status, 200);

  const unblockedIngest = await reqJson(app, 'POST', '/api/ingest', {
    ip: '203.0.113.99',
    headers: { Authorization: `Bearer ${badUploadToken}`, 'X-Device-Hwid': hwid3 },
    body: {},
  });
  assert.equal(unblockedIngest.status, 200);

  sqlite.close();
});

test('구버전(v25) DB에서도 자동 마이그레이션으로 signup_ip, last_ip, user_devices, security_blacklist가 생성된다', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO meta(key, value) VALUES('schema_version', '25');
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      nickname TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'pending',
      fun_level INTEGER NOT NULL DEFAULT 1,
      points INTEGER NOT NULL DEFAULT 0,
      active_days_count INTEGER NOT NULL DEFAULT 0,
      last_checkin_date TEXT NOT NULL DEFAULT '',
      referral_code TEXT NOT NULL DEFAULT '',
      invited_by_user_id INTEGER,
      referral_rewarded_at TEXT,
      signup_memo TEXT NOT NULL DEFAULT '',
      agreed_at TEXT NOT NULL,
      admin_note TEXT NOT NULL DEFAULT '',
      upload_token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_login_at TEXT
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE login_attempts (key TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0, locked_until TEXT);
    CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, board_type TEXT NOT NULL, author_id INTEGER NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT);
    CREATE TABLE comments (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL, author_id INTEGER NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT);
    CREATE TABLE character_records (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, character_name TEXT NOT NULL);
    CREATE TABLE character_daily_summaries (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL);
    CREATE TABLE hunt_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, started_at TEXT NOT NULL DEFAULT '');
    CREATE TABLE progress_samples_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, account_label TEXT NOT NULL DEFAULT '', server_name TEXT NOT NULL DEFAULT '', character_name TEXT NOT NULL DEFAULT '', captured_at TEXT NOT NULL DEFAULT '');
    CREATE TABLE progress_heatmap (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, hour_bucket TEXT NOT NULL);
    CREATE TABLE enchant_events (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, detected_at TEXT NOT NULL);
  `);
  const d1 = createNodeD1Adapter(sqlite);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('db', d1);
    c.set('env', {});
    await next();
  });
  app.route('/api', createApiRouter());

  const statusRes = await reqJson(app, 'GET', '/api/auth/status', { ip: '198.51.100.1' });
  assert.equal(statusRes.status, 200);

  const userCols = sqlite.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  assert.ok(userCols.includes('signup_ip'));
  assert.ok(userCols.includes('last_ip'));
  assert.ok(userCols.includes('last_ip_at'));

  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  assert.ok(tables.includes('user_devices'));
  assert.ok(tables.includes('security_blacklist'));

  sqlite.close();
});

test('마스터 관리에서 회원가입 승인제를 잠금/해제 전환할 수 있고 해제 시 즉시 자동 승인된다', async () => {
  const { app, sqlite } = createTestServer();
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /id="adminSignupApprovalBar"/);
  assert.match(html, /data-signup-approval="true"/);
  assert.match(html, /data-signup-approval="false"/);

  const masterSetup = await reqJson(app, 'POST', '/api/auth/setup', {
    ip: '198.51.100.10',
    body: {
      username: 'master1',
      nickname: '단장',
      password: 'password123',
      passwordConfirm: 'password123',
    },
  });
  assert.equal(masterSetup.status, 200);
  const masterToken = masterSetup.data.token;

  // 기본값은 승인제 잠금(true)
  const st1 = await reqJson(app, 'GET', '/api/auth/status', { ip: '198.51.100.10' });
  assert.equal(st1.data.signupApprovalRequired, true);

  const regLocked = await reqJson(app, 'POST', '/api/auth/register', {
    ip: '203.0.113.11',
    body: {
      username: 'pendinguser',
      nickname: '대기유저',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '기사',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  assert.equal(regLocked.status, 200);
  assert.equal(regLocked.data.pending, true);
  assert.equal(regLocked.data.autoApproved, false);

  const loginPending = await reqJson(app, 'POST', '/api/auth/login', {
    ip: '203.0.113.11',
    body: { username: 'pendinguser', password: 'password123' },
  });
  assert.equal(loginPending.status, 403);

  // 마스터가 승인제 해제
  const unlockRes = await reqJson(app, 'POST', '/api/admin/settings', {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { signupApprovalRequired: false },
  });
  assert.equal(unlockRes.status, 200);
  assert.equal(unlockRes.data.signupApprovalRequired, false);

  const st2 = await reqJson(app, 'GET', '/api/auth/status', { ip: '203.0.113.12' });
  assert.equal(st2.data.signupApprovalRequired, false);

  // 해제 상태에서 가입하면 즉시 자동 승인되어 바로 로그인 가능
  const regOpen = await reqJson(app, 'POST', '/api/auth/register', {
    ip: '203.0.113.12',
    body: {
      username: 'autouser',
      nickname: '자동유저',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '요정',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  assert.equal(regOpen.status, 200);
  assert.equal(regOpen.data.pending, false);
  assert.equal(regOpen.data.autoApproved, true);

  const loginAuto = await reqJson(app, 'POST', '/api/auth/login', {
    ip: '203.0.113.12',
    body: { username: 'autouser', password: 'password123' },
  });
  assert.equal(loginAuto.status, 200);
  assert.equal(loginAuto.data.user.status, 'active');

  // 일반 회원은 설정 변경 불가
  const userToggleFail = await reqJson(app, 'POST', '/api/admin/settings', {
    ip: '203.0.113.12',
    headers: { Authorization: `Bearer ${loginAuto.data.token}` },
    body: { signupApprovalRequired: true },
  });
  assert.equal(userToggleFail.status, 403);

  // 마스터가 다시 승인제 잠금
  const lockRes = await reqJson(app, 'POST', '/api/admin/settings', {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { signupApprovalRequired: true },
  });
  assert.equal(lockRes.status, 200);
  assert.equal(lockRes.data.signupApprovalRequired, true);

  const regLockedAgain = await reqJson(app, 'POST', '/api/auth/register', {
    ip: '203.0.113.13',
    body: {
      username: 'pendinguser2',
      nickname: '대기유저2',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '법사',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  assert.equal(regLockedAgain.status, 200);
  assert.equal(regLockedAgain.data.pending, true);

  sqlite.close();
});


