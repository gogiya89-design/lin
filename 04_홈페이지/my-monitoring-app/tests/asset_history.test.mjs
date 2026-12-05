import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAssetSnapshot, diffAssetSnapshots } from '../src/asset_history.js';

test('normalizes each storage area without merging identical names across areas', () => {
  const snapshot = normalizeAssetSnapshot({
    equip_snapshot: [{ item_key: 'li1_sword', name: '장검', quantity: 1 }],
    inventory_snapshot: [{ item_key: 'li1_sword', name: '장검', quantity: 3 }],
    warehouse_snapshot: [{ item_key: 'li1_sword', name: '장검', quantity: 5 }],
  });
  assert.equal(snapshot.equip[0].quantity, 1);
  assert.equal(snapshot.inventory[0].quantity, 3);
  assert.equal(snapshot.warehouse[0].quantity, 5);
});

test('detects acquired, removed and quantity changes using stable item identity', () => {
  const before = normalizeAssetSnapshot({ inventory_snapshot: [
    { item_key: 'li1_potion', name: '물약', quantity: 10 },
    { item_key: 'li1_scroll', name: '주문서', quantity: 2 },
  ] });
  const after = normalizeAssetSnapshot({ inventory_snapshot: [
    { item_key: 'li1_potion', name: '물약', quantity: 7 },
    { item_key: 'li1_arrow', name: '화살', quantity: 50 },
  ] });
  const changes = diffAssetSnapshots(before, after);
  assert.deepEqual(changes.map(x => x.type).sort(), ['acquired', 'quantity_decreased', 'removed']);
  assert.equal(changes.find(x => x.name === '물약').delta, -3);
  assert.equal(changes.find(x => x.name === '화살').delta, 50);
});

test('uses instance id to recognize the same item even if its display name changes', () => {
  const before = normalizeAssetSnapshot({ equip_snapshot: [{ instance_id: 'abc', name: '낡은 장검' }] });
  const after = normalizeAssetSnapshot({ equip_snapshot: [{ instance_id: 'abc', name: '장검' }] });
  assert.deepEqual(diffAssetSnapshots(before, after), []);
});


test('recognizes same-identity movement between inventory and warehouse as transfer', () => {
  const before = normalizeAssetSnapshot({ inventory_snapshot: [{ item_key: 'li1_potion', name: '물약', quantity: 10 }] });
  const after = normalizeAssetSnapshot({ warehouse_snapshot: [{ item_key: 'li1_potion', name: '물약', quantity: 10 }] });
  const changes = diffAssetSnapshots(before, after);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].type, 'transferred');
  assert.equal(changes[0].from_category, 'inventory');
  assert.equal(changes[0].to_category, 'warehouse');
  assert.equal(changes[0].delta, 10);
});

test('keeps unmatched remainder as acquisition and removal when transfer quantities differ', () => {
  const before = normalizeAssetSnapshot({ inventory_snapshot: [{ item_key: 'li1_potion', name: '물약', quantity: 10 }] });
  const after = normalizeAssetSnapshot({ warehouse_snapshot: [{ item_key: 'li1_potion', name: '물약', quantity: 7 }] });
  const changes = diffAssetSnapshots(before, after);
  assert.equal(changes.length, 2);
  assert.equal(changes.find(x => x.type === 'transferred').delta, 7);
  assert.equal(changes.find(x => x.type === 'removed').delta, -3);
});

test('records adena balance changes while preserving unavailable values as null', () => {
  const before = normalizeAssetSnapshot({ inven_adena: 1000, warehouse_adena: null, total_adena: 1000 });
  const after = normalizeAssetSnapshot({ inven_adena: 750, warehouse_adena: null, total_adena: 750 });
  const changes = diffAssetSnapshots(before, after);
  assert.deepEqual(changes.map(x => [x.wallet, x.delta]), [['inventory', -250], ['total', -250]]);
  assert.equal(after.adena.warehouse, null);
});

test('records a known zero balance as zero rather than unavailable', () => {
  const before = normalizeAssetSnapshot({ inven_adena: 1, total_adena: 1 });
  const after = normalizeAssetSnapshot({ inven_adena: 0, total_adena: 0 });
  assert.equal(after.adena.inventory, 0);
  assert.equal(diffAssetSnapshots(before, after).find(x => x.wallet === 'inventory').delta, -1);
});

test('separates asset value movement into quantity and catalog price effects', async () => {
  const { analyzeAssetValueChange } = await import('../src/asset_history.js');
  const before = normalizeAssetSnapshot({ inventory_snapshot: [{ item_key: 'li1_sword', name: '장검', quantity: 2 }] });
  const after = normalizeAssetSnapshot({ inventory_snapshot: [{ item_key: 'li1_sword', name: '장검', quantity: 3 }] });
  const previousValue = { asset_value_krw: 2000, item_breakdown: [{ item_key: 'li1_sword', name: '장검', category: 'inventory', quantity: 2, unit_price_krw: 1000, value_krw: 2000, priced: 1 }] };
  const currentValue = { asset_value_krw: 4500, item_breakdown: [{ item_key: 'li1_sword', name: '장검', category: 'inventory', quantity: 3, unit_price_krw: 1500, value_krw: 4500, priced: 1 }] };
  const result = analyzeAssetValueChange(before, after, previousValue, currentValue);
  assert.equal(result.quantity_effect_krw, 1000);
  assert.equal(result.price_effect_krw, 1500);
  assert.equal(result.asset_value_delta_krw, 2500);
});

