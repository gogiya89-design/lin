import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

test('내 연동 첫 화면은 프로필·활동·장비·부캐와 통합 요약 영역을 가진다', () => {
  for (const id of ['recordsMainProfile', 'recordsActivityTimeline', 'recordsMainEquipment', 'recordsOtherCharacters', 'recordsAdenaSummary', 'recordsGrowthSummary', 'recordsHuntSummary', 'recordsLevelEta']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
});

test('통합 아이템 검색은 상세 분석 화면 안에 배치한다', () => {
  const analysis = html.indexOf('id="analysisView"');
  const search = html.indexOf('id="unifiedSearchCard"');
  const phase2 = html.indexOf('id="phase2"');
  assert.ok(search > analysis && search < phase2);
  assert.doesNotMatch(html.slice(html.indexOf('id="recordsView"'), analysis), /id="unifiedSearchCard"/);
});

test('메인 화면에서 동기화 신선도와 오늘 사냥 수지 카드를 렌더링하지 않는다', () => {
  assert.doesNotMatch(html.slice(html.indexOf('id="recordsView"'), html.indexOf('id="analysisView"')), /PC 동기화 신선도|오늘의 사냥 수지/);
});

test('대표 캐릭터 지정은 계정별로 독립적으로 유지한다', () => {
  assert.match(app, /UPDATE character_records SET is_main = 0 WHERE user_id = \? AND account_label = \? AND character_name != \?/);
  assert.match(app, /COALESCE\(NULLIF\(account_label, ''\), '계정1'\) = \?/);
});

test('랭킹과 랭킹 정보는 하나의 프로필 블록에서 실제 단원 랭킹 API 순위를 사용한다', () => {
  assert.match(html, /🏆 랭킹 · 순위 정보/);
  assert.match(html, /apiFetch\('\/api\/rankings\?sort=points'\)/);
  assert.match(html, /apiFetch\('\/api\/rankings\?sort=level'\)/);
  assert.match(html, /apiFetch\('\/api\/rankings\?sort=today_exp'\)/);
  assert.match(html, /rankForCurrentUser\(cachedRecordsRankings\.points\)/);
  assert.doesNotMatch(html, /랭킹 정보 통합 영역/);
});

test('마을에서 경험치가 오르면 휴식으로 분류하지 않고, 마을 밖은 사냥터 기준으로 표시한다', () => {
  assert.match(html, /isTown\?\(exp>0\?'마을 경유':'휴식'\):\(exp>0\?'사냥 중':'사냥터 대기'\)/);
});
