import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EQUIP_SLOT_ORDER,
  normalizeHomepageUrl,
  normalizeSyncIntervalMin,
  sortEquipmentBySlot,
  calcEquipEnhanceSum,
  parseStructuredItems,
  extractProfile,
  extractCharacterList,
  subMeetsCriteria,
  classifyWarehouseCapture,
} from '../parser.js';

test('normalizeHomepageUrl allows https and localhost only', () => {
  assert.equal(normalizeHomepageUrl(''), 'https://lin.pierrot.workers.dev');
  assert.equal(normalizeHomepageUrl('https://my.site.kr/abc'), 'https://my.site.kr');
  assert.equal(normalizeHomepageUrl('http://127.0.0.1:8787/test'), 'http://127.0.0.1:8787');
  assert.equal(normalizeHomepageUrl('http://insecure.example.com'), '');
  assert.equal(normalizeHomepageUrl('javascript:alert(1)'), '');
});

test('normalizeSyncIntervalMin enforces 10..60 integer range and rejects booleans', () => {
  assert.equal(normalizeSyncIntervalMin(10), 10);
  assert.equal(normalizeSyncIntervalMin('30'), 30);
  assert.equal(normalizeSyncIntervalMin(60), 60);
  assert.equal(normalizeSyncIntervalMin(5), null);
  assert.equal(normalizeSyncIntervalMin(120), null);
  assert.equal(normalizeSyncIntervalMin(true), null);
  assert.equal(normalizeSyncIntervalMin('abc'), null);
});

test('sortEquipmentBySlot follows canonical 12-slot order and splits two rings', () => {
  assert.deepEqual(EQUIP_SLOT_ORDER, [
    '무기', '투구', '방패', '티셔츠', '갑옷', '망토',
    '부츠', '벨트', '장갑', '목걸이', '반지1', '반지2',
  ]);
  const sorted = sortEquipmentBySlot([
    { name: '멸마의 반지', enchant: 0 },
    { name: '+6 강철 부츠', enchant: 6 },
    { name: '+9 다마스커스 검', enchant: 9 },
    { name: '변신 조종 반지', enchant: 0 },
    { name: '+4 티셔츠', enchant: 4 },
    { name: '+7 요정족 방패', enchant: 7 },
    { name: '+8 레이피어 (스왑)', enchant: 8, is_swap: true },
  ]);
  assert.deepEqual(
    sorted.map((x) => x.slot),
    ['무기', '방패', '티셔츠', '부츠', '반지1', '반지2', '무기']
  );
  // Swap item (+8 레이피어) MUST be excluded from enhance sum!
  assert.equal(calcEquipEnhanceSum(sorted), 9 + 7 + 4 + 6);
});

test('parseStructuredItems & extractProfile handle nested PlayNC JSON', () => {
  const sampleEquip = {
    data: {
      items: [
        { itemId: 1, itemName: '강철 투구', enchantLevel: 6, slotName: '투구' },
        { itemId: 2, itemName: '일본도', enchantLevel: 9, slotName: '무기' },
      ],
    },
  };
  const items = parseStructuredItems(sampleEquip, { equipment: true });
  assert.equal(items.length, 2);
  assert.equal(items[0].name, '+9 일본도');
  assert.equal(items[0].slot, '무기');
  assert.equal(items[1].name, '+6 강철 투구');

  const profile = extractProfile({
    data: {
      characterId: 'ch-101',
      characterName: '기사단원',
      serverName: '데포로쥬',
      pledgeName: '서커스단',
      className: '기사',
      level: 52,
      expPercent: '43.2189%',
      adena: '1,234,567',
      mapName: '기란 감옥 2층',
      isOnline: true,
      stat: { str: 22, ac: -55, nowHp: 820, maxHp: 900 },
    },
  });
  assert.equal(profile.character_name, '기사단원');
  assert.equal(profile.level, 52);
  assert.equal(profile.exp_percent, 43.2189);
  assert.equal(profile.adena, 1234567);
  assert.equal(profile.ac, -55);
  assert.equal(profile.is_online, true);
});

test('extractCharacterList and subMeetsCriteria match desktop collector rules', () => {
  const chars = extractCharacterList({
    data: {
      characters: [
        { characterId: '1', characterName: '본캐', serverName: '데포로쥬', level: 52, adena: 500000, isRepresentative: true },
        { characterId: '2', characterName: '저렙창고', serverName: '데포로쥬', level: 5, adena: 2000 },
        { characterId: '3', characterName: '무시캐', serverName: '데포로쥬', level: 3, adena: 100 },
      ],
    },
  });
  assert.equal(chars.length, 3);
  assert.deepEqual(
    chars.filter(subMeetsCriteria).map((c) => c.character_name),
    ['본캐', '저렙창고']
  );
  assert.equal(classifyWarehouseCapture('/api/character/warehouse?type=inventory', '', {}), 'inventory');
  assert.equal(classifyWarehouseCapture('/api/character/warehouse', '일반창고', {}), 'warehouse');
});
