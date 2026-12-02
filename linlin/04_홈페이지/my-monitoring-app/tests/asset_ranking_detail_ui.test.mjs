import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('asset ranking entries open the matching character detail and asset history tab', () => {
  assert.match(html, /data-asset-rank-index=/);
  assert.match(html, /cachedMyRecords[\s\S]*?account_label[\s\S]*?server_name/);
  assert.match(html, /openCharacterDetailModal\(detailRecord, \{ isPublicView: false \}\)/);
  assert.match(html, /const assetTab = document\.querySelector\('#modalBody \[data-ctab="asset-history"\]'\)/);
  assert.match(html, /if \(assetTab\) assetTab\.click\(\)/);
});

test('asset history aggregates item quantity and price effects over the selected period', () => {
  assert.match(html, /itemEffectMap/);
  assert.match(html, /row\.value_analysis\?\.item_effects/);
  assert.match(html, /quantity_effect_krw/);
  assert.match(html, /price_effect_krw/);
  assert.match(html, /기간 내 평가액 기여 아이템 TOP/);
});

test('item effect breakdown keeps newly priced and newly unpriced quantities explicit', () => {
  assert.match(html, /newly_priced/);
  assert.match(html, /became_unpriced/);
  assert.match(html, /미평가 아이템의 가치를 임의로 계산하지 않습니다/);
});
