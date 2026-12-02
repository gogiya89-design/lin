import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateCharacterAssetValuation } from '../src/asset_valuation.js';

const keyA = 'li1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const keyB = 'li1_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const keyC = 'li1_cccccccccccccccccccccccccccccccc';
const prices = [
  { item_key: keyA, price_status: 'priced', price_amount: 1250, currency: 'KRW' },
  { item_key: keyB, price_status: 'priced', price_amount: 5000, currency: 'KRW' },
  { item_key: keyC, price_status: 'unpriced', price_amount: null, currency: 'KRW' },
];

test('장비·인벤토리·창고의 등록된 KRW 시세에 수량을 곱해 별도 및 총액을 계산한다', () => {
  const result = calculateCharacterAssetValuation({
    equip_snapshot: [{ item_key: keyA, quantity: 1 }],
    inventory_snapshot: [{ item_key: keyA, quantity: 3 }, { item_key: keyB, quantity: 2 }],
    warehouse_snapshot: [{ item_key: keyB, quantity: 4 }],
  }, prices);
  assert.equal(result.equip_value_krw, 1250);
  assert.equal(result.inventory_value_krw, 13750);
  assert.equal(result.warehouse_value_krw, 20000);
  assert.equal(result.asset_value_krw, 35000);
  assert.equal(result.asset_total_quantity, 10);
  assert.equal(result.asset_evaluated_quantity, 10);
  assert.equal(result.asset_valuation_complete, 1);
});

test('미등록·미평가·외화 시세는 0원 평가로 간주하지 않고 미평가 수량에 포함한다', () => {
  const result = calculateCharacterAssetValuation({
    equip_snapshot: [{ item_key: keyC, quantity: 2 }],
    inventory_snapshot: [{ item_key: 'li1_dddddddddddddddddddddddddddddddd', quantity: 3 }],
    warehouse_snapshot: [{ item_key: keyB, quantity: 1 }],
  }, [...prices, { item_key: keyB, price_status: 'priced', price_amount: 10, currency: 'USD' }]);
  assert.equal(result.asset_value_krw, 0);
  assert.equal(result.asset_unpriced_quantity, 6);
  assert.equal(result.asset_evaluated_quantity, 0);
  assert.equal(result.asset_valuation_complete, 0);
  assert.equal(result.asset_currency_note, 'USD');
});

test('같은 instance_id가 여러 스냅샷에 중복 수집되면 첫 번째 카테고리만 집계한다', () => {
  const result = calculateCharacterAssetValuation({
    equip_snapshot: [{ item_key: keyA, instance_id: 'same-1', quantity: 1 }],
    inventory_snapshot: [{ item_key: keyA, instance_id: 'same-1', quantity: 1 }],
    warehouse_snapshot: [{ item_key: keyB, instance_id: 'same-2', quantity: 2 }],
  }, prices);
  assert.equal(result.asset_value_krw, 11250);
  assert.equal(result.asset_total_quantity, 3);
});

test('문자열 JSON과 잘못된 스냅샷을 안전하게 처리한다', () => {
  const result = calculateCharacterAssetValuation({ equip_snapshot: JSON.stringify([{ item_key: keyA }]), inventory_snapshot: '{bad' }, prices);
  assert.equal(result.asset_value_krw, 1250);
  assert.equal(result.asset_total_quantity, 1);
});
