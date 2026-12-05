import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(root, 'src', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const lm = fs.readFileSync(path.join(root, '..', '..', '02_고급형', 'LinMonitor_v9.py'), 'utf8');

test('고급 감시 일일 테이블은 사용자·계정·서버·캐릭터·날짜 단위로 중복을 방지한다', () => {
  assert.ok(app.includes('CREATE TABLE IF NOT EXISTS advanced_monitor_daily'));
  assert.match(app, /UNIQUE\(user_id, account_label, server_name, character_name, summary_date\)/);
  assert.ok(app.includes('ON CONFLICT(user_id, account_label, server_name, character_name, summary_date) DO UPDATE'));
});

test('수집기 ingest가 HP·MP·펫·알람·끊김·감지 집계를 저장한다', () => {
  for (const field of ['min_hp_pct','min_mp_pct','pet_min_hp_pct','hp_sample_count','mp_sample_count','pet_sample_count','alarm_count','disconnect_count','max_monster_count','max_redblood_count']) {
    assert.ok(app.includes(field));
  }
  assert.ok(app.includes('advancedMonitorCount'));
  assert.ok(lm.includes('"character_id": char.get("character_id", "")'));
  assert.ok(lm.includes('"server_name": char.get("server_name", "")'));
});

test('캐릭터 상세 분석 API는 동일 사용자·계정·서버·캐릭터의 감시 집계만 반환한다', () => {
  const start = app.indexOf("api.get('/character-analytics'");
  const end = app.indexOf('// [2-7] 캐릭터 비교', start);
  const route = app.slice(start, end);
  assert.ok(route.includes('FROM advanced_monitor_daily'));
  assert.match(route, /WHERE user_id = \? AND character_name = \? AND account_label = \? AND server_name = \?/);
  assert.ok(route.includes('advanced_monitor: monitorRows.results || []'));
});

test('캐릭터 활동 탭에 고급형 감시 요약을 표시한다', () => {
  assert.ok(html.includes('고급형 감시 기록'));
  assert.ok(html.includes('monitor.min_mp_pct'));
  assert.ok(html.includes('monitor.max_redblood_count'));
});


test('감시 기록 화면은 7·30·90일 조회와 날짜별 추이 차트를 제공한다', () => {
  assert.match(html, /data-monitor-days/);
  assert.match(html, /\[7, 30, 90\]/);
  assert.doesNotMatch(html, /날짜별 HP·MP·펫 최저치 추이/);
  assert.match(html, /날짜별 경보 추이/);
  assert.match(html, /monitorRows\.slice\(\)\.reverse\(\)/);
});

test('서버 정리는 LinMonitor 일일 요약을 365일 기준으로 삭제한다', () => {
  const start = app.indexOf('export async function cleanupExpiredData');
  const end = app.indexOf('async function ensureEnvMaster', start);
  const cleanup = app.slice(start, end);
  assert.match(cleanup, /const monitorCutoffDate = kstDateStr\(-365\)/);
  assert.match(cleanup, /DELETE FROM advanced_monitor_daily WHERE summary_date < \?/);
  assert.match(cleanup, /deletedAdvancedMonitor/);
});
