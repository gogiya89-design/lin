import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ui = fs.readFileSync(path.join(root, 'public', 'phase2.js'), 'utf8');
const api = fs.readFileSync(path.join(root, 'src', 'app.js'), 'utf8');

test('장비 타임라인 요청은 선택된 계정·서버를 함께 전달한다', () => {
  assert.match(ui, /identityQuery = `&account_label=\$\{encodeURIComponent\(_selectedAccount \|\| '계정1'\)\}&server_name=\$\{encodeURIComponent\(_selectedServer \|\| ''\)\}`/);
  assert.match(ui, /api\/equip-timeline\?character=.*\$\{identityQuery\}/);
});

test('장비 타임라인 API는 사용자·캐릭터·계정·서버를 조건으로 조회한다', () => {
  assert.match(api, /const clauses = \['user_id = \?', 'character_name = \?'\]/);
  assert.ok(api.includes("clauses.push('account_label = ?')"));
  assert.ok(api.includes("clauses.push('server_name = ?')"));
});

test('장비 구성 비교는 중복 장비 수량을 고려하고 제외를 분실로 단정하지 않는다', () => {
  assert.match(ui, /const counts = \(items\) =>/);
  assert.match(ui, /for \(let i = a\.get\(name\) \|\| 0; i < count; i\+\+\)/);
  assert.match(ui, /소지 여부 미확인/);
  assert.match(ui, /인벤토리·창고 이동 또는 분실을 의미하지 않습니다/);
});
