import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const phase2 = fs.readFileSync(new URL('../public/phase2.js', import.meta.url), 'utf8');

test('asset overview endpoint is scoped to authenticated user and optional account label', () => {
  assert.match(app, /api\.get\('\/character-asset-overview', requireAuth/);
  assert.match(app, /user\.role === 'master' && reqUserId \? reqUserId : user\.id/);
  assert.match(app, /account_label = \?/);
  assert.match(app, /character_asset_snapshots WHERE user_id = \?/);
});

test('asset overview keeps character identity separated by account, server, and nickname', () => {
  assert.match(app, /\[row\.account_label \|\| '계정1', row\.server_name \|\| '', row\.character_name \|\| ''\]/);
  assert.match(app, /latestByCharacter/);
  assert.match(app, /baselineByCharacter/);
});

test('asset overview distinguishes missing values from zero and computes period deltas only with baseline', () => {
  assert.match(app, /currentValuation\.asset_value_krw != null/);
  assert.match(app, /currentAdena == null \|\| beforeAdena == null \? null/);
  assert.match(app, /currentValue === null \|\| beforeValue === null \? null/);
  assert.match(app, /has_period_baseline: !!beforeRow/);
});

test('account aggregation reports valuation coverage and raw adena independently', () => {
  assert.match(app, /asset_value_complete/);
  assert.match(app, /adena_character_count/);
  assert.match(app, /아데나는 캐릭터별 원시 수량 합계/);
});

test('records dashboard exposes account and period filters with character asset comparison table', () => {
  assert.match(phase2, /data-tab="assets"/);
  assert.match(html, /id="recPanelAssets"/);
  assert.match(html, /data-asset-overview-account="계정1"/);
  assert.match(html, /data-asset-overview-account="계정2"/);
  assert.match(html, /data-asset-overview-days="90"/);
  assert.match(html, /character-asset-overview\?/);
  assert.match(html, /미평가 수량/);
});
