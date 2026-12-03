import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('asset overview has separate current value, period growth, and adena change rankings', () => {
  assert.match(html, /현재 아이템 평가액 순위/);
  assert.match(html, /\$\{assetOverviewDays\}일 자산 성장 순위/);
  assert.match(html, /\$\{assetOverviewDays\}일 아데나 증감 순위/);
  assert.match(html, /id="assetOverviewRankings"/);
});

test('rankings sort descending, exclude unknown values, and show top five only', () => {
  assert.match(html, /characters\.filter\(c => c\[field\] != null && Number\.isFinite\(Number\(c\[field\]\)\)\)/);
  assert.match(html, /Number\(b\[field\]\) - Number\(a\[field\]\)/);
  assert.match(html, /\.slice\(0, 5\)/);
});

test('ranking values retain account and server identity and growth uses selected period deltas', () => {
  assert.match(html, /escHtml\(c\.account_label\).*escHtml\(c\.server_name \|\| '서버 미상'\)/s);
  assert.match(html, /rankCard\(`\$\{assetOverviewDays\}일 자산 성장 순위`, 'asset_value_delta_krw'/);
  assert.match(html, /rankCard\(`\$\{assetOverviewDays\}일 아데나 증감 순위`, 'adena_delta'/);
});
