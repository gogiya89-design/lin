import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('monthly asset report offers month selection and per-character report output', () => {
  assert.match(html, /id="assetReportMonth" type="month"/);
  assert.match(html, /id="assetMonthlySummary"/);
  assert.match(html, /id="assetMonthlyTable"/);
  assert.match(html, /id="assetMonthlyTopItems"/);
  assert.match(html, /renderAssetMonthlyReport/);
});

test('monthly report compares first and last observed snapshots without inventing month-end values', () => {
  assert.match(html, /rows\[0\]/);
  assert.match(html, /rows\[rows\.length - 1\]/);
  assert.match(html, /rows\.length > 1 && firstValue != null && lastValue != null/);
  assert.match(html, /rows\.length > 1 && firstAdena != null && lastAdena != null/);
  assert.match(html, /월초·월말 수치는 해당 월의 첫 관측·마지막 관측/);
});

test('monthly report separates item quantity effect, catalog price effect, adena and transfers', () => {
  assert.match(html, /quantity_effect_krw/);
  assert.match(html, /price_effect_krw/);
  assert.match(html, /adenaDelta/);
  assert.match(html, /totals\.transferred/);
  assert.match(html, /newlyPricedTotal/);
  assert.match(html, /newlyUnpricedTotal/);
});

test('monthly report uses Korea-local month boundaries and account filtering', () => {
  assert.match(html, /Date\.UTC\(year, monthNo - 1, 1\) - 9 \* 3600_000/);
  assert.match(html, /Date\.UTC\(year, monthNo, 1\) - 9 \* 3600_000/);
  assert.match(html, /assetOverviewAccount\) params\.set\('account_label'/);
  assert.match(html, /renderAssetOverview\(\); renderAssetMonthlyReport\(\)/);
});
