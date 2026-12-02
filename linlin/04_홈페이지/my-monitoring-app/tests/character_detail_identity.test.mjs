// 캐릭터 상세 모달의 장비 이력이 사용자·계정·서버·캐릭터 범위를 유지하는지 정적 계약 검사
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(root, 'src', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const routeStart = app.indexOf("api.get('/equip-timeline'");
const routeEnd = app.indexOf("// [2-5] 계정 내 부캐 조회", routeStart);
const route = app.slice(routeStart, routeEnd);

test('장비 이력 API는 마스터의 대상 사용자 조회를 지원하되 일반 사용자는 본인 데이터만 조회', () => {
  assert.ok(route.includes("const reqUserId = toIntOrNull(c.req.query('user_id'))"));
  assert.ok(route.includes("user.role === 'master' && reqUserId ? reqUserId : user.id"));
  assert.ok(route.includes('.bind(targetUserId, characterName, accountLabel, serverName)'));
});

test('장비 이력 SQL은 계정과 서버까지 캐릭터 범위를 좁힌다', () => {
  assert.match(route, /WHERE user_id = \? AND character_name = \?[\s\S]*account_label = \?[\s\S]*server_name = \?/);
});

test('캐릭터 상세창은 현재 선택 캐릭터의 계정·서버 및 마스터 대상 사용자로 장비 이력을 요청한다', () => {
  assert.ok(html.includes('/api/equip-timeline?character=${encodeURIComponent(r.character_name)}${aq}${uq}'));
  assert.ok(html.includes("const aq = `&account_label=${encodeURIComponent(r.account_label || '계정1')}&server_name=${encodeURIComponent(r.server_name || '')}`"));
  assert.ok(html.includes("const uq = r.user_id && isMasterEffective() ? `&user_id=${encodeURIComponent(r.user_id)}` : ''"));
});


test('성장·사냥 상세 조회도 사용자·계정·서버·캐릭터를 모두 정확히 일치시킨다', () => {
  const start = app.indexOf("api.get('/character-analytics'");
  const end = app.indexOf('// [2-7] 캐릭터 비교', start);
  const route = app.slice(start, end);
  assert.match(route, /r\.account_label = \?/);
  assert.match(route, /r\.server_name = \?/);
  assert.match(route, /AND account_label = \?[\s\S]*AND server_name = \?/);
  assert.ok(route.includes('.bind(targetUserId, characterName, accountLabel, serverName)'));
});
