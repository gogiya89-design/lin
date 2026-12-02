function parseSnapshotArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try { const parsed = JSON.parse(raw); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}

export function calculateCharacterAssetValuation(character, priceRows) {
  const priceMap = priceRows instanceof Map ? priceRows : new Map((priceRows || []).map((p) => [p.item_key, p]));
  const totals = { equip: 0, inventory: 0, warehouse: 0 };
  const quantities = { equip: 0, inventory: 0, warehouse: 0 };
  const unpriced = { equip: 0, inventory: 0, warehouse: 0 };
  const seenInstances = new Set();
  const currencies = new Set();
  const itemBreakdown = [];
  for (const [field, bucket] of [['equip_snapshot', 'equip'], ['inventory_snapshot', 'inventory'], ['warehouse_snapshot', 'warehouse']]) {
    for (const item of parseSnapshotArray(character?.[field])) {
      if (!item || typeof item !== 'object') continue;
      const instanceId = String(item.instance_id || '').trim();
      if (instanceId && seenInstances.has(instanceId)) continue;
      if (instanceId) seenInstances.add(instanceId);
      const rawQty = Number(item.quantity ?? item.count ?? 1);
      const qty = Number.isFinite(rawQty) ? Math.max(1, Math.min(999, Math.floor(rawQty))) : 1;
      quantities[bucket] += qty;
      const key = String(item.item_key || '').trim();
      const price = key ? priceMap.get(key) : null;
      const isNotPriced = !price || price.price_status !== 'priced';
      const isPriced = !isNotPriced && price.price_amount != null && price.currency === 'KRW';
      const unitPrice = isPriced ? Number(price.price_amount) : null;
      const itemValue = isPriced ? unitPrice * qty : null;
      itemBreakdown.push({ item_key: key, name: String(item.name || item.item_name || item.base_name || ''), category: bucket, quantity: qty, unit_price_krw: unitPrice, value_krw: itemValue, priced: isPriced ? 1 : 0, currency: price?.currency || null });
      if (!isPriced) {
        unpriced[bucket] += qty;
        if (price?.currency && price.currency !== 'KRW') currencies.add(price.currency);
        continue;
      }
      totals[bucket] += itemValue;
    }
  }
  const evaluatedQuantity = quantities.equip + quantities.inventory + quantities.warehouse
    - unpriced.equip - unpriced.inventory - unpriced.warehouse;
  const totalQuantity = quantities.equip + quantities.inventory + quantities.warehouse;
  return {
    asset_value_krw: totals.equip + totals.inventory + totals.warehouse,
    equip_value_krw: totals.equip,
    inventory_value_krw: totals.inventory,
    warehouse_value_krw: totals.warehouse,
    asset_total_quantity: totalQuantity,
    asset_evaluated_quantity: evaluatedQuantity,
    asset_unpriced_quantity: totalQuantity - evaluatedQuantity,
    asset_currency_note: currencies.size ? [...currencies].sort().join(',') : '',
    asset_valuation_complete: totalQuantity > 0 && evaluatedQuantity === totalQuantity ? 1 : 0,
    item_breakdown: itemBreakdown.sort((a, b) => `${a.category}:${a.item_key}:${a.name}`.localeCompare(`${b.category}:${b.item_key}:${b.name}`)),
  };
}

