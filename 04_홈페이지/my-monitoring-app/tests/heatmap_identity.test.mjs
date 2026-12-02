import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(root, 'src', 'app.js'), 'utf8');
const sync = fs.readFileSync(path.join(root, '..', '..', '03_GameLog', 'GameLog', 'homepage_sync.py'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'public', 'phase2.js'), 'utf8');

test('홈페이지 히트맵 저장 키는 사용자·계정·서버·캐릭터·시간대별로 분리된다', () => {
  assert.match(app, /UNIQUE\(user_id, account_label, server_name, character_name, hour_bucket\)/);
  assert.match(app, /ON CONFLICT\(user_id, account_label, server_name, character_name, hour_bucket\) DO UPDATE/);
  assert.match(app, /idx_heatmap_identity/);
});

test('히트맵 업로드 payload와 재전송 캐시는 계정·서버 식별자를 포함한다', () => {
  assert.match(sync, /def _build_heatmap_rows\(self, analytics, character_name: str, account_label: str = "공용", server_name: str = ""\)/);
  assert.match(sync, /"account_label": account_label/);
  assert.match(sync, /"server_name": server_name/);
  assert.match(sync, /row.get\("account_label", "공용"\), row.get\("server_name", ""\)/);
});

test('히트맵 조회는 선택된 캐릭터의 계정과 서버로 필터링한다', () => {
  assert.match(app, /c.req.query\('account_label'\)/);
  assert.match(app, /c.req.query\('server_name'\)/);
  assert.match(ui, /account_label=\$\{encodeURIComponent\(_selectedAccount\)\}/);
  assert.match(ui, /server_name=\$\{encodeURIComponent\(_selectedServer\)\}/);
  assert.match(ui, /_selectedIdentity/);
});
