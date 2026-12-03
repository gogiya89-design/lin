function readArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return [];
  try { const v = JSON.parse(value); return Array.isArray(v) ? v : []; } catch { return []; }
}

function nullableInteger(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

export function normalizeAssetSnapshot(character) {
  const categories = {};
  for (const [field, category] of [['equip_snapshot', 'equip'], ['inventory_snapshot', 'inventory'], ['warehouse_snapshot', 'warehouse']]) {
    const items = new Map();
    for (const raw of readArray(character?.[field])) {
      if (!raw || typeof raw !== 'object') continue;
      const itemKey = String(raw.item_key || '').trim();
      const name = String(raw.name || raw.item_name || raw.base_name || '').trim();
      if (!itemKey && !name) continue;
      const instanceId = String(raw.instance_id || '').trim();
      const identity = instanceId ? `id:${instanceId}` : `key:${itemKey || name}|${raw.enchant ?? ''}|${raw.bless_code ?? raw.bless ?? ''}`;
      const quantityRaw = Number(raw.quantity ?? raw.count ?? 1);
      const quantity = Number.isFinite(quantityRaw) ? Math.max(1, Math.min(999999, Math.floor(quantityRaw))) : 1;
      const prev = items.get(identity);
      items.set(identity, { identity, item_key: itemKey, name, quantity: (prev?.quantity || 0) + quantity, category, instance_id: instanceId, enchant: raw.enchant ?? null, bless: raw.bless ?? '', bless_code: raw.bless_code ?? null });
    }
    categories[category] = [...items.values()].sort((a,b) => a.identity.localeCompare(b.identity));
  }
  // Null means the collector did not provide that wallet field; it is not zero.
  categories.adena = {
    inventory: nullableInteger(character?.inven_adena),
    warehouse: nullableInteger(character?.warehouse_adena),
    total: nullableInteger(character?.total_adena),
  };
  return categories;
}

export function diffAssetSnapshots(previous, current) {
  const changes = [];
  const categories = ['equip','inventory','warehouse'];
  const deltas = new Map();
  for (const category of categories) {
    const before = new Map((previous?.[category] || []).map(x => [x.identity, x]));
    const after = new Map((current?.[category] || []).map(x => [x.identity, x]));
    const identities = new Set([...before.keys(), ...after.keys()]);
    for (const identity of identities) {
      const old = before.get(identity);
      const item = after.get(identity);
      const delta = (item?.quantity || 0) - (old?.quantity || 0);
      if (!delta) continue;
      const template = item || old;
      if (!deltas.has(identity)) deltas.set(identity, []);
      deltas.get(identity).push({ category, delta, item: template, before: old?.quantity || 0, after: item?.quantity || 0 });
    }
  }

  // Pair equal-identity decreases and increases across storage areas as transfers.
  // Any unmatched remainder remains a true acquisition/removal or quantity change.
  for (const [identity, entries] of deltas) {
    const negatives = entries.filter(x => x.delta < 0).map(x => ({...x, remaining: -x.delta}));
    const positives = entries.filter(x => x.delta > 0).map(x => ({...x, remaining: x.delta}));
    for (const from of negatives) {
      for (const to of positives) {
        if (!from.remaining || !to.remaining || from.category === to.category) continue;
        const quantity = Math.min(from.remaining, to.remaining);
        changes.push({ type: 'transferred', category: to.category, from_category: from.category, to_category: to.category, identity, item_key: to.item.item_key, name: to.item.name, delta: quantity, quantity_before: from.before, quantity_after: to.after });
        from.remaining -= quantity;
        to.remaining -= quantity;
      }
    }
    for (const entry of negatives) {
      if (!entry.remaining) continue;
      const stillPresent = entry.after > 0;
      changes.push({ type: stillPresent ? 'quantity_decreased' : 'removed', category: entry.category, identity, item_key: entry.item.item_key, name: entry.item.name, delta: -entry.remaining, quantity_before: entry.before, quantity_after: entry.after });
    }
    for (const entry of positives) {
      if (!entry.remaining) continue;
      const alreadyPresent = entry.before > 0;
      changes.push({ type: alreadyPresent ? 'quantity_increased' : 'acquired', category: entry.category, identity, item_key: entry.item.item_key, name: entry.item.name, delta: entry.remaining, quantity_before: entry.before, quantity_after: entry.after });
    }
  }

  for (const key of ['inventory','warehouse','total']) {
    const before = previous?.adena?.[key] ?? null;
    const after = current?.adena?.[key] ?? null;
    if (before === null || after === null || before === after) continue;
    changes.push({ type: 'adena_changed', category: 'adena', wallet: key, name: key === 'inventory' ? '인벤토리 아데나' : key === 'warehouse' ? '창고 아데나' : '총 아데나', delta: after - before, quantity_before: before, quantity_after: after });
  }
  return changes;
}


// Separates value movement caused by quantity changes from movement caused by catalog price changes.
// Missing/unpriced values stay explicitly unpriced instead of being presented as a market value of zero.
export function analyzeAssetValueChange(previousSnapshot, currentSnapshot, previousValuation, currentValuation) {
  const oldRows = previousValuation?.item_breakdown || [];
  const newRows = currentValuation?.item_breakdown || [];
  // Aggregate across equipment/inventory/warehouse so storage transfers are not misreported as quantity gains/losses.
  const aggregate = rows => {
    const map = new Map();
    for (const row of rows) {
      const key = row.item_key ? `key:${row.item_key}` : `name:${row.name}`;
      const prior = map.get(key);
      if (!prior) map.set(key, { ...row, quantity: Number(row.quantity || 0), categories: [row.category] });
      else { prior.quantity += Number(row.quantity || 0); if (!prior.categories.includes(row.category)) prior.categories.push(row.category); }
    }
    return map;
  };
  const oldMap = aggregate(oldRows);
  const newMap = aggregate(newRows);
  const keys = new Set([...oldMap.keys(), ...newMap.keys()]);
  let quantityEffectKrw = 0;
  let priceEffectKrw = 0;
  let newlyPricedQuantity = 0;
  let newlyUnpricedQuantity = 0;
  const itemEffects = [];
  for (const key of keys) {
    const before = oldMap.get(key);
    const after = newMap.get(key);
    const oldQty = before?.quantity || 0;
    const newQty = after?.quantity || 0;
    const oldPriced = !!before?.priced;
    const newPriced = !!after?.priced;
    if (!oldPriced || !newPriced) {
      if (!oldPriced && newPriced) newlyPricedQuantity += newQty;
      if (oldPriced && !newPriced) newlyUnpricedQuantity += oldQty;
      if (oldQty !== newQty || oldPriced !== newPriced) itemEffects.push({ item_key: after?.item_key || before?.item_key || '', name: after?.name || before?.name || '', category: [...new Set([...(before?.categories || []), ...(after?.categories || [])])].join(','), quantity_before: oldQty, quantity_after: newQty, valuation_status: !oldPriced && newPriced ? 'newly_priced' : oldPriced && !newPriced ? 'became_unpriced' : 'unpriced' });
      continue;
    }
    const oldPrice = Number(before.unit_price_krw || 0);
    const newPrice = Number(after.unit_price_krw || 0);
    const qtyEffect = (newQty - oldQty) * oldPrice;
    const priceEffect = newQty * (newPrice - oldPrice);
    quantityEffectKrw += qtyEffect;
    priceEffectKrw += priceEffect;
    if (qtyEffect || priceEffect) itemEffects.push({ item_key: after.item_key, name: after.name, category: [...new Set([...(before?.categories || []), ...(after?.categories || [])])].join(','), quantity_before: oldQty, quantity_after: newQty, unit_price_before_krw: oldPrice, unit_price_after_krw: newPrice, quantity_effect_krw: qtyEffect, price_effect_krw: priceEffect });
  }
  const oldValue = previousValuation?.asset_value_krw;
  const newValue = currentValuation?.asset_value_krw;
  const valuationDelta = Number.isFinite(Number(oldValue)) && Number.isFinite(Number(newValue)) ? Number(newValue) - Number(oldValue) : null;
  const adena = {};
  for (const wallet of ['inventory', 'warehouse', 'total']) {
    const before = previousSnapshot?.adena?.[wallet] ?? null;
    const after = currentSnapshot?.adena?.[wallet] ?? null;
    adena[wallet] = before === null || after === null ? null : after - before;
  }
  return {
    asset_value_before_krw: oldValue ?? null, asset_value_after_krw: newValue ?? null, asset_value_delta_krw: valuationDelta,
    quantity_effect_krw: quantityEffectKrw, price_effect_krw: priceEffectKrw,
    newly_priced_quantity: newlyPricedQuantity, newly_unpriced_quantity: newlyUnpricedQuantity,
    adena_delta: adena, item_effects: itemEffects,
  };
}


// Builds a daily carry-forward series from change-only snapshots. A missing first
// observation remains null; known zero balances remain zero. Dates are UTC ISO days.
export function buildAssetTrendSeries(records, days = 30, now = new Date()) {
  const count = Math.min(90, Math.max(1, Math.trunc(Number(days) || 30)));
  const kstNow = new Date(now.getTime() + 9 * 3600_000);
  const kstToday = kstNow.toISOString().slice(0, 10);
  const endUtc = Date.parse(`${kstToday}T00:00:00+09:00`);
  const startUtc = endUtc - (count - 1) * 86400_000;
  const ordered = [...(records || [])].filter(x => x?.captured_at).sort((a, b) => String(a.captured_at).localeCompare(String(b.captured_at)));
  let cursor = 0;
  let latest = null;
  const points = [];
  for (let i = 0; i < count; i++) {
    const dayStartUtc = startUtc + i * 86400_000;
    const dayKey = new Date(dayStartUtc + 9 * 3600_000).toISOString().slice(0, 10);
    const dayEnd = new Date(dayStartUtc + 86400_000 - 1).toISOString();
    while (cursor < ordered.length && String(ordered[cursor].captured_at) <= dayEnd) latest = ordered[cursor++];
    const valuation = latest?.valuation || {};
    const snapshot = latest?.snapshot || {};
    points.push({
      date: dayKey,
      captured_at: latest?.captured_at || null,
      observed: !!latest && String(latest.captured_at).slice(0, 10) === dayKey,
      asset_value_krw: latest && Number.isFinite(Number(valuation.asset_value_krw)) ? Number(valuation.asset_value_krw) : null,
      unpriced_quantity: latest && Number.isFinite(Number(valuation.asset_unpriced_quantity)) ? Number(valuation.asset_unpriced_quantity) : null,
      adena_total: snapshot?.adena?.total ?? null,
    });
  }
  const firstAsset = points.find(p => p.asset_value_krw !== null);
  const lastAsset = [...points].reverse().find(p => p.asset_value_krw !== null);
  const firstAdena = points.find(p => p.adena_total !== null);
  const lastAdena = [...points].reverse().find(p => p.adena_total !== null);
  return { points, summary: {
    asset_value_delta_krw: firstAsset && lastAsset ? lastAsset.asset_value_krw - firstAsset.asset_value_krw : null,
    adena_delta: firstAdena && lastAdena ? lastAdena.adena_total - firstAdena.adena_total : null,
    observed_days: points.filter(p => p.observed).length,
    first_date: points.find(p => p.asset_value_krw !== null || p.adena_total !== null)?.date || null,
    last_date: [...points].reverse().find(p => p.asset_value_krw !== null || p.adena_total !== null)?.date || null,
  } };
}