test('keeps unpriced-to-priced transitions separate from quantity and price effects', async () => {
  const { analyzeAssetValueChange } = await import('../src/asset_history.js');
  const snapshot = normalizeAssetSnapshot({ inventory_snapshot: [{ item_key: 'li1_unknown', name: '미등록 아이템', quantity: 4 }] });
  const beforeValue = { asset_value_krw: 0, item_breakdown: [{ item_key: 'li1_unknown', name: '미등록 아이템', category: 'inventory', quantity: 4, unit_price_krw: null, value_krw: null, priced: 0 }] };
  const afterValue = { asset_value_krw: 8000, item_breakdown: [{ item_key: 'li1_unknown', name: '미등록 아이템', category: 'inventory', quantity: 4, unit_price_krw: 2000, value_krw: 8000, priced: 1 }] };
  const result = analyzeAssetValueChange(snapshot, snapshot, beforeValue, afterValue);
  assert.equal(result.newly_priced_quantity, 4);
  assert.equal(result.quantity_effect_krw, 0);
  assert.equal(result.price_effect_krw, 0);
  assert.equal(result.asset_value_delta_krw, 8000);
});

test('does not convert raw adena changes into KRW value', async () => {
  const { analyzeAssetValueChange } = await import('../src/asset_history.js');
  const before = normalizeAssetSnapshot({ inven_adena: 500, warehouse_adena: null, total_adena: 500 });
  const after = normalizeAssetSnapshot({ inven_adena: 700, warehouse_adena: null, total_adena: 700 });
  const result = analyzeAssetValueChange(before, after, { asset_value_krw: 0, item_breakdown: [] }, { asset_value_krw: 0, item_breakdown: [] });
  assert.equal(result.adena_delta.inventory, 200);
  assert.equal(result.adena_delta.warehouse, null);
  assert.equal(result.quantity_effect_krw, 0);
});

test('does not count an inventory-to-warehouse move as an asset quantity gain or loss', async () => {
  const { analyzeAssetValueChange } = await import('../src/asset_history.js');
  const before = normalizeAssetSnapshot({ inventory_snapshot: [{ item_key: 'li1_transfer', name: '이동 아이템', quantity: 5 }] });
  const after = normalizeAssetSnapshot({ warehouse_snapshot: [{ item_key: 'li1_transfer', name: '이동 아이템', quantity: 5 }] });
  const oldValue = { asset_value_krw: 5000, item_breakdown: [{ item_key: 'li1_transfer', name: '이동 아이템', category: 'inventory', quantity: 5, unit_price_krw: 1000, value_krw: 5000, priced: 1 }] };
  const newValue = { asset_value_krw: 7500, item_breakdown: [{ item_key: 'li1_transfer', name: '이동 아이템', category: 'warehouse', quantity: 5, unit_price_krw: 1500, value_krw: 7500, priced: 1 }] };
  const result = analyzeAssetValueChange(before, after, oldValue, newValue);
  assert.equal(result.quantity_effect_krw, 0);
  assert.equal(result.price_effect_krw, 2500);
  assert.equal(result.asset_value_delta_krw, 2500);
});


test('builds a daily carry-forward trend without treating missing balances as zero', async () => {
  const { buildAssetTrendSeries } = await import('../src/asset_history.js');
  const records = [
    { captured_at: '2026-12-01T10:00:00.000Z', snapshot: { adena: { total: 100 } }, valuation: { asset_value_krw: 5000, asset_unpriced_quantity: 2 } },
    { captured_at: '2026-12-03T10:00:00.000Z', snapshot: { adena: { total: null } }, valuation: { asset_value_krw: 7000, asset_unpriced_quantity: 1 } },
  ];
  const result = buildAssetTrendSeries(records, 3, new Date('2026-12-03T12:00:00.000Z'));
  assert.deepEqual(result.points.map(p => p.date), ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.deepEqual(result.points.map(p => p.asset_value_krw), [5000, 5000, 7000]);
  assert.deepEqual(result.points.map(p => p.adena_total), [100, 100, null]);
  assert.equal(result.points[1].observed, false);
  assert.equal(result.summary.asset_value_delta_krw, 2000);
  assert.equal(result.summary.adena_delta, 0);
});

test('keeps trend metrics unavailable until the first observation and preserves known zero', async () => {
  const { buildAssetTrendSeries } = await import('../src/asset_history.js');
  const result = buildAssetTrendSeries([{ captured_at: '2026-12-03T10:00:00.000Z', snapshot: { adena: { total: 0 } }, valuation: { asset_value_krw: 0 } }], 3, new Date('2026-12-03T12:00:00.000Z'));
  assert.equal(result.points[0].asset_value_krw, null);
  assert.equal(result.points[0].adena_total, null);
  assert.equal(result.points[2].asset_value_krw, 0);
  assert.equal(result.points[2].adena_total, 0);
  assert.equal(result.summary.asset_value_delta_krw, 0);
  assert.equal(result.summary.adena_delta, 0);
});
