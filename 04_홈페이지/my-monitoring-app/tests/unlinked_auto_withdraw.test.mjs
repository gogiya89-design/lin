import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { fileURLToPath } from 'node:url';
import { cleanupExpiredData, createApiRouter } from '../src/app.js';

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

async function reqJson(app, method, url, { body, headers = {}, ip = '198.51.100.10' } = {}) {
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

function daysAgoIso(days) {
  return new Date(Date.now() - days * 86400_000).toISOString();
}

test('이용약관 및 개인정보 동의서에 30일 미연동 계정 자동 탈퇴 조항이 포함된다', async () => {
  const { app, sqlite } = createTestServer();
  const res = await reqJson(app, 'GET', '/api/auth/status');
  assert.equal(res.status, 200);
  assert.match(res.data.termsText, /제5조 \(미연동 계정의 자동 탈퇴\)/);
  assert.match(res.data.termsText, /30일/);
  assert.match(res.data.termsText, /연동 대기/);
  assert.match(res.data.privacyText, /미연동 휴면 계정/);
  sqlite.close();
});

test('30일 이상 캐릭터를 연결하지 않은 연동 대기 계정은 자동 탈퇴되며, 연동 완료·30일 미만·마스터·차단 계정은 유지된다', async () => {
  const { app, sqlite, d1 } = createTestServer();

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

  // 승인제 해제 후 테스트 계정 5개 생성
  await reqJson(app, 'POST', '/api/admin/settings', {
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { signupApprovalRequired: false, rankingPublic: true },
  });

  const makeUser = async (username, nickname) => {
    const reg = await reqJson(app, 'POST', '/api/auth/register', {
      body: {
        username,
        nickname,
        password: 'password123',
        passwordConfirm: 'password123',
        quizQuestion: 'q1',
        quizAnswer: '테스트',
        agreedTerms: true,
        agreedPrivacy: true,
      },
    });
    assert.equal(reg.status, 200);
    const login = await reqJson(app, 'POST', '/api/auth/login', {
      body: { username, password: 'password123' },
    });
    assert.equal(login.status, 200);
    return login.data.user.id;
  };

  const oldUnlinkedActiveId = await makeUser('old_unlinked', '오래된미연동');
  const oldUnlinkedPendingId = await makeUser('old_pending', '오래된대기');
  const oldLinkedId = await makeUser('old_linked', '오래된연동완료');
  const recentUnlinkedId = await makeUser('recent_unlinked', '신규미연동');
  const oldBlockedId = await makeUser('old_blocked', '오래된차단계정');

  // 마스터 포함 31일 전 가입 시점으로 백데이트 (신규미연동만 29일 전)
  const ago31 = daysAgoIso(31);
  const ago29 = daysAgoIso(29);
  sqlite.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(ago31, masterId);
  sqlite.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(ago31, oldUnlinkedActiveId);
  sqlite.prepare("UPDATE users SET created_at = ?, status = 'pending' WHERE id = ?").run(ago31, oldUnlinkedPendingId);
  sqlite.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(ago31, oldLinkedId);
  sqlite.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(ago29, recentUnlinkedId);
  sqlite.prepare("UPDATE users SET created_at = ?, status = 'blocked' WHERE id = ?").run(ago31, oldBlockedId);

  // 오래된 미연동 유저에게 기기 기록/게시글이 있어도 함께 정리되는지 확인
  sqlite.prepare(
    "INSERT INTO user_devices (user_id, hwid, device_label, last_ip, first_seen_at, last_seen_at) VALUES (?, 'HWID-TEST-1', 'PC', '1.2.3.4', ?, ?)"
  ).run(oldUnlinkedActiveId, ago31, ago31);

  // 연동 완료 유저에게는 캐릭터 연결 기록 부여
  sqlite.prepare(
    `INSERT INTO character_records (user_id, character_name, account_label, is_main, server_name, level, updated_at)
     VALUES (?, '정상연동캐릭', '계정1', 1, '데포로쥬', 55, datetime('now'))`
  ).run(oldLinkedId);

  const cleanupRes = await cleanupExpiredData(d1, true, {});
  assert.equal(cleanupRes.skipped, false);
  assert.equal(cleanupRes.deletedUnlinkedUsers, 2);

  const remainingIds = new Set(
    sqlite.prepare('SELECT id FROM users').all().map((r) => Number(r.id))
  );
  assert.equal(remainingIds.has(oldUnlinkedActiveId), false);
  assert.equal(remainingIds.has(oldUnlinkedPendingId), false);
  assert.equal(remainingIds.has(masterId), true);
  assert.equal(remainingIds.has(oldLinkedId), true);
  assert.equal(remainingIds.has(recentUnlinkedId), true);
  assert.equal(remainingIds.has(oldBlockedId), true);

  // 자동 탈퇴된 아이디/닉네임으로 신규 재가입 가능해야 함
  const rereg = await reqJson(app, 'POST', '/api/auth/register', {
    body: {
      username: 'old_unlinked',
      nickname: '오래된미연동',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '테스트',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  assert.equal(rereg.status, 200);

  sqlite.close();
});

test('정리 스케줄 실행 전이라도 30일 초과 미연동 계정이 로그인 시 비밀번호 일치 확인 후 즉시 자동 탈퇴 처리된다', async () => {
  const { app, sqlite } = createTestServer();

  const masterSetup = await reqJson(app, 'POST', '/api/auth/setup', {
    body: {
      username: 'master1',
      nickname: '서커스단장',
      password: 'password123',
      passwordConfirm: 'password123',
    },
  });
  const masterToken = masterSetup.data.token;

  await reqJson(app, 'POST', '/api/admin/settings', {
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { signupApprovalRequired: false, rankingPublic: true },
  });

  await reqJson(app, 'POST', '/api/auth/register', {
    body: {
      username: 'stale_user',
      nickname: '방치유저',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '답변',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });

  const targetRow = sqlite.prepare("SELECT id FROM users WHERE username = 'stale_user'").get();
  sqlite.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(daysAgoIso(31), targetRow.id);

  // 틀린 비밀번호로는 계정이 삭제되지 않고 401 반환
  const wrongPw = await reqJson(app, 'POST', '/api/auth/login', {
    body: { username: 'stale_user', password: 'wrongpassword' },
  });
  assert.equal(wrongPw.status, 401);
  assert.ok(sqlite.prepare("SELECT id FROM users WHERE username = 'stale_user'").get());

  // 올바른 비밀번호로 로그인 시 자동 탈퇴 처리 및 403 안내
  const validPw = await reqJson(app, 'POST', '/api/auth/login', {
    body: { username: 'stale_user', password: 'password123' },
  });
  assert.equal(validPw.status, 403);
  assert.match(validPw.data.error, /30일간 캐릭터를 연동하지 않아 자동 탈퇴/);
  assert.equal(sqlite.prepare("SELECT id FROM users WHERE username = 'stale_user'").get(), undefined);

  sqlite.close();
});

test('마이페이지 회원 스스로 탈퇴 API는 비밀번호 검증 후 계정을 삭제하고 마스터 계정은 차단한다', async () => {
  const { app, sqlite } = createTestServer();
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

  const masterSetup = await reqJson(app, 'POST', '/api/auth/setup', {
    body: {
      username: 'master1',
      nickname: '서커스단장',
      password: 'password123',
      passwordConfirm: 'password123',
    },
  });
  const masterToken = masterSetup.data.token;

  await reqJson(app, 'POST', '/api/admin/settings', {
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { signupApprovalRequired: false },
  });

  // 마스터 본인 탈퇴 시도는 403으로 차단
  const masterWithdraw = await reqJson(app, 'POST', '/api/auth/withdraw', {
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { password: 'password123' },
  });
  assert.equal(masterWithdraw.status, 403);
  assert.ok(sqlite.prepare("SELECT id FROM users WHERE role = 'master'").get());

  // 일반 유저 가입 & 로그인
  await reqJson(app, 'POST', '/api/auth/register', {
    body: {
      username: 'self_quit_user',
      nickname: '자진탈퇴유저',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '답변',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  const login = await reqJson(app, 'POST', '/api/auth/login', {
    body: { username: 'self_quit_user', password: 'password123' },
  });
  assert.equal(login.status, 200);
  const userToken = login.data.token;
  const userId = login.data.user.id;

  // 비밀번호 누락 / 오입력 거부
  const emptyPw = await reqJson(app, 'POST', '/api/auth/withdraw', {
    headers: { Authorization: `Bearer ${userToken}` },
    body: { password: '' },
  });
  assert.equal(emptyPw.status, 400);

  const wrongPw = await reqJson(app, 'POST', '/api/auth/withdraw', {
    headers: { Authorization: `Bearer ${userToken}` },
    body: { password: 'wrongpassword' },
  });
  assert.equal(wrongPw.status, 401);
  assert.ok(sqlite.prepare('SELECT id FROM users WHERE id = ?').get(userId));

  // 올바른 비밀번호로 스스로 탈퇴 성공 -> 사용자·세션 삭제 및 기존 토큰 무효화
  const okWithdraw = await reqJson(app, 'POST', '/api/auth/withdraw', {
    headers: { Authorization: `Bearer ${userToken}` },
    body: { password: 'password123' },
  });
  assert.equal(okWithdraw.status, 200);
  assert.equal(okWithdraw.data.ok, true);
  assert.equal(sqlite.prepare('SELECT id FROM users WHERE id = ?').get(userId), undefined);

  const afterStatus = await reqJson(app, 'GET', '/api/auth/status', {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(afterStatus.data.authenticated, false);

  // 마이페이지 UI 확인
  assert.match(html, /id="mypageWithdrawForm"/);
  assert.match(html, /id="mypageWithdrawBtn"/);
  assert.match(html, /id="mypageMasterWithdrawNote"/);
  assert.match(html, /\/api\/auth\/withdraw/);

  sqlite.close();
});

