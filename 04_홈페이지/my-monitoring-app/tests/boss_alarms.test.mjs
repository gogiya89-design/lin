import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDefaultBossPresets,
  defaultNotificationPrefs,
  validateDiscordWebhookUrl,
  validateTelegramConfig,
  findDueBossTimers,
  formatBossAlarmMessage,
  sanitizeBossTimers,
  sanitizeMonitorEvents,
} from '../src/boss_alarms.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

test('고급형 전용 monitor_events는 기본 전부 OFF이며 최소 쿨다운 하한을 강제한다', () => {
  const prefs = defaultNotificationPrefs();
  for (const key of ['redblood', 'monster', 'hp', 'mp', 'pet', 'disconnect']) {
    assert.equal(prefs.monitor_events[key].enabled, false);
  }
  const clamped = sanitizeMonitorEvents({
    redblood: { enabled: true, cooldown_sec: 1 },
    monster: { enabled: true, cooldown_sec: 5 },
    hp: { enabled: true, cooldown_sec: 3 },
    mp: { enabled: true, cooldown_sec: 0 },
    pet: { enabled: true, cooldown_sec: 10 },
    disconnect: { enabled: true, cooldown_sec: 99999 },
  });
  assert.equal(clamped.redblood.cooldown_sec, 20);
  assert.equal(clamped.monster.cooldown_sec, 30);
  assert.equal(clamped.hp.cooldown_sec, 60);
  assert.equal(clamped.mp.cooldown_sec, 60);
  assert.equal(clamped.pet.cooldown_sec, 60);
  assert.equal(clamped.disconnect.cooldown_sec, 3600);
});

test('기본 보스 프리셋은 총 94개이며 09:00 에이션트 자이언트를 포함한다', () => {
  const presets = buildDefaultBossPresets();
  assert.equal(presets.length, 94);
  const nineAg = presets.find((p) => p.group === '메인탐' && p.hour === 9 && p.boss === '에이션트 자이언트');
  assert.ok(nineAg, '09:00 에이션트 자이언트가 기본 프리셋에 포함되어야 함');
  const main09 = presets.filter((p) => p.group === '메인탐' && p.hour === 9);
  assert.equal(main09.length, 13);
  const oman = presets.filter((p) => p.group === '오만 보스');
  assert.equal(oman.length, 2);
  assert.ok(oman.every((p) => p.isRandomWindow && p.hour === 23 && p.endHour === 24));
});

test('기본 알림 채널은 PC만 ON, Discord/Telegram/홈페이지 알림은 모두 OFF다', () => {
  const prefs = defaultNotificationPrefs();
  assert.equal(prefs.channels.discord, false);
  assert.equal(prefs.channels.telegram, false);
  assert.equal(prefs.channels.web, false);
  assert.equal(prefs.channels.pc, true);
  assert.equal(prefs.events.boss_alarm, true);
  assert.equal(prefs.events.level_up, false);
});

test('Discord Webhook / Telegram 검증은 허용되지 않은 호스트와 로컬 주소를 차단한다', () => {
  assert.equal(validateDiscordWebhookUrl('https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz1234').valid, true);
  assert.equal(validateDiscordWebhookUrl('http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz1234').valid, false);
  assert.equal(validateDiscordWebhookUrl('https://127.0.0.1/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz1234').valid, false);
  assert.equal(validateDiscordWebhookUrl('https://evil.example.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz1234').valid, false);
  assert.equal(validateDiscordWebhookUrl('https://169.254.169.254/latest/meta-data').valid, false);

  assert.equal(validateTelegramConfig('123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ1234', '-1001234567890').valid, true);
  assert.equal(validateTelegramConfig('bad-token', '12345').valid, false);
  assert.equal(validateTelegramConfig('123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ1234', 'http://evil').valid, false);
});

test('자정 직전(KST 23:55)에 00:00 출현(5분 전) 보스 알람을 정확히 감지한다', () => {
  // 2026-12-06 14:55:00 UTC === 2026-12-06 23:55:00 KST (Sunday night -> Monday 00:00)
  const nowUtc = new Date('2026-12-06T14:55:00Z');
  const timers = [
    { id: '1', boss: '드레이크', group: '드레·이프탐', hour: 0, minute: 0, leadMin: 5, days: [1], enabled: true }, // 월요일 00:00
    { id: '2', boss: '이프리트', group: '드레·이프탐', hour: 0, minute: 0, leadMin: 5, days: [2], enabled: true }, // 화요일 00:00 (제외)
    { id: '3', boss: '카스파', group: '카파탐', hour: 1, minute: 0, leadMin: 5, days: [0, 1, 2, 3, 4, 5, 6], enabled: true },
  ];
  const due = findDueBossTimers(timers, nowUtc);
  assert.deepEqual(due.map((d) => d.boss), ['드레이크']);
});

test('메시지 포맷 옵션과 sanitizeBossTimers가 올바르게 동작한다', () => {
  const items = [
    { boss: '네크로맨서', group: '카파탐', hour: 21, minute: 0, leadMin: 5, note: '본던 6층 법진' },
  ];
  const full = formatBossAlarmMessage(items, {
    format: { prefix: '[테스트]', include_group: true, include_location: true, include_remaining: true, include_time: true },
  });
  assert.match(full, /\[테스트\]/);
  assert.match(full, /5분 전/);
  assert.match(full, /21:00/);
  assert.match(full, /\[카파탐\]/);
  assert.match(full, /본던 6층 법진/);

  const minimal = formatBossAlarmMessage(items, {
    format: { prefix: '', include_group: false, include_location: false, include_remaining: false, include_time: false },
  });
  assert.doesNotMatch(minimal, /\[카파탐\]/);
  assert.doesNotMatch(minimal, /본던 6층 법진/);
  assert.doesNotMatch(minimal, /21:00/);

  const tooMany = sanitizeBossTimers(Array.from({ length: 305 }, () => ({ boss: 'a', hour: 0 })));
  assert.equal(tooMany.ok, false);
});

test('알람설정 메뉴 명칭 변경 및 간편 한줄메모 알람 첫 화면 구성을 유지한다', () => {
  const indexHtml = fs.readFileSync(path.join(APP_ROOT, 'public/index.html'), 'utf8');
  const bossJs = fs.readFileSync(path.join(APP_ROOT, 'public/boss.js'), 'utf8');

  assert.match(indexHtml, /data-view="boss">⏰ 알람설정<\/button>/);
  assert.doesNotMatch(indexHtml, /data-view="boss">⏰ 보스타임<\/button>/);

  assert.match(bossJs, /subTab:\s*'quick'/);
  assert.match(bossJs, /state\.subTab\s*=\s*'quick';/);
  assert.match(bossJs, /<h2 class="section-title">⏰ 알람설정<\/h2>/);
  assert.match(bossJs, /data-boss-subtab="quick">⏰ 간편 알람 설정<\/button>/);
  assert.match(bossJs, /data-boss-subtab="schedule">📋 보스 시간표 · 등록<\/button>/);
  assert.match(bossJs, /data-boss-subtab="settings">🔔 알림 채널 · 내용 설정<\/button>/);
  assert.match(bossJs, /data-quick-hour=/);
  assert.match(bossJs, /id="quickAlarmMinute"/);
  assert.match(bossJs, /data-quick-min=/);
  assert.match(bossJs, /id="quickAlarmMemo"/);
  assert.match(bossJs, /id="quickAlarmAddBtn"/);
});

