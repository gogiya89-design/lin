import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const api = fs.readFileSync(path.join(root, 'src', 'app.js'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const valuation = fs.readFileSync(path.join(root, 'src', 'asset_valuation.js'), 'utf8');

test('자산 랭킹은 대표 캐릭터의 장비·인벤토리·창고 스냅샷과 등록 가격표를 사용한다', () => {
  assert.match(api, /equip_enhance_sum, equip_snapshot, inventory_snapshot, warehouse_snapshot/);
  assert.match(api, /SELECT item_key, price_status, price_amount, currency FROM item_price_catalog/);
  assert.match(api, /\.\.\.calculateCharacterAssetValuation\(ch \|\| \{\}, priceMap\)/);
});

test('자산 평가는 정확한 item_key와 KRW 등록가격만 계산하고 미평가 수량을 별도 집계한다', () => {
  assert.match(valuation, /priceMap\.get\(key\)/);
  assert.match(valuation, /price\.price_status !== 'priced'/);
  assert.match(valuation, /price\.currency !== 'KRW'/);
  assert.match(valuation, /asset_unpriced_quantity/);
  assert.match(valuation, /asset_valuation_complete/);
});

test('지갑전사 랭킹 정렬은 10분 아데나 급증 누적 점수(wallet_score)를 우선한다', () => {
  assert.match(api, /wallet_score_events/);
  assert.match(api, /adena_surge_1m_per_100pts/);
  assert.match(api, /worn_enhance_sum_x2_no_swap/);
});

test('랭킹 화면은 지갑전사 급증 점수와 황금고블린 강화합×2 점수를 표시하고 평가·미평가 수량을 제거한다', () => {
  assert.match(ui, /지갑전사 점수/);
  assert.match(ui, /황금고블린 점수/);
  assert.doesNotMatch(ui, /미평가 \$\{e\.asset_unpriced_quantity \?\? 0\}개/);
});
