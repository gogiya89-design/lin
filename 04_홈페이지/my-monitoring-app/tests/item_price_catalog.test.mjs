import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const api = fs.readFileSync(path.join(root, 'src', 'app.js'), 'utf8');
const schema = fs.readFileSync(path.join(root, 'schema.sql'), 'utf8');
const parser = fs.readFileSync(path.join(root, '..', '..', '03_GameLog', 'GameLog', 'plaync_parser.py'), 'utf8');

test('홈페이지 스냅샷 정리 과정에서 item_key와 identity_version을 보존한다', () => {
  assert.match(api, /if \(it\.item_key\) out\.item_key = String\(it\.item_key\)/);
  assert.match(api, /out\.identity_version = Math\.max\(1, toIntOrNull\(it\.identity_version\)/);
  assert.match(api, /if \(it\.base_name\) out\.base_name = String\(it\.base_name\)/);
});

test('PLAYNC 변형 키 형식과 서버 가격 카탈로그 키 검증 형식이 일치한다', () => {
  assert.match(parser, /return "li1_" \+ hashlib\.sha256\(canonical\.encode\("utf-8"\)\)\.hexdigest\(\)\[:32\]/);
  assert.match(api, /\^li1_\[a-f0-9\]\{16,64\}\$/i);
});

test('가격 기준표는 미평가 상태와 가격 이력을 별도로 저장한다', () => {
  assert.match(api, /CREATE TABLE IF NOT EXISTS item_price_catalog/);
  assert.match(api, /CREATE TABLE IF NOT EXISTS item_price_history/);
  assert.match(schema, /price_status TEXT NOT NULL DEFAULT 'unpriced'/);
  assert.match(schema, /price_amount INTEGER/);
});

test('가격 등록 및 변경은 마스터 전용이며 조회와 이력 조회는 로그인 사용자만 가능하다', () => {
  assert.match(api, /api\.get\('\/item-prices', requireAuth/);
  assert.match(api, /api\.post\('\/item-prices', requireAuth, requireMaster/);
  assert.match(api, /api\.get\('\/item-prices\/:key\/history', requireAuth/);
});

test('미평가 가격은 0원으로 자동 환산하지 않고 NULL로 보존한다', () => {
  assert.match(api, /const amount = status === 'priced' \? toIntOrNull\(body\.price_amount\) : null/);
  assert.match(api, /if \(status === 'priced' && \(amount === null \|\| amount < 0/);
});

test('마스터는 실제 업로드된 장비·인벤토리·창고 스냅샷에서 변형 키를 검색할 수 있다', () => {
  assert.match(api, /api\.get\('\/item-prices\/observed', requireAuth, requireMaster/);
  assert.match(api, /\['equip_snapshot', 'inventory_snapshot', 'warehouse_snapshot'\]/);
  assert.match(api, /const key = String\(item\.item_key \|\| ''\)/);
  assert.match(api, /observed_count/);
});

test('마스터 관리 화면에 수집 아이템 선택·가격 등록·변경 이력 UI가 연결되어 있다', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  for (const id of ['adminItemPricePanel', 'priceObservedSelect', 'priceItemKey', 'priceAmount',
    'priceSource', 'saveItemPriceBtn', 'adminItemPricesBody', 'itemPriceHistoryBox']) {
    assert.match(html, new RegExp(`id=["']${id}["']`));
  }
  assert.match(html, /apiFetch\('\/api\/item-prices\/observed\?limit=800'\)/);
  assert.match(html, /apiFetch\('\/api\/item-prices', \{ method: 'POST'/);
  assert.match(html, /loadItemPriceHistory\(p\.item_key\)/);
});
