import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('monthly report exposes CSV and PDF export controls disabled until report data is ready', () => {
  assert.match(html, /id="assetReportCsv"[^>]*disabled[^>]*>CSV 내보내기/);
  assert.match(html, /id="assetReportPdf"[^>]*disabled[^>]*>PDF 인쇄/);
  assert.match(html, /lastAssetMonthlyReport = \{ month, account:/);
  assert.match(html, /\$\('#assetReportCsv'\)\.disabled = false/);
  assert.match(html, /\$\('#assetReportPdf'\)\.disabled = false/);
});

test('CSV export includes UTF-8 BOM, account and character detail, movement and item contribution sections', () => {
  assert.match(html, /function exportAssetMonthlyCsv\(\)/);
  assert.match(html, /\\ufeff/);
  assert.match(html, /text\/csv;charset=utf-8/);
  assert.match(html, /캐릭터별 상세/);
  assert.match(html, /획득 수량/);
  assert.match(html, /이동 수량/);
  assert.match(html, /평가액 변동 기여 아이템 TOP 8/);
  assert.match(html, /createObjectURL\(blob\)/);
});

test('PDF export provides a printable standalone report and browser save-to-PDF workflow', () => {
  assert.match(html, /function exportAssetMonthlyPdf\(\)/);
  assert.match(html, /window\.open\('', '_blank'\)/);
  assert.match(html, /window\.print\(\)/);
  assert.match(html, /캐릭터별 월간 상세/);
  assert.match(html, /평가액 변동 기여 아이템 TOP 8/);
  assert.match(html, /팝업을 허용한 뒤 다시 시도/);
});

test('export actions are bound to explicit user clicks and do not run during report loading', () => {
  assert.match(html, /addEventListener\('click', exportAssetMonthlyCsv\)/);
  assert.match(html, /addEventListener\('click', exportAssetMonthlyPdf\)/);
  assert.match(html, /lastAssetMonthlyReport = null/);
});
