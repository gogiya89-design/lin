import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const schema = fs.readFileSync(path.join(root, 'schema.sql'), 'utf8');

test('asset snapshots are stored by user/account/server/character and indexed by time', () => {
  assert.match(app, /CURRENT_SCHEMA_VERSION = '18'/);
  assert.match(app, /CREATE TABLE IF NOT EXISTS character_asset_snapshots/);
  assert.match(app, /UNIQUE\(user_id, account_label, server_name, character_name, captured_at\)/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS character_asset_snapshots/);
});

test('ingest stores a new snapshot only when normalized item composition changes', () => {
  assert.match(app, /normalizeAssetSnapshot\(saved\)/);
  assert.match(app, /previous\.snapshot_json !== snapshotJson/);
  assert.match(app, /SELECT equip_snapshot, inventory_snapshot, warehouse_snapshot, inven_adena, warehouse_adena, total_adena/);
  assert.match(app, /saved\.inven_adena !== null \|\| saved\.warehouse_adena !== null \|\| saved\.total_adena !== null/);
  assert.equal((app.match(/invenAdena !== null && warehouseAdena !== null/g) || []).length, 2, 'total adena is derived only when both wallet balances are known');
  assert.match(app, /DELETE FROM character_asset_snapshots WHERE captured_at < \?/);
});

test('asset history endpoint requires authentication and scopes the query to the selected account and character', () => {
  assert.match(app, /api\.get\('\/character-asset-history', requireAuth/);
  assert.match(app, /WHERE user_id = \? AND account_label = \? AND server_name = \?/);
  assert.match(app, /AND character_name = \? AND captured_at >= \?/);
  assert.match(app, /diffAssetSnapshots\(previous, snapshot\)/);
  assert.match(app, /analyzeAssetValueChange\(previous, snapshot, previousValuation, valuation\)/);
  assert.match(app, /value_analysis: valueAnalysis/);
});

test('private character detail includes a 7/30/90 day asset history view', () => {
  assert.match(html, /data-ctab': 'asset-history'/);
  assert.match(html, /character-asset-history\?/);
  assert.match(html, /data-asset-days/);
  assert.match(html, /아이템 · 아데나 변동/);
  assert.match(html, /최근 자산 가치 변동 원인/);
  assert.match(html, /아이템 수량 변화 영향/);
  assert.match(html, /등록 시세 변화 영향/);
});

test('manual price changes add a new valuation point for current holders without inventing item movement', () => {
  assert.match(app, /A price-only edit also creates a valuation point/);
  assert.match(app, /warehouse_snapshot, inven_adena, warehouse_adena, total_adena FROM character_records/);
  assert.match(app, /WHERE equip_snapshot LIKE \? OR inventory_snapshot LIKE \? OR warehouse_snapshot LIKE \?/);
  assert.match(app, /latest\.valuation_json !== valuationJson/);
});


test('asset history API includes a pre-range baseline and daily carry-forward trend', () => {
  assert.match(app, /ORDER BY captured_at DESC, id DESC LIMIT 1/);
  assert.match(app, /buildAssetTrendSeries\(trendInput, days, new Date\(\)\)/);
  assert.match(app, /trend: trend\.points, trend_summary: trend\.summary/);
  assert.match(app, /historyRows = \[\.\.\.\(baseline \? \[baseline\] : \[\]\), \.\.\.\(results \|\| \[\]\)\]/);
});

test('private asset history renders separate long-term item value and adena trends', () => {
  assert.match(html, /아이템 평가액 추이/);
  assert.match(html, /아데나 보유량 추이/);
  assert.match(html, /기간 평가액 변화/);
  assert.match(html, /기간 아데나 변화/);
  assert.match(html, /관측일/);
});
