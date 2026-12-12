import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const INDEX_PATH = path.join(PUBLIC_DIR, 'index.html');
const PHASE2_PATH = path.join(PUBLIC_DIR, 'phase2.js');
const BOSS_PATH = path.join(PUBLIC_DIR, 'boss.js');

function extractDivBlock(html, id) {
  const marker = `<div id="${id}"`;
  const start = html.indexOf(marker);
  assert.ok(start !== -1, `Missing #${id}`);
  const re = /<\/?div\b[^>]*>/gi;
  re.lastIndex = start;
  let depth = 0;
  let match;
  while ((match = re.exec(html)) !== null) {
    if (match[0].startsWith('</')) {
      depth--;
      if (depth === 0) {
        return html.slice(start, match.index + match[0].length);
      }
    } else {
      depth++;
    }
  }
  assert.fail(`Unclosed #${id}`);
}

test('로그인/가입 게이트(#authGateBox)에 가입전에 예시 미리보기 버튼이 존재한다', () => {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  const gateBox = extractDivBlock(html, 'authGateBox');
  assert.match(gateBox, /id="enterGuestPreviewBtn"/);
  assert.match(gateBox, />가입전에 예시 미리보기<\/button>/);
});

test('예시 미리보기 모드에서 다운로드·토큰·변경 요청이 안전하게 차단되고 미리보기 안내가 표시된다', () => {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');

  assert.match(html, /async function enterGuestPreview\(/);
  assert.match(html, /async function exitGuestPreview\(/);
  assert.match(html, /window\.__CIRCUS_PREVIEW_API\s*=\s*handleGuestPreviewApi;/);
  assert.match(html, /if\s*\(guestPreviewMode\)\s*\{\s*return handleGuestPreviewApi\(path,\s*options\);/);

  // Non-GET mutations blocked cleanly
  assert.match(html, /if\s*\(method\s*!==\s*'GET'\s*&&\s*method\s*!==\s*'HEAD'\)\s*\{[\s\S]*?미리보기 화면입니다\./);

  // Token UI hides action buttons and shows preview notice
  assert.match(html, /\[toggleEl,\s*copyEl,\s*aiEl,\s*rotateEl\]\.forEach\(\(b\)\s*=>\s*b\?\.classList\.add\('hidden'\)\)/);
  assert.match(html, /valEl\.textContent\s*=\s*'미리보기 화면입니다\./);

  // Downloads view shows disabled preview button and preview R2 notice for PC & Android cards
  assert.match(html, /loadDownloadsView[\s\S]*?if\s*\(guestPreviewMode\)\s*\{[\s\S]*?text:\s*'미리보기 화면입니다\.'/);
  assert.match(html, /renderAndroidCard[\s\S]*?if\s*\(guestPreviewMode\)\s*\{[\s\S]*?text:\s*'미리보기 화면입니다\.'/);

  // Mock /api/downloads shape matches loadDownloadsView (data.standard, data.standard.android, data.advanced)
  assert.match(html, /if\s*\(pathname\s*===\s*'\/api\/downloads'\)\s*\{\s*return\s*\{[\s\S]*?standard:\s*\{[\s\S]*?installer:[\s\S]*?android:[\s\S]*?\},\s*advanced:\s*\{/);

  // Mock /api/boss-timers uses catalog[].name & timer.leadMin matching boss.js
  assert.match(html, /leadMin:\s*5/);
  assert.match(html, /catalog:\s*\[\s*\{\s*name:\s*'카스파'/);

  // Admin route blocked in guest preview
  assert.match(html, /if\s*\(view\s*===\s*'admin'\s*&&\s*\(guestPreviewMode\s*\|\|\s*!isMasterEffective\(\)\)\)/);
});

test('phase2.js와 boss.js가 게스트 미리보기 API 우회 및 reset()을 지원한다', () => {
  const phase2 = fs.readFileSync(PHASE2_PATH, 'utf8');
  const boss = fs.readFileSync(BOSS_PATH, 'utf8');

  assert.match(phase2, /window\.__CIRCUS_GUEST_PREVIEW\s*&&\s*typeof window\.__CIRCUS_PREVIEW_API\s*===\s*'function'/);
  assert.match(phase2, /reset:\s*function\s*\(\)/);

  assert.match(boss, /window\.__CIRCUS_GUEST_PREVIEW\s*&&\s*typeof window\.__CIRCUS_PREVIEW_API\s*===\s*'function'/);
  assert.match(boss, /reset\(\)\s*\{/);
});

test('public/index.html, phase2.js, boss.js의 모든 자바스크립트가 문법 오류 없이 파싱된다', () => {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  const scriptRe = /<script(?![^>]*\bsrc=)(?![^>]*\bld\+json\b)[^>]*>([\s\S]*?)<\/script>/gi;
  let idx = 0;
  let m;
  while ((m = scriptRe.exec(html)) !== null) {
    idx++;
    const code = m[1];
    assert.doesNotThrow(() => new vm.Script(code, { filename: `index-inline-${idx}.js` }));
  }
  assert.ok(idx >= 1, 'Expected at least one inline script in index.html');

  assert.doesNotThrow(() => new vm.Script(fs.readFileSync(PHASE2_PATH, 'utf8'), { filename: 'phase2.js' }));
  assert.doesNotThrow(() => new vm.Script(fs.readFileSync(BOSS_PATH, 'utf8'), { filename: 'boss.js' }));
});
