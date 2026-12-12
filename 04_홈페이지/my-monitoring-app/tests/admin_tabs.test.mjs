import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_PATH = path.resolve(__dirname, '..', 'public', 'index.html');

function extractDivBlock(html, id) {
  const marker = `<div id="${id}"`;
  const start = html.indexOf(marker);
  assert.ok(start !== -1, `Missing #${id}`);
  const re = /<\/?div\b[^>]*>/gi;
  re.lastIndex = start;
  let depth = 0;
  let match;
  while ((match = re.exec(html)) !== null) {
    if (match[0].startsWith('</')) {
      depth--;
      if (depth === 0) {
        return {
          start,
          end: match.index + match[0].length,
          html: html.slice(start, match.index + match[0].length),
        };
      }
    } else {
      depth++;
    }
  }
  assert.fail(`Unclosed #${id}`);
}

test('마스터 관리에 운영·보안·배포 탭과 2번째 칸 회원관리 탭이 형제 구조로 분리되어 있다', () => {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');

  const tabBarMatch = html.match(/<div[^>]*id="adminMainTabBar"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(tabBarMatch, 'adminMainTabBar missing');
  assert.match(tabBarMatch[1], /data-admin-tab="ops"/);
  assert.match(tabBarMatch[1], /data-admin-tab="members"/);
  assert.ok(
    tabBarMatch[1].indexOf('data-admin-tab="ops"') < tabBarMatch[1].indexOf('data-admin-tab="members"'),
    '회원관리 탭이 2번째 칸이어야 함'
  );

  const ops = extractDivBlock(html, 'adminTabOps');
  const members = extractDivBlock(html, 'adminTabMembers');

  assert.ok(ops.end <= members.start, 'adminTabMembers는 adminTabOps 내부에 중첩되지 않고 닫힌 뒤 위치해야 함');
  assert.match(members.html, /회원 승인 · 관리/);
  assert.match(members.html, /전체 단원 연동 기록 열람 · 수정/);
  assert.match(members.html, /id="adminUsersBody"/);
  assert.match(members.html, /id="adminRecordsBody"/);

  assert.match(ops.html, /id="adminBlacklistBody"/);
  assert.match(ops.html, /id="adminReleasesBody"/);
  assert.doesNotMatch(ops.html, /id="adminTabMembers"/);
  assert.doesNotMatch(ops.html, /id="adminUsersBody"/);
  assert.doesNotMatch(ops.html, /id="adminRecordsBody"/);

  assert.match(html, /function switchAdminMainTab\(tab\)/);
});
