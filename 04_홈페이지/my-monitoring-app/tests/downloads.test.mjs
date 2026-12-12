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
const indexHtmlPath = path.join(__dirname, '..', 'public', 'index.html');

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

function createMockR2Bucket(entries = {}) {
  const store = new Map(Object.entries(entries));
  return {
    async list() {
      const objects = [];
      for (const [key, val] of store.entries()) {
        const bytes = typeof val === 'string' ? Buffer.from(val) : val;
        objects.push({
          key,
          size: bytes.byteLength,
          uploaded: new Date('2026-12-08T12:00:00Z'),
        });
      }
      return { objects, truncated: false };
    },
    async head(key) {
      if (!store.has(key)) return null;
      const val = store.get(key);
      const bytes = typeof val === 'string' ? Buffer.from(val) : val;
      return { key, size: bytes.byteLength };
    },
    async get(key) {
      if (!store.has(key)) return null;
      const val = store.get(key);
      const bytes = typeof val === 'string' ? Buffer.from(val) : val;
      return {
        key,
        size: bytes.byteLength,
        body: bytes,
      };
    },
    _store: store,
  };
}

function createTestServer(bucketEntries) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(schemaPath, 'utf8'));
  const d1 = createNodeD1Adapter(sqlite);
  const bucket = createMockR2Bucket(bucketEntries);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('db', d1);
    c.set('env', { RELEASES_BUCKET: bucket });
    await next();
  });
  app.route('/api', createApiRouter());
  return { app, sqlite, bucket, store: bucket._store };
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
  return { status: resp.status, data, resp };
}

