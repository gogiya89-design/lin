import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const htmlPath = path.resolve('public/index.html');
const html = fs.readFileSync(htmlPath, 'utf8');

test('캐릭터 상세 장비 탭에 등록 KRW 시세 평가액과 미평가 수량을 표시한다', () => {
  assert.match(html, /characterEquipValuation/);
  assert.match(html, /장비 평가액 \(등록된 KRW 가격 기준\)/);
  assert.match(html, /평가 수량/);
});

test('인벤토리·창고 상세에 영역별 평가액과 아이템별 단가 및 평가액을 표시한다', () => {
  assert.match(html, /\['인벤토리', invValue\]/);
  assert.match(html, /\['창고', whValue\]/);
  assert.match(html, /미평가/);
  assert.match(html, /원\/개/);
});

test('가격표 조회는 로그인 API를 사용하고 정확한 item_key로만 가격을 연결한다', () => {
  assert.match(html, /apiFetch\('\/api\/item-prices\?limit=500'\)/);
  assert.match(html, /priceMap\.get\(key\)/);
});
