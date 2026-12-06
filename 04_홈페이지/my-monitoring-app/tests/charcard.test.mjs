// 캐릭터 상태창의 판단 로직 검증: node --test tests/charcard.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'charcard.js');
const sandbox = { window: {}, console, URL };
vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox);
const u = sandbox.window.CharCard.util;
// vm 안에서 만들어진 배열/객체는 프로토타입이 달라 deepEqual이 어긋나므로 JSON으로 풀어서 비교한다.
const plain = (v) => JSON.parse(JSON.stringify(v));

const NOW = Date.parse('2026-11-30T12:00:00.000Z');
const minsAgo = (m) => new Date(NOW - m * 60000).toISOString();

test('접속 상태: 전송 주기 + 15분 이내만 접속 중, 오래되면 단정하지 않는다', () => {
  assert.equal(u.onlineState({ is_online: 1, updated_at: minsAgo(3) }, NOW).kind, 'online');
  assert.equal(u.onlineState({ is_online: 1, updated_at: minsAgo(45) }, NOW).kind, 'online');
  assert.equal(u.onlineState({ is_online: 1, updated_at: minsAgo(46) }, NOW).kind, 'stale');
  sandbox.window.__CIRCUS_SYNC_INTERVAL_MIN = 10;
  assert.equal(u.onlineState({ is_online: 1, updated_at: minsAgo(25) }, NOW).kind, 'online');
  assert.equal(u.onlineState({ is_online: 1, updated_at: minsAgo(26) }, NOW).kind, 'stale');
  sandbox.window.__CIRCUS_SYNC_INTERVAL_MIN = 60;
  assert.equal(u.onlineState({ is_online: 1, updated_at: minsAgo(75) }, NOW).kind, 'online');
  assert.equal(u.onlineState({ is_online: 1, updated_at: minsAgo(76) }, NOW).kind, 'stale');
  delete sandbox.window.__CIRCUS_SYNC_INTERVAL_MIN;
  assert.equal(u.onlineState({ is_online: 0, updated_at: minsAgo(3) }, NOW).kind, 'offline');
  assert.equal(u.onlineState({ is_online: null, updated_at: minsAgo(3) }, NOW).kind, 'unknown');
  assert.equal(u.onlineState({ updated_at: minsAgo(3) }, NOW).kind, 'unknown');
});

test('갱신 시각 문구', () => {
  assert.equal(u.ageLabel(0), '방금');
  assert.equal(u.ageLabel(12), '12분 전');
  assert.equal(u.ageLabel(180), '3시간 전');
  assert.equal(u.ageLabel(3000), '2일 전');
  assert.equal(u.ageLabel(null), '');
  assert.equal(u.ageMinutes('이상한값', NOW), null);
});

test('HP/MP 게이지: 버프로 최대치를 넘으면 가득 채우고 초과분을 따로 센다', () => {
  assert.deepEqual(plain(u.gaugeParts(398, 356)), { fill: 100, over: 42, now: 398, max: 356 });
  const half = u.gaugeParts(50, 200);
  assert.equal(half.fill, 25);
  assert.equal(half.over, 0);
  assert.equal(u.gaugeParts(null, null), null);
  assert.equal(u.gaugeParts(null, 300).fill, 0);
  assert.equal(u.gaugeParts(120, 0).fill, 100);
});

test('성향 위치: 카오틱 끝 0%, 중립 50%, 라우풀 끝 100%', () => {
  assert.equal(u.alignPosition(-32768), 0);
  assert.equal(u.alignPosition(32767), 100);
  assert.ok(Math.abs(u.alignPosition(0) - 50) < 0.01);
  assert.equal(u.alignPosition(99999), 100);
  assert.equal(u.alignPosition(null), null);
});

test('장비 슬롯: 부위 이름으로 칸을 정하고, 못 맞춘 장비는 따로 남긴다', () => {
  assert.equal(u.slotOf({ name: '+6 요정족 활', body_part: '무기' }), '무기');
  assert.equal(u.slotOf({ name: '요정족 티셔츠', body_part: '상의' }), '티셔츠', "'상의'여도 이름이 티셔츠면 티셔츠");
  assert.equal(u.slotOf({ name: '미스릴 판금 갑옷', body_part: '상의' }), '갑옷');
  assert.equal(u.slotOf({ name: '수호의 방패', body_part: '' }), '방패');
  assert.equal(u.slotOf({ name: '알 수 없는 물건', body_part: '이상한부위' }), null);

  const items = [
    { name: '반지 A', body_part: '반지' }, { name: '반지 B', body_part: '반지' }, { name: '반지 C', body_part: '반지' },
    { name: '요정족 활', body_part: '무기' }, { name: '정체불명', body_part: '???' },
  ];
  const { slots, rest } = u.assignSlots(items);
  assert.equal(slots.filter((s) => s.label === '반지' && s.item).length, 2, '반지 칸은 2개');
  assert.deepEqual(plain(rest.map((r) => r.name).sort()), ['반지 C', '정체불명']);
  assert.equal(slots.find((s) => s.label === '무기').item.name, '요정족 활');
});

test('장비 스냅샷 읽기: JSON, 예전 문자열 형식, 깨진 값', () => {
  assert.equal(u.parseEquipment(JSON.stringify([{ name: 'A' }, { name: '' }, 'B'])).length, 2);
  assert.deepEqual(plain(u.parseEquipment('요정족 활, 투구').map((i) => i.name)), ['요정족 활', '투구']);
  assert.deepEqual(plain(u.parseEquipment('')), []);
  assert.deepEqual(plain(u.parseEquipment('{"a":1}')), []);
});

test('PlayNC 이미지는 불러오지 않는다 (장비는 이름과 강화·축복만 표시)', () => {
  const src = fs.readFileSync(file, 'utf8');
  assert.ok(!/h\(\s*'img'/.test(src), '<img>를 만들면 안 됨');
  assert.ok(!/\.src\s*=|image_url|icon_url|plaync\.com/.test(src), '이미지 주소를 다루면 안 됨');
  assert.equal(u.safeIconUrl, undefined);
});
