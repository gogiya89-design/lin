import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(APP_ROOT, 'public');

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = buf.subarray(0, 8);
  assert.deepEqual(
    [...sig],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    `${path.basename(filePath)} must have a valid PNG signature`
  );
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height, bytes: buf.length };
}

test('PWA manifest.webmanifest는 필수 필드와 분리된 any/maskable 아이콘을 충족한다', () => {
  const raw = fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.webmanifest'), 'utf8');
  const manifest = JSON.parse(raw);

  assert.equal(manifest.id, '/');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.ok(typeof manifest.short_name === 'string' && manifest.short_name.length > 0 && manifest.short_name.length <= 12);
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);

  const has192Any = manifest.icons.some((i) => i.src === '/pwa-192x192.png' && i.sizes === '192x192' && i.purpose === 'any');
  const has512Any = manifest.icons.some((i) => i.src === '/pwa-512x512.png' && i.sizes === '512x512' && i.purpose === 'any');
  const has512Mask = manifest.icons.some((i) => i.src === '/pwa-maskable-512x512.png' && i.sizes === '512x512' && i.purpose === 'maskable');
  assert.ok(has192Any, '192x192 any 아이콘 누락');
  assert.ok(has512Any, '512x512 any 아이콘 누락');
  assert.ok(has512Mask, '512x512 maskable 아이콘 누락');
});

test('PWA PNG 아이콘 파일들이 실제 지정 해상도로 존재한다', () => {
  const p192 = readPngDimensions(path.join(PUBLIC_DIR, 'pwa-192x192.png'));
  assert.equal(p192.width, 192);
  assert.equal(p192.height, 192);

  const p512 = readPngDimensions(path.join(PUBLIC_DIR, 'pwa-512x512.png'));
  assert.equal(p512.width, 512);
  assert.equal(p512.height, 512);

  const pm512 = readPngDimensions(path.join(PUBLIC_DIR, 'pwa-maskable-512x512.png'));
  assert.equal(pm512.width, 512);
  assert.equal(pm512.height, 512);

  const apple = readPngDimensions(path.join(PUBLIC_DIR, 'apple-touch-icon.png'));
  assert.equal(apple.width, 180);
  assert.equal(apple.height, 180);

  assert.ok(fs.existsSync(path.join(PUBLIC_DIR, 'icon.svg')));
});

test('Service Worker(sw.js)는 /api/ 요청을 캐시하지 않고 정적 쉘만 관리한다', () => {
  const sw = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
  assert.match(sw, /pathname\.startsWith\(['"]\/api\/['"]\)/);
  assert.match(sw, /SKIP_WAITING/);
  assert.match(sw, /caches\.delete/);
});

test('index.html에 PWA 메타태그, 모바일 하단 내비게이션, 오프라인 배너, 마이페이지 PWA 설치 패널이 포함된다', () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');

  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /<link\s+rel="manifest"\s+href="\/manifest\.webmanifest"/);
  assert.match(html, /<link\s+rel="apple-touch-icon"[^>]+href="\/apple-touch-icon\.png"/);
  assert.match(html, /id="offlineStatusBanner"/);
  assert.match(html, /id="mypagePwaPanel"/);
  assert.match(html, /id="pwaInstallBtn"/);
  assert.match(html, /id="pwaIosGuideBox"/);
  assert.match(html, /id="mobileBottomNav"/);
  assert.match(html, /id="mobileMoreSheet"/);
  assert.match(html, /navigator\.serviceWorker\.register\(['"]\/sw\.js['"]\)/);
  assert.match(html, /beforeinstallprompt/);
  assert.match(html, /display-mode:\s*standalone/);
});

test('phase2.js와 boss.js가 좁은 모바일 화면에서도 가로 넘침 없이 그리드를 축소한다', () => {
  const p2 = fs.readFileSync(path.join(PUBLIC_DIR, 'phase2.js'), 'utf8');
  const boss = fs.readFileSync(path.join(PUBLIC_DIR, 'boss.js'), 'utf8');

  assert.match(p2, /minmax\(min\(100%,280px\),1fr\)/);
  assert.match(p2, /@media \(max-width: 520px\)[\s\S]*\.p2-vs-stats6/);
  assert.match(boss, /minmax\(min\(100%,250px\),1fr\)/);
  assert.match(boss, /flex:1 1 220px;min-width:0;/);
});

test('server.js와 src/worker.js가 PWA 엔드포인트 라우팅 및 캐시 정책을 포함한다', () => {
  const srv = fs.readFileSync(path.join(APP_ROOT, 'server.js'), 'utf8');
  const wrk = fs.readFileSync(path.join(APP_ROOT, 'src', 'worker.js'), 'utf8');

  for (const route of ['/manifest.webmanifest', '/sw.js', '/icon.svg', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png', 'apple-touch-icon.png']) {
    assert.ok(srv.includes(route), `server.js missing route ${route}`);
  }
  assert.match(wrk, /\/sw\.js/);
  assert.match(wrk, /\/manifest\.webmanifest/);
});