test('회원 전용 다운 탭 API: R2 Setup.exe 자동 감지, 인증 프록시 다운로드, .zip 업데이트 격리 검증', async () => {
  const { app, sqlite, store } = createTestServer({
    'CircusStandard_Setup_v1.0.0.exe': Buffer.from('MZ-FAKE-INSTALLER-PAYLOAD'),
    'notes.txt': 'ignored-text',
  });

  // 1) 미로그인 차단
  const unauthDown = await reqJson(app, 'GET', '/api/downloads');
  assert.equal(unauthDown.status, 401);

  const unauthProxy = await reqJson(app, 'GET', '/api/downloads/r2?key=CircusStandard_Setup_v1.0.0.exe');
  assert.equal(unauthProxy.status, 401);

  // 2) 마스터 및 일반 승인 회원 생성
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

  await reqJson(app, 'POST', '/api/auth/register', {
    ip: '203.0.113.20',
    body: {
      username: 'user1',
      nickname: '단원1',
      password: 'password123',
      passwordConfirm: 'password123',
      quizQuestion: 'q1',
      quizAnswer: '서울',
      agreedTerms: true,
      agreedPrivacy: true,
    },
  });
  const usersList = await reqJson(app, 'GET', '/api/admin/users', {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
  });
  const userRow = usersList.data.users.find((u) => u.username === 'user1');
  await reqJson(app, 'POST', `/api/admin/users/${userRow.id}/decision`, {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
    body: { decision: 'approve' },
  });

  const userLogin = await reqJson(app, 'POST', '/api/auth/login', {
    ip: '203.0.113.20',
    body: { username: 'user1', password: 'password123' },
  });
  const userToken = userLogin.data.token;

  // 3) 승인 회원은 R2의 CircusStandard_Setup_v1.0.0.exe 자동 감지 결과를 받음
  const downRes = await reqJson(app, 'GET', '/api/downloads', {
    ip: '203.0.113.20',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(downRes.status, 200);
  assert.equal(downRes.data.r2Bound, true);
  assert.equal(downRes.data.standard.installer.file_name, 'CircusStandard_Setup_v1.0.0.exe');
  assert.equal(downRes.data.standard.installer.version, '1.0.0');
  assert.equal(downRes.data.standard.installer.download_url, '/api/downloads/r2?key=CircusStandard_Setup_v1.0.0.exe');

  // 4) 회원 전용 프록시 다운로드 검증 + 경로 우회 차단
  const dlResp = await app.request('/api/downloads/r2?key=CircusStandard_Setup_v1.0.0.exe', {
    headers: { 'cf-connecting-ip': '203.0.113.20', Authorization: `Bearer ${userToken}` },
  });
  assert.equal(dlResp.status, 200);
  assert.match(dlResp.headers.get('content-disposition') || '', /CircusStandard_Setup_v1\.0\.0\.exe/);
  assert.equal(await dlResp.text(), 'MZ-FAKE-INSTALLER-PAYLOAD');

  const badTraversal = await reqJson(app, 'GET', '/api/downloads/r2?key=../secret.exe', {
    ip: '203.0.113.20',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(badTraversal.status, 400);

  const badExt = await reqJson(app, 'GET', '/api/downloads/r2?key=notes.txt', {
    ip: '203.0.113.20',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(badExt.status, 400);

  // 5) 마스터 R2 객체 조회 권한 검증 및 .exe 등록 시 SHA-256 선택 허용 + /api/updates/latest 는 .zip만 반환 검증
  const userR2List = await reqJson(app, 'GET', '/api/admin/r2-objects', {
    ip: '203.0.113.20',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(userR2List.status, 403);

  const masterR2List = await reqJson(app, 'GET', '/api/admin/r2-objects', {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
  });
  assert.equal(masterR2List.status, 200);
  assert.equal(masterR2List.data.objects.length, 1);
  assert.equal(masterR2List.data.objects[0].key, 'CircusStandard_Setup_v1.0.0.exe');

  const regExe = await reqJson(app, 'POST', '/api/admin/releases', {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
    body: {
      product: 'standard',
      version: '1.0.0',
      r2_key: 'CircusStandard_Setup_v1.0.0.exe',
      changelog: '최초 설치 버전',
    },
  });
  assert.equal(regExe.status, 200);

  const updCheck = await reqJson(app, 'GET', '/api/updates/latest?product=standard', {
    ip: '203.0.113.20',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(updCheck.status, 200);
  assert.equal(updCheck.data.hasRelease, false, '자동 업데이트 API는 .exe 설치형이 아닌 .zip만 반환해야 함');

  // 6) R2에서 동일 파일명 삭제 후 새 크기로 재업로드하면 /api/downloads가 즉시 새 크기를 반영
  store.delete('CircusStandard_Setup_v1.0.0.exe');
  store.set('CircusStandard_Setup_v1.0.0.exe', Buffer.from('MZ-NEW-64MB-INSTALLER-PAYLOAD-UPDATED'));
  const downAfterReplace = await reqJson(app, 'GET', '/api/downloads', {
    ip: '203.0.113.20',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(downAfterReplace.status, 200);
  assert.equal(
    downAfterReplace.data.standard.installer.file_size,
    Buffer.from('MZ-NEW-64MB-INSTALLER-PAYLOAD-UPDATED').byteLength
  );

  // 7) 더 높은 버전 파일이 R2에 올라가면 기존 v1.0.0 DB 등록이 있어도 최신 버전(v1.0.1)으로 자동 전환
  store.set('CircusStandard_Setup_v1.0.1.exe', Buffer.from('MZ-V101-PAYLOAD'));
  const downAfterBump = await reqJson(app, 'GET', '/api/downloads', {
    ip: '203.0.113.20',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(downAfterBump.status, 200);
  assert.equal(downAfterBump.data.standard.installer.version, '1.0.1');
  assert.equal(downAfterBump.data.standard.installer.file_name, 'CircusStandard_Setup_v1.0.1.exe');

  // 8) 안드로이드 보급형 APK(CircusStandard_Mobile_v1.0.0.apk)도 회원 전용 다운로드로 노출되며 .zip 자동 업데이트에는 섞이지 않음
  store.set('CircusStandard_Mobile_v1.0.0.apk', Buffer.from('PK-ANDROID-APK-PAYLOAD'));
  const downWithApk = await reqJson(app, 'GET', '/api/downloads', {
    ip: '203.0.113.20',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(downWithApk.status, 200);
  assert.equal(downWithApk.data.standard.android.file_name, 'CircusStandard_Mobile_v1.0.0.apk');
  assert.equal(downWithApk.data.standard.android.version, '1.0.0');

  const apkResp = await app.request(downWithApk.data.standard.android.download_url, {
    headers: { 'cf-connecting-ip': '203.0.113.20', Authorization: `Bearer ${userToken}` },
  });
  assert.equal(apkResp.status, 200);
  assert.equal(apkResp.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(await apkResp.text(), 'PK-ANDROID-APK-PAYLOAD');

  const updStillNoZip = await reqJson(app, 'GET', '/api/updates/latest?product=standard', {
    ip: '203.0.113.20',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(updStillNoZip.status, 200);
  assert.equal(updStillNoZip.data.hasRelease, false);

  // 9) 마스터 릴리즈 직접 업로드 형식(releases/standard/v1.0.0/타임스탬프_파일명.apk)도 /api/downloads에 정상 노출됨
  const relKeyApk = 'releases/standard/v1.0.0/1765500000000_CircusStandard_Mobile_v1.0.0.apk';
  store.delete('CircusStandard_Mobile_v1.0.0.apk');
  store.set(relKeyApk, Buffer.from('PK-RELEASE-APK-PAYLOAD'));
  const regApk = await reqJson(app, 'POST', '/api/admin/releases', {
    ip: '198.51.100.10',
    headers: { Authorization: `Bearer ${masterToken}` },
    body: {
      product: 'standard',
      version: '1.0.0',
      r2_key: relKeyApk,
      file_name: 'CircusStandard_Mobile_v1.0.0.apk',
      changelog: '모바일 보급형 최초 배포',
    },
  });
  assert.equal(regApk.status, 200);

  const downRelApk = await reqJson(app, 'GET', '/api/downloads', {
    ip: '203.0.113.20',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert.equal(downRelApk.status, 200);
  assert.equal(downRelApk.data.standard.android?.source, 'release');
  assert.equal(downRelApk.data.standard.android?.file_name, 'CircusStandard_Mobile_v1.0.0.apk');

  const relApkResp = await app.request(downRelApk.data.standard.android.download_url, {
    headers: { 'cf-connecting-ip': '203.0.113.20', Authorization: `Bearer ${userToken}` },
  });
  assert.equal(relApkResp.status, 200);
  assert.equal(await relApkResp.text(), 'PK-RELEASE-APK-PAYLOAD');

  sqlite.close();
});

test('홈페이지 HTML에 다운 탭, 연동 토큰 패널 및 스킨(제작중...) 서브섹션이 포함되어 있다', () => {
  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  assert.match(html, /data-view="down">다운<\/button>/);
  assert.match(html, /id="downView"/);
  assert.match(html, /id="downloadAppsGrid"/);
  assert.match(html, /<h3[^>]*>스킨<\/h3>/);
  assert.match(html, /제작중\.\.\./);

  const recordsSlice = html.slice(html.indexOf('id="recordsView"'), html.indexOf('id="analysisView"'));
  assert.doesNotMatch(recordsSlice, /id="uploadTokenValue"|PC 통합 프로그램 연동 토큰 · 전송 규격 설정/);

  const downSlice = html.slice(html.indexOf('id="downView"'));
  assert.match(downSlice, /PC 통합 프로그램 연동 토큰 · 전송 규격 설정/);
  assert.match(downSlice, /id="uploadTokenValue"/);
  assert.match(html, /모바일 보급형 \(Android APK\)/);
});
