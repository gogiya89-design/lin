import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const ANDROID_ROOT = path.join(REPO_ROOT, '06_안드로이드보급형');

test('안드로이드 보급형 APK 프로젝트 필수 파일 및 GitHub Actions 빌드 워크플로우가 존재한다', () => {
  const required = [
    path.join(ANDROID_ROOT, 'settings.gradle.kts'),
    path.join(ANDROID_ROOT, 'build.gradle.kts'),
    path.join(ANDROID_ROOT, 'app', 'build.gradle.kts'),
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'AndroidManifest.xml'),
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'data', 'SecurePrefs.kt'),
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'data', 'AccountCookieStore.kt'),
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'collector', 'PlayNcParser.kt'),
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'collector', 'PlayNcWebCollector.kt'),
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'sync', 'HomepageIngestClient.kt'),
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'service', 'AutoCollectService.kt'),
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'ui', 'MainActivity.kt'),
    path.join(ANDROID_ROOT, 'app', 'src', 'test', 'java', 'com', 'circus', 'standardmobile', 'PlayNcParserTest.kt'),
    path.join(REPO_ROOT, '.github', 'workflows', 'build-android-apk.yml'),
  ];
  for (const p of required) {
    assert.ok(fs.existsSync(p), `Missing Android project file: ${p}`);
  }
});

test('AndroidManifest는 접근성 권한 없이 HTTPS 전용, 백업 차단 및 dataSync 포그라운드 서비스만 사용한다', () => {
  const manifest = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'AndroidManifest.xml'),
    'utf8'
  );
  assert.doesNotMatch(manifest, /BIND_ACCESSIBILITY_SERVICE|AccessibilityService/i);
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /FOREGROUND_SERVICE_DATA_SYNC/);
  assert.match(manifest, /android:foregroundServiceType="dataSync"/);
});

test('PlayNcWebCollector, PlayNcParser, HomepageIngestClient 보안·수집 규약 검증', () => {
  const collector = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'collector', 'PlayNcWebCollector.kt'),
    'utf8'
  );
  const parser = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'collector', 'PlayNcParser.kt'),
    'utf8'
  );
  const ingest = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'sync', 'HomepageIngestClient.kt'),
    'utf8'
  );

  assert.match(collector, /allowFileAccess\s*=\s*false/);
  assert.match(collector, /MIXED_CONTENT_NEVER_ALLOW/);
  assert.match(collector, /isPlayNcOrigin/);
  assert.match(collector, /addDocumentStartJavaScript/);
  assert.match(collector, /triggerActiveCharacterFetches/);
  assert.match(collector, /preAdena/);
  assert.match(collector, /"client_mode", "standard"/);

  const cookieStore = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'data', 'AccountCookieStore.kt'),
    'utf8'
  );
  assert.match(cookieStore, /MULTI_PROFILE/);
  assert.match(cookieStore, /ProfileStore/);
  assert.match(cookieStore, /prepareAccountSession/);

  assert.match(parser, /SUB_MIN_LEVEL\s*=\s*10/);
  assert.match(parser, /SUB_MIN_ADENA\s*=\s*1000L/);
  assert.match(parser, /li1_\$hex/);

  assert.match(ingest, /startsWith\("https:\/\/"\)/);
  assert.match(ingest, /Authorization", "Bearer \$token"/);
  assert.match(ingest, /X-Device-Hwid/);

  const securePrefs = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'data', 'SecurePrefs.kt'),
    'utf8'
  );
  const autoService = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'service', 'AutoCollectService.kt'),
    'utf8'
  );
  const mainActivity = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app', 'src', 'main', 'java', 'com', 'circus', 'standardmobile', 'ui', 'MainActivity.kt'),
    'utf8'
  );

  assert.match(securePrefs, /fun getLastLog\(/);
  assert.match(securePrefs, /fun setLastLog\(/);
  assert.match(autoService, /prefs\.setLastLog\(/);
  assert.match(autoService, /자동 전송 완료/);
  assert.match(mainActivity, /prefs\.getLastLog\(/);
  assert.match(mainActivity, /prefs\.setLastLog\(/);
});
