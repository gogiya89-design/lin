import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const phase2 = fs.readFileSync(new URL('../public/phase2.js', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

test('내 연동 첫 화면은 상단 신원·활동과 4개 블록·통합 요약 영역을 가진다', () => {
  for (const id of ['recordsIdentityBar', 'recordsMainProfile', 'recordsRankingBlock', 'recordsRankList', 'recordsActivityTimeline', 'recordsMainEquipment', 'recordsOtherCharacters', 'recordsAdenaSummary', 'recordsGrowthSummary', 'recordsHuntSummary', 'recordsLevelEta']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /data-eta-days="3"/);
  assert.match(html, /data-eta-days="7"/);
});

test('통합 아이템 검색과 부캐·일별·사냥구간·자산 탭은 상세 분석 화면 안에 배치한다', () => {
  const records = html.indexOf('id="recordsView"');
  const analysis = html.indexOf('id="analysisView"');
  const search = html.indexOf('id="unifiedSearchCard"');
  const phase2El = html.indexOf('id="phase2"');
  assert.ok(search > analysis && search < phase2El);
  const recordsSlice = html.slice(records, analysis);
  assert.doesNotMatch(recordsSlice, /id="unifiedSearchCard"|data-rec-tab=/);
  for (const tab of ['subchars', 'candles']) {
    assert.match(phase2, new RegExp(`data-tab="${tab}"`));
  }
  for (const removed of ['assets', 'heatmap', 'daily', 'sessions']) {
    assert.doesNotMatch(phase2, new RegExp(`data-tab="${removed}"`));
  }
});

test('메인 화면에서 동기화 신선도와 오늘 사냥 수지 카드를 렌더링하지 않는다', () => {
  assert.doesNotMatch(html.slice(html.indexOf('id="recordsView"'), html.indexOf('id="analysisView"')), /PC 동기화 신선도|오늘의 사냥 수지/);
});

test('대표 캐릭터 지정은 계정별로 독립적으로 유지한다', () => {
  assert.match(app, /UPDATE character_records SET is_main = 0 WHERE user_id = \? AND account_label = \? AND character_name != \?/);
  assert.match(app, /COALESCE\(NULLIF\(account_label, ''\), '계정1'\) = \?/);
});

test('랭킹 블록은 실제 단원 랭킹 API 순위를 사용한다', () => {
  assert.match(html, /🏆 랭킹/);
  assert.match(html, /apiFetch\('\/api\/rankings\?sort=points'\)/);
  assert.match(html, /apiFetch\('\/api\/rankings\?sort=level'\)/);
  assert.match(html, /apiFetch\('\/api\/rankings\?sort=today_surge'\)/);
  assert.match(html, /apiFetch\('\/api\/rankings\?sort=invites'\)/);
  assert.match(html, /apiFetch\('\/api\/rankings\?sort=wallet'\)/);
  assert.match(html, /apiFetch\('\/api\/rankings\?sort=golden_goblin'\)/);
  assert.match(html, /rankForCurrentUser\(cachedRecordsRankings\.points\)/);
  assert.doesNotMatch(html, /랭킹 정보 통합 영역/);
});

test('대표 캐릭터 사냥·휴식 카드는 통합 상태 판정 기준으로 사냥중·휴식중·확인 지연·미접속 상태를 표시한다', () => {
  assert.match(html, /const st = evaluateCharacterActivityState\(r, cachedMySessions, now\);/);
  assert.match(html, /minsAgo == null \|\| minsAgo <= staleLimitMin\) && recentExpUp && !isTown/);
  assert.match(html, /`사냥중\$\{location \? ` · \$\{location\}` : ''\}`/);
  assert.match(html, /`휴식중\$\{location \? ` · \$\{location\}` : ''\}`/);
  assert.match(html, /let label = st\.isUncollected \? st\.onlineLabel : '미접속'/);
});
