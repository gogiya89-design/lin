import { Hono } from 'hono';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from './crypto.js';
import { calculateCharacterAssetValuation } from './asset_valuation.js';
import { normalizeAssetSnapshot, diffAssetSnapshots, analyzeAssetValueChange, buildAssetTrendSeries } from './asset_history.js';
import {
  isSupabaseSamplesEnabled,
  upsertSupabaseProgressSamples,
  fetchSupabaseCharacterSamples,
  fetchSupabaseLocationSamples,
  deleteExpiredSupabaseSamples,
} from './supabase_samples.js';
import {
  DEFAULT_BOSS_CATALOG,
  buildDefaultBossPresets,
  sanitizeNotificationPrefs,
  sanitizeBossTimers,
  validateDiscordWebhookUrl,
  validateTelegramConfig,
  maskSecret,
  formatBossAlarmMessage,
  sendDiscordWebhook,
  sendTelegramMessage,
  loadUserBossState,
  saveUserBossState,
  dispatchUserEventAlert,
} from './boss_alarms.js';

const CONSENT_INFO_NOTICE = '가입 신청 후 단장의 승인이 완료되면 로그인할 수 있습니다.';

const CONSENT_CHECKBOX_TERMS = '(필수) 서비스 이용약관 동의';
const CONSENT_CHECKBOX_PRIVACY = '(필수) 개인정보 및 기기·게임 감지 정보 수집·이용 동의';
const CONSENT_CHECKBOX_EMAIL_MARKETING = '(선택) 업데이트 및 공지사항 이메일 수신 동의';

const TERMS_OF_SERVICE_TEXT = `[필수] 서비스 이용약관 (주요 사항 요약 및 전문)

제1조 (서비스의 성격 및 비공식성)
본 서비스(웹페이지, 로컬 대시보드, 클라이언트 프로그램)는 원작 게임사 또는 퍼블리셔와 무관한 비공식 서드파티(제3자) 도구이며, 원작 게임사의 보증이나 지원을 받지 않습니다.

제2조 (자동 업데이트 및 시스템 접근 권한)
1. 원활한 기능 제공 및 보안 유지를 위해 클라이언트 프로그램은 실행 중 백그라운드에서 최신 버전을 확인하고 필수 파일을 자동으로 다운로드 및 설치할 수 있습니다.
2. 프로그램은 정상 작동을 위해 사용자 PC 내 실행 중인 프로세스 목록에서 대상 게임의 실행 여부를 감지하며, 로컬 대시보드 구동을 위해 로컬 네트워크(Localhost) 포트를 점유 및 통신할 수 있습니다.

제3조 (이용자의 의무 및 금지행위)
이용자는 본 서비스를 역공학(리버싱), 디컴파일, 무단 수정·배포하거나, 운영자의 서버 및 API에 비정상적인 트래픽을 유발하는 행위를 해서는 안 됩니다. 위반 시 운영자는 사전 통보 없이 계정을 영구 정지하고 기기 접근을 차단할 수 있습니다.

제4조 (면책 조항)
1. 게임 계정 제재 면책: 본 프로그램의 사용으로 인해 원작 게임사의 이용약관 위반, 안티치트(Anti-Cheat) 탐지 등으로 발생하는 게임 계정의 정지, 차단, 데이터 손실 등 일체의 불이익에 대한 책임은 전적으로 이용자 본인에게 있으며, 운영자는 어떠한 법적·금전적 책임도 지지 않습니다.
2. 무보증 원칙: 본 서비스는 '있는 그대로(AS-IS)' 제공되며, 프로그램 오류, 업데이트 지연, 이용자 PC 환경과의 충돌로 인한 시스템 오류나 데이터 손실에 대해 운영자는 책임을 지지 않습니다.
3. 서비스 중단: 운영자의 개인 사정이나 원작 게임의 정책·패치 변경으로 인해 서비스의 일부 또는 전부가 사전 예고 없이 변경되거나 영구 중단될 수 있습니다.

제5조 (미연동 계정의 자동 탈퇴)
1. 회원이 회원가입 후 30일 이내에 프로그램 연동 등을 통해 게임 캐릭터를 1개 이상 연결하지 않고 '연동 대기' 상태로 계정을 방치한 경우, 서비스 운영 및 서버 자원 관리를 위해 가입일로부터 30일 경과 시 별도 통보 없이 자동으로 회원 탈퇴 처리될 수 있습니다.
2. 자동 탈퇴 처리 시 해당 계정 정보와 작성 게시글·댓글 등 연동되지 않은 이용 기록은 함께 삭제되며, 재이용을 원하는 경우 신규 회원가입을 진행해야 합니다.`;

const PRIVACY_CONSENT_TEXT = `[필수] 개인정보 및 기기·이용 정보 수집 및 이용 동의

서커스단(이하 '운영자')은 웹페이지, 로컬 대시보드 및 서드파티 클라이언트 프로그램(이하 통칭 '서비스')의 제공, 업데이트, 오류 분석 및 부정 이용 방지를 위해 아래와 같이 정보를 수집·이용합니다. 수집된 모든 정보는 운영자(관리자)에게 공유 및 열람될 수 있습니다.

1. 수집 및 이용 목적
- 회원 가입 의사 확인, 계정 식별 및 인증, 서비스 이용 권한 관리
- 클라이언트 프로그램의 자동 업데이트, 무결성 검증, 파일 다운로드 및 패치 제공
- 대상 게임의 실행 여부 감지, 인게임 연동 기능 및 로컬 대시보드 데이터 동기화
- 프로그램 오류(크래시) 분석, 시스템 호환성 개선 및 서비스 이용 통계 산출
- 비인가 변조(크랙·리버싱), 어뷰징, 악성 행위 탐지 및 이용 제한 조치

2. 수집하는 정보의 항목
- [웹/계정 필수 항목] 아이디, 비밀번호(암호화 저장), 닉네임, 보안 퀴즈 질문 및 답변(암호화 저장)
- [웹/계정 선택 항목] 이메일 주소 (아이디 찾기 및 공지·업데이트 수신 동의 시 이용)
- [기기 및 하드웨어 식별 정보] OS 종류 및 버전, CPU/GPU 모델명, RAM 용량, 디스크 여유 공간, 모니터 해상도, 기기 고유 식별값(HWID), MAC 주소 및 네트워크 환경 정보
- [프로그램 및 게임 감지 로그] 클라이언트 프로그램 실행 이력, 버전 및 설정값, 다운로드·업데이트 기록, 오류 및 크래시 덤프 로그, 연동 대상 게임의 실행 프로세스 감지 여부, 게임 실행 시간 및 인게임 연동 데이터
- [웹·대시보드 접속 로그] 접속 IP 주소, 쿠키(Cookie), 접속 일시, 서비스 내 클릭·이용 기록, 불량 이용 기록

3. 보유 및 이용 기간
- 원칙: 회원 탈퇴 시까지 보유하며, 탈퇴 시 지체 없이 파기합니다.
- 미연동 휴면 계정: 가입일로부터 30일 이내에 캐릭터를 1개 이상 연동하지 않고 연동 대기 상태로 방치한 계정은 이용약관에 따라 자동 탈퇴 처리되며, 탈퇴 시 지체 없이 파기합니다.
- 예외: 크랙·어뷰징 등 부정 이용 방지 및 분쟁 해결을 위해 탈퇴 후 1년간 계정 식별값, 기기 식별값(HWID) 및 접속·실행 로그를 보관할 수 있으며, 관계 법령에 따라 보존이 필요한 경우 해당 기간까지 보관합니다.

4. 동의 거부권 및 불이익
귀하는 위 정보의 수집 및 이용에 대한 동의를 거부할 권리가 있으나, 본 항목은 프로그램 실행 및 웹·대시보드 연동에 필수적이므로 거부 시 회원가입 및 프로그램 이용이 불가능합니다.`;

const SECURITY_QUIZ_QUESTIONS = [
  { id: 'q1', label: '자신의 메인 캐릭터는?' },
  { id: 'q2', label: '자신의 메인 캐릭터의 서버명은?' },
];
const VALID_QUIZ_QUESTION_IDS = new Set(SECURITY_QUIZ_QUESTIONS.map((q) => q.id));

function normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

function isValidEmail(email) {
  if (!email || email.length > 120) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function normalizeQuizAnswer(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
}

function maskUsernameFirstTwo(username) {
  const chars = Array.from(String(username || ''));
  if (chars.length === 0) return '';
  if (chars.length === 1) return '*';
  if (chars.length === 2) return `${chars[0]}*`;
  return `${chars.slice(0, 2).join('')}${'*'.repeat(Math.max(2, chars.length - 2))}`;
}

function formatMemberAccountCharLabel(nickname, accountLabel) {
  const nick = String(nickname || '').trim() || '단원';
  const acct = String(accountLabel || '계정1').trim() || '계정1';
  return `${nick} ${acct}`;
}

const SAFE_LINEAGE_ITEM_PREFIXES = new Set([
  '사냥꾼', '마법사', '기사', '요정', '군주', '전사', '다크엘프', '용기사', '환술사',
  '오크', '엘프', '거인', '난쟁이', '고대', '축복', '저주', '신성', '신성한', '빛나는',
  '수호', '지혜', '민첩', '완력', '체력', '마력', '영혼', '생명', '파멸', '죽음', '어둠',
  '빛', '용', '드래곤', '해골', '악마', '천사', '왕', '여왕', '황제', '진명황',
  '데스나이트', '커츠', '바포메트', '베레스', '케레니스', '발라카스', '안타라스', '파푸리온', '린드비오르',
  '그랑카인', '아인하사드', '실렌', '에바', '파아그리오', '마프르', '사이하', '테베', '쿠쿨칸',
  '마족', '악마왕', '강철', '황금', '은', '태풍', '바람', '불', '물', '땅',
  '화령', '수령', '풍령', '지령', '지옥', '혼돈', '심연', '영원', '불멸', '붉은', '푸른', '검은', '하얀',
]);

function escapeRegExpStr(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripCrafterNamePrefix(rawName, ownerCharNamesSet = null, guildCharNamesSet = null) {
  const original = String(rawName || '').trim();
  if (!original) return '';
  let lead = '';
  let rest = original;
  const pullLeadModifiers = () => {
    let changed = true;
    while (changed) {
      changed = false;
      const m = rest.match(/^(\+\d+\s+|\[[^\]]+\]\s+|(?:축복받은|저주받은)\s+)/);
      if (m) {
        lead += m[1];
        rest = rest.slice(m[1].length).trimStart();
        changed = true;
      }
    }
  };
  pullLeadModifiers();

  const tryStripNamedSet = (nameSet, respectSafeList) => {
    if (!nameSet || !nameSet.size) return false;
    const sorted = [...nameSet].filter((n) => n && n.length >= 1).sort((a, b) => b.length - a.length);
    for (const cname of sorted) {
      if (respectSafeList && SAFE_LINEAGE_ITEM_PREFIXES.has(cname)) continue;
      const re = new RegExp(`^${escapeRegExpStr(cname)}의\\s+`);
      if (re.test(rest)) {
        rest = rest.replace(re, '').trimStart();
        return true;
      }
    }
    return false;
  };

  let stripped = tryStripNamedSet(ownerCharNamesSet, false);
  if (!stripped) {
    stripped = tryStripNamedSet(guildCharNamesSet, true);
  }
  if (!stripped) {
    const m = rest.match(/^([^\s]+?)의\s+(.+의\s+.+)$/);
    if (m && !SAFE_LINEAGE_ITEM_PREFIXES.has(m[1])) {
      rest = m[2].trimStart();
    }
  }
  return `${lead}${rest}`.replace(/\s{2,}/g, ' ').trim();
}

function sanitizeEquipSnapshotForViewer(raw, ownerCharNamesSet = null, guildCharNamesSet = null) {
  const cleaned = stripIconsFromJsonString(raw || '');
  if (!cleaned || typeof cleaned !== 'string' || !cleaned.trim().startsWith('[')) return cleaned;
  try {
    const parsed = JSON.parse(cleaned);
    if (!Array.isArray(parsed)) return cleaned;
    return JSON.stringify(parsed.map((it) => {
      if (typeof it === 'string') return stripCrafterNamePrefix(it, ownerCharNamesSet, guildCharNamesSet);
      if (!it || typeof it !== 'object') return it;
      const copy = { ...it };
      if (copy.name) copy.name = stripCrafterNamePrefix(copy.name, ownerCharNamesSet, guildCharNamesSet);
      if (copy.base_name) copy.base_name = stripCrafterNamePrefix(copy.base_name, ownerCharNamesSet, guildCharNamesSet);
      return copy;
    }));
  } catch {
    return cleaned;
  }
}

const MAX_DEVICES_PER_USER = 2;

function normalizeIpInput(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.toLowerCase().startsWith('::ffff:')) {
    s = s.slice(7).trim();
  }
  if (s.length > 64) return '';
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) {
    const octets = s.split('.').map((part) => Number(part));
    if (octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return octets.join('.');
    }
    return '';
  }
  if (/^[0-9a-fA-F:]{2,64}$/.test(s) && s.includes(':')) {
    return s.toLowerCase();
  }
  return '';
}

function normalizeHwidInput(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{6,80}$/.test(s)) return '';
  return s;
}

function extractClientIp(c) {
  const candidates = [
    c.req.header('cf-connecting-ip'),
    String(c.req.header('x-forwarded-for') || '').split(',')[0],
    c.req.header('x-real-ip'),
    c.env?.incoming?.socket?.remoteAddress,
  ];
  for (const cand of candidates) {
    const norm = normalizeIpInput(cand);
    if (norm) return norm;
  }
  return '';
}

function extractClientHwid(c, body = null) {
  return normalizeHwidInput(
    c.req.header('x-device-hwid') || (body && typeof body === 'object' ? body.device_hwid : '') || ''
  );
}

function extractDeviceLabel(c, body = null) {
  let raw = String(
    c.req.header('x-device-label') || (body && typeof body === 'object' ? body.device_label : '') || ''
  ).trim();
  if (!raw) return '';
  try {
    raw = decodeURIComponent(raw);
  } catch {}
  return raw.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48);
}

function getClientIpKey(c) {
  return extractClientIp(c);
}

const FREE_RETENTION_DAYS = 30;
const UNLINKED_USER_AUTO_WITHDRAW_DAYS = 30;
const SESSION_TTL_DAYS = 30;
const SESSION_COOKIE_NAME = 'circus_session';
const MAX_LOGIN_FAILURES = 5;
const LOGIN_LOCK_MINUTES = 5;
const CURRENT_SCHEMA_VERSION = '26';
const VALID_RELEASE_PRODUCTS = new Set(['standard', 'advanced']);
const MAX_WORKER_RELEASE_UPLOAD_BYTES = 95 * 1024 * 1024;

const PLACEHOLDER_CHARACTER_NAMES = new Set([
  '기본 캐릭터',
  '캐릭터 없음',
  '캐릭터 선택',
  '캐릭터선택',
  '미확인',
  '미지정',
  '알 수 없음',
  '로그인',
  'PlayNC',
  '계정',
  '계정1',
  '계정2',
  '계정3',
  '계정4',
  '계정5',
  '계정6',
]);

function isPlaceholderCharacterName(rawName) {
  const s = String(rawName || '').trim();
  if (!s) return true;
  if (PLACEHOLDER_CHARACTER_NAMES.has(s)) return true;
  if (/^(?:계정)+\s*\d*$/.test(s)) return true;
  if (/^account\s*\d*$/i.test(s)) return true;
  return false;
}

const PLACEHOLDER_CHAR_SQL_COND = `(
  TRIM(character_name) = ''
  OR character_name IN ('기본 캐릭터', '캐릭터 없음', '캐릭터 선택', '캐릭터선택', '미확인', '미지정', '알 수 없음', '로그인', 'PlayNC', '계정', '계정1', '계정2', '계정3', '계정4', '계정5', '계정6')
  OR character_name LIKE '계정계정%'
)`;

const PLACEHOLDER_CLEANUP_TABLES = [
  'character_records',
  'character_identity_registry',
  'daily_summaries',
  'hunt_sessions',
  'progress_heatmap',
  'equip_snapshots_history',
  'equipment_change_events',
  'enchant_events',
  'progress_samples_log',
  'character_asset_snapshots',
  'sub_characters',
  'advanced_monitor_daily',
];

async function cleanupPlaceholderCharacterRows(db, userId = null) {
  if (!db) return 0;
  let deleted = 0;
  for (const table of PLACEHOLDER_CLEANUP_TABLES) {
    try {
      const sql = userId != null
        ? `DELETE FROM ${table} WHERE user_id = ? AND ${PLACEHOLDER_CHAR_SQL_COND}`
        : `DELETE FROM ${table} WHERE ${PLACEHOLDER_CHAR_SQL_COND}`;
      const stmt = db.prepare(sql);
      const res = userId != null ? await stmt.bind(userId).run() : await stmt.run();
      deleted += Number(res?.meta?.changes ?? res?.changes ?? 0);
    } catch {}
  }
  return deleted;
}

async function ensurePlaceholderCleanupRan(db) {
  if (!db) return;
  const doneRow = await db
    .prepare("SELECT value FROM meta WHERE key = 'placeholder_cleanup_v1'")
    .first()
    .catch(() => null);
  if (doneRow?.value === '1') return;
  await cleanupPlaceholderCharacterRows(db, null);
  await db
    .prepare("INSERT INTO meta(key, value) VALUES('placeholder_cleanup_v1', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run()
    .catch(() => {});
}

function normalizeReleaseVersion(raw) {
  const cleaned = String(raw || '').trim().replace(/^[vV]/, '');
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-[A-Za-z0-9.]{1,16})?$/.test(cleaned)) return '';
  return cleaned;
}

function sanitizeReleaseFileName(raw, product, version) {
  const base = String(raw || '').split(/[\\/]/).pop() || '';
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (cleaned && /\.(zip|exe|apk)$/i.test(cleaned)) return cleaned.slice(0, 120);
  const label = product === 'advanced' ? 'LinMonitor_v9' : 'CircusStandard';
  return `${label}_v${version}.zip`;
}

function isSafeR2ReleaseKey(key, product = '') {
  const s = String(key || '').trim();
  if (!s || s.startsWith('/') || s.includes('..') || s.includes('\\') || s.length > 220) return false;
  if (!/^[A-Za-z0-9._/-]+\.(zip|exe|apk)$/i.test(s)) return false;
  if (s.startsWith('releases/')) {
    return product ? new RegExp(`^releases/${product}/[A-Za-z0-9._/-]+\\.(zip|exe|apk)$`, 'i').test(s) : true;
  }
  return /^(CircusStandard|LinMonitor)/i.test(s);
}

function isSafeR2DownloadKey(key) {
  const s = String(key || '').trim();
  if (!s || s.startsWith('/') || s.includes('..') || s.includes('\\') || s.length > 220) return false;
  if (/^releases\/(?:standard|advanced)\/[A-Za-z0-9._/-]+\.(?:exe|zip|apk)$/i.test(s)) {
    const base = s.split('/').pop() || '';
    return /(?:CircusStandard|LinMonitor)/i.test(base);
  }
  return /^(?:CircusStandard|LinMonitor)[A-Za-z0-9._/-]*\.(?:exe|zip|apk)$/i.test(s);
}

function releaseContentType(fileName) {
  const low = String(fileName || '').toLowerCase();
  if (low.endsWith('.apk')) return 'application/vnd.android.package-archive';
  if (low.endsWith('.exe')) return 'application/octet-stream';
  return 'application/zip';
}

async function sha256HexBuffer(arrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function formatReleaseRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    product: row.product,
    version: row.version,
    changelog: row.changelog || '',
    r2_key: row.r2_key,
    file_name: row.file_name,
    file_size: Number(row.file_size || 0),
    sha256: row.sha256,
    force_update: Boolean(row.force_update),
    max_defers: Math.max(0, Math.min(5, Number(row.max_defers ?? 2))),
    is_active: Boolean(row.is_active),
    download_url: `/api/updates/download/${Number(row.id)}`,
    created_at: row.created_at,
  };
}
const MAX_ATTACHMENT_BYTES = 512 * 1024;
const REFERRAL_TARGET_DAYS = 30;
const REFERRAL_REWARD_POINTS = 100;
const BONE_HELMET_THRESHOLDS = [0, 7, 15, 30, 60, 100, 200, 350, 600, 1000];
const DEFAULT_SYNC_INTERVAL_MIN = 30;
const ALLOWED_SYNC_INTERVAL_MINS = [10, 20, 30, 60];
const DEFAULT_MAX_ACCOUNTS_PER_USER = 6;
const ALLOWED_MAX_ACCOUNTS_PER_USER = [2, 3, 4, 5, 6];
const ALLOWED_ACCOUNT_LABELS = ['계정1', '계정2', '계정3', '계정4', '계정5', '계정6'];
const RANKING_MAX_ENTRIES_PER_USER = 2;

const VALID_MONITOR_STATES = new Set([
  'normal', 'warning', 'disconnected', 'login_needed', 'stagnant',
]);

const VALID_RISK_LEVELS = new Set(['safe', 'caution', 'danger']);

const migratedDbs = new WeakSet();

function nowIso() { return new Date().toISOString(); }

function addDaysIso(days) { return new Date(Date.now() + days * 86400_000).toISOString(); }

function addMinutesIso(minutes) { return new Date(Date.now() + minutes * 60_000).toISOString(); }

function kstDateStr(offsetDays = 0) {
  const ms = Date.now() + 9 * 3600_000 + offsetDays * 86400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function toIntOrNull(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function toFloatOrNull(val, decimals = 4) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? Number(n.toFixed(decimals)) : null;
}

function toBoolIntOrNull(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return Number.isFinite(val) ? (val ? 1 : 0) : null;
  const s = String(val).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes') return 1;
  if (s === '0' || s === 'false' || s === 'no') return 0;
  return null;
}

function isTownLocation(loc) {
  return /마을|아지트|여관|광장/i.test(String(loc || '').trim());
}

function isValidHuntName(loc) {
  const s = String(loc || '').trim();
  if (!s || s === '사냥터 미지정' || s === '사냥터 미입력' || s === '(미지정)') return false;
  return !isTownLocation(s);
}

function cleanSnapshotItem(it) {
  if (typeof it === 'string') return it.slice(0, 120);
  if (!it || typeof it !== 'object') return null;
  const out = { name: String(it.name || '').trim().slice(0, 100) };
  if (!out.name) return null;
  if (it.quantity !== undefined && it.quantity !== null) out.quantity = Math.max(0, toIntOrNull(it.quantity) ?? 1);
  if (it.enchant !== undefined && it.enchant !== null) out.enchant = toIntOrNull(it.enchant);
  if (it.bless) out.bless = String(it.bless).trim().slice(0, 16);
  if (it.bless_code !== undefined && it.bless_code !== null) out.bless_code = toIntOrNull(it.bless_code);
  if (it.category) out.category = String(it.category).trim().slice(0, 40);
  if (it.body_part) out.body_part = String(it.body_part).trim().slice(0, 40);
  if (it.base_name) out.base_name = String(it.base_name).trim().slice(0, 100);
  if (it.item_key) out.item_key = String(it.item_key).trim().slice(0, 80);
  if (it.identity_version !== undefined && it.identity_version !== null) out.identity_version = Math.max(1, toIntOrNull(it.identity_version) ?? 1);
  if (it.item_id !== undefined && it.item_id !== null && String(it.item_id).trim()) out.item_id = String(it.item_id).trim().slice(0, 80);
  if (it.instance_id !== undefined && it.instance_id !== null && String(it.instance_id).trim()) out.instance_id = String(it.instance_id).trim().slice(0, 100);
  if (it.ident !== undefined && it.ident !== null) out.ident = Boolean(it.ident);
  if (it.swap === true || Number(it.swap) === 1) out.swap = true;
  return out;
}

function stripIconsFromJsonString(raw) {
  if (!raw || typeof raw !== 'string') return raw || '';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[')) return raw;
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return raw;
    return JSON.stringify(parsed.map(cleanSnapshotItem).filter(Boolean));
  } catch {
    return raw;
  }
}

function sanitizeJsonSnapshot(raw, maxLen = 10000, maxItems = 80) {
  if (!raw) return '';
  let arr = null;
  if (Array.isArray(raw)) {
    arr = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) arr = parsed;
      else return trimmed.slice(0, maxLen);
    } catch {
      return trimmed.slice(0, maxLen);
    }
  } else {
    return '';
  }
  const source = Number.isFinite(maxItems) ? arr.slice(0, Math.max(0, maxItems)) : arr;
  const cleanArr = source.map(cleanSnapshotItem).filter(Boolean);
  let serialized = JSON.stringify(cleanArr);
  if (Number.isFinite(maxLen)) {
    while (serialized.length > maxLen && cleanArr.length > 0) {
      cleanArr.pop();
      serialized = JSON.stringify(cleanArr);
    }
  }
  return serialized;
}

function validateUsername(raw) {
  const val = String(raw || '').trim();
  if (!/^[a-zA-Z0-9가-힣_-]{2,24}$/.test(val)) {
    return null;
  }
  return val;
}

function validateNickname(raw) {
  const val = String(raw || '').trim().replace(/\s+/g, ' ');
  if (val.length < 2 || val.length > 20) return null;
  if (/[<>]/.test(val)) return null;
  return val;
}

function base64ToBytes(rawBase64) {
  let b64 = String(rawBase64 || '').trim();
  const commaIdx = b64.indexOf(',');
  if (b64.startsWith('data:') && commaIdx !== -1) {
    b64 = b64.slice(commaIdx + 1);
  }
  b64 = b64.replace(/\s+/g, '');
  if (!b64 || b64.length > Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 16) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) {
    return null;
  }
  try {
    const bin = atob(b64);
    if (bin.length === 0 || bin.length > MAX_ATTACHMENT_BYTES) return null;
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function detectSafeImageMime(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (bytes.length >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { mime: 'image/bmp', ext: '.bmp' };
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 &&
    bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    return { mime: 'image/gif', ext: '.gif' };
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

function sanitizeAttachmentFilename(rawName, fallbackExt) {
  const base = String(rawName || '')
    .split(/[/\\]/)
    .pop()
    .replace(/[\x00-\x1f<>:"|?*]/g, '')
    .trim()
    .slice(0, 80);
  if (!base) return `image${fallbackExt}`;
  const lower = base.toLowerCase();
  const validExts = ['.bmp', '.png', '.jpg', '.jpeg', '.gif', '.webp'];
  const hasValidExt = validExts.some((ext) => lower.endsWith(ext));
  return hasValidExt ? base : `${base}${fallbackExt}`;
}

function parseAndValidateAttachment(rawAtt) {
  if (!rawAtt || typeof rawAtt !== 'object') {
    return { error: '첨부 파일 형식이 올바르지 않습니다.' };
  }
  const bytes = base64ToBytes(rawAtt.dataBase64);
  if (!bytes) {
    return { error: '이미지 파일은 최대 512KB까지 업로드할 수 있습니다.' };
  }
  const detected = detectSafeImageMime(bytes);
  if (!detected) {
    return { error: 'BMP, PNG, JPG, GIF, WEBP 이미지 파일만 첨부할 수 있습니다.' };
  }
  const filename = sanitizeAttachmentFilename(rawAtt.filename, detected.ext);
  return {
    attachment: {
      filename,
      mime_type: detected.mime,
      size_bytes: bytes.length,
      data_base64: bytesToBase64(bytes),
    },
  };
}

function computeBoneHelmetLevel(points) {
  const p = Math.max(0, Number(points) || 0);
  let lv = 0;
  for (let i = 0; i < BONE_HELMET_THRESHOLDS.length; i += 1) {
    if (p >= BONE_HELMET_THRESHOLDS[i]) lv = i;
  }
  return Math.min(9, lv);
}

async function generateUniqueReferralCode(db) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const rnd = new Uint8Array(8);
    crypto.getRandomValues(rnd);
    let code = '';
    for (let i = 0; i < 8; i += 1) {
      code += alphabet[rnd[i] % alphabet.length];
    }
    const existing = await db
      .prepare('SELECT id FROM users WHERE upper(referral_code) = upper(?) LIMIT 1')
      .bind(code)
      .first();
    if (!existing) return code;
  }
  return randomToken(6).toUpperCase().slice(0, 8);
}

function sanitizeUser(row) {
  if (!row) return null;
  const pts = Number(row.points ?? 0);
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    role: row.role,
    status: row.status,
    fun_level: Number(row.fun_level ?? 1),
    points: pts,
    helmet_level: computeBoneHelmetLevel(pts),
    active_days_count: Number(row.active_days_count ?? 0),
    last_checkin_date: row.last_checkin_date || '',
    referral_code: row.referral_code || '',
    invited_by_user_id: row.invited_by_user_id || null,
    referral_rewarded_at: row.referral_rewarded_at || null,
    signup_memo: row.signup_memo || '',
    email: row.email || '',
    email_marketing_agreed: Boolean(row.email_marketing_agreed),
    admin_note: row.admin_note || '',
    upload_token: row.upload_token,
    created_at: row.created_at,
    last_login_at: row.last_login_at || null,
  };
}

// BEGIN ensureAdvancedMonitorTable
const ADVANCED_MONITOR_COLUMNS = [
  'id', 'user_id', 'account_label', 'server_name', 'character_id', 'character_uid', 'character_name', 'summary_date',
  'monitor_state', 'min_hp_pct', 'min_mp_pct', 'pet_min_hp_pct', 'hp_sample_count', 'mp_sample_count', 'pet_sample_count',
  'alarm_count', 'hp_alarm_count', 'mp_alarm_count', 'pet_alarm_count', 'monster_alarm_count', 'redblood_alarm_count',
  'disconnect_count', 'max_monster_count', 'max_redblood_count', 'updated_at',
];

const ADVANCED_MONITOR_CREATE_SQL = `CREATE TABLE IF NOT EXISTS advanced_monitor_daily (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_label TEXT NOT NULL DEFAULT '계정1',
      server_name TEXT NOT NULL DEFAULT '',
      character_id TEXT NOT NULL DEFAULT '',
      character_uid TEXT NOT NULL DEFAULT '',
      character_name TEXT NOT NULL,
      summary_date TEXT NOT NULL,
      monitor_state TEXT NOT NULL DEFAULT 'normal',
      min_hp_pct REAL, min_mp_pct REAL, pet_min_hp_pct REAL,
      hp_sample_count INTEGER NOT NULL DEFAULT 0,
      mp_sample_count INTEGER NOT NULL DEFAULT 0,
      pet_sample_count INTEGER NOT NULL DEFAULT 0,
      alarm_count INTEGER NOT NULL DEFAULT 0,
      hp_alarm_count INTEGER NOT NULL DEFAULT 0,
      mp_alarm_count INTEGER NOT NULL DEFAULT 0,
      pet_alarm_count INTEGER NOT NULL DEFAULT 0,
      monster_alarm_count INTEGER NOT NULL DEFAULT 0,
      redblood_alarm_count INTEGER NOT NULL DEFAULT 0,
      disconnect_count INTEGER NOT NULL DEFAULT 0,
      max_monster_count INTEGER NOT NULL DEFAULT 0,
      max_redblood_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, account_label, server_name, character_name, summary_date)
    )`;

// advanced_monitor_daily 는 "CREATE TABLE IF NOT EXISTS" 만으로는 구버전 테이블에 컬럼이 추가되지 않는다.
// server_name 등 필수 컬럼이 없으면 테이블을 새 구조로 다시 만들고 기존 행은 공통 컬럼만 복사한다.
async function ensureAdvancedMonitorTable(db) {
  await db.prepare(ADVANCED_MONITOR_CREATE_SQL).run();

  const colsRes = await db.prepare('PRAGMA table_info(advanced_monitor_daily)').all().catch(() => ({ results: [] }));
  const oldCols = new Set((colsRes.results || []).map((c) => c.name));
  const required = ['account_label', 'server_name', 'character_id', 'character_uid'];

  if (oldCols.size && required.some((col) => !oldCols.has(col))) {
    const legacy = 'advanced_monitor_daily_legacy';
    const common = ADVANCED_MONITOR_COLUMNS.filter((col) => col !== 'id' && oldCols.has(col));
    const insertCols = [...common];
    const selectExprs = [...common];
    if (!oldCols.has('updated_at')) {
      insertCols.push('updated_at');
      selectExprs.push("strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    }
    const orderBy = oldCols.has('id') ? ' ORDER BY id DESC' : '';
    const steps = [
      `DROP TABLE IF EXISTS ${legacy}`,
      'DROP INDEX IF EXISTS idx_advanced_monitor_character',
      `ALTER TABLE advanced_monitor_daily RENAME TO ${legacy}`,
      ADVANCED_MONITOR_CREATE_SQL, // RENAME 직후라 같은 이름의 테이블이 없으므로 그대로 재사용
      `INSERT OR IGNORE INTO advanced_monitor_daily (${insertCols.join(', ')}) SELECT ${selectExprs.join(', ')} FROM ${legacy}${orderBy}`,
      `DROP TABLE ${legacy}`,
    ];
    // D1은 prepare()가 지연 컴파일이라 batch(트랜잭션)로 한 번에 실행된다.
    // 로컬 Node 어댑터처럼 prepare()에서 바로 컴파일하는 환경은 순서대로 실행한다.
    let prepared = null;
    try { prepared = steps.map((sql) => db.prepare(sql)); } catch { prepared = null; }
    if (prepared && typeof db.batch === 'function') {
      await db.batch(prepared);
    } else {
      for (const sql of steps) await db.prepare(sql).run();
    }
  }

  await db.prepare(`CREATE INDEX IF NOT EXISTS idx_advanced_monitor_character
    ON advanced_monitor_daily(user_id, account_label, server_name, character_name, summary_date DESC)`).run();
}
// END ensureAdvancedMonitorTable

async function ensureSchemaMigrated(db) {
  if (!db || migratedDbs.has(db)) return;

  try {
    const verRow = await db
      .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
      .first()
      .catch(() => null);
    if (verRow?.value === CURRENT_SCHEMA_VERSION) {
      await ensurePlaceholderCleanupRan(db);
      migratedDbs.add(db);
      return;
    }

    const userColsRes = await db.prepare('PRAGMA table_info(users)').all().catch(() => ({ results: [] }));
    const userCols = new Set((userColsRes.results || []).map((c) => c.name));
    const userAdditions = [
      ['last_checkin_date', "TEXT NOT NULL DEFAULT ''"],
      ['points', 'INTEGER NOT NULL DEFAULT 0'],
      ['active_days_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['referral_code', "TEXT NOT NULL DEFAULT ''"],
      ['invited_by_user_id', 'INTEGER'],
      ['referral_rewarded_at', 'TEXT'],
      ['notification_config_enc', "TEXT NOT NULL DEFAULT ''"],
      ['notification_config_changed_at', 'TEXT'],
      ['theme_preference', "TEXT NOT NULL DEFAULT 'dark'"],
      ['email', "TEXT NOT NULL DEFAULT ''"],
      ['email_marketing_agreed', 'INTEGER NOT NULL DEFAULT 0'],
      ['quiz_question', "TEXT NOT NULL DEFAULT ''"],
      ['quiz_answer_hash', "TEXT NOT NULL DEFAULT ''"],
      ['terms_agreed_at', 'TEXT'],
      ['privacy_agreed_at', 'TEXT'],
      ['signup_ip', "TEXT NOT NULL DEFAULT ''"],
      ['last_ip', "TEXT NOT NULL DEFAULT ''"],
      ['last_ip_at', 'TEXT'],
    ];
    for (const [col, def] of userAdditions) {
      if (!userCols.has(col)) {
        await db
          .prepare(`ALTER TABLE users ADD COLUMN ${col} ${def}`)
          .run()
          .catch(() => {});
      }
    }

    const { results: missingRefUsers } = await db
      .prepare("SELECT id FROM users WHERE referral_code IS NULL OR referral_code = ''")
      .all()
      .catch(() => ({ results: [] }));
    for (const u of missingRefUsers || []) {
      const code = await generateUniqueReferralCode(db);
      await db
        .prepare('UPDATE users SET referral_code = ? WHERE id = ?')
        .bind(code, u.id)
        .run()
        .catch(() => {});
    }

    await db
      .prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code ON users(referral_code) WHERE referral_code != ''")
      .run()
      .catch(() => {});
    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_users_invited_by ON users(invited_by_user_id)')
      .run()
      .catch(() => {});
    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)')
      .run()
      .catch(() => {});
    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_users_signup_ip ON users(signup_ip)')
      .run()
      .catch(() => {});
    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_users_last_ip ON users(last_ip)')
      .run()
      .catch(() => {});

    await db.prepare(`CREATE TABLE IF NOT EXISTS user_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hwid TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT '',
      last_ip TEXT NOT NULL DEFAULT '',
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      UNIQUE(user_id, hwid)
    )`).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_user_devices_hwid ON user_devices(hwid)').run().catch(() => {});
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_user_devices_user ON user_devices(user_id, last_seen_at DESC)').run().catch(() => {});
    await db.prepare(`CREATE TABLE IF NOT EXISTS security_blacklist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ('ip', 'hwid')),
      value TEXT NOT NULL,
      target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      UNIQUE(kind, value)
    )`).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_security_blacklist_lookup ON security_blacklist(kind, value)').run().catch(() => {});

    const recColsRes = await db
      .prepare('PRAGMA table_info(character_records)')
      .all()
      .catch(() => ({ results: [] }));
    const recCols = new Set((recColsRes.results || []).map((c) => c.name));
    const recAdditions = [
      ['account_label', "TEXT NOT NULL DEFAULT '계정1'"],
      ['is_main', 'INTEGER NOT NULL DEFAULT 0'],
      ['inven_adena', 'INTEGER'],
      ['warehouse_adena', 'INTEGER'],
      ['today_exp_percent', 'REAL'],
      ['today_exp_gain', 'INTEGER'],
      ['today_exp_base', 'INTEGER'],
      ['today_exp_date', "TEXT NOT NULL DEFAULT ''"],
      ['percent_per_hour', 'REAL'],
      ['today_adena_gain', 'INTEGER'],
      ['monitor_state', "TEXT NOT NULL DEFAULT 'normal'"],
      ['min_hp_pct', 'REAL'],
      ['pet_min_hp_pct', 'REAL'],
      ['highlight_items', "TEXT NOT NULL DEFAULT ''"],
      ['alarm_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['disconnect_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['is_hidden', 'INTEGER NOT NULL DEFAULT 0'],
      ['character_class', "TEXT NOT NULL DEFAULT ''"],
      ['character_created_at', "TEXT NOT NULL DEFAULT ''"],
      ['stat_str', 'INTEGER'],
      ['stat_dex', 'INTEGER'],
      ['stat_int', 'INTEGER'],
      ['stat_con', 'INTEGER'],
      ['stat_wis', 'INTEGER'],
      ['stat_cha', 'INTEGER'],
      ['ac', 'INTEGER'],
      ['mr', 'INTEGER'],
      ['max_hp', 'INTEGER'],
      ['max_mp', 'INTEGER'],
      ['pk_count', 'INTEGER'],
      ['lawful', 'INTEGER'],
      ['weight', 'INTEGER'],
      ['equip_enhance_sum', 'INTEGER NOT NULL DEFAULT 0'],
      ['equip_snapshot', "TEXT NOT NULL DEFAULT ''"],
      ['hunt_location_ocr', "TEXT NOT NULL DEFAULT ''"],
      ['character_id', "TEXT NOT NULL DEFAULT ''"],
      ['character_uid', "TEXT NOT NULL DEFAULT ''"],
      ['guild_name', "TEXT NOT NULL DEFAULT ''"],
      ['gender_name', "TEXT NOT NULL DEFAULT ''"],
      ['current_location', "TEXT NOT NULL DEFAULT ''"],
      ['is_online', 'INTEGER'],
      ['login_time', "TEXT NOT NULL DEFAULT ''"],
      ['logout_time', "TEXT NOT NULL DEFAULT ''"],
      ['now_hp', 'INTEGER'],
      ['now_mp', 'INTEGER'],
      ['align', "TEXT NOT NULL DEFAULT ''"],
      ['align_point', 'INTEGER'],
      ['inventory_snapshot', "TEXT NOT NULL DEFAULT ''"],
      ['warehouse_snapshot', "TEXT NOT NULL DEFAULT ''"],
      ['item_changes_json', "TEXT NOT NULL DEFAULT ''"],
      ['party_name', "TEXT NOT NULL DEFAULT ''"],
    ];
    for (const [col, def] of recAdditions) {
      if (!recCols.has(col)) {
        await db
          .prepare(`ALTER TABLE character_records ADD COLUMN ${col} ${def}`)
          .run()
          .catch(() => {});
      }
    }

    await db.prepare(`CREATE TABLE IF NOT EXISTS character_identity_registry (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      character_uid TEXT NOT NULL, account_label TEXT NOT NULL DEFAULT '계정1',
      server_name TEXT NOT NULL DEFAULT '', character_id TEXT NOT NULL DEFAULT '',
      character_name TEXT NOT NULL DEFAULT '', first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1, UNIQUE(user_id, character_uid)
    )`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_character_identity_account
      ON character_identity_registry(user_id, account_label, server_name, character_name)`).run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS daily_summaries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          character_name TEXT NOT NULL DEFAULT '',
          summary_date TEXT NOT NULL,
          account_label TEXT NOT NULL DEFAULT '계정1',
          server_name TEXT NOT NULL DEFAULT '',
          end_level INTEGER,
          exp_gain_percent REAL,
          adena_gain INTEGER,
          inven_adena INTEGER,
          warehouse_adena INTEGER,
          hunt_minutes INTEGER,
          alarm_count INTEGER NOT NULL DEFAULT 0,
          disconnect_count INTEGER NOT NULL DEFAULT 0,
          highlights TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL,
          UNIQUE(user_id, character_name, summary_date)
        )`
      )
      .run();

    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_daily_user_date ON daily_summaries(user_id, summary_date DESC)')
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS hunt_sessions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          character_name TEXT NOT NULL DEFAULT '',
          account_label TEXT NOT NULL DEFAULT '계정1',
          server_name TEXT NOT NULL DEFAULT '',
          hunt_location TEXT NOT NULL DEFAULT '',
          started_at TEXT NOT NULL,
          ended_at TEXT NOT NULL DEFAULT '',
          duration_minutes INTEGER NOT NULL DEFAULT 0,
          exp_gain_percent REAL,
          exp_per_hour REAL,
          percent_per_hour REAL,
          adena_gain INTEGER,
          min_hp_pct REAL,
          pet_min_hp_pct REAL,
          alarm_count INTEGER NOT NULL DEFAULT 0,
          had_disconnect INTEGER NOT NULL DEFAULT 0,
          risk_level TEXT NOT NULL DEFAULT 'safe',
          note TEXT NOT NULL DEFAULT '',
          location_edited INTEGER NOT NULL DEFAULT 0,
          original_location TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          UNIQUE(user_id, character_name, started_at)
        )`
      )
      .run();

    const huntColsRes = await db
      .prepare('PRAGMA table_info(hunt_sessions)')
      .all()
      .catch(() => ({ results: [] }));
    const huntCols = new Set((huntColsRes.results || []).map((c) => c.name));
    for (const [col, def] of [
      ['location_edited', 'INTEGER NOT NULL DEFAULT 0'],
      ['original_location', "TEXT NOT NULL DEFAULT ''"],
      ['percent_per_hour', 'REAL'],
    ]) {
      if (!huntCols.has(col)) {
        await db
          .prepare(`ALTER TABLE hunt_sessions ADD COLUMN ${col} ${def}`)
          .run()
          .catch(() => {});
      }
    }

    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_sessions_hunt_user ON hunt_sessions(user_id, started_at DESC)')
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS post_attachments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          filename TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          data_base64 TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(post_id)
        )`
      )
      .run();

    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_attachments_post ON post_attachments(post_id)')
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS progress_heatmap (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          account_label TEXT NOT NULL DEFAULT '공용',
          server_name TEXT NOT NULL DEFAULT '',
          character_name TEXT NOT NULL DEFAULT '',
          hour_bucket TEXT NOT NULL,
          weekday INTEGER NOT NULL DEFAULT 0,
          hour INTEGER NOT NULL DEFAULT 0,
          exp_delta REAL NOT NULL DEFAULT 0,
          adena_delta INTEGER NOT NULL DEFAULT 0,
          sample_count INTEGER NOT NULL DEFAULT 1,
          UNIQUE(user_id, account_label, server_name, character_name, hour_bucket)
        )`
      )
      .run();

    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_heatmap_user_bucket ON progress_heatmap(user_id, hour_bucket)')
      .run();

    const heatColsRes = await db.prepare('PRAGMA table_info(progress_heatmap)').all().catch(() => ({ results: [] }));
    const heatCols = new Set((heatColsRes.results || []).map((c) => c.name));
    for (const [col, def] of [['account_label', "TEXT NOT NULL DEFAULT '공용'"], ['server_name', "TEXT NOT NULL DEFAULT ''"]]) {
      if (!heatCols.has(col)) await db.prepare(`ALTER TABLE progress_heatmap ADD COLUMN ${col} ${def}`).run().catch(() => {});
    }
    await db.prepare("UPDATE progress_heatmap SET account_label = '공용' WHERE account_label IS NULL OR account_label = ''").run().catch(() => {});

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS equip_snapshots_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          character_name TEXT NOT NULL DEFAULT '',
          snapshot_json TEXT NOT NULL DEFAULT '[]',
          enhance_sum INTEGER NOT NULL DEFAULT 0,
          captured_at TEXT NOT NULL
        )`
      )
      .run();

    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_equip_hist_user_char ON equip_snapshots_history(user_id, character_name, captured_at DESC)')
      .run();

    await db.prepare(`CREATE TABLE IF NOT EXISTS equipment_change_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_label TEXT NOT NULL DEFAULT '계정1',
      server_name TEXT NOT NULL DEFAULT '',
      character_id TEXT NOT NULL DEFAULT '',
      character_name TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL DEFAULT 'equipment_changed',
      item_name TEXT NOT NULL DEFAULT '',
      previous_enchant INTEGER,
      current_enchant INTEGER,
      captured_at TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      UNIQUE(user_id, account_label, server_name, character_id, character_name, event_type, item_name, captured_at)
    )`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_equipment_events_user_character
      ON equipment_change_events(user_id, account_label, server_name, character_name, captured_at DESC)`).run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS sub_characters (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          account_label TEXT NOT NULL DEFAULT '계정1',
          character_id TEXT NOT NULL DEFAULT '',
          character_name TEXT NOT NULL DEFAULT '',
          server_name TEXT NOT NULL DEFAULT '',
          character_class TEXT NOT NULL DEFAULT '',
          gender_name TEXT NOT NULL DEFAULT '',
          guild_name TEXT NOT NULL DEFAULT '',
          level INTEGER,
          exp_total INTEGER,
          adena INTEGER,
          location TEXT NOT NULL DEFAULT '',
          login_time TEXT NOT NULL DEFAULT '',
          logout_time TEXT NOT NULL DEFAULT '',
          is_online INTEGER,
          is_active INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          UNIQUE(user_id, account_label, character_name)
        )`
      )
      .run();

    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_subchars_user ON sub_characters(user_id, is_active DESC, level DESC)')
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS progress_samples_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          character_name TEXT NOT NULL DEFAULT '',
          account_label TEXT NOT NULL DEFAULT '계정1',
          server_name TEXT NOT NULL DEFAULT '',
          captured_at TEXT NOT NULL,
          level INTEGER,
          exp_percent REAL,
          total_adena INTEGER,
          location TEXT NOT NULL DEFAULT '',
          is_online INTEGER,
          UNIQUE(user_id, account_label, server_name, character_name, captured_at)
        )`
      )
      .run();

    const sampleColsRes = await db.prepare('PRAGMA table_info(progress_samples_log)').all().catch(() => ({ results: [] }));
    const sampleCols = new Set((sampleColsRes.results || []).map((c) => c.name));
    for (const [col, def] of [['account_label', "TEXT NOT NULL DEFAULT '계정1'"], ['server_name', "TEXT NOT NULL DEFAULT ''"]]) {
      if (!sampleCols.has(col)) await db.prepare(`ALTER TABLE progress_samples_log ADD COLUMN ${col} ${def}`).run().catch(() => {});
    }
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_samples_log_user_char ON progress_samples_log(user_id, account_label, server_name, character_name, captured_at DESC)').run();

    // Normalize legacy account labels before rebuilding composite keys.
    const existingTablesRes = await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().catch(() => ({ results: [] }));
    const existingTables = new Set((existingTablesRes.results || []).map((r) => r.name));
    for (const table of ['character_records', 'daily_summaries', 'hunt_sessions', 'sub_characters', 'equip_snapshots_history', 'enchant_events', 'progress_samples_log', 'progress_heatmap']) {
      if (!existingTables.has(table)) continue;
      try {
        await db.prepare(`UPDATE ${table} SET account_label = '계정1' WHERE account_label IN ('본캐', '기존계정', '')`).run().catch(() => {});
        await db.prepare(`UPDATE ${table} SET account_label = '계정2' WHERE account_label IN ('쫄법', '쫄군주')`).run().catch(() => {});
      } catch {}
    }

    const equipColsRes = await db.prepare('PRAGMA table_info(equip_snapshots_history)').all().catch(() => ({ results: [] }));
    const equipCols = new Set((equipColsRes.results || []).map((c) => c.name));
    for (const [col, def] of [['account_label', "TEXT NOT NULL DEFAULT '계정1'"], ['server_name', "TEXT NOT NULL DEFAULT ''"]]) {
      if (!equipCols.has(col)) await db.prepare(`ALTER TABLE equip_snapshots_history ADD COLUMN ${col} ${def}`).run().catch(() => {});
    }
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_equip_hist_identity ON equip_snapshots_history(user_id, account_label, server_name, character_name, captured_at DESC)').run();

    const enchantColsRes = await db.prepare('PRAGMA table_info(enchant_events)').all().catch(() => ({ results: [] }));
    const enchantCols = new Set((enchantColsRes.results || []).map((c) => c.name));
    if (!enchantCols.has('account_label')) await db.prepare("ALTER TABLE enchant_events ADD COLUMN account_label TEXT NOT NULL DEFAULT ''").run().catch(() => {});
    if (!enchantCols.has('server_name')) await db.prepare("ALTER TABLE enchant_events ADD COLUMN server_name TEXT NOT NULL DEFAULT ''").run().catch(() => {});

    // Rebuild primary records and detail histories with account/server-scoped keys.
    // D1 batch is transactional; all columns and row IDs are copied as-is.
    const identityTables = [
      ['character_records', 'idx_records_identity', ['user_id', 'account_label', 'server_name', 'character_name']],
      ['daily_summaries', 'idx_daily_identity', ['user_id', 'account_label', 'server_name', 'character_name', 'summary_date']],
      ['hunt_sessions', 'idx_hunt_identity', ['user_id', 'account_label', 'server_name', 'character_name', 'started_at']],
      ['progress_samples_log', 'idx_samples_log_identity', ['user_id', 'account_label', 'server_name', 'character_name', 'captured_at']],
      ['progress_heatmap', 'idx_heatmap_identity', ['user_id', 'account_label', 'server_name', 'character_name', 'hour_bucket']],
      ['enchant_events', 'idx_enchant_identity', ['user_id', 'account_label', 'server_name', 'character_name', 'item_name', 'detected_at']],
    ];
    for (const [table, indexName, keyCols] of identityTables) {
      const found = await db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name = ?")
        .bind(indexName).first().catch(() => null);
      if (found) continue;
      const colsRes = await db.prepare(`PRAGMA table_info(${table})`).all().catch(() => ({ results: [] }));
      const cols = colsRes.results || [];
      if (!cols.length) continue;
      const q = (name) => '"' + String(name).replaceAll('"', '""') + '"';
      const definitions = cols.map((c) => {
        if (c.name === 'id' && Number(c.pk) === 1) return `${q(c.name)} INTEGER PRIMARY KEY AUTOINCREMENT`;
        let def = `${q(c.name)} ${c.type || 'TEXT'}`;
        if (Number(c.notnull) === 1) def += ' NOT NULL';
        if (c.dflt_value !== null && c.dflt_value !== undefined) def += ` DEFAULT ${c.dflt_value}`;
        if (c.name === 'user_id') def += ' REFERENCES users(id) ON DELETE CASCADE';
        return def;
      });
      const names = cols.map((c) => q(c.name)).join(', ');
      const keySql = keyCols.map(q).join(', ');
      const orderBy = cols.some((c) => c.name === 'id') ? ' ORDER BY id DESC' : '';
      const temp = `${table}_identity_new`;
      const old = `${table}_identity_old`;
      const sqlSteps = [
        `DROP TABLE IF EXISTS ${old}`,
        `DROP TABLE IF EXISTS ${temp}`,
        `ALTER TABLE ${table} RENAME TO ${old}`,
        `CREATE TABLE ${temp} (${definitions.join(', ')}, UNIQUE(${keySql}))`,
        `INSERT OR IGNORE INTO ${temp} (${names}) SELECT ${names} FROM ${old}${orderBy}`,
        `DROP TABLE ${old}`,
        `ALTER TABLE ${temp} RENAME TO ${table}`,
        `CREATE UNIQUE INDEX ${indexName} ON ${table}(${keySql})`,
        ...(table === 'character_records' ? ['CREATE INDEX IF NOT EXISTS idx_records_user ON character_records(user_id, is_main DESC, updated_at DESC)'] : []),
        ...(table === 'daily_summaries' ? ['CREATE INDEX IF NOT EXISTS idx_daily_user_date ON daily_summaries(user_id, summary_date DESC)'] : []),
        ...(table === 'hunt_sessions' ? ['CREATE INDEX IF NOT EXISTS idx_sessions_hunt_user ON hunt_sessions(user_id, started_at DESC)'] : []),
        ...(table === 'progress_samples_log' ? ['CREATE INDEX IF NOT EXISTS idx_samples_log_user_char ON progress_samples_log(user_id, account_label, server_name, character_name, captured_at DESC)'] : []),
        ...(table === 'progress_heatmap' ? ['CREATE INDEX IF NOT EXISTS idx_heatmap_user_bucket ON progress_heatmap(user_id, hour_bucket)'] : []),
        ...(table === 'enchant_events' ? ['CREATE INDEX IF NOT EXISTS idx_enchant_user_time ON enchant_events(user_id, detected_at DESC)'] : []),
      ];
      let usedBatch = false;
      if (typeof db.batch === 'function') {
        try {
          await db.batch(sqlSteps.map((s) => db.prepare(s)));
          usedBatch = true;
        } catch (batchErr) {
          if (!String(batchErr?.message || batchErr).includes('no such table')) throw batchErr;
        }
      }
      if (!usedBatch) {
        for (const s of sqlSteps) {
          await db.prepare(s).run();
        }
      }
    }

    await db.prepare(`CREATE TABLE IF NOT EXISTS item_price_catalog (
      item_key TEXT PRIMARY KEY,
      identity_version INTEGER NOT NULL DEFAULT 1,
      item_name TEXT NOT NULL DEFAULT '',
      base_name TEXT NOT NULL DEFAULT '',
      item_id TEXT NOT NULL DEFAULT '',
      enchant INTEGER,
      bless TEXT NOT NULL DEFAULT '',
      bless_code TEXT,
      price_status TEXT NOT NULL DEFAULT 'unpriced',
      price_amount INTEGER,
      currency TEXT NOT NULL DEFAULT 'KRW',
      price_source TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      updated_by INTEGER REFERENCES users(id),
      updated_at TEXT NOT NULL
    )`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS item_price_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_key TEXT NOT NULL,
      identity_version INTEGER NOT NULL DEFAULT 1,
      price_status TEXT NOT NULL DEFAULT 'unpriced',
      price_amount INTEGER,
      currency TEXT NOT NULL DEFAULT 'KRW',
      price_source TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      changed_by INTEGER REFERENCES users(id),
      changed_at TEXT NOT NULL
    )`).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_item_price_history_key ON item_price_history(item_key, changed_at DESC)').run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS character_asset_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_label TEXT NOT NULL DEFAULT '계정1', server_name TEXT NOT NULL DEFAULT '', character_name TEXT NOT NULL,
      captured_at TEXT NOT NULL, snapshot_json TEXT NOT NULL, valuation_json TEXT NOT NULL DEFAULT '{}',
      UNIQUE(user_id, account_label, server_name, character_name, captured_at)
    )`).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_asset_snapshots_character ON character_asset_snapshots(user_id, account_label, server_name, character_name, captured_at DESC)').run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS app_releases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product TEXT NOT NULL CHECK (product IN ('standard', 'advanced')),
      version TEXT NOT NULL,
      changelog TEXT NOT NULL DEFAULT '',
      r2_key TEXT NOT NULL UNIQUE,
      file_name TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      force_update INTEGER NOT NULL DEFAULT 0,
      max_defers INTEGER NOT NULL DEFAULT 2,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    )`).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_app_releases_product_active ON app_releases(product, is_active, id DESC)').run();

    await db
      .prepare(
        "INSERT INTO meta(key, value) VALUES('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      )
      .bind(CURRENT_SCHEMA_VERSION)
      .run();

    await ensurePlaceholderCleanupRan(db);
    migratedDbs.add(db);
  } catch (err) {
    console.error('Schema migration check note:', err?.message || err);
  }
}

async function checkSecurityBlacklist(db, { ip = '', hwid = '', user = null } = {}) {
  if (user && user.role === 'master') return { blocked: false };
  const normIp = normalizeIpInput(ip);
  const normHwid = normalizeHwidInput(hwid);
  if (normIp) {
    const hitIp = await db
      .prepare("SELECT id, kind, value, reason FROM security_blacklist WHERE kind = 'ip' AND lower(value) = lower(?) LIMIT 1")
      .bind(normIp)
      .first()
      .catch(() => null);
    if (hitIp) {
      const suffix = hitIp.reason ? ` (사유: ${hitIp.reason})` : '';
      return {
        blocked: true,
        entry: hitIp,
        message: `차단된 IP에서의 접근이 제한되었습니다.${suffix}`,
      };
    }
  }
  if (normHwid) {
    const hitHwid = await db
      .prepare("SELECT id, kind, value, reason FROM security_blacklist WHERE kind = 'hwid' AND upper(value) = upper(?) LIMIT 1")
      .bind(normHwid)
      .first()
      .catch(() => null);
    if (hitHwid) {
      const suffix = hitHwid.reason ? ` (사유: ${hitHwid.reason})` : '';
      return {
        blocked: true,
        entry: hitHwid,
        message: `차단된 기기(HWID)에서의 접근이 제한되었습니다.${suffix}`,
      };
    }
  }
  return { blocked: false };
}

async function recordUserAccessIp(db, user, ip, { throttled = false, updateLoginAt = false } = {}) {
  if (!user || !user.id) return;
  const normIp = normalizeIpInput(ip);
  if (!normIp && !updateLoginAt) return;
  const now = nowIso();

  if (throttled && !updateLoginAt) {
    const sameIp = String(user.last_ip || '') === normIp;
    const prevMs = user.last_ip_at ? Date.parse(user.last_ip_at) : NaN;
    if (sameIp && Number.isFinite(prevMs) && Date.now() - prevMs < 5 * 60 * 1000) {
      return;
    }
  }

  if (normIp && updateLoginAt) {
    await db
      .prepare('UPDATE users SET last_ip = ?, last_ip_at = ?, last_login_at = ?, updated_at = ? WHERE id = ?')
      .bind(normIp, now, now, now, user.id)
      .run()
      .catch(() => {});
  } else if (normIp) {
    await db
      .prepare('UPDATE users SET last_ip = ?, last_ip_at = ? WHERE id = ?')
      .bind(normIp, now, user.id)
      .run()
      .catch(() => {});
  } else if (updateLoginAt) {
    await db
      .prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?')
      .bind(now, now, user.id)
      .run()
      .catch(() => {});
  }
}

async function recordUserDevice(db, userId, hwid, deviceLabel = '', ip = '') {
  if (!userId || !hwid) return;
  const normHwid = normalizeHwidInput(hwid);
  if (!normHwid) return;
  const normIp = normalizeIpInput(ip);
  const label = String(deviceLabel || '').trim().slice(0, 48);
  const now = nowIso();

  try {
    const existing = await db
      .prepare('SELECT id, device_label, last_ip, last_seen_at FROM user_devices WHERE user_id = ? AND upper(hwid) = upper(?) LIMIT 1')
      .bind(userId, normHwid)
      .first();
    if (existing) {
      const sameIp = !normIp || String(existing.last_ip || '') === normIp;
      const sameLabel = !label || String(existing.device_label || '') === label;
      const prevMs = existing.last_seen_at ? Date.parse(existing.last_seen_at) : NaN;
      if (sameIp && sameLabel && Number.isFinite(prevMs) && Date.now() - prevMs < 5 * 60 * 1000) {
        return;
      }
      await db
        .prepare(
          `UPDATE user_devices
           SET hwid = ?,
               device_label = COALESCE(NULLIF(?, ''), device_label),
               last_ip = COALESCE(NULLIF(?, ''), last_ip),
               last_seen_at = ?
           WHERE id = ?`
        )
        .bind(normHwid, label, normIp, now, existing.id)
        .run();
      return;
    }

    const { results: currentDevices } = await db
      .prepare('SELECT id FROM user_devices WHERE user_id = ? ORDER BY last_seen_at DESC, id DESC')
      .bind(userId)
      .all();
    const list = currentDevices || [];
    if (list.length >= MAX_DEVICES_PER_USER) {
      const toRemove = list.slice(MAX_DEVICES_PER_USER - 1);
      for (const oldRow of toRemove) {
        await db.prepare('DELETE FROM user_devices WHERE id = ?').bind(oldRow.id).run();
      }
    }
    await db
      .prepare(
        `INSERT INTO user_devices(user_id, hwid, device_label, last_ip, first_seen_at, last_seen_at)
         VALUES(?, ?, ?, ?, ?, ?)`
      )
      .bind(userId, normHwid, label, normIp, now, now)
      .run();
  } catch (err) {
    console.error('recordUserDevice error:', err?.message || err);
  }
}

async function getMetaFlag(db, key, defaultValue = '0') {
  const row = await db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
  return row?.value ?? defaultValue;
}

function normalizeSyncIntervalMin(raw) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (ALLOWED_SYNC_INTERVAL_MINS.includes(n)) return n;
  return DEFAULT_SYNC_INTERVAL_MIN;
}

async function getSyncIntervalMin(db) {
  try {
    const raw = await getMetaFlag(db, 'sync_interval_min', String(DEFAULT_SYNC_INTERVAL_MIN));
    return normalizeSyncIntervalMin(raw);
  } catch {
    return DEFAULT_SYNC_INTERVAL_MIN;
  }
}

function normalizeMaxAccountsPerUser(raw) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (ALLOWED_MAX_ACCOUNTS_PER_USER.includes(n)) return n;
  return DEFAULT_MAX_ACCOUNTS_PER_USER;
}

async function getMaxAccountsPerUser(db) {
  try {
    const raw = await getMetaFlag(db, 'max_accounts_per_user', String(DEFAULT_MAX_ACCOUNTS_PER_USER));
    return normalizeMaxAccountsPerUser(raw);
  } catch {
    return DEFAULT_MAX_ACCOUNTS_PER_USER;
  }
}

async function getSignupApprovalRequired(db) {
  try {
    const raw = await getMetaFlag(db, 'signup_approval_required', '1');
    return raw !== '0';
  } catch {
    return true;
  }
}

async function getRankingMembersOnly(db) {
  try {
    const raw = await getMetaFlag(db, 'ranking_members_only', '0');
    return raw === '1';
  } catch {
    return false;
  }
}

async function getSiteOpenMode(db) {
  try {
    const raw = await getMetaFlag(db, 'site_open_mode', '0');
    return raw === '1';
  } catch {
    return false;
  }
}

function isAccountLabelAllowed(label, maxAccounts) {
  const raw = String(label || '').trim();
  if (!raw || raw === '공용') return true;
  const m = raw.match(/^계정(\d+)$/);
  if (!m) return true;
  const slot = Number.parseInt(m[1], 10);
  return Number.isInteger(slot) && slot >= 1 && slot <= maxAccounts;
}

function compareAccountLabels(a, b) {
  const ma = String(a || '').match(/^계정(\d+)$/);
  const mb = String(b || '').match(/^계정(\d+)$/);
  if (ma && mb) return Number(ma[1]) - Number(mb[1]);
  if (ma) return -1;
  if (mb) return 1;
  return String(a || '').localeCompare(String(b || ''), 'ko');
}

async function hasUserLinkedCharacter(db, userId) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return false;
  const rec = await db
    .prepare('SELECT 1 AS ok FROM character_records WHERE user_id = ? LIMIT 1')
    .bind(uid)
    .first()
    .catch(() => null);
  if (rec) return true;
  const sub = await db
    .prepare('SELECT 1 AS ok FROM sub_characters WHERE user_id = ? LIMIT 1')
    .bind(uid)
    .first()
    .catch(() => null);
  if (sub) return true;
  const reg = await db
    .prepare('SELECT 1 AS ok FROM character_identity_registry WHERE user_id = ? LIMIT 1')
    .bind(uid)
    .first()
    .catch(() => null);
  return Boolean(reg);
}

async function deleteUserAccountCascade(db, userId) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return false;
  await db.prepare('PRAGMA foreign_keys = ON').run().catch(() => {});
  await db.prepare('UPDATE item_price_catalog SET updated_by = NULL WHERE updated_by = ?').bind(uid).run().catch(() => {});
  await db.prepare('UPDATE item_price_history SET changed_by = NULL WHERE changed_by = ?').bind(uid).run().catch(() => {});
  await db.prepare('UPDATE app_releases SET created_by = NULL WHERE created_by = ?').bind(uid).run().catch(() => {});
  await db.prepare('UPDATE security_blacklist SET target_user_id = NULL WHERE target_user_id = ?').bind(uid).run().catch(() => {});
  await db.prepare('UPDATE security_blacklist SET created_by = NULL WHERE created_by = ?').bind(uid).run().catch(() => {});
  await db.prepare('UPDATE users SET invited_by_user_id = NULL WHERE invited_by_user_id = ?').bind(uid).run().catch(() => {});
  await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(uid).run().catch(() => {});
  await db.prepare('DELETE FROM user_devices WHERE user_id = ?').bind(uid).run().catch(() => {});
  await db.prepare('DELETE FROM comments WHERE author_id = ?').bind(uid).run().catch(() => {});
  await db.prepare('DELETE FROM posts WHERE author_id = ?').bind(uid).run().catch(() => {});
  const res = await db
    .prepare("DELETE FROM users WHERE id = ? AND role != 'master'")
    .bind(uid)
    .run();
  return Number(res?.meta?.changes ?? res?.changes ?? 0) > 0;
}

export async function cleanupExpiredData(db, force = false, env = null) {
  await ensureSchemaMigrated(db);
  const now = nowIso();
  if (!force) {
    const lastRow = await db
      .prepare("SELECT value FROM meta WHERE key = 'last_cleanup_at'")
      .first();
    if (lastRow?.value) {
      const elapsedMs = Date.now() - new Date(lastRow.value).getTime();
      if (Number.isFinite(elapsedMs) && elapsedMs < 10 * 60_000) {
        return {
          skipped: true,
          deletedPosts: 0,
          deletedSessions: 0,
          deletedDaily: 0,
          deletedHuntSessions: 0,
          deletedAdvancedMonitor: 0,
          deletedUnlinkedUsers: 0,
        };
      }
    }
  }

  await db.prepare('PRAGMA foreign_keys = ON').run();
  const postRes = await db
    .prepare("DELETE FROM posts WHERE board_type = 'free' AND expires_at IS NOT NULL AND expires_at <= ?")
    .bind(now)
    .run();
  const sessRes = await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run();

  const cutoffDate = kstDateStr(-FREE_RETENTION_DAYS);
  const cutoffIso = addDaysIso(-FREE_RETENTION_DAYS);
  const dailyRes = await db
    .prepare('DELETE FROM daily_summaries WHERE summary_date < ?')
    .bind(cutoffDate)
    .run()
    .catch(() => ({ meta: { changes: 0 } }));
  const huntRes = await db
    .prepare('DELETE FROM hunt_sessions WHERE created_at < ?')
    .bind(cutoffIso)
    .run()
    .catch(() => ({ meta: { changes: 0 } }));
  // LinMonitor daily aggregates are compact summaries; retain them for 365 days.
  // Missing table on older deployments is harmless and does not block other cleanup.
  const monitorCutoffDate = kstDateStr(-365);
  const advancedMonitorRes = await db
    .prepare('DELETE FROM advanced_monitor_daily WHERE summary_date < ?')
    .bind(monitorCutoffDate)
    .run()
    .catch(() => ({ meta: { changes: 0 } }));
  await db
    .prepare('DELETE FROM progress_samples_log WHERE captured_at < ?')
    .bind(cutoffIso)
    .run()
    .catch(() => ({ meta: { changes: 0 } }));

  const unlinkedCutoffIso = addDaysIso(-UNLINKED_USER_AUTO_WITHDRAW_DAYS);
  const expiredUnlinkedRes = await db
    .prepare(
      `SELECT u.id
       FROM users u
       WHERE u.role != 'master'
         AND u.status IN ('pending', 'active')
         AND u.created_at <= ?
         AND NOT EXISTS (SELECT 1 FROM character_records cr WHERE cr.user_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM sub_characters sc WHERE sc.user_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM character_identity_registry cir WHERE cir.user_id = u.id)`
    )
    .bind(unlinkedCutoffIso)
    .all()
    .catch(() => ({ results: [] }));
  let deletedUnlinkedUsers = 0;
  for (const row of expiredUnlinkedRes?.results || []) {
    if (await deleteUserAccountCascade(db, row.id)) {
      deletedUnlinkedUsers += 1;
    }
  }

  let supabaseSamplesCleaned = false;
  if (isSupabaseSamplesEnabled(env)) {
    const sbRes = await deleteExpiredSupabaseSamples(env).catch((err) => {
      console.warn('Supabase progress_samples cleanup note:', err?.message || err);
      return { used: false };
    });
    supabaseSamplesCleaned = Boolean(sbRes?.used);
  }

  await db
    .prepare("INSERT INTO meta(key, value) VALUES('last_cleanup_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(now)
    .run();

  return {
    skipped: false,
    deletedPosts: Number(postRes?.meta?.changes ?? postRes?.changes ?? 0),
    deletedSessions: Number(sessRes?.meta?.changes ?? sessRes?.changes ?? 0),
    deletedDaily: Number(dailyRes?.meta?.changes ?? dailyRes?.changes ?? 0),
    deletedHuntSessions: Number(huntRes?.meta?.changes ?? huntRes?.changes ?? 0),
    deletedAdvancedMonitor: Number(advancedMonitorRes?.meta?.changes ?? advancedMonitorRes?.changes ?? 0),
    deletedUnlinkedUsers,
    supabaseSamplesCleaned,
  };
}

async function ensureEnvMaster(db, env) {
  const envPass = String(env?.MASTER_PASSWORD || '').trim();
  if (!envPass) return;
  const envUser = validateUsername(env?.MASTER_USERNAME || 'master') || 'master';
  const envNick = validateNickname(env?.MASTER_NICKNAME || '서커스단장') || '서커스단장';
  const existing = await db
    .prepare("SELECT id, username, nickname, password_hash, referral_code FROM users WHERE role = 'master' LIMIT 1")
    .first();
  const now = nowIso();
  if (!existing) {
    const pwHash = await hashPassword(envPass);
    const refCode = await generateUniqueReferralCode(db);
    await db
      .prepare(
        `INSERT INTO users(username, nickname, password_hash, role, status, fun_level, points, active_days_count, referral_code, signup_memo, agreed_at, admin_note, upload_token, created_at, updated_at)
         VALUES(?, ?, ?, 'master', 'active', 1, 0, 0, ?, '시스템 마스터(서커스단장)', ?, '', ?, ?, ?)`
      )
      .bind(envUser, envNick, pwHash, refCode, now, randomToken(24), now, now)
      .run();
  } else {
    const matches = await verifyPassword(envPass, existing.password_hash);
    if (!matches || existing.username !== envUser) {
      const pwHash = await hashPassword(envPass);
      await db
        .prepare("UPDATE users SET username = ?, password_hash = ?, status = 'active', updated_at = ? WHERE id = ?")
        .bind(envUser, pwHash, now, existing.id)
        .run();
    }
    if (!existing.referral_code) {
      const refCode = await generateUniqueReferralCode(db);
      await db
        .prepare('UPDATE users SET referral_code = ? WHERE id = ?')
        .bind(refCode, existing.id)
        .run();
    }
  }
}

function parseCookie(cookieHeader, name) {
  const raw = String(cookieHeader || '');
  if (!raw) return null;
  const parts = raw.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

function setSessionCookie(c, rawToken, maxAgeSeconds) {
  if (!rawToken || maxAgeSeconds <= 0) {
    c.header(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=None; Partitioned`
    );
    return;
  }
  c.header(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

function verifyCookieCsrf(c) {
  const origin = c.req.header('origin');
  const expectedHost = (c.req.header('x-forwarded-host') || c.req.header('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  let originMatches = false;
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (!expectedHost || originHost !== expectedHost) {
        return false;
      }
      originMatches = true;
    } catch {
      return false;
    }
  }
  const xrw = c.req.header('x-requested-with');
  return xrw === 'XMLHttpRequest' || originMatches;
}

async function getSessionUser(c) {
  const db = c.get('db');
  const auth = c.req.header('authorization') || '';
  let token = '';
  let authMethod = 'bearer';
  if (auth.startsWith('Bearer ')) {
    token = auth.slice(7).trim();
  } else {
    token = parseCookie(c.req.header('cookie') || '', SESSION_COOKIE_NAME) || '';
    authMethod = 'cookie';
  }
  if (!token || token.length < 32) return null;
  const tokenHash = await sha256Hex(token);
  const now = nowIso();
  const row = await db
    .prepare(
      `SELECT u.*
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`
    )
    .bind(tokenHash, now)
    .first();
  if (!row || row.status !== 'active') return null;
  return { user: row, tokenHash, authMethod };
}

async function requireAuth(c, next) {
  const authInfo = await getSessionUser(c);
  if (!authInfo) {
    return c.json({ error: '로그인이 필요합니다.' }, 401);
  }
  if (
    authInfo.authMethod === 'cookie' &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method) &&
    !verifyCookieCsrf(c)
  ) {
    return c.json({ error: '잘못된 요청 출처입니다.' }, 403);
  }
  const db = c.get('db');
  const clientIp = extractClientIp(c);
  const bl = await checkSecurityBlacklist(db, { ip: clientIp, user: authInfo.user });
  if (bl.blocked) {
    return c.json({ error: bl.message }, 403);
  }
  await recordUserAccessIp(db, authInfo.user, clientIp, { throttled: true });
  c.set('user', authInfo.user);
  c.set('tokenHash', authInfo.tokenHash);
  await next();
}

async function requireAuthOrOpenRead(c, next) {
  const authInfo = await getSessionUser(c);
  const db = c.get('db');
  const clientIp = extractClientIp(c);
  if (authInfo) {
    const bl = await checkSecurityBlacklist(db, { ip: clientIp, user: authInfo.user });
    if (bl.blocked) {
      return c.json({ error: bl.message }, 403);
    }
    await recordUserAccessIp(db, authInfo.user, clientIp, { throttled: true });
    c.set('user', authInfo.user);
    c.set('tokenHash', authInfo.tokenHash);
    c.set('isPublicOpenGuest', false);
    await next();
    return;
  }
  if (!['GET', 'HEAD'].includes(c.req.method)) {
    return c.json({ error: '로그인이 필요합니다.' }, 401);
  }
  const siteOpenMode = await getSiteOpenMode(db);
  if (!siteOpenMode) {
    return c.json({ error: '로그인이 필요합니다.' }, 401);
  }
  const bl = await checkSecurityBlacklist(db, { ip: clientIp, user: null });
  if (bl.blocked) {
    return c.json({ error: bl.message }, 403);
  }
  c.set('user', null);
  c.set('tokenHash', null);
  c.set('isPublicOpenGuest', true);
  await next();
}

async function requireMaster(c, next) {
  const user = c.get('user');
  if (!user || user.role !== 'master') {
    return c.json({ error: '마스터(서커스단장) 권한이 필요합니다.' }, 403);
  }
  await next();
}

export function createApiRouter() {
  const api = new Hono();

  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Robots-Tag', 'noindex, nofollow');
    await ensureSchemaMigrated(c.get('db'));
    await next();
  });

  // --- Auth & First-run Master Setup ---
  api.get('/auth/status', async (c) => {
    const db = c.get('db');
    const env = c.get('env');
    await ensureEnvMaster(db, env);
    const masterRow = await db
      .prepare("SELECT id FROM users WHERE role = 'master' LIMIT 1")
      .first();
    const hasMaster = Boolean(masterRow);
    const authInfo = await getSessionUser(c);
    const rankingPublic = (await getMetaFlag(db, 'ranking_public', '0')) === '1';
    const rankingMembersOnly = await getRankingMembersOnly(db);
    const siteOpenMode = await getSiteOpenMode(db);
    const syncIntervalMin = await getSyncIntervalMin(db);
    const signupApprovalRequired = await getSignupApprovalRequired(db);

    return c.json({
      hasMaster,
      requiresMasterSetup: !hasMaster && !String(env?.MASTER_PASSWORD || '').trim(),
      envMasterManaged: Boolean(String(env?.MASTER_PASSWORD || '').trim()),
      authenticated: Boolean(authInfo),
      user: authInfo ? sanitizeUser(authInfo.user) : null,
      rankingPublic,
      rankingMembersOnly,
      siteOpenMode,
      syncIntervalMin,
      signupApprovalRequired,
      canViewRankings: Boolean(authInfo || siteOpenMode),
      todayKstDate: kstDateStr(0),
      consentInfoNotice: CONSENT_INFO_NOTICE,
      consentCheckboxes: [CONSENT_CHECKBOX_TERMS, CONSENT_CHECKBOX_PRIVACY, CONSENT_CHECKBOX_EMAIL_MARKETING],
      termsText: TERMS_OF_SERVICE_TEXT,
      privacyText: PRIVACY_CONSENT_TEXT,
      quizQuestions: SECURITY_QUIZ_QUESTIONS,
    });
  });

  api.post('/auth/setup', async (c) => {
    const db = c.get('db');
    const env = c.get('env');
    if (String(env?.MASTER_PASSWORD || '').trim()) {
      return c.json({ error: '환경변수 마스터 계정이 이미 설정되어 있습니다.' }, 409);
    }
    const existingMaster = await db
      .prepare("SELECT id FROM users WHERE role = 'master' LIMIT 1")
      .first();
    if (existingMaster) {
      return c.json({ error: '마스터 계정이 이미 등록되어 있습니다.' }, 409);
    }
    const body = await c.req.json().catch(() => ({}));
    const username = validateUsername(body.username);
    const nickname = validateNickname(body.nickname || '서커스단장');
    const password = String(body.password || '');
    const passwordConfirm = String(body.passwordConfirm || '');
    if (!username) {
      return c.json(
        { error: '아이디는 2~24자의 영문, 숫자, 한글, _, - 만 사용할 수 있습니다.' },
        400
      );
    }
    if (!nickname) {
      return c.json({ error: '닉네임은 2~20자로 입력해 주세요.' }, 400);
    }
    if (password.length < 6 || password.length > 64) {
      return c.json({ error: '비밀번호는 6~64자로 입력해 주세요.' }, 400);
    }
    if (password !== passwordConfirm) {
      return c.json({ error: '비밀번호 확인이 일치하지 않습니다.' }, 400);
    }

    const now = nowIso();
    const clientIp = extractClientIp(c);
    const pwHash = await hashPassword(password);
    const uploadToken = randomToken(24);
    const refCode = await generateUniqueReferralCode(db);
    const insertRes = await db
      .prepare(
        `INSERT INTO users(username, nickname, password_hash, role, status, fun_level, points, active_days_count, referral_code, signup_memo, agreed_at, admin_note, upload_token, created_at, updated_at, last_login_at, signup_ip, last_ip, last_ip_at)
         VALUES(?, ?, ?, 'master', 'active', 1, 0, 0, ?, '서커스단장 (마스터)', ?, '', ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(username, nickname, pwHash, refCode, now, uploadToken, now, now, now, clientIp, clientIp, clientIp ? now : null)
      .run();

    const userId = Number(insertRes?.meta?.last_row_id ?? insertRes?.lastInsertRowid);
    const rawToken = randomToken(32);
    const tokenHash = await sha256Hex(rawToken);
    await db
      .prepare('INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES(?, ?, ?, ?)')
      .bind(tokenHash, userId, addDaysIso(SESSION_TTL_DAYS), now)
      .run();

    await db
      .prepare(
        `INSERT INTO posts(board_type, author_id, title, content, pinned, created_at, updated_at, expires_at)
         VALUES('notice', ?, '린클 서커스단 이용 안내', ?, 1, ?, ?, NULL)`
      )
      .bind(
        userId,
        '서커스단장의 린클세계에 오신 것을 환영합니다.\n\n1. 공지사항은 마스터만 작성하며 삭제되지 않고 영구 보관됩니다.\n2. 자유게시판 글과 댓글은 서버 용량 관리를 위해 작성일 기준 30일 후 자동 삭제됩니다.\n3. 모든 회원은 서로 닉네임으로만 표시되며, 아이디는 마스터에게만 보입니다.',
        now,
        now
      )
      .run();

    const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
    setSessionCookie(c, rawToken, SESSION_TTL_DAYS * 86400);
    return c.json({ ok: true, token: rawToken, user: sanitizeUser(user) });
  });

  api.post('/auth/register', async (c) => {
    const db = c.get('db');
    await cleanupExpiredData(db, false, c.get('env'));
    const clientIp = extractClientIp(c);
    const bl = await checkSecurityBlacklist(db, { ip: clientIp });
    if (bl.blocked) {
      return c.json({ error: `가입이 제한되었습니다. ${bl.message}` }, 403);
    }

    const body = await c.req.json().catch(() => ({}));
    const username = validateUsername(body.username);
    const nickname = validateNickname(body.nickname);
    const password = String(body.password || '');
    const passwordConfirm = String(body.passwordConfirm || '');
    const email = normalizeEmail(body.email);
    const signupMemo = String(body.signupMemo || '').trim();
    const referralCodeInput = String(body.referralCode || '').trim().toUpperCase();
    const quizQuestion = String(body.quizQuestion || '').trim();
    const quizAnswerRaw = String(body.quizAnswer || '').trim();
    const agreedTerms = body.agreedTerms === true;
    const agreedPrivacy = body.agreedPrivacy === true || body.agreedShare === true;
    const agreedEmailMarketing = body.agreedEmailMarketing === true ? 1 : 0;

    if (!agreedTerms || !agreedPrivacy) {
      return c.json({ error: '필수 약관 및 개인정보 수집·이용 동의 항목에 모두 체크해 주세요.' }, 400);
    }
    if (!username) {
      return c.json(
        { error: '아이디는 2~24자의 영문, 숫자, 한글, _, - 만 사용할 수 있습니다.' },
        400
      );
    }
    if (!nickname) {
      return c.json({ error: '닉네임은 2~20자로 입력해 주세요.' }, 400);
    }
    if (password.length < 6 || password.length > 64) {
      return c.json({ error: '비밀번호는 6~64자로 입력해 주세요.' }, 400);
    }
    if (password !== passwordConfirm) {
      return c.json({ error: '비밀번호와 비밀번호 확인이 일치하지 않습니다.' }, 400);
    }
    if (email && !isValidEmail(email)) {
      return c.json({ error: '올바른 이메일 주소 형식으로 입력해 주세요. (비워두고 가입 가능)' }, 400);
    }
    if (!VALID_QUIZ_QUESTION_IDS.has(quizQuestion)) {
      return c.json({ error: '비밀번호 찾기용 보안 퀴즈 질문을 선택해 주세요.' }, 400);
    }
    const quizAnswerNorm = normalizeQuizAnswer(quizAnswerRaw);
    if (!quizAnswerNorm || quizAnswerRaw.length > 50) {
      return c.json({ error: '보안 퀴즈 답변을 1~50자 이내로 입력해 주세요.' }, 400);
    }
    if (signupMemo.length > 200) {
      return c.json({ error: '메모는 200자 이내로 입력해 주세요.' }, 400);
    }

    let invitedByUserId = null;
    if (referralCodeInput) {
      if (!/^[A-Z0-9]{4,16}$/.test(referralCodeInput)) {
        return c.json({ error: '추천코드 형식이 올바르지 않습니다. (비워두고 가입 가능)' }, 400);
      }
      const inviter = await db
        .prepare("SELECT id FROM users WHERE upper(referral_code) = upper(?) AND status = 'active' LIMIT 1")
        .bind(referralCodeInput)
        .first();
      if (!inviter) {
        return c.json({ error: '존재하지 않는 추천코드입니다. 비워두고 가입하실 수도 있습니다.' }, 400);
      }
      invitedByUserId = inviter.id;
    }

    const existsUser = await db
      .prepare('SELECT id FROM users WHERE lower(username) = lower(?)')
      .bind(username)
      .first();
    if (existsUser) {
      return c.json({ error: '이미 사용 중인 아이디입니다.' }, 409);
    }

    const existsNick = await db
      .prepare('SELECT id FROM users WHERE lower(nickname) = lower(?)')
      .bind(nickname)
      .first();
    if (existsNick) {
      return c.json({ error: '이미 사용 중인 닉네임입니다.' }, 409);
    }

    const approvalRequired = await getSignupApprovalRequired(db);
    const initialStatus = approvalRequired ? 'pending' : 'active';
    const now = nowIso();
    const pwHash = await hashPassword(password);
    const quizAnswerHash = await hashPassword(quizAnswerNorm);
    const ownRefCode = await generateUniqueReferralCode(db);
    await db
      .prepare(
        `INSERT INTO users(
           username, nickname, password_hash, role, status, fun_level, points, active_days_count,
           referral_code, invited_by_user_id, signup_memo, agreed_at, terms_agreed_at, privacy_agreed_at,
           email, email_marketing_agreed, quiz_question, quiz_answer_hash,
           admin_note, upload_token, created_at, updated_at, signup_ip, last_ip, last_ip_at
         )
         VALUES(?, ?, ?, 'user', ?, 1, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        username,
        nickname,
        pwHash,
        initialStatus,
        ownRefCode,
        invitedByUserId,
        signupMemo,
        now,
        now,
        now,
        email,
        agreedEmailMarketing,
        quizQuestion,
        quizAnswerHash,
        randomToken(24),
        now,
        now,
        clientIp,
        clientIp,
        clientIp ? now : null
      )
      .run();

    return c.json({
      ok: true,
      pending: approvalRequired,
      autoApproved: !approvalRequired,
      message: approvalRequired
        ? '가입 신청이 완료되었습니다. 단장의 승인 후 로그인 가능합니다.'
        : '회원가입이 완료되었습니다. 바로 로그인하실 수 있습니다.',
    });
  });

  api.post('/auth/find-id', async (c) => {
    const db = c.get('db');
    const ipStr = getClientIpKey(c);
    const bl = await checkSecurityBlacklist(db, { ip: ipStr });
    if (bl.blocked) {
      return c.json({ error: bl.message }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) {
      return c.json({ error: '올바른 이메일 주소를 입력해 주세요.' }, 400);
    }

    const now = nowIso();
    const emailKey = `findid:${email}`;
    const ipKey = ipStr ? `findid_ip:${ipStr}` : '';
    const attemptKeys = ipKey ? [emailKey, ipKey] : [emailKey];

    for (const k of attemptKeys) {
      const attempt = await db
        .prepare('SELECT failures, locked_until FROM login_attempts WHERE key = ?')
        .bind(k)
        .first();
      if (attempt?.locked_until && attempt.locked_until > now) {
        return c.json(
          { error: '아이디 찾기 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
          429
        );
      }
    }

    const { results } = await db
      .prepare(
        "SELECT username FROM users WHERE lower(email) = lower(?) AND email != '' AND status != 'rejected' ORDER BY id ASC LIMIT 5"
      )
      .bind(email)
      .all();

    const rows = results || [];
    if (rows.length === 0) {
      for (const k of attemptKeys) {
        const cur = await db
          .prepare('SELECT failures FROM login_attempts WHERE key = ?')
          .bind(k)
          .first();
        const nextFailures = Number(cur?.failures || 0) + 1;
        const lockedUntil =
          nextFailures >= MAX_LOGIN_FAILURES ? addMinutesIso(LOGIN_LOCK_MINUTES) : null;
        await db
          .prepare(
            `INSERT INTO login_attempts(key, failures, locked_until) VALUES(?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until`
          )
          .bind(k, nextFailures, lockedUntil)
          .run();
      }
      return c.json({ error: '입력하신 이메일로 등록된 아이디를 찾을 수 없습니다.' }, 404);
    }

    await db.prepare('DELETE FROM login_attempts WHERE key = ?').bind(emailKey).run();
    return c.json({
      ok: true,
      maskedUsernames: rows.map((r) => maskUsernameFirstTwo(r.username)),
    });
  });

  api.post('/auth/reset-password', async (c) => {
    const db = c.get('db');
    const env = c.get('env');
    const ipStr = getClientIpKey(c);
    const bl = await checkSecurityBlacklist(db, { ip: ipStr });
    if (bl.blocked) {
      return c.json({ error: bl.message }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const username = String(body.username || '').trim();
    const quizQuestion = String(body.quizQuestion || '').trim();
    const quizAnswerRaw = String(body.quizAnswer || '').trim();
    const newPassword = String(body.newPassword || '');
    const newPasswordConfirm = String(body.newPasswordConfirm || '');

    if (!username) {
      return c.json({ error: '아이디를 입력해 주세요.' }, 400);
    }
    if (!VALID_QUIZ_QUESTION_IDS.has(quizQuestion)) {
      return c.json({ error: '보안 퀴즈 질문을 선택해 주세요.' }, 400);
    }
    const quizAnswerNorm = normalizeQuizAnswer(quizAnswerRaw);
    if (!quizAnswerNorm) {
      return c.json({ error: '보안 퀴즈 답변을 입력해 주세요.' }, 400);
    }
    if (newPassword.length < 6 || newPassword.length > 64) {
      return c.json({ error: '새 비밀번호는 6~64자로 입력해 주세요.' }, 400);
    }
    if (newPassword !== newPasswordConfirm) {
      return c.json({ error: '새 비밀번호와 비밀번호 확인이 일치하지 않습니다.' }, 400);
    }

    const now = nowIso();
    const resetKey = `pwreset:${username.toLowerCase()}`;
    const ipKey = ipStr ? `pwreset_ip:${ipStr}` : '';
    const attemptKeys = ipKey ? [resetKey, ipKey] : [resetKey];

    for (const k of attemptKeys) {
      const attempt = await db
        .prepare('SELECT failures, locked_until FROM login_attempts WHERE key = ?')
        .bind(k)
        .first();
      if (attempt?.locked_until && attempt.locked_until > now) {
        return c.json(
          { error: '비밀번호 재설정 시도가 여러 번 실패했습니다. 잠시 후 다시 시도해 주세요.' },
          429
        );
      }
    }

    const user = await db
      .prepare('SELECT id, username, role, status, quiz_question, quiz_answer_hash FROM users WHERE lower(username) = lower(?)')
      .bind(username)
      .first();

    const envMasterManaged = Boolean(String(env?.MASTER_PASSWORD || '').trim());
    if (user && user.role === 'master' && envMasterManaged) {
      return c.json(
        { error: '환경변수로 관리되는 마스터 계정은 여기서 비밀번호를 변경할 수 없습니다.' },
        403
      );
    }

    const canCheck = Boolean(
      user &&
        user.status !== 'rejected' &&
        user.quiz_question === quizQuestion &&
        user.quiz_answer_hash
    );
    const matched = canCheck
      ? await verifyPassword(quizAnswerNorm, user.quiz_answer_hash)
      : false;

    if (!matched) {
      for (const k of attemptKeys) {
        const cur = await db
          .prepare('SELECT failures FROM login_attempts WHERE key = ?')
          .bind(k)
          .first();
        const nextFailures = Number(cur?.failures || 0) + 1;
        const lockedUntil =
          nextFailures >= MAX_LOGIN_FAILURES ? addMinutesIso(LOGIN_LOCK_MINUTES) : null;
        await db
          .prepare(
            `INSERT INTO login_attempts(key, failures, locked_until) VALUES(?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until`
          )
          .bind(k, nextFailures, lockedUntil)
          .run();
      }
      return c.json(
        { error: '아이디 또는 보안 퀴즈 답변이 일치하지 않습니다.' },
        401
      );
    }

    const nextHash = await hashPassword(newPassword);
    await db
      .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .bind(nextHash, now, user.id)
      .run();
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id).run();
    await db.prepare('DELETE FROM login_attempts WHERE key = ?').bind(resetKey).run();
    await db
      .prepare('DELETE FROM login_attempts WHERE key = ?')
      .bind(`user:${String(user.username || username).toLowerCase()}`)
      .run();

    return c.json({
      ok: true,
      message: '비밀번호가 재설정되었습니다. 새 비밀번호로 로그인해 주세요.',
    });
  });

  api.post('/auth/login', async (c) => {
    const db = c.get('db');
    const env = c.get('env');
    await ensureEnvMaster(db, env);

    const body = await c.req.json().catch(() => ({}));
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) {
      return c.json({ error: '아이디와 비밀번호를 모두 입력해 주세요.' }, 400);
    }

    const attemptKey = `user:${username.toLowerCase()}`;
    const attempt = await db
      .prepare('SELECT failures, locked_until FROM login_attempts WHERE key = ?')
      .bind(attemptKey)
      .first();
    if (attempt?.locked_until && attempt.locked_until > nowIso()) {
      return c.json(
        { error: '로그인 시도가 여러 번 실패했습니다. 잠시 후 다시 시도해 주세요.' },
        429
      );
    }

    const user = await db
      .prepare('SELECT * FROM users WHERE lower(username) = lower(?)')
      .bind(username)
      .first();

    const clientIp = extractClientIp(c);
    if (!user || user.role !== 'master') {
      const bl = await checkSecurityBlacklist(db, { ip: clientIp, user });
      if (bl.blocked) {
        return c.json({ error: bl.message }, 403);
      }
    }

    const valid = user ? await verifyPassword(password, user.password_hash) : false;
    if (!valid) {
      const nextFailures = Number(attempt?.failures || 0) + 1;
      const lockedUntil =
        nextFailures >= MAX_LOGIN_FAILURES ? addMinutesIso(LOGIN_LOCK_MINUTES) : null;
      await db
        .prepare(
          `INSERT INTO login_attempts(key, failures, locked_until) VALUES(?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until`
        )
        .bind(attemptKey, nextFailures, lockedUntil)
        .run();
      return c.json({ error: '아이디 또는 비밀번호가 올바르지 않습니다.' }, 401);
    }

    await db.prepare('DELETE FROM login_attempts WHERE key = ?').bind(attemptKey).run();

    if (
      user.role !== 'master' &&
      (user.status === 'pending' || user.status === 'active') &&
      user.created_at &&
      user.created_at <= addDaysIso(-UNLINKED_USER_AUTO_WITHDRAW_DAYS) &&
      !(await hasUserLinkedCharacter(db, user.id))
    ) {
      await deleteUserAccountCascade(db, user.id);
      return c.json(
        { error: '가입 후 30일간 캐릭터를 연동하지 않아 자동 탈퇴 처리되었습니다. 다시 회원가입해 주세요.' },
        403
      );
    }

    if (user.status === 'pending') {
      return c.json({ error: '단장의 승인 후 로그인 가능합니다.' }, 403);
    }
    if (user.status === 'rejected') {
      const suffix = user.admin_note ? ` (사유: ${user.admin_note})` : '';
      return c.json({ error: `가입 신청이 반려되었습니다.${suffix}` }, 403);
    }
    if (user.status === 'blocked') {
      const suffix = user.admin_note ? ` (사유: ${user.admin_note})` : '';
      return c.json({ error: `이용이 정지된 계정입니다.${suffix}` }, 403);
    }

    const now = nowIso();
    const rawToken = randomToken(32);
    const tokenHash = await sha256Hex(rawToken);
    await db
      .prepare('INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES(?, ?, ?, ?)')
      .bind(tokenHash, user.id, addDaysIso(SESSION_TTL_DAYS), now)
      .run();
    await recordUserAccessIp(db, user, clientIp, { updateLoginAt: true });

    const rankingPublic = (await getMetaFlag(db, 'ranking_public', '0')) === '1';
    const rankingMembersOnly = await getRankingMembersOnly(db);
    setSessionCookie(c, rawToken, SESSION_TTL_DAYS * 86400);

    return c.json({
      ok: true,
      token: rawToken,
      user: sanitizeUser({ ...user, last_login_at: now }),
      envMasterManaged: Boolean(String(env?.MASTER_PASSWORD || '').trim()),
      rankingPublic,
      rankingMembersOnly,
      canViewRankings: true,
      todayKstDate: kstDateStr(0),
    });
  });

  api.post('/auth/logout', async (c) => {
    const db = c.get('db');
    const authInfo = await getSessionUser(c);
    if (authInfo) {
      if (authInfo.authMethod === 'cookie' && !verifyCookieCsrf(c)) {
        return c.json({ error: '잘못된 요청 출처입니다.' }, 403);
      }
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(authInfo.tokenHash).run();
    }
    setSessionCookie(c, '', 0);
    return c.json({ ok: true });
  });

  api.post('/auth/rotate-upload-token', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const nextToken = randomToken(24);
    await db
      .prepare('UPDATE users SET upload_token = ?, updated_at = ? WHERE id = ?')
      .bind(nextToken, nowIso(), user.id)
      .run();
    return c.json({ ok: true, upload_token: nextToken });
  });

  api.post('/auth/checkin', requireAuth, async (c) => {
    return c.json(
      { error: '수동 출석 체크는 종료되었습니다. 연동 프로그램 실행 시 하루 1회 자동 출석됩니다.' },
      410
    );
  });

  api.get('/auth/referrals', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');

    const { results } = await db
      .prepare(
        `SELECT id, nickname, status, active_days_count, referral_rewarded_at, created_at
         FROM users
         WHERE invited_by_user_id = ?
         ORDER BY (CASE WHEN referral_rewarded_at IS NOT NULL THEN 0 ELSE 1 END), active_days_count DESC, id DESC`
      )
      .bind(user.id)
      .all();

    const referrals = (results || []).map((r) => ({
      nickname: r.nickname,
      status: r.status,
      active_days_count: Number(r.active_days_count ?? 0),
      target_days: REFERRAL_TARGET_DAYS,
      completed: Boolean(r.referral_rewarded_at),
      referral_rewarded_at: r.referral_rewarded_at || null,
      created_at: r.created_at,
    }));

    const completedCount = referrals.filter((r) => r.completed).length;
    const inProgressCount = referrals.filter((r) => !r.completed && r.status === 'active').length;
    const points = Number(user.points ?? 0);

    return c.json({
      referral_code: user.referral_code || '',
      points,
      helmet_level: computeBoneHelmetLevel(points),
      helmet_thresholds: BONE_HELMET_THRESHOLDS,
      active_days_count: Number(user.active_days_count ?? 0),
      last_checkin_date: user.last_checkin_date || '',
      today_kst_date: kstDateStr(0),
      completedCount,
      inProgressCount,
      totalInvitePoints: completedCount * REFERRAL_REWARD_POINTS,
      referrals,
    });
  });

  api.get('/preferences/theme', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const row = await db.prepare('SELECT theme_preference FROM users WHERE id = ?').bind(user.id).first();
    return c.json({
      theme: ['dark', 'light', 'system'].includes(row?.theme_preference) ? row.theme_preference : 'dark',
    });
  });

  api.put('/preferences/theme', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await c.req.json().catch(() => ({}));
    const theme = String(body.theme || 'dark');
    if (!['dark', 'light', 'system'].includes(theme)) {
      return c.json({ error: '테마 설정값이 올바르지 않습니다.' }, 400);
    }
    await db
      .prepare('UPDATE users SET theme_preference = ?, updated_at = ? WHERE id = ?')
      .bind(theme, nowIso(), user.id)
      .run();
    return c.json({ ok: true, theme });
  });

  const notifyTestCooldown = new Map();

  api.get('/notifications/config', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const row = await db
      .prepare('SELECT notification_config_enc, notification_config_changed_at FROM users WHERE id = ?')
      .bind(user.id)
      .first();
    let config = {};
    try {
      config = row?.notification_config_enc ? JSON.parse(row.notification_config_enc) : {};
    } catch {
      if (row?.notification_config_enc) return c.json({ error: '연동 설정 데이터 읽기 실패.' }, 500);
    }
    const bossState = await loadUserBossState(db, user.id);
    const hasDiscord = Boolean(config.discordWebhook);
    const hasTelegram = Boolean(config.telegramBotToken && config.telegramChatId);
    return c.json({
      config: {
        discordWebhook: config.discordWebhook || '',
        telegramBotToken: config.telegramBotToken || '',
        telegramChatId: config.telegramChatId || '',
      },
      hasDiscord,
      hasTelegram,
      masked: {
        discordWebhook: maskSecret(config.discordWebhook, 33, 6),
        telegramBotToken: maskSecret(config.telegramBotToken, 6, 4),
      },
      prefs: bossState.prefs,
      changedAt: row?.notification_config_changed_at || null,
      nextChangeAt: row?.notification_config_changed_at
        ? new Date(new Date(row.notification_config_changed_at).getTime() + 86400000).toISOString()
        : null,
    });
  });

  api.put('/notifications/config', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await c.req.json().catch(() => ({}));
    const row = await db
      .prepare('SELECT notification_config_enc, notification_config_changed_at FROM users WHERE id = ?')
      .bind(user.id)
      .first();

    const clearAll = Boolean(body.clearAll);
    if (clearAll) {
      const now = nowIso();
      await db
        .prepare("UPDATE users SET notification_config_enc = '', updated_at = ? WHERE id = ?")
        .bind(now, user.id)
        .run();
      const state = await loadUserBossState(db, user.id);
      state.prefs.channels.discord = false;
      state.prefs.channels.telegram = false;
      await saveUserBossState(db, user.id, state.timers, state.prefs);
      return c.json({ ok: true, cleared: true, prefs: state.prefs });
    }

    if (
      row?.notification_config_changed_at &&
      Date.now() < new Date(row.notification_config_changed_at).getTime() + 86400000
    ) {
      return c.json(
        {
          error: '연동 주소는 24시간에 1회 변경할 수 있습니다. (알림 수신 ON/OFF 및 내용은 언제든 변경 가능)',
          nextChangeAt: new Date(new Date(row.notification_config_changed_at).getTime() + 86400000).toISOString(),
        },
        429
      );
    }
    const rawDiscord = String(body.discordWebhook || '').trim();
    const rawTgToken = String(body.telegramBotToken || '').trim();
    const rawTgChat = String(body.telegramChatId || '').trim();

    let cleanDiscord = '';
    if (rawDiscord) {
      const check = validateDiscordWebhookUrl(rawDiscord);
      if (!check.valid) {
        return c.json({ error: 'Discord Webhook URL 형식이 올바르지 않습니다.' }, 400);
      }
      cleanDiscord = check.url;
    }
    if (Boolean(rawTgToken) !== Boolean(rawTgChat)) {
      return c.json({ error: 'Telegram Bot Token과 Chat ID를 함께 입력해 주세요.' }, 400);
    }
    let cleanTgToken = '';
    let cleanTgChat = '';
    if (rawTgToken && rawTgChat) {
      const check = validateTelegramConfig(rawTgToken, rawTgChat);
      if (!check.valid) {
        return c.json({ error: 'Telegram Bot Token 또는 Chat ID 형식이 올바르지 않습니다.' }, 400);
      }
      cleanTgToken = check.token;
      cleanTgChat = check.chatId;
    }
    if (!cleanDiscord && !cleanTgToken && !cleanTgChat) {
      return c.json({ error: 'Discord 또는 Telegram 연동 정보를 입력해 주세요.' }, 400);
    }
    const config = {
      discordWebhook: cleanDiscord,
      telegramBotToken: cleanTgToken,
      telegramChatId: cleanTgChat,
    };
    const savedConfig = JSON.stringify(config);
    const now = nowIso();
    await db
      .prepare('UPDATE users SET notification_config_enc = ?, notification_config_changed_at = ?, updated_at = ? WHERE id = ?')
      .bind(savedConfig, now, now, user.id)
      .run();
    return c.json({
      ok: true,
      hasDiscord: Boolean(cleanDiscord),
      hasTelegram: Boolean(cleanTgToken && cleanTgChat),
      changedAt: now,
      nextChangeAt: new Date(Date.now() + 86400000).toISOString(),
    });
  });

  // 알림 채널(Discord/Telegram/PC/Web)·이벤트 종류·메시지 내용 설정 (쿨다운 없음, 즉시 저장)
  api.get('/notifications/prefs', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const state = await loadUserBossState(db, user.id);
    const row = await db
      .prepare('SELECT notification_config_enc FROM users WHERE id = ?')
      .bind(user.id)
      .first();
    let cfg = {};
    try { cfg = row?.notification_config_enc ? JSON.parse(row.notification_config_enc) : {}; } catch {}
    return c.json({
      prefs: state.prefs,
      hasDiscord: Boolean(cfg.discordWebhook),
      hasTelegram: Boolean(cfg.telegramBotToken && cfg.telegramChatId),
      updatedAt: state.updatedAt,
    });
  });

  const userWriteCooldown = new Map();
  function checkWriteCooldown(userId, actionKey, cooldownMs = 2000) {
    const nowMs = Date.now();
    const k = `${userId}:${actionKey}`;
    const last = userWriteCooldown.get(k) || 0;
    if (nowMs - last < cooldownMs) {
      return Math.ceil((cooldownMs - (nowMs - last)) / 1000);
    }
    userWriteCooldown.set(k, nowMs);
    if (userWriteCooldown.size > 1000) {
      for (const [entryKey, ts] of userWriteCooldown.entries()) {
        if (nowMs - ts > 60_000) userWriteCooldown.delete(entryKey);
      }
    }
    return 0;
  }

  api.put('/notifications/prefs', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const waitSec = checkWriteCooldown(user.id, 'notify_prefs', 2000);
    if (waitSec > 0) {
      return c.json({ error: `너무 빠르게 요청했습니다. ${waitSec}초 후 다시 저장해 주세요.` }, 429);
    }
    const body = await c.req.json().catch(() => ({}));
    const row = await db
      .prepare('SELECT notification_config_enc FROM users WHERE id = ?')
      .bind(user.id)
      .first();
    let cfg = {};
    try { cfg = row?.notification_config_enc ? JSON.parse(row.notification_config_enc) : {}; } catch {}
    const nextPrefs = sanitizeNotificationPrefs(body.prefs ?? body);
    if (nextPrefs.channels.discord && !cfg.discordWebhook) {
      return c.json({ error: 'Discord 알림을 켜려면 먼저 Discord Webhook URL을 저장해 주세요.' }, 400);
    }
    if (nextPrefs.channels.telegram && (!cfg.telegramBotToken || !cfg.telegramChatId)) {
      return c.json({ error: 'Telegram 알림을 켜려면 먼저 Bot Token과 Chat ID를 저장해 주세요.' }, 400);
    }
    const state = await loadUserBossState(db, user.id);
    const updatedAt = await saveUserBossState(db, user.id, state.timers, nextPrefs);
    return c.json({ ok: true, prefs: nextPrefs, updatedAt });
  });

  // 테스트 알림 발송 (유저당 10초 쿨다운)
  api.post('/notifications/test', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const nowMs = Date.now();
    const lastMs = notifyTestCooldown.get(user.id) || 0;
    if (nowMs - lastMs < 10_000) {
      const waitSec = Math.ceil((10_000 - (nowMs - lastMs)) / 1000);
      return c.json({ error: `테스트 발송은 ${waitSec}초 후 다시 시도해 주세요.` }, 429);
    }
    const body = await c.req.json().catch(() => ({}));
    const target = String(body.channel || 'both').toLowerCase();
    const row = await db
      .prepare('SELECT notification_config_enc FROM users WHERE id = ?')
      .bind(user.id)
      .first();
    let cfg = {};
    try { cfg = row?.notification_config_enc ? JSON.parse(row.notification_config_enc) : {}; } catch {}
    const state = await loadUserBossState(db, user.id);
    const previewPrefs = body.format ? sanitizeNotificationPrefs({ ...state.prefs, format: body.format }) : state.prefs;
    const sampleItems = [
      { boss: '카스파', group: '카파탐', hour: 21, minute: 0, leadMin: 5, note: '' },
      { boss: '네크로맨서', group: '카파탐', hour: 21, minute: 0, leadMin: 5, note: '본던 6층 법진' },
    ];
    const message = `${formatBossAlarmMessage(sampleItems, previewPrefs)}\n(테스트 발송 · ${user.nickname})`;

    const results = {};
    let attempted = 0;
    if ((target === 'discord' || target === 'both') && cfg.discordWebhook) {
      attempted++;
      results.discord = await sendDiscordWebhook(cfg.discordWebhook, message);
    }
    if ((target === 'telegram' || target === 'both') && cfg.telegramBotToken && cfg.telegramChatId) {
      attempted++;
      results.telegram = await sendTelegramMessage(cfg.telegramBotToken, cfg.telegramChatId, message);
    }
    if (!attempted) {
      return c.json({ error: '저장된 Discord 또는 Telegram 연동 정보가 없습니다.' }, 400);
    }
    notifyTestCooldown.set(user.id, nowMs);
    if (notifyTestCooldown.size > 500) {
      for (const [k, v] of notifyTestCooldown.entries()) {
        if (nowMs - v > 60_000) notifyTestCooldown.delete(k);
      }
    }
    const allOk = Object.values(results).every((r) => r.ok);
    return c.json({ ok: allOk, results, message }, allOk ? 200 : 502);
  });

  // ─────────── 보스타임 일정 관리 API ───────────
  api.get('/boss-timers', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const state = await loadUserBossState(db, user.id);
    const row = await db
      .prepare('SELECT notification_config_enc FROM users WHERE id = ?')
      .bind(user.id)
      .first();
    let cfg = {};
    try { cfg = row?.notification_config_enc ? JSON.parse(row.notification_config_enc) : {}; } catch {}
    return c.json({
      timers: state.timers,
      prefs: state.prefs,
      updatedAt: state.updatedAt,
      isDefault: state.isDefault,
      hasDiscord: Boolean(cfg.discordWebhook),
      hasTelegram: Boolean(cfg.telegramBotToken && cfg.telegramChatId),
      catalog: DEFAULT_BOSS_CATALOG,
      presetCount: 94,
    });
  });

  api.put('/boss-timers', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const waitSec = checkWriteCooldown(user.id, 'boss_timers', 2000);
    if (waitSec > 0) {
      return c.json({ error: `너무 빠르게 저장했습니다. ${waitSec}초 후 다시 시도해 주세요.` }, 429);
    }
    const body = await c.req.json().catch(() => ({}));
    const check = sanitizeBossTimers(body.timers);
    if (!check.ok) return c.json({ error: check.error }, 400);
    const prev = await loadUserBossState(db, user.id);
    const nextPrefs = body.prefs ? sanitizeNotificationPrefs(body.prefs) : prev.prefs;
    const updatedAt = await saveUserBossState(db, user.id, check.items, nextPrefs);
    return c.json({ ok: true, count: check.items.length, timers: check.items, prefs: nextPrefs, updatedAt });
  });

  api.post('/boss-timers/reset', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const waitSec = checkWriteCooldown(user.id, 'boss_reset', 3000);
    if (waitSec > 0) {
      return c.json({ error: `잠시 후(${waitSec}초) 다시 시도해 주세요.` }, 429);
    }
    const prev = await loadUserBossState(db, user.id);
    const presets = buildDefaultBossPresets();
    const updatedAt = await saveUserBossState(db, user.id, presets, prev.prefs);
    return c.json({ ok: true, count: presets.length, timers: presets, prefs: prev.prefs, updatedAt });
  });

  // PC 프로그램(보급형/고급형) 전용 보스 알람 (+ 고급형 전용 실시간 감시 외부 알림) 동기화
  api.get('/pc/boss-alarms', async (c) => {
    const db = c.get('db');
    const authHeader = String(c.req.header('authorization') || '');
    const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    const token = String(c.req.header('x-upload-token') || bearer || '').trim();
    if (!token || token.length < 16) {
      return c.json({ error: '유효한 업로드 토큰이 필요합니다.' }, 401);
    }
    const user = await db
      .prepare('SELECT id, nickname, role, status, last_ip, last_ip_at, notification_config_enc FROM users WHERE upload_token = ?')
      .bind(token)
      .first();
    if (!user || user.status !== 'active') {
      return c.json({ error: '인증 실패 또는 비활성 계정입니다.' }, 401);
    }
    const clientIp = extractClientIp(c);
    const clientHwid = extractClientHwid(c);
    const deviceLabel = extractDeviceLabel(c);
    const bl = await checkSecurityBlacklist(db, { ip: clientIp, hwid: clientHwid, user });
    if (bl.blocked) {
      return c.json({ error: bl.message }, 403);
    }
    await recordUserAccessIp(db, user, clientIp, { throttled: true });
    await recordUserDevice(db, user.id, clientHwid, deviceLabel, clientIp);
    const state = await loadUserBossState(db, user.id);
    const pcEnabled = Boolean(state.prefs.channels.pc && state.prefs.events.boss_alarm);
    const resBody = {
      ok: true,
      enabled: pcEnabled,
      updatedAt: state.updatedAt,
      format: state.prefs.format,
      timers: pcEnabled ? state.timers.filter((t) => t.enabled) : [],
    };

    // 고급형(LinMonitor)만 실시간 감시 직접 발송(A안) 설정 수신 (보급형은 미수신)
    if (String(c.req.query('client') || '').toLowerCase() === 'advanced') {
      const monEvents = state.prefs.monitor_events || {};
      const anyMonOn = Object.values(monEvents).some((ev) => Boolean(ev?.enabled));
      let cfg = {};
      if (anyMonOn && user.notification_config_enc) {
        try { cfg = JSON.parse(user.notification_config_enc); } catch {}
      }
      const discordOn = Boolean(anyMonOn && state.prefs.channels.discord && cfg.discordWebhook);
      const telegramOn = Boolean(anyMonOn && state.prefs.channels.telegram && cfg.telegramBotToken && cfg.telegramChatId);
      resBody.monitor_alerts = {
        enabled: discordOn || telegramOn,
        events: monEvents,
        channels: { discord: discordOn, telegram: telegramOn },
        targets: {
          discordWebhook: discordOn ? cfg.discordWebhook : '',
          telegramBotToken: telegramOn ? cfg.telegramBotToken : '',
          telegramChatId: telegramOn ? cfg.telegramChatId : '',
        },
      };
    }

    c.header('Cache-Control', 'no-store');
    return c.json(resBody);
  });

  api.patch('/auth/profile', requireAuth, async (c) => {
    const db = c.get('db');
    const env = c.get('env');
    const user = c.get('user');
    const body = await c.req.json().catch(() => ({}));

    const nickname = validateNickname(body.nickname ?? user.nickname);
    if (!nickname) {
      return c.json({ error: '닉네임은 2~20자로 입력해 주세요. (<, > 제외)' }, 400);
    }

    const dupNick = await db
      .prepare('SELECT id FROM users WHERE lower(nickname) = lower(?) AND id != ?')
      .bind(nickname, user.id)
      .first();
    if (dupNick) {
      return c.json({ error: '이미 다른 단원이 사용 중인 닉네임입니다.' }, 409);
    }

    const newPassword = String(body.newPassword || '');
    let nextPwHash = user.password_hash;
    if (newPassword) {
      if (user.role === 'master' && String(env?.MASTER_PASSWORD || '').trim()) {
        return c.json(
          { error: '마스터 비밀번호는 Cloudflare 환경변수(Secret)에서 관리 중이므로 여기서 변경할 수 없습니다.' },
          400
        );
      }
      const currentPassword = String(body.currentPassword || '');
      const newPasswordConfirm = String(body.newPasswordConfirm || '');
      if (!currentPassword) {
        return c.json({ error: '현재 비밀번호를 입력해 주세요.' }, 400);
      }
      const validCurrent = await verifyPassword(currentPassword, user.password_hash);
      if (!validCurrent) {
        return c.json({ error: '현재 비밀번호가 올바르지 않습니다.' }, 401);
      }
      if (newPassword.length < 6 || newPassword.length > 64) {
        return c.json({ error: '새 비밀번호는 6~64자로 입력해 주세요.' }, 400);
      }
      if (newPassword !== newPasswordConfirm) {
        return c.json({ error: '새 비밀번호 확인이 일치하지 않습니다.' }, 400);
      }
      nextPwHash = await hashPassword(newPassword);
    }

    let nextEmail = user.email || '';
    if (Object.prototype.hasOwnProperty.call(body, 'email')) {
      nextEmail = normalizeEmail(body.email);
      if (nextEmail && !isValidEmail(nextEmail)) {
        return c.json({ error: '올바른 이메일 주소 형식으로 입력해 주세요. (비워두면 삭제됩니다)' }, 400);
      }
    }

    let nextEmailMarketing = user.email_marketing_agreed ? 1 : 0;
    if (Object.prototype.hasOwnProperty.call(body, 'emailMarketingAgreed')) {
      nextEmailMarketing = body.emailMarketingAgreed === true ? 1 : 0;
    }
    if (!nextEmail) {
      nextEmailMarketing = 0;
    }

    const now = nowIso();
    await db
      .prepare(
        'UPDATE users SET nickname = ?, email = ?, email_marketing_agreed = ?, password_hash = ?, updated_at = ? WHERE id = ?'
      )
      .bind(nickname, nextEmail, nextEmailMarketing, nextPwHash, now, user.id)
      .run();

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
    return c.json({ ok: true, user: sanitizeUser(updated) });
  });

  api.post('/auth/withdraw', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    if (user.role === 'master') {
      return c.json({ error: '마스터 계정은 서비스 관리 보호를 위해 스스로 탈퇴할 수 없습니다.' }, 403);
    }

    const body = await c.req.json().catch(() => ({}));
    const password = String(body.password ?? body.currentPassword ?? '');
    if (!password) {
      return c.json({ error: '본인 확인을 위해 현재 비밀번호를 입력해 주세요.' }, 400);
    }

    const validPassword = await verifyPassword(password, user.password_hash);
    if (!validPassword) {
      return c.json({ error: '현재 비밀번호가 올바르지 않습니다.' }, 401);
    }

    const deleted = await deleteUserAccountCascade(db, user.id);
    if (!deleted) {
      return c.json({ error: '회원 탈퇴 처리에 실패했습니다.' }, 500);
    }

    setSessionCookie(c, '', 0);
    return c.json({ ok: true, message: '회원 탈퇴가 완료되었습니다. 이용해 주셔서 감사합니다.' });
  });

  // --- Boards ---
  api.get('/posts', requireAuthOrOpenRead, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const isMaster = user?.role === 'master';
    const boardType = c.req.query('type') === 'notice' ? 'notice' : 'free';
    await cleanupExpiredData(db, false, c.get('env'));

    const { results } = await db
      .prepare(
        `SELECT p.id, p.board_type, p.author_id, p.title, p.content, p.pinned, p.created_at, p.updated_at, p.expires_at,
                u.nickname AS author_nickname, u.username AS author_username, u.role AS author_role, u.fun_level AS author_fun_level, u.points AS author_points,
                (SELECT COUNT(*) FROM comments cm WHERE cm.post_id = p.id) AS comment_count,
                a.id AS attachment_id, a.filename AS attachment_filename, a.mime_type AS attachment_mime, a.size_bytes AS attachment_size
         FROM posts p
         JOIN users u ON u.id = p.author_id
         LEFT JOIN post_attachments a ON a.post_id = p.id
         WHERE p.board_type = ?
         ORDER BY p.pinned DESC, p.id DESC
         LIMIT 200`
      )
      .bind(boardType)
      .all();

    const nowMs = Date.now();
    const posts = (results || []).map((row) => {
      let daysLeft = null;
      if (row.board_type === 'free' && row.expires_at) {
        daysLeft = Math.max(
          0,
          Math.ceil((new Date(row.expires_at).getTime() - nowMs) / 86400_000)
        );
      }
      return {
        id: row.id,
        board_type: row.board_type,
        author_id: row.author_id,
        author_nickname: row.author_nickname,
        author_username: isMaster ? row.author_username : null,
        author_role: row.author_role,
        author_fun_level: Number(row.author_fun_level ?? 1),
        author_points: Number(row.author_points ?? 0),
        title: row.title,
        content: row.content,
        pinned: row.pinned,
        created_at: row.created_at,
        updated_at: row.updated_at,
        expires_at: row.expires_at,
        comment_count: row.comment_count,
        days_left: daysLeft,
        attachment: row.attachment_id
          ? {
              id: row.attachment_id,
              filename: row.attachment_filename,
              mime_type: row.attachment_mime,
              size_bytes: row.attachment_size,
            }
          : null,
      };
    });

    return c.json({
      boardType,
      retentionDays: boardType === 'free' ? FREE_RETENTION_DAYS : null,
      posts,
    });
  });

  api.get('/posts/:id', requireAuthOrOpenRead, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const isMaster = user?.role === 'master';
    await cleanupExpiredData(db, false, c.get('env'));
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '잘못된 게시글 번호입니다.' }, 400);
    }

    const row = await db
      .prepare(
        `SELECT p.*, u.nickname AS author_nickname, u.username AS author_username, u.role AS author_role, u.fun_level AS author_fun_level, u.points AS author_points
         FROM posts p
         JOIN users u ON u.id = p.author_id
         WHERE p.id = ?`
      )
      .bind(id)
      .first();
    if (!row) {
      return c.json({ error: '게시글을 찾을 수 없습니다.' }, 404);
    }

    const { results: commentRows } = await db
      .prepare(
        `SELECT cm.id, cm.post_id, cm.author_id, cm.content, cm.created_at,
                u.nickname AS author_nickname, u.username AS author_username, u.role AS author_role, u.fun_level AS author_fun_level, u.points AS author_points
         FROM comments cm
         JOIN users u ON u.id = cm.author_id
         WHERE cm.post_id = ?
         ORDER BY cm.id ASC`
      )
      .bind(id)
      .all();

    const attRow = await db
      .prepare('SELECT id, filename, mime_type, size_bytes FROM post_attachments WHERE post_id = ?')
      .bind(id)
      .first();

    const daysLeft =
      row.board_type === 'free' && row.expires_at
        ? Math.max(0, Math.ceil((new Date(row.expires_at).getTime() - Date.now()) / 86400_000))
        : null;

    const post = {
      id: row.id,
      board_type: row.board_type,
      author_id: row.author_id,
      author_nickname: row.author_nickname,
      author_username: isMaster ? row.author_username : null,
      author_role: row.author_role,
      author_fun_level: Number(row.author_fun_level ?? 1),
      author_points: Number(row.author_points ?? 0),
      title: row.title,
      content: row.content,
      pinned: row.pinned,
      created_at: row.created_at,
      updated_at: row.updated_at,
      expires_at: row.expires_at,
      days_left: daysLeft,
      attachment: attRow
        ? {
            id: attRow.id,
            filename: attRow.filename,
            mime_type: attRow.mime_type,
            size_bytes: attRow.size_bytes,
          }
        : null,
    };

    const comments = (commentRows || []).map((cm) => ({
      id: cm.id,
      post_id: cm.post_id,
      author_id: cm.author_id,
      author_nickname: cm.author_nickname,
      author_username: isMaster ? cm.author_username : null,
      author_role: cm.author_role,
      author_fun_level: Number(cm.author_fun_level ?? 1),
      author_points: Number(cm.author_points ?? 0),
      content: cm.content,
      created_at: cm.created_at,
    }));

    return c.json({ post, comments });
  });

  api.get('/attachments/:id', requireAuthOrOpenRead, async (c) => {
    const db = c.get('db');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '잘못된 첨부 파일 번호입니다.' }, 400);
    }

    const row = await db
      .prepare('SELECT id, filename, mime_type, size_bytes, data_base64 FROM post_attachments WHERE id = ?')
      .bind(id)
      .first();
    if (!row) {
      return c.json({ error: '첨부 파일을 찾을 수 없습니다.' }, 404);
    }

    const bytes = base64ToBytes(row.data_base64);
    const detected = bytes ? detectSafeImageMime(bytes) : null;
    if (!bytes || !detected) {
      return c.json({ error: '유효하지 않은 이미지 파일입니다.' }, 400);
    }

    const encodedName = encodeURIComponent(row.filename || `image${detected.ext}`);
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': detected.mime,
        'Content-Length': String(bytes.length),
        'Content-Disposition': `attachment; filename="image${detected.ext}"; filename*=UTF-8''${encodedName}`,
        'Content-Security-Policy': "default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  });

  api.post('/posts', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await c.req.json().catch(() => ({}));
    const boardType = body.board_type === 'notice' ? 'notice' : 'free';
    const title = String(body.title || '').trim();
    const content = String(body.content || '').trim();
    const pinned = user.role === 'master' && body.pinned ? 1 : 0;

    if (boardType === 'notice' && user.role !== 'master') {
      return c.json({ error: '공지사항은 마스터(서커스단장)만 작성할 수 있습니다.' }, 403);
    }
    if (body.attachment !== undefined && body.attachment !== null && user.role !== 'master') {
      return c.json({ error: '이미지 첨부는 마스터(서커스단장)만 가능합니다.' }, 403);
    }
    if (!title || title.length > 120) {
      return c.json({ error: '제목은 1~120자로 입력해 주세요.' }, 400);
    }
    if (!content || content.length > 5000) {
      return c.json({ error: '내용은 1~5000자로 입력해 주세요.' }, 400);
    }

    let validAtt = null;
    if (body.attachment !== undefined && body.attachment !== null) {
      const parsed = parseAndValidateAttachment(body.attachment);
      if (parsed.error) {
        return c.json({ error: parsed.error }, 400);
      }
      validAtt = parsed.attachment;
    }

    const now = nowIso();
    const expiresAt = boardType === 'free' ? addDaysIso(FREE_RETENTION_DAYS) : null;
    const res = await db
      .prepare(
        `INSERT INTO posts(board_type, author_id, title, content, pinned, created_at, updated_at, expires_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(boardType, user.id, title, content, pinned, now, now, expiresAt)
      .run();

    const postId = Number(res?.meta?.last_row_id ?? res?.lastInsertRowid);
    if (validAtt) {
      await db
        .prepare(
          `INSERT INTO post_attachments(post_id, filename, mime_type, size_bytes, data_base64, created_at)
           VALUES(?, ?, ?, ?, ?, ?)`
        )
        .bind(
          postId,
          validAtt.filename,
          validAtt.mime_type,
          validAtt.size_bytes,
          validAtt.data_base64,
          now
        )
        .run();
    }

    return c.json({ ok: true, id: postId });
  });

  api.patch('/posts/:id', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 번호입니다.' }, 400);

    const existing = await db.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
    if (!existing) return c.json({ error: '게시글을 찾을 수 없습니다.' }, 404);
    if (user.role !== 'master' && existing.author_id !== user.id) {
      return c.json({ error: '수정 권한이 없습니다.' }, 403);
    }
    if (existing.board_type === 'notice' && user.role !== 'master') {
      return c.json({ error: '공지사항 수정 권한이 없습니다.' }, 403);
    }

    const body = await c.req.json().catch(() => ({}));
    if (
      (body.attachment !== undefined && body.attachment !== null) ||
      body.removeAttachment === true
    ) {
      if (user.role !== 'master') {
        return c.json({ error: '이미지 첨부 및 삭제는 마스터(서커스단장)만 가능합니다.' }, 403);
      }
    }

    const title = String(body.title ?? existing.title).trim();
    const content = String(body.content ?? existing.content).trim();
    const pinned =
      user.role === 'master' && typeof body.pinned === 'boolean'
        ? body.pinned
          ? 1
          : 0
        : existing.pinned;

    if (!title || title.length > 120 || !content || content.length > 5000) {
      return c.json({ error: '제목(1~120자)과 내용(1~5000자)을 확인해 주세요.' }, 400);
    }

    let validAtt = null;
    if (body.attachment !== undefined && body.attachment !== null) {
      const parsed = parseAndValidateAttachment(body.attachment);
      if (parsed.error) {
        return c.json({ error: parsed.error }, 400);
      }
      validAtt = parsed.attachment;
    }

    const now = nowIso();
    await db
      .prepare('UPDATE posts SET title = ?, content = ?, pinned = ?, updated_at = ? WHERE id = ?')
      .bind(title, content, pinned, now, id)
      .run();

    if (validAtt) {
      await db
        .prepare(
          `INSERT INTO post_attachments(post_id, filename, mime_type, size_bytes, data_base64, created_at)
           VALUES(?, ?, ?, ?, ?, ?)
           ON CONFLICT(post_id) DO UPDATE SET
             filename = excluded.filename,
             mime_type = excluded.mime_type,
             size_bytes = excluded.size_bytes,
             data_base64 = excluded.data_base64,
             created_at = excluded.created_at`
        )
        .bind(
          id,
          validAtt.filename,
          validAtt.mime_type,
          validAtt.size_bytes,
          validAtt.data_base64,
          now
        )
        .run();
    } else if (body.removeAttachment === true) {
      await db.prepare('DELETE FROM post_attachments WHERE post_id = ?').bind(id).run();
    }

    return c.json({ ok: true });
  });

  api.delete('/posts/:id', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 번호입니다.' }, 400);

    const existing = await db.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
    if (!existing) return c.json({ error: '게시글을 찾을 수 없습니다.' }, 404);
    if (user.role !== 'master' && existing.author_id !== user.id) {
      return c.json({ error: '삭제 권한이 없습니다.' }, 403);
    }

    await db.prepare('PRAGMA foreign_keys = ON').run();
    await db.prepare('DELETE FROM posts WHERE id = ?').bind(id).run();
    return c.json({ ok: true });
  });

  api.post('/posts/:id/comments', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const postId = Number(c.req.param('id'));
    if (!Number.isInteger(postId) || postId <= 0) {
      return c.json({ error: '잘못된 게시글 번호입니다.' }, 400);
    }

    const post = await db.prepare('SELECT id, board_type FROM posts WHERE id = ?').bind(postId).first();
    if (!post) return c.json({ error: '게시글을 찾을 수 없습니다.' }, 404);
    if (post.board_type === 'notice' && user.role !== 'master') {
      return c.json({ error: '공지사항에는 댓글을 달 수 없습니다.' }, 403);
    }

    const body = await c.req.json().catch(() => ({}));
    const content = String(body.content || '').trim();
    if (!content || content.length > 1000) {
      return c.json({ error: '댓글은 1~1000자로 입력해 주세요.' }, 400);
    }

    await db
      .prepare('INSERT INTO comments(post_id, author_id, content, created_at) VALUES(?, ?, ?, ?)')
      .bind(postId, user.id, content, nowIso())
      .run();

    return c.json({ ok: true });
  });

  api.delete('/comments/:id', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 댓글 번호입니다.' }, 400);

    const existing = await db.prepare('SELECT * FROM comments WHERE id = ?').bind(id).first();
    if (!existing) return c.json({ error: '댓글을 찾을 수 없습니다.' }, 404);
    if (user.role !== 'master' && existing.author_id !== user.id) {
      return c.json({ error: '삭제 권한이 없습니다.' }, 403);
    }

    await db.prepare('DELETE FROM comments WHERE id = ?').bind(id).run();
    return c.json({ ok: true });
  });

  // --- Multi-Account Character Records, Daily Summaries, Hunt Sessions & Phase 2 Ingest ---
  async function upsertCharacterIdentity(db, userId, payload) {
    const characterUid = String(payload?.character_uid || '').trim().slice(0, 80);
    const characterName = String(payload?.character_name || '').trim().slice(0, 40);
    if (!characterUid || !characterName || isPlaceholderCharacterName(characterName)) return false;
    const accountLabel = String(payload?.account_label || '계정1').trim().slice(0, 20) || '계정1';
    const serverName = String(payload?.server_name || '').trim().slice(0, 40);
    const characterId = String(payload?.character_id || '').trim().slice(0, 80);
    const now = nowIso();
    await db.prepare(`INSERT INTO character_identity_registry(
      user_id,character_uid,account_label,server_name,character_id,character_name,first_seen_at,last_seen_at,is_active
    ) VALUES(?,?,?,?,?,?,?,?,1) ON CONFLICT(user_id,character_uid) DO UPDATE SET
      account_label=excluded.account_label, server_name=excluded.server_name,
      character_id=CASE WHEN excluded.character_id!='' THEN excluded.character_id ELSE character_identity_registry.character_id END,
      character_name=excluded.character_name, last_seen_at=excluded.last_seen_at, is_active=1`)
      .bind(userId, characterUid, accountLabel, serverName, characterId, characterName, now, now).run();
    return true;
  }

  async function upsertCharacterRecord(db, userId, payload) {
    const characterId = String(payload?.character_id || '').trim().slice(0, 40);
    const characterUid = String(payload?.character_uid || '').trim().slice(0, 80);
    const characterName = String(payload?.character_name || '').trim().slice(0, 40);
    if (isPlaceholderCharacterName(characterName)) return false;
    const accountLabel = (String(payload.account_label || '계정1').trim() || '계정1').slice(0, 20);
    const isMain = payload.is_main === true || Number(payload.is_main) === 1 ? 1 : 0;
    const serverName = String(payload.server_name || '').trim().slice(0, 40);
    const guildName = String(payload.guild_name || '').trim().slice(0, 40);
    const partyName = String(payload.party_name || '').trim().slice(0, 60);
    const genderName = String(payload.gender_name || '').trim().slice(0, 16);
    const level = toIntOrNull(payload.level);
    const expTotal = toIntOrNull(payload.exp_total);
    const expPercent = toFloatOrNull(payload.exp_percent, 4);
    const invenAdena = toIntOrNull(payload.inven_adena);
    const warehouseAdena = toIntOrNull(payload.warehouse_adena);
    let totalAdena = toIntOrNull(payload.total_adena);
    if (totalAdena === null && invenAdena !== null && warehouseAdena !== null) {
      totalAdena = invenAdena + warehouseAdena;
    }
    const huntLocation = String(payload.hunt_location || '').trim().slice(0, 80);
    const currentLocation = String(payload.current_location || payload.location || '').trim().slice(0, 80);
    const isOnline = toBoolIntOrNull(payload.is_online);
    const loginTime = String(payload.login_time || '').trim().slice(0, 40);
    const logoutTime = String(payload.logout_time || '').trim().slice(0, 40);
    const expPerHour = toFloatOrNull(payload.exp_per_hour, 2);
    const todayExpPercent = toFloatOrNull(payload.today_exp_percent, 4);
    const todayAdenaGain = toIntOrNull(payload.today_adena_gain);
    const monitorStateRaw = String(payload.monitor_state || 'normal').trim();
    const monitorState = VALID_MONITOR_STATES.has(monitorStateRaw) ? monitorStateRaw : 'normal';
    const minHpPct = toFloatOrNull(payload.min_hp_pct, 1);
    const petMinHpPct = toFloatOrNull(payload.pet_min_hp_pct, 1);
    const highlightItems = String(payload.highlight_items || '').trim().slice(0, 200);
    const summaryMemo = String(payload.summary_memo || '').trim().slice(0, 300);
    const characterClass = String(payload.character_class || '').trim().slice(0, 40);
    const characterCreatedAt = String(payload.character_created_at || '').trim().slice(0, 40);
    const statStr = toIntOrNull(payload.stat_str ?? payload.str);
    const statDex = toIntOrNull(payload.stat_dex ?? payload.dex);
    const statInt = toIntOrNull(payload.stat_int ?? payload.intl ?? payload.int);
    const statCon = toIntOrNull(payload.stat_con ?? payload.con);
    const statWis = toIntOrNull(payload.stat_wis ?? payload.wis);
    const statCha = toIntOrNull(payload.stat_cha ?? payload.cha);
    const ac = toIntOrNull(payload.ac ?? payload.armor_class);
    const mr = toIntOrNull(payload.mr ?? payload.magic_resist ?? payload.magic_resistance);
    const nowHp = toIntOrNull(payload.now_hp ?? payload.nowHp);
    const maxHp = toIntOrNull(payload.max_hp ?? payload.maxHp);
    const nowMp = toIntOrNull(payload.now_mp ?? payload.nowMp);
    const maxMp = toIntOrNull(payload.max_mp ?? payload.maxMp);
    const pkCount = toIntOrNull(payload.pk_count ?? payload.pkCount);
    const align = String(payload.align ?? '').trim().slice(0, 32);
    const alignPoint = toIntOrNull(payload.align_point ?? payload.alignPoint);
    const lawful = toIntOrNull(payload.lawful) ?? alignPoint;
    const weight = toIntOrNull(payload.weight ?? payload.nowWeight);
    const equipSnapshot = sanitizeJsonSnapshot(payload.equip_snapshot, 10000);
    const equipEnhanceSum = computeWornEnhanceSum(equipSnapshot, payload.equip_enhance_sum);
    // Inventory and warehouse are complete PLAYNC snapshots: never cut by
    // item count or JSON byte length. Equipment keeps its existing compact cap.
    const inventorySnapshot = sanitizeJsonSnapshot(payload.inventory_snapshot, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    const warehouseSnapshot = sanitizeJsonSnapshot(payload.warehouse_snapshot, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    let itemChangesJson = '';
    if (Array.isArray(payload.item_changes)) {
      const cleanChanges = payload.item_changes.slice(0, 50).map((it) => ({
        name: String(it?.name || '').trim().slice(0, 80),
        delta: toIntOrNull(it?.delta) ?? 0,
        quantity: toIntOrNull(it?.quantity),
        category: String(it?.category || '').trim().slice(0, 32),
      })).filter((it) => it.name && it.delta !== 0);
      if (cleanChanges.length) itemChangesJson = JSON.stringify(cleanChanges).slice(0, 8000);
    } else if (typeof payload.item_changes_json === 'string' && payload.item_changes_json.trim()) {
      itemChangesJson = payload.item_changes_json.trim().slice(0, 8000);
    }
    const huntLocationOcr = String(payload.hunt_location_ocr || '').trim().slice(0, 80);
    const alarmCount = Math.max(0, toIntOrNull(payload.alarm_count) ?? 0);
    const disconnectCount = Math.max(0, toIntOrNull(payload.disconnect_count) ?? 0);
    const now = nowIso();

    if (isMain === 1) {
      await db
        .prepare('UPDATE character_records SET is_main = 0 WHERE user_id = ? AND account_label = ? AND character_name != ? AND is_main != 0')
        .bind(userId, accountLabel, characterName)
        .run();
      if (serverName !== '') {
        await db
          .prepare('UPDATE character_records SET is_main = 0 WHERE user_id = ? AND account_label = ? AND character_name = ? AND server_name != ? AND is_main != 0')
          .bind(userId, accountLabel, characterName, serverName)
          .run();
      }
    }
    // 한 계정에서는 동시에 한 캐릭터만 접속하므로, 새 캐릭터가 접속 중이면 같은 계정의 다른 캐릭터를 오프라인으로 정리한다.
    if (isOnline === 1) {
      await db
        .prepare('UPDATE character_records SET is_online = 0 WHERE user_id = ? AND account_label = ? AND NOT (character_name = ? AND server_name = ?) AND is_online = 1')
        .bind(userId, accountLabel, characterName, serverName)
        .run();
    }

    await db
      .prepare(
        `INSERT INTO character_records(
          user_id, character_name, account_label, is_main, server_name, level, exp_total, exp_percent,
          inven_adena, warehouse_adena, total_adena, hunt_location, exp_per_hour, today_exp_percent,
          today_adena_gain, monitor_state, min_hp_pct, pet_min_hp_pct, highlight_items, summary_memo, updated_at,
          character_class, character_created_at, stat_str, stat_dex, stat_int, stat_con, stat_wis, stat_cha,
          ac, mr, max_hp, max_mp, pk_count, lawful, weight, equip_enhance_sum, equip_snapshot, hunt_location_ocr,
          alarm_count, disconnect_count,
          character_id, character_uid, guild_name, party_name, gender_name, current_location, is_online, login_time, logout_time,
          now_hp, now_mp, align, align_point, inventory_snapshot, warehouse_snapshot, item_changes_json
        )
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, account_label, server_name, character_name) DO UPDATE SET
          is_main = CASE WHEN excluded.is_main = 1 THEN 1 ELSE character_records.is_main END,
          server_name = CASE WHEN excluded.server_name != '' THEN excluded.server_name ELSE character_records.server_name END,
          level = COALESCE(excluded.level, character_records.level),
          exp_total = COALESCE(excluded.exp_total, character_records.exp_total),
          exp_percent = COALESCE(excluded.exp_percent, character_records.exp_percent),
          inven_adena = COALESCE(excluded.inven_adena, character_records.inven_adena),
          warehouse_adena = COALESCE(excluded.warehouse_adena, character_records.warehouse_adena),
          total_adena = COALESCE(excluded.total_adena, character_records.total_adena),
          hunt_location = CASE WHEN excluded.hunt_location != '' THEN excluded.hunt_location ELSE character_records.hunt_location END,
          exp_per_hour = COALESCE(excluded.exp_per_hour, character_records.exp_per_hour),
          today_exp_percent = COALESCE(excluded.today_exp_percent, character_records.today_exp_percent),
          today_adena_gain = COALESCE(excluded.today_adena_gain, character_records.today_adena_gain),
          monitor_state = excluded.monitor_state,
          min_hp_pct = COALESCE(excluded.min_hp_pct, character_records.min_hp_pct),
          pet_min_hp_pct = COALESCE(excluded.pet_min_hp_pct, character_records.pet_min_hp_pct),
          highlight_items = CASE WHEN excluded.highlight_items != '' THEN excluded.highlight_items ELSE character_records.highlight_items END,
          summary_memo = CASE WHEN excluded.summary_memo != '' THEN excluded.summary_memo ELSE character_records.summary_memo END,
          updated_at = excluded.updated_at,
          character_class = CASE WHEN excluded.character_class != '' THEN excluded.character_class ELSE character_records.character_class END,
          character_created_at = CASE WHEN excluded.character_created_at != '' THEN excluded.character_created_at ELSE character_records.character_created_at END,
          stat_str = COALESCE(excluded.stat_str, character_records.stat_str),
          stat_dex = COALESCE(excluded.stat_dex, character_records.stat_dex),
          stat_int = COALESCE(excluded.stat_int, character_records.stat_int),
          stat_con = COALESCE(excluded.stat_con, character_records.stat_con),
          stat_wis = COALESCE(excluded.stat_wis, character_records.stat_wis),
          stat_cha = COALESCE(excluded.stat_cha, character_records.stat_cha),
          ac = COALESCE(excluded.ac, character_records.ac),
          mr = COALESCE(excluded.mr, character_records.mr),
          max_hp = COALESCE(excluded.max_hp, character_records.max_hp),
          max_mp = COALESCE(excluded.max_mp, character_records.max_mp),
          pk_count = COALESCE(excluded.pk_count, character_records.pk_count),
          lawful = COALESCE(excluded.lawful, character_records.lawful),
          weight = COALESCE(excluded.weight, character_records.weight),
          equip_enhance_sum = CASE WHEN excluded.equip_enhance_sum > 0 OR excluded.equip_snapshot != '' THEN excluded.equip_enhance_sum ELSE character_records.equip_enhance_sum END,
          equip_snapshot = CASE WHEN excluded.equip_snapshot != '' THEN excluded.equip_snapshot ELSE character_records.equip_snapshot END,
          hunt_location_ocr = CASE WHEN excluded.hunt_location_ocr != '' THEN excluded.hunt_location_ocr ELSE character_records.hunt_location_ocr END,
          alarm_count = excluded.alarm_count,
          disconnect_count = excluded.disconnect_count,
          character_id = CASE WHEN excluded.character_id != '' THEN excluded.character_id ELSE character_records.character_id END,
          character_uid = CASE WHEN excluded.character_uid != '' THEN excluded.character_uid ELSE character_records.character_uid END,
          guild_name = CASE WHEN excluded.guild_name != '' THEN excluded.guild_name ELSE character_records.guild_name END,
          party_name = CASE WHEN excluded.party_name != '' THEN excluded.party_name ELSE character_records.party_name END,
          gender_name = CASE WHEN excluded.gender_name != '' THEN excluded.gender_name ELSE character_records.gender_name END,
          current_location = CASE WHEN excluded.current_location != '' THEN excluded.current_location ELSE character_records.current_location END,
          is_online = COALESCE(excluded.is_online, character_records.is_online),
          login_time = CASE WHEN excluded.login_time != '' THEN excluded.login_time ELSE character_records.login_time END,
          logout_time = CASE WHEN excluded.logout_time != '' THEN excluded.logout_time ELSE character_records.logout_time END,
          now_hp = COALESCE(excluded.now_hp, character_records.now_hp),
          now_mp = COALESCE(excluded.now_mp, character_records.now_mp),
          align = CASE WHEN excluded.align != '' THEN excluded.align ELSE character_records.align END,
          align_point = COALESCE(excluded.align_point, character_records.align_point),
          inventory_snapshot = CASE WHEN excluded.inventory_snapshot != '' THEN excluded.inventory_snapshot ELSE character_records.inventory_snapshot END,
          warehouse_snapshot = CASE WHEN excluded.warehouse_snapshot != '' THEN excluded.warehouse_snapshot ELSE character_records.warehouse_snapshot END,
          item_changes_json = CASE WHEN excluded.item_changes_json != '' THEN excluded.item_changes_json ELSE character_records.item_changes_json END
        WHERE
          character_records.account_label IS NOT excluded.account_label
          OR (excluded.is_main = 1 AND character_records.is_main != 1)
          OR (excluded.server_name != '' AND character_records.server_name IS NOT excluded.server_name)
          OR (excluded.level IS NOT NULL AND character_records.level IS NOT excluded.level)
          OR (excluded.exp_total IS NOT NULL AND character_records.exp_total IS NOT excluded.exp_total)
          OR (excluded.exp_percent IS NOT NULL AND character_records.exp_percent IS NOT excluded.exp_percent)
          OR (excluded.inven_adena IS NOT NULL AND character_records.inven_adena IS NOT excluded.inven_adena)
          OR (excluded.warehouse_adena IS NOT NULL AND character_records.warehouse_adena IS NOT excluded.warehouse_adena)
          OR (excluded.total_adena IS NOT NULL AND character_records.total_adena IS NOT excluded.total_adena)
          OR (excluded.hunt_location != '' AND character_records.hunt_location IS NOT excluded.hunt_location)
          OR (excluded.exp_per_hour IS NOT NULL AND character_records.exp_per_hour IS NOT excluded.exp_per_hour)
          OR (excluded.today_exp_percent IS NOT NULL AND character_records.today_exp_percent IS NOT excluded.today_exp_percent)
          OR (excluded.today_adena_gain IS NOT NULL AND character_records.today_adena_gain IS NOT excluded.today_adena_gain)
          OR character_records.monitor_state IS NOT excluded.monitor_state
          OR (excluded.min_hp_pct IS NOT NULL AND character_records.min_hp_pct IS NOT excluded.min_hp_pct)
          OR (excluded.pet_min_hp_pct IS NOT NULL AND character_records.pet_min_hp_pct IS NOT excluded.pet_min_hp_pct)
          OR (excluded.highlight_items != '' AND character_records.highlight_items IS NOT excluded.highlight_items)
          OR (excluded.summary_memo != '' AND character_records.summary_memo IS NOT excluded.summary_memo)
          OR (excluded.character_class != '' AND character_records.character_class IS NOT excluded.character_class)
          OR (excluded.character_created_at != '' AND character_records.character_created_at IS NOT excluded.character_created_at)
          OR (excluded.stat_str IS NOT NULL AND character_records.stat_str IS NOT excluded.stat_str)
          OR (excluded.stat_dex IS NOT NULL AND character_records.stat_dex IS NOT excluded.stat_dex)
          OR (excluded.stat_int IS NOT NULL AND character_records.stat_int IS NOT excluded.stat_int)
          OR (excluded.stat_con IS NOT NULL AND character_records.stat_con IS NOT excluded.stat_con)
          OR (excluded.stat_wis IS NOT NULL AND character_records.stat_wis IS NOT excluded.stat_wis)
          OR (excluded.stat_cha IS NOT NULL AND character_records.stat_cha IS NOT excluded.stat_cha)
          OR (excluded.ac IS NOT NULL AND character_records.ac IS NOT excluded.ac)
          OR (excluded.mr IS NOT NULL AND character_records.mr IS NOT excluded.mr)
          OR (excluded.max_hp IS NOT NULL AND character_records.max_hp IS NOT excluded.max_hp)
          OR (excluded.max_mp IS NOT NULL AND character_records.max_mp IS NOT excluded.max_mp)
          OR (excluded.pk_count IS NOT NULL AND character_records.pk_count IS NOT excluded.pk_count)
          OR (excluded.lawful IS NOT NULL AND character_records.lawful IS NOT excluded.lawful)
          OR (excluded.weight IS NOT NULL AND character_records.weight IS NOT excluded.weight)
          OR ((excluded.equip_enhance_sum > 0 OR excluded.equip_snapshot != '') AND character_records.equip_enhance_sum IS NOT excluded.equip_enhance_sum)
          OR (excluded.equip_snapshot != '' AND character_records.equip_snapshot IS NOT excluded.equip_snapshot)
          OR (excluded.hunt_location_ocr != '' AND character_records.hunt_location_ocr IS NOT excluded.hunt_location_ocr)
          OR character_records.alarm_count IS NOT excluded.alarm_count
          OR character_records.disconnect_count IS NOT excluded.disconnect_count
          OR (excluded.character_id != '' AND character_records.character_id IS NOT excluded.character_id)
          OR (excluded.character_uid != '' AND character_records.character_uid IS NOT excluded.character_uid)
          OR (excluded.guild_name != '' AND character_records.guild_name IS NOT excluded.guild_name)
          OR (excluded.party_name != '' AND character_records.party_name IS NOT excluded.party_name)
          OR (excluded.gender_name != '' AND character_records.gender_name IS NOT excluded.gender_name)
          OR (excluded.current_location != '' AND character_records.current_location IS NOT excluded.current_location)
          OR (excluded.is_online IS NOT NULL AND character_records.is_online IS NOT excluded.is_online)
          OR (excluded.login_time != '' AND character_records.login_time IS NOT excluded.login_time)
          OR (excluded.logout_time != '' AND character_records.logout_time IS NOT excluded.logout_time)
          OR (excluded.now_hp IS NOT NULL AND character_records.now_hp IS NOT excluded.now_hp)
          OR (excluded.now_mp IS NOT NULL AND character_records.now_mp IS NOT excluded.now_mp)
          OR (excluded.align != '' AND character_records.align IS NOT excluded.align)
          OR (excluded.align_point IS NOT NULL AND character_records.align_point IS NOT excluded.align_point)
          OR (excluded.inventory_snapshot != '' AND character_records.inventory_snapshot IS NOT excluded.inventory_snapshot)
          OR (excluded.warehouse_snapshot != '' AND character_records.warehouse_snapshot IS NOT excluded.warehouse_snapshot)
          OR (excluded.item_changes_json != '' AND character_records.item_changes_json IS NOT excluded.item_changes_json)`
      )
      .bind(
        userId, characterName, accountLabel, isMain, serverName, level, expTotal, expPercent,
        invenAdena, warehouseAdena, totalAdena, huntLocation, expPerHour, todayExpPercent,
        todayAdenaGain, monitorState, minHpPct, petMinHpPct, highlightItems, summaryMemo, now,
        characterClass, characterCreatedAt, statStr, statDex, statInt, statCon, statWis, statCha,
        ac, mr, maxHp, maxMp, pkCount, lawful, weight, equipEnhanceSum, equipSnapshot, huntLocationOcr,
        alarmCount, disconnectCount,
        characterId, characterUid, guildName, partyName, genderName, currentLocation, isOnline, loginTime, logoutTime,
        nowHp, nowMp, align, alignPoint, inventorySnapshot, warehouseSnapshot, itemChangesJson
      )
      .run();

    const percentPerHour = toFloatOrNull(payload.percent_per_hour, 4);
    if (percentPerHour !== null) {
      await db.prepare('UPDATE character_records SET percent_per_hour = ? WHERE user_id = ? AND account_label = ? AND server_name = ? AND character_name = ?')
        .bind(percentPerHour, userId, accountLabel, serverName, characterName).run();
    }

    // 하루 절대 경험치 증가량(today_exp_gain) 자동 추적 (PC 직접 전송 우선, 없으면 KST 오늘 exp_total 기준선 대비 계산)
    const payloadTodayExpGain = toIntOrNull(payload.today_exp_gain);
    const todayKey = kstDateStr(0);
    if (payloadTodayExpGain !== null || expTotal !== null) {
      try {
        const curRow = await db
          .prepare('SELECT today_exp_base, today_exp_date, today_exp_gain FROM character_records WHERE user_id = ? AND account_label = ? AND server_name = ? AND character_name = ?')
          .bind(userId, accountLabel, serverName, characterName)
          .first();
        let nextBase = curRow?.today_exp_base ?? null;
        let nextGain = payloadTodayExpGain !== null ? Math.max(0, payloadTodayExpGain) : null;
        if (expTotal !== null) {
          if (!curRow || curRow.today_exp_date !== todayKey || nextBase === null) {
            nextBase = nextGain !== null ? Math.max(0, expTotal - nextGain) : expTotal;
          } else if (expTotal < Number(nextBase)) {
            nextBase = expTotal;
          }
          if (nextGain === null) {
            nextGain = Math.max(0, expTotal - Number(nextBase));
          }
        }
        await db
          .prepare('UPDATE character_records SET today_exp_gain = ?, today_exp_base = ?, today_exp_date = ? WHERE user_id = ? AND account_label = ? AND server_name = ? AND character_name = ?')
          .bind(nextGain, nextBase, todayKey, userId, accountLabel, serverName, characterName)
          .run();
      } catch {
        // 컬럼 미생성 구형 DB 환경 방어
      }
    }

    // Store only meaningful inventory/equipment changes; unchanged 10-minute polls do not grow D1.
    const saved = await db.prepare(`SELECT equip_snapshot, inventory_snapshot, warehouse_snapshot, inven_adena, warehouse_adena, total_adena
      FROM character_records WHERE user_id = ? AND account_label = ? AND server_name = ? AND character_name = ?`)
      .bind(userId, accountLabel, serverName, characterName).first();
    if (saved && (saved.equip_snapshot || saved.inventory_snapshot || saved.warehouse_snapshot || saved.inven_adena !== null || saved.warehouse_adena !== null || saved.total_adena !== null)) {
      const normalized = normalizeAssetSnapshot(saved);
      const snapshotJson = JSON.stringify(normalized);
      const previous = await db.prepare(`SELECT snapshot_json FROM character_asset_snapshots
        WHERE user_id = ? AND account_label = ? AND server_name = ? AND character_name = ?
        ORDER BY captured_at DESC, id DESC LIMIT 1`)
        .bind(userId, accountLabel, serverName, characterName).first();
      if (!previous || previous.snapshot_json !== snapshotJson) {
        const priceRows = await db.prepare('SELECT item_key, price_status, price_amount, currency FROM item_price_catalog').all();
        const valuation = calculateCharacterAssetValuation(saved, priceRows.results || []);
        await db.prepare(`INSERT INTO character_asset_snapshots(
          user_id, account_label, server_name, character_name, captured_at, snapshot_json, valuation_json
        ) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(user_id, account_label, server_name, character_name, captured_at) DO UPDATE SET
          snapshot_json = excluded.snapshot_json,
          valuation_json = excluded.valuation_json`)
          .bind(userId, accountLabel, serverName, characterName, now, snapshotJson, JSON.stringify(valuation)).run();
        await db.prepare(`DELETE FROM character_asset_snapshots WHERE captured_at < ?`)
          .bind(new Date(Date.now() - 90 * 86400_000).toISOString()).run();
      }
    }
    return true;
  }

  async function upsertDailySummary(db, userId, payload) {
    const characterName = String(payload?.character_name || '').trim().slice(0, 40);
    if (isPlaceholderCharacterName(characterName)) return false;
    const rawDate = String(payload.summary_date || kstDateStr(0)).trim();
    const summaryDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : kstDateStr(0);
    const accountLabel = (String(payload.account_label || '계정1').trim() || '계정1').slice(0, 20);
    const serverName = String(payload.server_name || '').trim().slice(0, 40);
    const endLevel = toIntOrNull(payload.end_level);
    const expGainPercent = toFloatOrNull(payload.exp_gain_percent, 4);
    const adenaGain = toIntOrNull(payload.adena_gain);
    const invenAdena = toIntOrNull(payload.inven_adena);
    const warehouseAdena = toIntOrNull(payload.warehouse_adena);
    const huntMinutes = toIntOrNull(payload.hunt_minutes);
    const alarmCount = Math.max(0, toIntOrNull(payload.alarm_count) ?? 0);
    const disconnectCount = Math.max(0, toIntOrNull(payload.disconnect_count) ?? 0);
    const highlights = String(payload.highlights || '').trim().slice(0, 250);
    const now = nowIso();

    await db
      .prepare(
        `INSERT INTO daily_summaries(
          user_id, character_name, summary_date, account_label, server_name, end_level,
          exp_gain_percent, adena_gain, inven_adena, warehouse_adena, hunt_minutes,
          alarm_count, disconnect_count, highlights, updated_at
        )
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, account_label, server_name, character_name, summary_date) DO UPDATE SET
          end_level = excluded.end_level,
          exp_gain_percent = excluded.exp_gain_percent,
          adena_gain = excluded.adena_gain,
          inven_adena = excluded.inven_adena,
          warehouse_adena = excluded.warehouse_adena,
          hunt_minutes = excluded.hunt_minutes,
          alarm_count = excluded.alarm_count,
          disconnect_count = excluded.disconnect_count,
          highlights = excluded.highlights,
          updated_at = excluded.updated_at
        WHERE daily_summaries.account_label IS NOT excluded.account_label
          OR daily_summaries.server_name IS NOT excluded.server_name
          OR daily_summaries.end_level IS NOT excluded.end_level
          OR daily_summaries.exp_gain_percent IS NOT excluded.exp_gain_percent
          OR daily_summaries.adena_gain IS NOT excluded.adena_gain
          OR daily_summaries.inven_adena IS NOT excluded.inven_adena
          OR daily_summaries.warehouse_adena IS NOT excluded.warehouse_adena
          OR daily_summaries.hunt_minutes IS NOT excluded.hunt_minutes
          OR daily_summaries.alarm_count IS NOT excluded.alarm_count
          OR daily_summaries.disconnect_count IS NOT excluded.disconnect_count
          OR daily_summaries.highlights IS NOT excluded.highlights`
      )
      .bind(
        userId,
        characterName,
        summaryDate,
        accountLabel,
        serverName,
        endLevel,
        expGainPercent,
        adenaGain,
        invenAdena,
        warehouseAdena,
        huntMinutes,
        alarmCount,
        disconnectCount,
        highlights,
        now
      )
      .run();
    return true;
  }

  async function upsertHuntSession(db, userId, payload) {
    const characterName = String(payload?.character_name || '').trim().slice(0, 40);
    if (isPlaceholderCharacterName(characterName)) return false;
    const accountLabel = (String(payload.account_label || '계정1').trim() || '계정1').slice(0, 20);
    const serverName = String(payload.server_name || '').trim().slice(0, 40);
    const huntLocation = String(payload.hunt_location || '').replace(/\s+/g, ' ').trim().slice(0, 80) || '사냥터 미지정';
    const startedAt = String(payload.started_at || nowIso()).trim().slice(0, 40);
    const endedAt = String(payload.ended_at || '').trim().slice(0, 40);
    const durationMinutes = Math.max(0, toIntOrNull(payload.duration_minutes) ?? 0);
    const expGainPercent = toFloatOrNull(payload.exp_gain_percent, 4);
    const expPerHour = toFloatOrNull(payload.exp_per_hour, 2);
    const percentPerHour = toFloatOrNull(payload.percent_per_hour, 4);
    const adenaGain = toIntOrNull(payload.adena_gain);
    const minHpPct = toFloatOrNull(payload.min_hp_pct, 1);
    const petMinHpPct = toFloatOrNull(payload.pet_min_hp_pct, 1);
    const alarmCount = Math.max(0, toIntOrNull(payload.alarm_count) ?? 0);
    const hadDisconnect = payload.had_disconnect === true || Number(payload.had_disconnect) === 1 ? 1 : 0;

    let riskLevel = String(payload.risk_level || '').trim();
    if (!VALID_RISK_LEVELS.has(riskLevel)) {
      if (hadDisconnect === 1 || (minHpPct !== null && minHpPct < 30) || alarmCount >= 3) {
        riskLevel = 'danger';
      } else if (
        alarmCount >= 1 ||
        (minHpPct !== null && minHpPct < 55) ||
        (petMinHpPct !== null && petMinHpPct < 45)
      ) {
        riskLevel = 'caution';
      } else {
        riskLevel = 'safe';
      }
    }

    const note = String(payload.note || '').trim().slice(0, 250);
    const locationEdited = payload.location_edited === true || Number(payload.location_edited) === 1 ? 1 : 0;
    const originalLocation = String(payload.original_location || '').trim().slice(0, 80);
    const now = nowIso();

    await db
      .prepare(
        `INSERT INTO hunt_sessions(
          user_id, character_name, account_label, server_name, hunt_location, started_at, ended_at,
          duration_minutes, exp_gain_percent, exp_per_hour, percent_per_hour, adena_gain, min_hp_pct, pet_min_hp_pct,
          alarm_count, had_disconnect, risk_level, note, location_edited, original_location, created_at
        )
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, account_label, server_name, character_name, started_at) DO UPDATE SET
          hunt_location = CASE
            WHEN hunt_sessions.location_edited = 1 AND excluded.location_edited = 0 THEN hunt_sessions.hunt_location
            ELSE excluded.hunt_location
          END,
          ended_at = excluded.ended_at,
          duration_minutes = excluded.duration_minutes,
          exp_gain_percent = excluded.exp_gain_percent,
          exp_per_hour = excluded.exp_per_hour,
          percent_per_hour = excluded.percent_per_hour,
          adena_gain = excluded.adena_gain,
          min_hp_pct = excluded.min_hp_pct,
          pet_min_hp_pct = excluded.pet_min_hp_pct,
          alarm_count = excluded.alarm_count,
          had_disconnect = excluded.had_disconnect,
          risk_level = excluded.risk_level,
          note = excluded.note,
          location_edited = CASE
            WHEN hunt_sessions.location_edited = 1 THEN 1
            ELSE excluded.location_edited
          END,
          original_location = CASE
            WHEN hunt_sessions.original_location != '' THEN hunt_sessions.original_location
            ELSE excluded.original_location
          END
        WHERE hunt_sessions.account_label IS NOT excluded.account_label
          OR hunt_sessions.server_name IS NOT excluded.server_name
          OR (hunt_sessions.location_edited != 1 AND hunt_sessions.hunt_location IS NOT excluded.hunt_location)
          OR hunt_sessions.ended_at IS NOT excluded.ended_at
          OR hunt_sessions.duration_minutes IS NOT excluded.duration_minutes
          OR hunt_sessions.exp_gain_percent IS NOT excluded.exp_gain_percent
          OR hunt_sessions.exp_per_hour IS NOT excluded.exp_per_hour
          OR hunt_sessions.percent_per_hour IS NOT excluded.percent_per_hour
          OR hunt_sessions.adena_gain IS NOT excluded.adena_gain
          OR hunt_sessions.min_hp_pct IS NOT excluded.min_hp_pct
          OR hunt_sessions.pet_min_hp_pct IS NOT excluded.pet_min_hp_pct
          OR hunt_sessions.alarm_count IS NOT excluded.alarm_count
          OR hunt_sessions.had_disconnect IS NOT excluded.had_disconnect
          OR hunt_sessions.risk_level IS NOT excluded.risk_level
          OR hunt_sessions.note IS NOT excluded.note
          OR (hunt_sessions.location_edited != 1 AND hunt_sessions.location_edited IS NOT excluded.location_edited)
          OR (hunt_sessions.original_location = '' AND excluded.original_location != '')`
      )
      .bind(
        userId,
        characterName,
        accountLabel,
        serverName,
        huntLocation,
        startedAt,
        endedAt,
        durationMinutes,
        expGainPercent,
        expPerHour,
        percentPerHour,
        adenaGain,
        minHpPct,
        petMinHpPct,
        alarmCount,
        hadDisconnect,
        riskLevel,
        note,
        locationEdited,
        originalLocation,
        now
      )
      .run();
    return true;
  }

  async function annotateHuntSessionsEditability(db, sessions, env = null) {
    const list = Array.isArray(sessions) ? sessions : [];
    if (!list.length) return list;
    const userIds = [...new Set(list.map((s) => Number(s.user_id)).filter((n) => Number.isInteger(n) && n > 0))];
    if (!userIds.length) {
      return list.map((s) => ({ ...s, can_edit_location: false, editable_locations: [] }));
    }
    const ph = userIds.map(() => '?').join(',');
    const { results: histSessions } = await db
      .prepare(
        `SELECT id, user_id, character_name, account_label, server_name, hunt_location, started_at, ended_at
         FROM hunt_sessions
         WHERE user_id IN (${ph})
         ORDER BY started_at DESC
         LIMIT 500`
      )
      .bind(...userIds)
      .all()
      .catch(() => ({ results: [] }));
    let histSamples = null;
    if (isSupabaseSamplesEnabled(env)) {
      try {
        const remoteLocs = await fetchSupabaseLocationSamples(env, userIds, 1500);
        if (Array.isArray(remoteLocs) && remoteLocs.length > 0) {
          histSamples = remoteLocs;
        }
      } catch (err) {
        console.warn('Supabase location samples fallback to D1:', err?.message || err);
      }
    }
    if (!histSamples) {
      const { results } = await db
        .prepare(
          `SELECT user_id, character_name, account_label, server_name, location, captured_at
           FROM progress_samples_log
           WHERE user_id IN (${ph}) AND location != ''
           ORDER BY captured_at DESC
           LIMIT 1500`
        )
        .bind(...userIds)
        .all()
        .catch(() => ({ results: [] }));
      histSamples = results || [];
    }

    const ctxByKey = new Map();
    const getCtx = (uid, cname, accountLabel, serverName) => {
      const k = `${uid}||${accountLabel || '계정1'}||${serverName || ''}||${cname}`;
      let ctx = ctxByKey.get(k);
      if (!ctx) {
        ctx = { locations: [], locSet: new Set(), points: [] };
        ctxByKey.set(k, ctx);
      }
      return ctx;
    };

    for (const hs of histSessions || []) {
      const loc = String(hs.hunt_location || '').trim();
      if (!isValidHuntName(loc)) continue;
      const ctx = getCtx(hs.user_id, hs.character_name || '', hs.account_label, hs.server_name);
      if (!ctx.locSet.has(loc)) {
        ctx.locSet.add(loc);
        ctx.locations.push(loc);
      }
      const ms = Date.parse(hs.ended_at || hs.started_at || '');
      if (Number.isFinite(ms)) {
        ctx.points.push({ sid: hs.id, ms });
      }
    }

    for (const sp of histSamples || []) {
      const loc = String(sp.location || '').trim();
      if (!isValidHuntName(loc)) continue;
      const ctx = getCtx(sp.user_id, sp.character_name || '', sp.account_label, sp.server_name);
      if (!ctx.locSet.has(loc)) {
        ctx.locSet.add(loc);
        ctx.locations.push(loc);
      }
      const ms = Date.parse(sp.captured_at || '');
      if (Number.isFinite(ms)) {
        ctx.points.push({ sid: null, ms });
      }
    }

    return list.map((s) => {
      const loc = String(s.hunt_location || '').trim();
      const orig = String(s.original_location || '').trim();
      const edited = Number(s.location_edited || 0) === 1;
      const durMin = Number(s.duration_minutes ?? 0);
      const isShortTownBoundary = isTownLocation(loc) && durMin <= 20;
      const isTownEligible = isShortTownBoundary || (edited && isTownLocation(orig));
      const ctx = ctxByKey.get(`${s.user_id}||${s.account_label || '계정1'}||${s.server_name || ''}||${s.character_name || ''}`);
      const startMs = Date.parse(s.started_at || '');
      const hasRecentHunt = Boolean(
        ctx &&
        Number.isFinite(startMs) &&
        ctx.points.some((pt) => {
          if (pt.sid !== null && pt.sid === s.id) return false;
          const diffMs = startMs - pt.ms;
          return diffMs >= -7200_000 && diffMs <= 86400_000;
        })
      );
      const canEdit = Boolean(isTownEligible && hasRecentHunt && ctx && ctx.locations.length > 0);
      return {
        ...s,
        location_edited: edited ? 1 : 0,
        original_location: orig,
        can_edit_location: canEdit,
        editable_locations: canEdit ? ctx.locations : [],
      };
    });
  }

  async function runStatementsBatched(db, stmts, chunkSize = 50) {
    // 반환: { ok, failed, firstError } — 실패가 있어도 예외를 던지지 않지만, 호출부가 결과를 확인할 수 있다.
    const result = { ok: 0, failed: 0, firstError: '' };
    if (!stmts || !stmts.length) return result;
    for (let i = 0; i < stmts.length; i += chunkSize) {
      const chunk = stmts.slice(i, i + chunkSize);
      if (typeof db.batch === 'function') {
        try {
          await db.batch(chunk);
          result.ok += chunk.length;
          continue;
        } catch {
          // Fallback row-by-row if any single row in the chunk fails
        }
      }
      for (const stmt of chunk) {
        try {
          await stmt.run();
          result.ok += 1;
        } catch (e) {
          result.failed += 1;
          if (!result.firstError) result.firstError = String(e?.message || e || 'unknown').slice(0, 160);
        }
      }
    }
    return result;
  }

  async function upsertHeatmapRows(db, userId, rows) {
    const flatRows = [];
    for (const h of rows.slice(0, 200)) {
      if (!h || typeof h !== 'object') continue;
      if (Array.isArray(h.cells)) {
        const chName = String(h.character_name || '').trim().slice(0, 40);
        if (isPlaceholderCharacterName(chName)) continue;
        const datePrefix = kstDateStr(0);
        for (const c of h.cells.slice(0, 200)) {
          if (!c || typeof c !== 'object') continue;
          const weekday = Math.max(0, Math.min(6, toIntOrNull(c.weekday) ?? 0));
          const hour = Math.max(0, Math.min(23, toIntOrNull(c.hour) ?? 0));
          flatRows.push({
            character_name: chName,
            hour_bucket: `${datePrefix}T${String(hour).padStart(2, '0')}-w${weekday}`,
            weekday,
            hour,
            exp_delta: c.exp ?? c.exp_delta ?? 0,
            adena_delta: c.adena ?? c.adena_delta ?? 0,
            sample_count: c.count ?? c.sample_count ?? 1,
          });
        }
      } else {
        flatRows.push(h);
      }
    }
    const stmts = [];
    for (const h of flatRows.slice(0, 400)) {
      if (!h || typeof h !== 'object') continue;
      const characterName = String(h.character_name || '').trim().slice(0, 40);
      if (isPlaceholderCharacterName(characterName)) continue;
      const accountRaw = String(h.account_label || '공용').trim();
      const accountLabel = (ALLOWED_ACCOUNT_LABELS.includes(accountRaw) || accountRaw === '공용') ? accountRaw : '공용';
      const serverName = String(h.server_name || '').trim().slice(0, 40);
      const hourBucket = String(h.hour_bucket || '').trim().slice(0, 32);
      if (!hourBucket) continue;
      const weekday = Math.max(0, Math.min(6, toIntOrNull(h.weekday) ?? 0));
      const hour = Math.max(0, Math.min(23, toIntOrNull(h.hour) ?? 0));
      const expDelta = toFloatOrNull(h.exp_delta, 4) ?? 0;
      const adenaDelta = toIntOrNull(h.adena_delta) ?? 0;
      const sampleCount = Math.max(1, toIntOrNull(h.sample_count) ?? 1);

      stmts.push(
        db
          .prepare(
            `INSERT INTO progress_heatmap(
              user_id, account_label, server_name, character_name, hour_bucket, weekday, hour, exp_delta, adena_delta, sample_count
            )
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, account_label, server_name, character_name, hour_bucket) DO UPDATE SET
              weekday = excluded.weekday,
              hour = excluded.hour,
              exp_delta = excluded.exp_delta,
              adena_delta = excluded.adena_delta,
              sample_count = excluded.sample_count
            WHERE progress_heatmap.weekday IS NOT excluded.weekday
              OR progress_heatmap.hour IS NOT excluded.hour
              OR progress_heatmap.exp_delta IS NOT excluded.exp_delta
              OR progress_heatmap.adena_delta IS NOT excluded.adena_delta
              OR progress_heatmap.sample_count IS NOT excluded.sample_count`
          )
          .bind(userId, accountLabel, serverName, characterName, hourBucket, weekday, hour, expDelta, adenaDelta, sampleCount)
      );
    }
    await runStatementsBatched(db, stmts);
    return stmts.length;
  }

  async function upsertEquipHistoryRows(db, userId, rows) {
    const cleanRows = [];
    for (const eq of rows.slice(0, 100)) {
      if (!eq || typeof eq !== 'object') continue;
      const characterName = String(eq.character_name || '').trim().slice(0, 40);
      if (isPlaceholderCharacterName(characterName)) continue;
      const accountLabel = String(eq.account_label || '계정1').trim().slice(0, 20);
      const serverName = String(eq.server_name || '').trim().slice(0, 40);
      const capturedAt = String(eq.captured_at || nowIso()).trim().slice(0, 40);
      const enhanceSum = Math.max(0, toIntOrNull(eq.enhance_sum) ?? 0);
      const snapshotJson = sanitizeJsonSnapshot(Array.isArray(eq.items) ? eq.items : eq.snapshot_json, 10000) || '[]';
      cleanRows.push({ characterName, accountLabel, serverName, capturedAt, enhanceSum, snapshotJson });
    }
    if (!cleanRows.length) return 0;
    const existingRes = await db.prepare('SELECT character_name, account_label, server_name, captured_at FROM equip_snapshots_history WHERE user_id = ?').bind(userId).all().catch(() => ({ results: [] }));
    const existingKeys = new Set((existingRes?.results || []).map((r) => `${r.account_label || '계정1'}||${r.server_name || ''}||${r.character_name}||${r.captured_at}`));
    const stmts = [];
    for (const r of cleanRows) {
      const k = `${r.accountLabel}||${r.serverName}||${r.characterName}||${r.capturedAt}`;
      if (existingKeys.has(k)) continue;
      existingKeys.add(k);
      stmts.push(db.prepare(`INSERT INTO equip_snapshots_history(
        user_id, character_name, account_label, server_name, snapshot_json, enhance_sum, captured_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?)`).bind(userId, r.characterName, r.accountLabel, r.serverName, r.snapshotJson, r.enhanceSum, r.capturedAt));
    }
    await runStatementsBatched(db, stmts);
    return stmts.length;
  }

  async function upsertEquipmentEvents(db, userId, rows) {
    let saved = 0;
    for (const ev of rows.slice(0, 200)) {
      if (!ev || typeof ev !== 'object') continue;
      const characterName = String(ev.character_name || '').trim().slice(0, 40);
      const itemName = String(ev.item_name || '').trim().slice(0, 100);
      const capturedAt = String(ev.captured_at || '').trim().slice(0, 40);
      if (!characterName || isPlaceholderCharacterName(characterName) || !itemName || !capturedAt) continue;
      const accountLabel = (String(ev.account_label || '계정1').trim() || '계정1').slice(0, 20);
      const serverName = String(ev.server_name || '').trim().slice(0, 40);
      const characterId = String(ev.character_id || '').trim().slice(0, 80);
      const eventType = ['enchant_changed', 'equipped_or_added', 'unequipped_or_replaced', 'equipment_changed'].includes(String(ev.event_type || ''))
        ? String(ev.event_type) : 'equipment_changed';
      const result = await db.prepare(`INSERT OR IGNORE INTO equipment_change_events(
        user_id, account_label, server_name, character_id, character_name, event_type, item_name,
        previous_enchant, current_enchant, captured_at, detail
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).bind(
        userId, accountLabel, serverName, characterId, characterName, eventType, itemName,
        toIntOrNull(ev.previous_enchant), toIntOrNull(ev.current_enchant), capturedAt,
        String(ev.detail || '').slice(0, 240)
      ).run();
      const inserted = Number(result?.meta?.changes ?? result?.changes ?? 0);
      saved += inserted;
      if (inserted > 0 && saved <= 5) {
        try {
          await dispatchUserEventAlert(db, userId, 'equip_change', '착용 장비 변경 감지', [
            `• 캐릭터: ${characterName} (${accountLabel}${serverName ? ` · ${serverName}` : ''})`,
            `• 아이템: ${itemName}${ev.detail ? ` (${String(ev.detail).slice(0, 80)})` : ''}`,
          ]);
        } catch {}
      }
    }
    return saved;
  }

  // 부캐 연동 기준 (PC 프로그램과 동일): 레벨 10 이상 이거나 아데나 1,000 이상, 계정당 대표 포함 최대 10캐릭
  const SUB_CHAR_MIN_LEVEL = 10;
  const SUB_CHAR_MIN_ADENA = 1000;
  const SUB_CHAR_MAX_PER_ACCOUNT = 10;

  // 운영 DB 의 sub_characters 가 예전 버전으로 만들어져 컬럼/UNIQUE 가 빠져 있으면 INSERT 가 전부 실패한다.
  // 스키마 버전 게이트와 무관하게, 부캐를 저장하기 직전에 한 번(서버 인스턴스당) 점검하고 고친다.
  const healedSubCharDbs = new WeakSet();
  const SUB_CHAR_CREATE_SQL = `CREATE TABLE IF NOT EXISTS sub_characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_label TEXT NOT NULL DEFAULT '계정1',
    character_id TEXT NOT NULL DEFAULT '',
    character_name TEXT NOT NULL DEFAULT '',
    server_name TEXT NOT NULL DEFAULT '',
    character_class TEXT NOT NULL DEFAULT '',
    gender_name TEXT NOT NULL DEFAULT '',
    guild_name TEXT NOT NULL DEFAULT '',
    level INTEGER,
    exp_total INTEGER,
    adena INTEGER,
    location TEXT NOT NULL DEFAULT '',
    login_time TEXT NOT NULL DEFAULT '',
    logout_time TEXT NOT NULL DEFAULT '',
    is_online INTEGER,
    is_active INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE(user_id, account_label, character_name)
  )`;
  async function healSubCharactersTable(db) {
    const fixed = [];
    if (!db || healedSubCharDbs.has(db)) return { fixed, error: '' };
    try {
      const colsRes = await db.prepare('PRAGMA table_info(sub_characters)').all();
      const cols = new Set((colsRes.results || []).map((c) => c.name));
      if (cols.size === 0) {
        await db.prepare(SUB_CHAR_CREATE_SQL).run();
        fixed.push('table_created');
      } else {
        const additions = [
          ['account_label', "TEXT NOT NULL DEFAULT '계정1'"],
          ['character_id', "TEXT NOT NULL DEFAULT ''"],
          ['character_name', "TEXT NOT NULL DEFAULT ''"],
          ['server_name', "TEXT NOT NULL DEFAULT ''"],
          ['character_class', "TEXT NOT NULL DEFAULT ''"],
          ['gender_name', "TEXT NOT NULL DEFAULT ''"],
          ['guild_name', "TEXT NOT NULL DEFAULT ''"],
          ['level', 'INTEGER'],
          ['exp_total', 'INTEGER'],
          ['adena', 'INTEGER'],
          ['location', "TEXT NOT NULL DEFAULT ''"],
          ['login_time', "TEXT NOT NULL DEFAULT ''"],
          ['logout_time', "TEXT NOT NULL DEFAULT ''"],
          ['is_online', 'INTEGER'],
          ['is_active', 'INTEGER NOT NULL DEFAULT 0'],
          ['updated_at', "TEXT NOT NULL DEFAULT ''"],
        ];
        for (const [col, def] of additions) {
          if (cols.has(col)) continue;
          await db.prepare(`ALTER TABLE sub_characters ADD COLUMN ${col} ${def}`).run();
          fixed.push(`+${col}`);
        }
      }
      // ON CONFLICT(user_id, account_label, character_name) 가 동작하려면 같은 열의 UNIQUE 가 있어야 한다.
      const idxRes = await db.prepare('PRAGMA index_list(sub_characters)').all();
      let hasUnique = false;
      for (const ix of idxRes.results || []) {
        if (!ix.unique) continue;
        const infoRes = await db.prepare(`PRAGMA index_info('${String(ix.name).replace(/'/g, "''")}')`).all();
        const names = (infoRes.results || []).map((r) => r.name);
        if (names.length === 3 && ['user_id', 'account_label', 'character_name'].every((n) => names.includes(n))) {
          hasUnique = true;
          break;
        }
      }
      if (!hasUnique) {
        await db
          .prepare(
            'DELETE FROM sub_characters WHERE rowid NOT IN (SELECT MAX(rowid) FROM sub_characters GROUP BY user_id, account_label, character_name)'
          )
          .run();
        await db
          .prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_subchars_unique ON sub_characters(user_id, account_label, character_name)')
          .run();
        fixed.push('unique_index');
      }
      healedSubCharDbs.add(db);
      return { fixed, error: '' };
    } catch (e) {
      // 정비에 실패하면 다음 요청에서 다시 시도한다 (healedSubCharDbs 에 넣지 않음)
      return { fixed, error: String(e?.message || e || 'unknown').slice(0, 160) };
    }
  }

  async function upsertSubCharacters(db, userId, rows) {
    const heal = await healSubCharactersTable(db);
    const now = nowIso();
    // (Lv.10 이상 또는 아데나 1,000 이상) 부캐만 선별하고 계정당 최대 10캐릭터까지만 홈페이지에 반영한다.
    const byAccount = new Map();
    for (const sc of rows || []) {
      if (!sc || typeof sc !== 'object') continue;
      const characterName = String(sc.character_name || '').trim().slice(0, 40);
      if (isPlaceholderCharacterName(characterName)) continue;
      const level = toIntOrNull(sc.level);
      const adenaForFilter = toIntOrNull(sc.adena);
      const meetsLevel = level !== null && level >= SUB_CHAR_MIN_LEVEL;
      const meetsAdena = adenaForFilter !== null && adenaForFilter >= SUB_CHAR_MIN_ADENA;
      if (!meetsLevel && !meetsAdena) continue;
      const accountLabel = (String(sc.account_label || '계정1').trim() || '계정1').slice(0, 20);
      if (!byAccount.has(accountLabel)) byAccount.set(accountLabel, []);
      byAccount.get(accountLabel).push(sc);
    }
    const filteredRows = [];
    for (const list of byAccount.values()) {
      list.sort((a, b) => {
        const aa = a.is_active === true || Number(a.is_active) === 1 ? 1 : 0;
        const ba = b.is_active === true || Number(b.is_active) === 1 ? 1 : 0;
        if (ba !== aa) return ba - aa;
        const ao = toBoolIntOrNull(a.is_online) === 1 ? 1 : 0;
        const bo = toBoolIntOrNull(b.is_online) === 1 ? 1 : 0;
        if (bo !== ao) return bo - ao;
        return (toIntOrNull(b.level) || 0) - (toIntOrNull(a.level) || 0);
      });
      filteredRows.push(...list.slice(0, SUB_CHAR_MAX_PER_ACCOUNT));
    }

    const stmts = [];
    for (const sc of filteredRows) {
      const characterName = String(sc.character_name || '').trim().slice(0, 40);
      const accountLabel = (String(sc.account_label || '계정1').trim() || '계정1').slice(0, 20);
      const characterId = String(sc.character_id || '').trim().slice(0, 40);
      const serverName = String(sc.server_name || '').trim().slice(0, 40);
      const characterClass = String(sc.character_class || '').trim().slice(0, 40);
      const genderName = String(sc.gender_name || '').trim().slice(0, 16);
      const guildName = String(sc.guild_name || '').trim().slice(0, 40);
      const level = toIntOrNull(sc.level);
      const expTotal = toIntOrNull(sc.exp_total);
      const adena = toIntOrNull(sc.adena);
      const location = String(sc.location || '').trim().slice(0, 80);
      const loginTime = String(sc.login_time || '').trim().slice(0, 40);
      const logoutTime = String(sc.logout_time || '').trim().slice(0, 40);
      const isOnline = toBoolIntOrNull(sc.is_online);
      const isActive = sc.is_active === true || Number(sc.is_active) === 1 ? 1 : 0;
      const updatedAt = String(sc.updated_at || now).trim().slice(0, 40);

      stmts.push(
        db
          .prepare(
            `INSERT INTO sub_characters(
              user_id, account_label, character_id, character_name, server_name, character_class,
              gender_name, guild_name, level, exp_total, adena, location, login_time, logout_time,
              is_online, is_active, updated_at
            )
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, account_label, character_name) DO UPDATE SET
              character_id = CASE WHEN excluded.character_id != '' THEN excluded.character_id ELSE sub_characters.character_id END,
              server_name = CASE WHEN excluded.server_name != '' THEN excluded.server_name ELSE sub_characters.server_name END,
              character_class = CASE WHEN excluded.character_class != '' THEN excluded.character_class ELSE sub_characters.character_class END,
              gender_name = CASE WHEN excluded.gender_name != '' THEN excluded.gender_name ELSE sub_characters.gender_name END,
              guild_name = CASE WHEN excluded.guild_name != '' THEN excluded.guild_name ELSE sub_characters.guild_name END,
              level = COALESCE(excluded.level, sub_characters.level),
              exp_total = COALESCE(excluded.exp_total, sub_characters.exp_total),
              adena = COALESCE(excluded.adena, sub_characters.adena),
              location = CASE WHEN excluded.location != '' THEN excluded.location ELSE sub_characters.location END,
              login_time = CASE WHEN excluded.login_time != '' THEN excluded.login_time ELSE sub_characters.login_time END,
              logout_time = CASE WHEN excluded.logout_time != '' THEN excluded.logout_time ELSE sub_characters.logout_time END,
              is_online = COALESCE(excluded.is_online, sub_characters.is_online),
              is_active = excluded.is_active,
              updated_at = excluded.updated_at
            WHERE (excluded.character_id != '' AND sub_characters.character_id IS NOT excluded.character_id)
              OR (excluded.server_name != '' AND sub_characters.server_name IS NOT excluded.server_name)
              OR (excluded.character_class != '' AND sub_characters.character_class IS NOT excluded.character_class)
              OR (excluded.gender_name != '' AND sub_characters.gender_name IS NOT excluded.gender_name)
              OR (excluded.guild_name != '' AND sub_characters.guild_name IS NOT excluded.guild_name)
              OR (excluded.level IS NOT NULL AND sub_characters.level IS NOT excluded.level)
              OR (excluded.exp_total IS NOT NULL AND sub_characters.exp_total IS NOT excluded.exp_total)
              OR (excluded.adena IS NOT NULL AND sub_characters.adena IS NOT excluded.adena)
              OR (excluded.location != '' AND sub_characters.location IS NOT excluded.location)
              OR (excluded.login_time != '' AND sub_characters.login_time IS NOT excluded.login_time)
              OR (excluded.logout_time != '' AND sub_characters.logout_time IS NOT excluded.logout_time)
              OR (excluded.is_online IS NOT NULL AND sub_characters.is_online IS NOT excluded.is_online)
              OR sub_characters.is_active IS NOT excluded.is_active`
          )
          .bind(
            userId, accountLabel, characterId, characterName, serverName, characterClass,
            genderName, guildName, level, expTotal, adena, location, loginTime, logoutTime,
            isOnline, isActive, updatedAt
          )
      );
    }
    const batchRes = await runStatementsBatched(db, stmts);
    // 예전에는 '저장하려고 준비한 개수'를 성공 개수처럼 돌려줘서 저장 실패가 가려졌다.
    return {
      attempted: stmts.length,
      saved: batchRes.ok,
      failed: batchRes.failed,
      error: batchRes.firstError || (batchRes.failed > 0 ? heal.error : ''),
      schemaFixed: heal.fixed,
    };
  }

  async function upsertProgressSamples(db, userId, rows, env = null) {
    const normalized = [];
    for (const s of rows.slice(0, 300)) {
      if (!s || typeof s !== 'object') continue;
      const characterName = String(s.character_name || '').trim().slice(0, 40);
      if (isPlaceholderCharacterName(characterName)) continue;
      const accountLabel = String(s.account_label || '계정1').trim().slice(0, 20);
      const serverName = String(s.server_name || '').trim().slice(0, 40);
      const capturedAt = String(s.captured_at || '').trim().slice(0, 40);
      if (!capturedAt) continue;
      const level = toIntOrNull(s.level);
      const expPercent = toFloatOrNull(s.exp_percent, 4);
      const totalAdena = toIntOrNull(s.total_adena);
      const location = String(s.location || '').trim().slice(0, 80);
      const isOnline = toBoolIntOrNull(s.is_online);
      normalized.push({
        user_id: userId,
        character_name: characterName,
        account_label: accountLabel,
        server_name: serverName,
        captured_at: capturedAt,
        level,
        exp_percent: expPercent,
        total_adena: totalAdena,
        location,
        is_online: isOnline,
      });
    }
    if (!normalized.length) return 0;

    if (isSupabaseSamplesEnabled(env)) {
      try {
        const res = await upsertSupabaseProgressSamples(env, normalized);
        if (res?.used) return res.count;
      } catch (err) {
        console.warn('Supabase progress_samples write fallback to D1:', err?.message || err);
      }
    }

    const stmts = normalized.map((r) => db.prepare(`INSERT INTO progress_samples_log(
        user_id, character_name, account_label, server_name, captured_at, level, exp_percent, total_adena, location, is_online
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, account_label, server_name, character_name, captured_at) DO UPDATE SET
        level=COALESCE(excluded.level, progress_samples_log.level),
        exp_percent=COALESCE(excluded.exp_percent, progress_samples_log.exp_percent),
        total_adena=COALESCE(excluded.total_adena, progress_samples_log.total_adena),
        location=CASE WHEN excluded.location!='' THEN excluded.location ELSE progress_samples_log.location END,
        is_online=COALESCE(excluded.is_online, progress_samples_log.is_online)
      WHERE (excluded.level IS NOT NULL AND progress_samples_log.level IS NOT excluded.level)
        OR (excluded.exp_percent IS NOT NULL AND progress_samples_log.exp_percent IS NOT excluded.exp_percent)
        OR (excluded.total_adena IS NOT NULL AND progress_samples_log.total_adena IS NOT excluded.total_adena)
        OR (excluded.location!='' AND progress_samples_log.location IS NOT excluded.location)
        OR (excluded.is_online IS NOT NULL AND progress_samples_log.is_online IS NOT excluded.is_online)`)
      .bind(r.user_id, r.character_name, r.account_label, r.server_name, r.captured_at, r.level, r.exp_percent, r.total_adena, r.location, r.is_online));
    await runStatementsBatched(db, stmts);
    return stmts.length;
  }

  async function processAutoAttendance(db, userId) {
    const today = kstDateStr(0);
    const now = nowIso();
    const attRes = await db
      .prepare(
        `UPDATE users
         SET last_checkin_date = ?, active_days_count = active_days_count + 1, points = points + 1, fun_level = fun_level + 1, updated_at = ?
         WHERE id = ? AND last_checkin_date != ?`
      )
      .bind(today, now, userId, today)
      .run();

    const awardedToday = Number(attRes?.meta?.changes ?? attRes?.changes ?? 0) > 0;
    let referralCompletedForInviter = false;

    const uRow = await db
      .prepare('SELECT id, points, active_days_count, invited_by_user_id, referral_rewarded_at FROM users WHERE id = ?')
      .bind(userId)
      .first();

    if (
      uRow &&
      uRow.invited_by_user_id &&
      Number(uRow.active_days_count ?? 0) >= REFERRAL_TARGET_DAYS &&
      !uRow.referral_rewarded_at
    ) {
      const claimRes = await db
        .prepare(
          `UPDATE users
           SET referral_rewarded_at = ?, updated_at = ?
           WHERE id = ? AND referral_rewarded_at IS NULL`
        )
        .bind(now, now, userId)
        .run();
      if (Number(claimRes?.meta?.changes ?? claimRes?.changes ?? 0) > 0) {
        const invRes = await db
          .prepare(
            `UPDATE users
             SET points = points + ?, updated_at = ?
             WHERE id = ? AND status = 'active'`
          )
          .bind(REFERRAL_REWARD_POINTS, now, uRow.invited_by_user_id)
          .run();
        referralCompletedForInviter = Number(invRes?.meta?.changes ?? invRes?.changes ?? 0) > 0;
      }
    }

    const pts = Number(uRow?.points ?? 0);
    return {
      awardedToday,
      todayKstDate: today,
      points: pts,
      helmet_level: computeBoneHelmetLevel(pts),
      active_days_count: Number(uRow?.active_days_count ?? 0),
      referralCompletedForInviter,
    };
  }

  async function checkAndAwardGoals(db, userId) {
    const today = kstDateStr(0);
    const result = {
      daily: { target: 180, current: 0, achieved: false, points: 0 },
      weekly: { target: 1200, current: 0, achieved: false, points: 0 },
    };

    // ═══ 1. 일일 목표: 오늘 사냥 3시간(180분) ═══
    const dailySum = await db
      .prepare(
        `SELECT COALESCE(SUM(duration_minutes), 0) AS total
         FROM hunt_sessions
         WHERE user_id = ? AND date(started_at) = ? AND duration_minutes > 0`
      )
      .bind(userId, today)
      .first();
    const dailyMinutes = Number(dailySum?.total || 0);
    result.daily.current = dailyMinutes;

    if (dailyMinutes >= 180) {
      const existing = await db
        .prepare(
          `SELECT id FROM daily_goals
           WHERE user_id = ? AND goal_date = ? AND goal_code = 'daily_3h' AND character_name = ''`
        )
        .bind(userId, today)
        .first();
      if (!existing) {
        const now = nowIso();
        await db
          .prepare(
            `INSERT INTO daily_goals(user_id, goal_date, character_name, goal_code, achieved, points_awarded, achieved_at)
             VALUES(?, ?, '', 'daily_3h', 1, 1, ?)`
          )
          .bind(userId, today, now)
          .run();
        await db
          .prepare('UPDATE users SET points = points + 1, updated_at = ? WHERE id = ?')
          .bind(now, userId)
          .run();
        result.daily.achieved = true;
        result.daily.points = 1;
      } else {
        result.daily.achieved = true;
      }
    }

    // ═══ 2. 주간 챌린지: 이번 주(월~일) 누적 20시간(1200분) ═══
    const now = new Date();
    const kstNow = new Date(now.getTime() + 9 * 3600_000);
    const dayOfWeek = kstNow.getUTCDay(); // 0=일, 1=월
    const daysFromMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const monday = new Date(kstNow.getTime() - daysFromMonday * 86400_000);
    monday.setUTCHours(0, 0, 0, 0);
    const weekStart = monday.toISOString().slice(0, 10);
    const weekEndDate = new Date(monday.getTime() + 7 * 86400_000);
    const weekEnd = weekEndDate.toISOString().slice(0, 10);

    const weeklySum = await db
      .prepare(
        `SELECT COALESCE(SUM(duration_minutes), 0) AS total
         FROM hunt_sessions
         WHERE user_id = ? AND date(started_at) >= ? AND date(started_at) < ? AND duration_minutes > 0`
      )
      .bind(userId, weekStart, weekEnd)
      .first();
    const weeklyMinutes = Number(weeklySum?.total || 0);
    result.weekly.current = weeklyMinutes;

    if (weeklyMinutes >= 1200) {
      const existing = await db
        .prepare(
          `SELECT id FROM daily_goals
           WHERE user_id = ? AND goal_date = ? AND goal_code = 'weekly_20h' AND character_name = ''`
        )
        .bind(userId, weekStart)
        .first();
      if (!existing) {
        const nowStr = nowIso();
        await db
          .prepare(
            `INSERT INTO daily_goals(user_id, goal_date, character_name, goal_code, achieved, points_awarded, achieved_at)
             VALUES(?, ?, '', 'weekly_20h', 1, 5, ?)`
          )
          .bind(userId, weekStart, nowStr)
          .run();
        await db
          .prepare('UPDATE users SET points = points + 5, updated_at = ? WHERE id = ?')
          .bind(nowStr, userId)
          .run();
        result.weekly.achieved = true;
        result.weekly.points = 5;
      } else {
        result.weekly.achieved = true;
      }
    }

    return result;
  }

  function computeWornEnhanceSum(equipSnapshotRaw, fallbackSum = 0) {
    const fallback = Math.max(0, toIntOrNull(fallbackSum) ?? 0);
    if (!equipSnapshotRaw) return fallback;
    let parsed = equipSnapshotRaw;
    if (typeof equipSnapshotRaw === 'string') {
      const trimmed = equipSnapshotRaw.trim();
      if (!trimmed) return fallback;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return fallback;
      }
    }
    if (!Array.isArray(parsed) || parsed.length === 0) return fallback;
    let sum = 0;
    for (const item of parsed) {
      if (!item) continue;
      if (typeof item === 'string') {
        const m = item.match(/(?:^|\s)\+(\d+)/);
        if (m) sum += Math.max(0, parseInt(m[1], 10) || 0);
        continue;
      }
      if (typeof item !== 'object') continue;
      if (
        item.swap === true ||
        Number(item.swap) === 1 ||
        item.is_swap === true ||
        Number(item.is_swap) === 1 ||
        item._fromInv === true ||
        item.source === 'inventory' ||
        String(item.slot || item.body_part || '').includes('스왑')
      ) {
        continue;
      }
      if (item.enchant !== undefined && item.enchant !== null && item.enchant !== '') {
        const ench = Number(item.enchant);
        if (Number.isFinite(ench) && ench > 0) {
          sum += Math.floor(ench);
          continue;
        }
      }
      const name = String(item.name || item.item_name || '').trim();
      if (!name) continue;
      const m = name.match(/(?:^|\s)\+(\d+)/);
      if (m) sum += Math.max(0, parseInt(m[1], 10) || 0);
    }
    return sum;
  }

  let _walletTablesReady = false;
  async function ensureWalletScoreTables(db) {
    if (_walletTablesReady) return;
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS wallet_adena_snapshots (
          user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          total_adena INTEGER NOT NULL DEFAULT 0,
          baseline_adena INTEGER NOT NULL DEFAULT 0,
          baseline_at TEXT NOT NULL,
          char_count INTEGER NOT NULL DEFAULT 0,
          sub_count INTEGER NOT NULL DEFAULT 0,
          captured_at TEXT NOT NULL
        )`
      )
      .run();
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS wallet_score_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          prev_total_adena INTEGER NOT NULL,
          curr_total_adena INTEGER NOT NULL,
          delta_adena INTEGER NOT NULL,
          score_added INTEGER NOT NULL,
          interval_minutes REAL NOT NULL,
          prev_captured_at TEXT NOT NULL,
          captured_at TEXT NOT NULL,
          event_key TEXT NOT NULL UNIQUE
        )`
      )
      .run();
    await db
      .prepare('CREATE INDEX IF NOT EXISTS idx_wallet_score_events_user ON wallet_score_events(user_id, captured_at DESC)')
      .run();
    _walletTablesReady = true;
  }

  const WALLET_SURGE_MIN_ADENA = 1_000_000;
  const WALLET_SURGE_UNIT_ADENA = 10_000; // 100만 아데나 = 100점
  const WALLET_MAX_INTERVAL_MS = 15 * 60_000; // 10분 수집 기준 15분 이내 쌍만 인정

  async function evaluateAndRecordWalletScore(db, userId, capturedAtIso) {
    try {
      await ensureWalletScoreTables(db);
      const { results: recRows } = await db
        .prepare(
          `SELECT account_label, character_name, inven_adena, warehouse_adena, total_adena
           FROM character_records
           WHERE user_id = ?`
        )
        .bind(userId)
        .all();
      const { results: subRows } = await db
        .prepare(
          `SELECT account_label, character_name, adena
           FROM sub_characters
           WHERE user_id = ?`
        )
        .bind(userId)
        .all();

      const seen = new Set();
      let currTotal = 0;
      let recCount = 0;
      for (const r of recRows || []) {
        const key = `${r.account_label || '계정1'}|${String(r.character_name || '').trim()}`;
        seen.add(key);
        recCount += 1;
        const hasSplit = r.inven_adena != null || r.warehouse_adena != null;
        const val = hasSplit
          ? Math.max(0, Number(r.inven_adena || 0)) + Math.max(0, Number(r.warehouse_adena || 0))
          : Math.max(0, Number(r.total_adena || 0));
        if (Number.isFinite(val)) currTotal += Math.round(val);
      }
      let subOnlyCount = 0;
      for (const s of subRows || []) {
        const key = `${s.account_label || '계정1'}|${String(s.character_name || '').trim()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        subOnlyCount += 1;
        const val = Math.max(0, Number(s.adena || 0));
        if (Number.isFinite(val)) currTotal += Math.round(val);
      }

      if (recCount === 0 && subOnlyCount === 0) return { scored: 0, totalAdena: 0 };

      const currIso = capturedAtIso && Number.isFinite(Date.parse(capturedAtIso))
        ? new Date(Date.parse(capturedAtIso)).toISOString()
        : new Date().toISOString();
      const currMs = Date.parse(currIso);

      const prev = await db
        .prepare('SELECT total_adena, baseline_adena, baseline_at, captured_at FROM wallet_adena_snapshots WHERE user_id = ?')
        .bind(userId)
        .first();

      let scoreAdded = 0;
      let nextBaseline = currTotal;
      let nextBaselineAt = currIso;

      if (prev) {
        const prevMs = Date.parse(prev.captured_at || '');
        const baseMs = Date.parse(prev.baseline_at || prev.captured_at || '');
        const prevTotal = Number(prev.total_adena || 0);
        const prevBase = Number(prev.baseline_adena ?? prevTotal);

        if (Number.isFinite(prevMs) && currMs <= prevMs) {
          return { scored: 0, totalAdena: prevTotal };
        }

        const intervalMs = Number.isFinite(prevMs) ? currMs - prevMs : Number.POSITIVE_INFINITY;
        const baseWithinWindow = Number.isFinite(baseMs) && (currMs - baseMs) <= WALLET_MAX_INTERVAL_MS;
        // 1·2계정/부캐 교차 수집(5분 간격) 중 내부 이동 시 일시 하락 후 복귀를 오탐하지 않도록 15분 고점 기준선 유지
        const effectivePrev = baseWithinWindow ? Math.max(prevTotal, prevBase) : prevTotal;
        const delta = currTotal - effectivePrev;

        if (intervalMs > 0 && intervalMs <= WALLET_MAX_INTERVAL_MS && delta >= WALLET_SURGE_MIN_ADENA) {
          scoreAdded = Math.floor(delta / WALLET_SURGE_UNIT_ADENA);
          if (scoreAdded > 0) {
            const intervalMinutes = Number((intervalMs / 60_000).toFixed(2));
            const eventKey = `${userId}|${prev.captured_at}|${currIso}|${delta}`;
            const wRes = await db
              .prepare(
                `INSERT OR IGNORE INTO wallet_score_events(
                  user_id, prev_total_adena, curr_total_adena, delta_adena, score_added,
                  interval_minutes, prev_captured_at, captured_at, event_key
                ) VALUES(?,?,?,?,?,?,?,?,?)`
              )
              .bind(userId, effectivePrev, currTotal, delta, scoreAdded, intervalMinutes, prev.captured_at, currIso, eventKey)
              .run();
            if (Number(wRes?.meta?.changes ?? wRes?.changes ?? 0) > 0) {
              try {
                await dispatchUserEventAlert(db, userId, 'wallet_surge', '아데나 급증 감지', [
                  `• 증가량: +${Number(delta).toLocaleString('ko-KR')} 아데나 (${intervalMinutes}분 내)`,
                  `• 합산 아데나: ${Number(currTotal).toLocaleString('ko-KR')}`,
                ]);
              } catch {}
            }
          }
          nextBaseline = currTotal;
          nextBaselineAt = currIso;
        } else if (baseWithinWindow && currTotal < prevBase) {
          nextBaseline = prevBase;
          nextBaselineAt = prev.baseline_at || prev.captured_at;
        }
      }

      await db
        .prepare(
          `INSERT INTO wallet_adena_snapshots(user_id, total_adena, baseline_adena, baseline_at, char_count, sub_count, captured_at)
           VALUES(?,?,?,?,?,?,?)
           ON CONFLICT(user_id) DO UPDATE SET
             total_adena = excluded.total_adena,
             baseline_adena = excluded.baseline_adena,
             baseline_at = excluded.baseline_at,
             char_count = excluded.char_count,
             sub_count = excluded.sub_count,
             captured_at = excluded.captured_at`
        )
        .bind(userId, currTotal, nextBaseline, nextBaselineAt, recCount, subOnlyCount, currIso)
        .run();

      return { scored: scoreAdded, totalAdena: currTotal };
    } catch {
      return { scored: 0, totalAdena: 0 };
    }
  }

  // Single or batch multi-account PC collector ingest
  api.post('/ingest', async (c) => {
    const db = c.get('db');
    const auth = c.req.header('authorization') || '';
    const token =
      (auth.startsWith('Bearer ') ? auth.slice(7).trim() : '') ||
      String(c.req.header('x-upload-token') || '').trim();
    if (!token || token.length < 24) {
      return c.json({ error: '유효한 업로드 토큰이 필요합니다.' }, 401);
    }

    const user = await db
      .prepare('SELECT id, username, nickname, role, status, last_ip, last_ip_at FROM users WHERE upload_token = ?')
      .bind(token)
      .first();
    if (!user || user.status !== 'active') {
      return c.json({ error: '승인되지 않았거나 유효하지 않은 토큰입니다.' }, 403);
    }

    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: '올바른 JSON 본문이 필요합니다.' }, 400);
    }

    const clientIp = extractClientIp(c);
    const clientHwid = extractClientHwid(c, body);
    const deviceLabel = extractDeviceLabel(c, body);
    const bl = await checkSecurityBlacklist(db, { ip: clientIp, hwid: clientHwid, user });
    if (bl.blocked) {
      return c.json({ error: bl.message }, 403);
    }

    try {
      // Ensure UID columns and the canonical identity registry exist before the first ingest.
      await ensureSchemaMigrated(db);
      await recordUserAccessIp(db, user, clientIp, { throttled: true });
      await recordUserDevice(db, user.id, clientHwid, deviceLabel, clientIp);

    let charCount = 0;
    let subCharCount = 0;
    let subCharFailed = 0;
    let subCharError = '';
    let subCharSchemaFixed = [];
    let dailyCount = 0;
    let sessionCount = 0;
    let heatmapCount = 0;
    let equipHistoryCount = 0;
    let equipmentEventCount = 0;
    let samplesCount = 0;
    // 고급형 LinMonitor 일일 감시 집계. 기존 사용자/캐릭터 기록과 별도 보존한다.
    // 구버전 D1에 server_name 없는 옛 테이블이 남아 있어도 자동으로 새 구조로 교체한다.
    await ensureAdvancedMonitorTable(db);
    let advancedMonitorCount = 0;

    const maxAccountsPerUser = await getMaxAccountsPerUser(db);
    const skippedAccountLabels = new Set();
    const allowAcct = (rawLabel, fallback = '계정1') => {
      const label = String(rawLabel || fallback).trim() || fallback;
      if (isAccountLabelAllowed(label, maxAccountsPerUser)) return true;
      skippedAccountLabels.add(label);
      return false;
    };

    if (Array.isArray(body.characters)) {
      for (const ch of body.characters.slice(0, 20)) {
        if (ch && typeof ch === 'object') {
          if (isPlaceholderCharacterName(ch.character_name)) continue;
          if (!allowAcct(ch.account_label, '계정1')) continue;
          const prevLvRow = ch.character_name && toIntOrNull(ch.level) !== null
            ? await db.prepare('SELECT level FROM character_records WHERE user_id = ? AND account_label = ? AND character_name = ? LIMIT 1')
              .bind(user.id, String(ch.account_label || '계정1').trim() || '계정1', String(ch.character_name).trim()).first()
            : null;
          await upsertCharacterIdentity(db, user.id, ch);
          const savedChar = await upsertCharacterRecord(db, user.id, ch);
          if (!savedChar) continue;
          const newLv = toIntOrNull(ch.level);
          if (prevLvRow && Number.isInteger(prevLvRow.level) && newLv !== null && newLv > prevLvRow.level) {
            try {
              await dispatchUserEventAlert(db, user.id, 'level_up', '레벨업 달성!', [
                `• 캐릭터: ${String(ch.character_name).trim()} (${String(ch.account_label || '계정1').trim()})`,
                `• 레벨: Lv.${prevLvRow.level} → Lv.${newLv}`,
              ]);
            } catch {}
          }
          charCount += 1;
        }
      }
    } else if (!isPlaceholderCharacterName(body.character_name)) {
      if (allowAcct(body.account_label, '계정1')) {
        const savedChar = await upsertCharacterRecord(db, user.id, body);
        if (savedChar) charCount += 1;
      }
    }

    if (Array.isArray(body.sub_characters)) {
      const allowedSubs = body.sub_characters.filter(
        (ch) => ch && typeof ch === 'object' && !isPlaceholderCharacterName(ch.character_name) && allowAcct(ch.account_label, '계정1')
      );
      for (const ch of allowedSubs.slice(0, 60)) {
        await upsertCharacterIdentity(db, user.id, ch);
      }
      if (allowedSubs.length) {
        const subRes = await upsertSubCharacters(db, user.id, allowedSubs);
        subCharCount = subRes.saved;
        subCharFailed = subRes.failed;
        subCharError = subRes.error;
        subCharSchemaFixed = subRes.schemaFixed || [];
      }
    }

    if (Array.isArray(body.daily_summaries)) {
      for (const d of body.daily_summaries.slice(0, 30)) {
        if (d && typeof d === 'object' && !isPlaceholderCharacterName(d.character_name) && allowAcct(d.account_label, '계정1')) {
          if (await upsertDailySummary(db, user.id, d)) dailyCount += 1;
        }
      }
    }

    if (Array.isArray(body.hunt_sessions)) {
      for (const s of body.hunt_sessions.slice(0, 40)) {
        if (s && typeof s === 'object' && !isPlaceholderCharacterName(s.character_name) && allowAcct(s.account_label, '계정1')) {
          if (await upsertHuntSession(db, user.id, s)) sessionCount += 1;
        }
      }
    }

    if (Array.isArray(body.heatmap)) {
      const allowedHeatmap = body.heatmap.filter((h) => h && typeof h === 'object' && allowAcct(h.account_label, '공용'));
      if (allowedHeatmap.length) heatmapCount = await upsertHeatmapRows(db, user.id, allowedHeatmap);
    }

    if (Array.isArray(body.equip_history)) {
      const allowedHist = body.equip_history.filter((h) => h && typeof h === 'object' && allowAcct(h.account_label, '계정1'));
      if (allowedHist.length) equipHistoryCount = await upsertEquipHistoryRows(db, user.id, allowedHist);
    }
    if (Array.isArray(body.equipment_events)) {
      const allowedEvs = body.equipment_events.filter((ev) => ev && typeof ev === 'object' && allowAcct(ev.account_label, '계정1'));
      if (allowedEvs.length) equipmentEventCount = await upsertEquipmentEvents(db, user.id, allowedEvs);
    }

    if (Array.isArray(body.progress_samples)) {
      const allowedSamples = body.progress_samples.filter((s) => s && typeof s === 'object' && allowAcct(s.account_label, '계정1'));
      if (allowedSamples.length) samplesCount = await upsertProgressSamples(db, user.id, allowedSamples, c.get('env'));
    }

    if (charCount > 0 || subCharCount > 0 || samplesCount > 0) {
      const latestSampleTime = Array.isArray(body.progress_samples) && body.progress_samples.length
        ? body.progress_samples
            .map((s) => String(s?.captured_at || '').trim())
            .filter(Boolean)
            .sort()
            .pop()
        : null;
      await evaluateAndRecordWalletScore(db, user.id, body.captured_at || latestSampleTime || new Date().toISOString());
    }

    // Phase 3: enchant_events 배치 저장
    let enchantCount = 0;
    if (Array.isArray(body.enchant_events)) {
      for (const e of body.enchant_events.slice(0, 20)) {
        const chName = String(e.character_name || '').trim().slice(0, 40);
        const accLabel = String(e.account_label || '').trim().slice(0, 20);
        if (accLabel && !allowAcct(accLabel, '')) continue;
        const serverName = String(e.server_name || '').trim().slice(0, 40);
        const itemName = String(e.item_name || '').trim().slice(0, 100);
        const scrollName = String(e.scroll_name || '').trim().slice(0, 100);
        const detAt = String(e.detected_at || '').trim().slice(0, 40);
        const result = ['success', 'fail', 'unknown'].includes(String(e.result || ''))
          ? String(e.result)
          : 'unknown';
        if (!chName || isPlaceholderCharacterName(chName) || !itemName || !detAt) continue;
        const beforeLv = toIntOrNull(e.before_level);
        const afterLv = toIntOrNull(e.after_level);
        await db
          .prepare(
            `INSERT OR IGNORE INTO enchant_events(
              user_id, character_name, account_label, server_name, item_name, scroll_name,
              before_level, after_level, result, detected_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?)`
          )
          .bind(user.id, chName, accLabel, serverName, itemName, scrollName, beforeLv, afterLv, result, detAt)
          .run();
        enchantCount += 1;
      }
    }

    if (Array.isArray(body.advanced_monitor)) {
      for (const m of body.advanced_monitor.slice(0, 30)) {
        const characterName = String(m.character_name || '').trim().slice(0, 40);
        const accountLabel = String(m.account_label || '계정1').trim().slice(0, 20);
        if (!allowAcct(accountLabel, '계정1')) continue;
        const serverName = String(m.server_name || '').trim().slice(0, 40);
        const characterId = String(m.character_id || '').trim().slice(0, 80);
        const characterUid = String(m.character_uid || '').trim().slice(0, 80);
        const summaryDate = String(m.summary_date || '').trim().slice(0, 10);
        if (!characterName || isPlaceholderCharacterName(characterName) || !summaryDate) continue;
        const fields = [
          String(m.monitor_state || 'normal').slice(0, 24),
          toFloatOrNull(m.min_hp_pct, 1), toFloatOrNull(m.min_mp_pct, 1), toFloatOrNull(m.pet_min_hp_pct, 1),
          toIntOrNull(m.hp_sample_count) || 0, toIntOrNull(m.mp_sample_count) || 0, toIntOrNull(m.pet_sample_count) || 0,
          toIntOrNull(m.alarm_count) || 0, toIntOrNull(m.hp_alarm_count) || 0, toIntOrNull(m.mp_alarm_count) || 0,
          toIntOrNull(m.pet_alarm_count) || 0, toIntOrNull(m.monster_alarm_count) || 0, toIntOrNull(m.redblood_alarm_count) || 0,
          toIntOrNull(m.disconnect_count) || 0, toIntOrNull(m.max_monster_count) || 0, toIntOrNull(m.max_redblood_count) || 0,
        ];
        const now = new Date().toISOString();
        await db.prepare(`INSERT INTO advanced_monitor_daily(
          user_id, account_label, server_name, character_id, character_uid, character_name, summary_date, monitor_state,
          min_hp_pct, min_mp_pct, pet_min_hp_pct, hp_sample_count, mp_sample_count, pet_sample_count,
          alarm_count, hp_alarm_count, mp_alarm_count, pet_alarm_count, monster_alarm_count, redblood_alarm_count,
          disconnect_count, max_monster_count, max_redblood_count, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(user_id, account_label, server_name, character_name, summary_date) DO UPDATE SET
          character_id=excluded.character_id, character_uid=excluded.character_uid, monitor_state=excluded.monitor_state,
          min_hp_pct=excluded.min_hp_pct, min_mp_pct=excluded.min_mp_pct, pet_min_hp_pct=excluded.pet_min_hp_pct,
          hp_sample_count=excluded.hp_sample_count, mp_sample_count=excluded.mp_sample_count, pet_sample_count=excluded.pet_sample_count,
          alarm_count=excluded.alarm_count, hp_alarm_count=excluded.hp_alarm_count, mp_alarm_count=excluded.mp_alarm_count,
          pet_alarm_count=excluded.pet_alarm_count, monster_alarm_count=excluded.monster_alarm_count,
          redblood_alarm_count=excluded.redblood_alarm_count, disconnect_count=excluded.disconnect_count,
          max_monster_count=excluded.max_monster_count, max_redblood_count=excluded.max_redblood_count, updated_at=excluded.updated_at`)
          .bind(user.id, accountLabel, serverName, characterId, characterUid, characterName, summaryDate, ...fields, now).run();
        advancedMonitorCount += 1;
      }
    }

    if (charCount > 0 || subCharCount > 0 || samplesCount > 0) {
      await cleanupPlaceholderCharacterRows(db, user.id);
    }

    let attendance = null;
    let goals = null;
    if (charCount + dailyCount + sessionCount > 0) {
      attendance = await processAutoAttendance(db, user.id);
      goals = await checkAndAwardGoals(db, user.id);
    }

      const syncIntervalMin = await getSyncIntervalMin(db);
      return c.json({
        ok: true,
        nickname: user.nickname,
        sync_interval_min: syncIntervalMin,
        max_accounts_per_user: maxAccountsPerUser,
        ...(skippedAccountLabels.size ? { skipped_accounts: [...skippedAccountLabels].sort(compareAccountLabels) } : {}),
        saved: {
          characters: charCount,
          sub_characters: subCharCount,
          ...(subCharFailed > 0 ? { sub_characters_failed: subCharFailed, sub_characters_error: subCharError } : {}),
          ...(subCharSchemaFixed.length ? { sub_characters_schema_fixed: subCharSchemaFixed } : {}),
          daily_summaries: dailyCount,
          hunt_sessions: sessionCount,
          heatmap: heatmapCount,
          equip_history: equipHistoryCount,
          equipment_events: equipmentEventCount,
          enchant_events: enchantCount,
          progress_samples: samplesCount,
          advanced_monitor: advancedMonitorCount,
        },
        attendance,
        goals,
        saved_at: nowIso(),
      });
    } catch (err) {
      console.error('/api/ingest error:', err?.message || err);
      return c.json({ error: `ingest_error: ${String(err?.message || err || 'unknown').slice(0, 180)}` }, 500);
    }
  });

  api.get('/equipment-history', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const accountLabel = String(c.req.query('account_label') || '').trim().slice(0, 20);
    const serverName = String(c.req.query('server_name') || '').trim().slice(0, 40);
    const characterName = String(c.req.query('character_name') || '').trim().slice(0, 40);
    const limit = Math.min(200, Math.max(1, Number.parseInt(c.req.query('limit') || '100', 10) || 100));
    const clauses = ['user_id = ?'];
    const params = [user.id];
    if (accountLabel) { clauses.push('account_label = ?'); params.push(accountLabel); }
    if (serverName) { clauses.push('server_name = ?'); params.push(serverName); }
    if (characterName) { clauses.push('character_name = ?'); params.push(characterName); }
    const rows = await db.prepare(`SELECT account_label, server_name, character_id, character_name,
      event_type, item_name, previous_enchant, current_enchant, captured_at, detail
      FROM equipment_change_events WHERE ${clauses.join(' AND ')} ORDER BY captured_at DESC, id DESC LIMIT ?`)
      .bind(...params, limit).all();
    const snapshots = await db.prepare(`SELECT account_label, server_name, character_name, snapshot_json, enhance_sum, captured_at
      FROM equip_snapshots_history WHERE user_id = ?${accountLabel ? ' AND account_label = ?' : ''}${serverName ? ' AND server_name = ?' : ''}${characterName ? ' AND character_name = ?' : ''}
      ORDER BY captured_at DESC LIMIT ?`).bind(...params, limit).all();
    return c.json({ ok: true, events: rows.results || [], snapshots: snapshots.results || [] });
  });

  // Item price catalog: values are explicitly curated by the master; unknown prices stay unpriced.
  api.get('/item-prices', requireAuth, async (c) => {
    const db = c.get('db');
    const itemKey = String(c.req.query('item_key') || '').trim().slice(0, 80);
    const limit = Math.min(500, Math.max(1, Number.parseInt(c.req.query('limit') || '200', 10) || 200));
    const rows = itemKey
      ? await db.prepare('SELECT * FROM item_price_catalog WHERE item_key = ?').bind(itemKey).all()
      : await db.prepare('SELECT * FROM item_price_catalog ORDER BY updated_at DESC LIMIT ?').bind(limit).all();
    return c.json({ ok: true, prices: rows.results || [] });
  });

  api.post('/item-prices', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await c.req.json().catch(() => ({}));
    const itemKey = String(body.item_key || '').trim().slice(0, 80);
    if (!/^li1_[a-f0-9]{16,64}$/i.test(itemKey)) return c.json({ error: '올바른 아이템 변형 키가 필요합니다.' }, 400);
    if (body.price_status !== undefined && !['priced', 'unpriced'].includes(body.price_status)) return c.json({ error: '가격 상태가 올바르지 않습니다.' }, 400);
    const status = body.price_status === 'priced' ? 'priced' : 'unpriced';
    const amount = status === 'priced' ? toIntOrNull(body.price_amount) : null;
    if (status === 'priced' && (amount === null || amount < 0 || amount > 2_000_000_000)) {
      return c.json({ error: '가격은 0 이상 20억 이하의 정수로 입력해야 합니다.' }, 400);
    }
    const currency = String(body.currency || 'KRW').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return c.json({ error: '통화 코드는 ISO 3자리여야 합니다.' }, 400);
    const source = String(body.price_source || '').trim().slice(0, 100);
    if (status === 'priced' && !source) return c.json({ error: '가격 출처를 함께 입력해야 합니다.' }, 400);
    const sourceUrl = String(body.source_url || '').trim().slice(0, 500);
    if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) return c.json({ error: '출처 URL은 http 또는 https만 허용합니다.' }, 400);
    const itemName = String(body.item_name || '').trim().slice(0, 100);
    const baseName = String(body.base_name || '').trim().slice(0, 100);
    if (!itemName && !baseName) return c.json({ error: '아이템 이름이 필요합니다.' }, 400);
    const identityVersion = Math.max(1, toIntOrNull(body.identity_version) ?? 1);
    const now = nowIso();
    const previous = await db.prepare('SELECT price_status, price_amount, currency, price_source, source_url, notes FROM item_price_catalog WHERE item_key = ?').bind(itemKey).first();
    const notes = String(body.notes || '').trim().slice(0, 500);
    const changed = !previous || previous.price_status !== status || (previous.price_amount ?? null) !== amount || previous.currency !== currency || previous.price_source !== source || previous.source_url !== sourceUrl || previous.notes !== notes;
    await db.prepare(`INSERT INTO item_price_catalog(
      item_key, identity_version, item_name, base_name, item_id, enchant, bless, bless_code,
      price_status, price_amount, currency, price_source, source_url, notes, updated_by, updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(item_key) DO UPDATE SET identity_version=excluded.identity_version, item_name=excluded.item_name,
      base_name=excluded.base_name, item_id=excluded.item_id, enchant=excluded.enchant, bless=excluded.bless,
      bless_code=excluded.bless_code, price_status=excluded.price_status, price_amount=excluded.price_amount,
      currency=excluded.currency, price_source=excluded.price_source, source_url=excluded.source_url,
      notes=excluded.notes, updated_by=excluded.updated_by, updated_at=excluded.updated_at`).bind(
      itemKey, identityVersion, itemName, baseName, String(body.item_id || '').slice(0, 80), toIntOrNull(body.enchant),
      String(body.bless || '').slice(0, 16), body.bless_code == null ? null : String(body.bless_code).slice(0, 32),
      status, amount, currency, source, sourceUrl, notes, user.id, now
    ).run();
    if (changed) {
      await db.prepare(`INSERT INTO item_price_history(
        item_key, identity_version, price_status, price_amount, currency, price_source, source_url, notes, changed_by, changed_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(itemKey, identityVersion, status, amount, currency, source, sourceUrl, notes, user.id, now).run();

      // A price-only edit also creates a valuation point for characters currently holding this exact variant.
      const holders = await db.prepare(`SELECT user_id, account_label, server_name, character_name,
        equip_snapshot, inventory_snapshot, warehouse_snapshot, inven_adena, warehouse_adena, total_adena FROM character_records
        WHERE equip_snapshot LIKE ? OR inventory_snapshot LIKE ? OR warehouse_snapshot LIKE ? LIMIT 5000`)
        .bind(`%${itemKey}%`, `%${itemKey}%`, `%${itemKey}%`).all();
      const currentPrices = await db.prepare('SELECT item_key, price_status, price_amount, currency FROM item_price_catalog').all();
      for (const holder of holders.results || []) {
        const normalized = normalizeAssetSnapshot(holder);
        const snapshotJson = JSON.stringify(normalized);
        const valuationJson = JSON.stringify(calculateCharacterAssetValuation(holder, currentPrices.results || []));
        const latest = await db.prepare(`SELECT valuation_json FROM character_asset_snapshots
          WHERE user_id = ? AND account_label = ? AND server_name = ? AND character_name = ?
          ORDER BY captured_at DESC, id DESC LIMIT 1`)
          .bind(holder.user_id, holder.account_label, holder.server_name, holder.character_name).first();
        if (!latest || latest.valuation_json !== valuationJson) {
          await db.prepare(`INSERT INTO character_asset_snapshots(
            user_id, account_label, server_name, character_name, captured_at, snapshot_json, valuation_json
          ) VALUES(?,?,?,?,?,?,?)`).bind(holder.user_id, holder.account_label, holder.server_name,
            holder.character_name, now, snapshotJson, valuationJson).run();
        }
      }
    }
    return c.json({ ok: true, item_key: itemKey, price_status: status, price_amount: amount, changed });
  });

  // Master-only discovery of item variants already observed in uploaded snapshots.
  // This avoids asking the administrator to invent item keys or infer missing identities.
  api.get('/item-prices/observed', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const limit = Math.min(1500, Math.max(50, Number.parseInt(c.req.query('limit') || '800', 10) || 800));
    const rows = await db.prepare(`SELECT user_id, account_label, server_name, character_name,
      equip_snapshot, inventory_snapshot, warehouse_snapshot, updated_at
      FROM character_records ORDER BY updated_at DESC LIMIT ?`).bind(limit).all();
    const observed = new Map();
    for (const row of rows.results || []) {
      for (const field of ['equip_snapshot', 'inventory_snapshot', 'warehouse_snapshot']) {
        const raw = row[field];
        if (!raw || typeof raw !== 'string') continue;
        let items;
        try { items = JSON.parse(raw); } catch { continue; }
        if (!Array.isArray(items)) continue;
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          const key = String(item.item_key || '').trim().slice(0, 80);
          if (!/^li1_[a-f0-9]{16,64}$/i.test(key)) continue;
          const existing = observed.get(key);
          const name = String(item.name || item.item_name || item.display_name || item.base_name || '').trim().slice(0, 100);
          const entry = existing || {
            item_key: key,
            identity_version: Math.max(1, toIntOrNull(item.identity_version) ?? 1),
            item_name: name,
            base_name: String(item.base_name || name).trim().slice(0, 100),
            item_id: String(item.item_id || '').slice(0, 80),
            enchant: toIntOrNull(item.enchant),
            bless: String(item.bless || '').slice(0, 16),
            bless_code: item.bless_code == null ? null : String(item.bless_code).slice(0, 32),
            observed_count: 0,
            last_seen: row.updated_at || '',
            examples: []
          };
          entry.observed_count += Math.max(1, toIntOrNull(item.quantity) ?? toIntOrNull(item.count) ?? 1);
          if (!entry.item_name && name) entry.item_name = name;
          if (!entry.base_name && item.base_name) entry.base_name = String(item.base_name).slice(0, 100);
          if (entry.examples.length < 3) {
            const example = `${row.account_label || '계정1'} · ${row.character_name || '캐릭터 미상'}${row.server_name ? ` (${row.server_name})` : ''}`;
            if (!entry.examples.includes(example)) entry.examples.push(example);
          }
          observed.set(key, entry);
        }
      }
    }
    const prices = await db.prepare('SELECT * FROM item_price_catalog').all();
    const priceMap = new Map((prices.results || []).map((p) => [p.item_key, p]));
    const items = [...observed.values()].map((item) => ({ ...item, price: priceMap.get(item.item_key) || null }))
      .sort((a, b) => String(b.last_seen).localeCompare(String(a.last_seen)));
    return c.json({ ok: true, items, scanned_records: (rows.results || []).length });
  });

  api.get('/item-prices/:key/history', requireAuth, async (c) => {
    const db = c.get('db');
    const itemKey = String(c.req.param('key') || '').trim().slice(0, 80);
    if (!/^li1_[a-f0-9]{16,64}$/i.test(itemKey)) return c.json({ error: '올바르지 않은 아이템 키입니다.' }, 400);
    const rows = await db.prepare('SELECT price_status, price_amount, currency, price_source, source_url, notes, changed_at FROM item_price_history WHERE item_key = ? ORDER BY changed_at DESC LIMIT 100').bind(itemKey).all();
    return c.json({ ok: true, history: rows.results || [] });
  });

  api.get('/records', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const isMaster = user.role === 'master';
    const scope = isMaster && c.req.query('scope') === 'all' ? 'all' : 'mine';

    const query =
      scope === 'all'
        ? `SELECT r.*, u.username, u.nickname, u.role, u.fun_level, u.points, u.signup_memo, u.status AS user_status
           FROM character_records r
           JOIN users u ON u.id = r.user_id
           ORDER BY r.is_main DESC, COALESCE(r.level, 0) DESC, COALESCE(r.exp_total, 0) DESC, r.updated_at DESC`
        : `SELECT r.*, u.nickname, u.role, u.fun_level, u.points, u.status AS user_status
           FROM character_records r
           JOIN users u ON u.id = r.user_id
           WHERE r.user_id = ?
           ORDER BY r.is_main DESC, r.updated_at DESC`;

    const stmt = scope === 'all' ? db.prepare(query) : db.prepare(query).bind(user.id);
    const { results } = await stmt.all();

    const cleanRecords = (results || [])
      .filter((r) => !isPlaceholderCharacterName(r.character_name))
      .map((r) => ({
        ...r,
        equip_snapshot: stripIconsFromJsonString(r.equip_snapshot),
        inventory_snapshot: stripIconsFromJsonString(r.inventory_snapshot),
        warehouse_snapshot: stripIconsFromJsonString(r.warehouse_snapshot),
      }));

    return c.json({
      scope,
      isMaster,
      records: cleanRecords,
    });
  });

  api.post('/records', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await c.req.json().catch(() => ({}));
    const targetUserId =
      user.role === 'master' && Number.isInteger(Number(body.user_id)) ? Number(body.user_id) : user.id;

    const saved = await upsertCharacterRecord(db, targetUserId, body);
    if (!saved) return c.json({ error: '유효한 캐릭터명이 필요합니다.' }, 400);
    return c.json({ ok: true });
  });

  api.post('/records/:id/main', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 번호입니다.' }, 400);

    const existing = await db.prepare('SELECT * FROM character_records WHERE id = ?').bind(id).first();
    if (!existing) return c.json({ error: '기록을 찾을 수 없습니다.' }, 404);
    if (user.role !== 'master' && existing.user_id !== user.id) {
      return c.json({ error: '변경 권한이 없습니다.' }, 403);
    }

    await db.prepare("UPDATE character_records SET is_main = 0 WHERE user_id = ? AND COALESCE(NULLIF(account_label, ''), '계정1') = ?").bind(existing.user_id, existing.account_label || '계정1').run();
    await db
      .prepare("UPDATE character_records SET is_main = 1, account_label = CASE WHEN account_label = '' THEN '계정1' ELSE account_label END WHERE id = ?")
      .bind(id)
      .run();
    return c.json({ ok: true, is_main: 1 });
  });

  api.delete('/records/:id/main', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 번호입니다.' }, 400);

    const existing = await db.prepare('SELECT * FROM character_records WHERE id = ?').bind(id).first();
    if (!existing) return c.json({ error: '기록을 찾을 수 없습니다.' }, 404);
    if (user.role !== 'master' && existing.user_id !== user.id) {
      return c.json({ error: '변경 권한이 없습니다.' }, 403);
    }

    await db.prepare('UPDATE character_records SET is_main = 0 WHERE id = ?').bind(id).run();
    return c.json({ ok: true, is_main: 0 });
  });

  api.patch('/records/:id', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 번호입니다.' }, 400);

    const existing = await db.prepare('SELECT * FROM character_records WHERE id = ?').bind(id).first();
    if (!existing) return c.json({ error: '기록을 찾을 수 없습니다.' }, 404);
    if (user.role !== 'master' && existing.user_id !== user.id) {
      return c.json({ error: '수정 권한이 없습니다.' }, 403);
    }

    const body = await c.req.json().catch(() => ({}));
    const characterName = (String(body.character_name ?? existing.character_name).trim() || '기본 캐릭터').slice(0, 40);
    const accountLabel = (String(body.account_label ?? existing.account_label ?? '계정1').trim() || '계정1').slice(0, 20);
    const isMain =
      body.is_main !== undefined
        ? body.is_main === true || Number(body.is_main) === 1
          ? 1
          : 0
        : Number(existing.is_main || 0);
    const serverName = String(body.server_name ?? existing.server_name).trim().slice(0, 40);
    const level = body.level !== undefined ? toIntOrNull(body.level) : existing.level;
    const expTotal = body.exp_total !== undefined ? toIntOrNull(body.exp_total) : existing.exp_total;
    const expPercent = body.exp_percent !== undefined ? toFloatOrNull(body.exp_percent, 4) : existing.exp_percent;
    const invenAdena = body.inven_adena !== undefined ? toIntOrNull(body.inven_adena) : existing.inven_adena;
    const warehouseAdena = body.warehouse_adena !== undefined ? toIntOrNull(body.warehouse_adena) : existing.warehouse_adena;
    let totalAdena = body.total_adena !== undefined ? toIntOrNull(body.total_adena) : existing.total_adena;
    if (totalAdena === null && invenAdena !== null && warehouseAdena !== null) {
      totalAdena = invenAdena + warehouseAdena;
    }
    const huntLocation = String(body.hunt_location ?? existing.hunt_location).trim().slice(0, 80);
    const expPerHour = body.exp_per_hour !== undefined ? toFloatOrNull(body.exp_per_hour, 2) : existing.exp_per_hour;
    const todayExpPercent =
      body.today_exp_percent !== undefined ? toFloatOrNull(body.today_exp_percent, 4) : existing.today_exp_percent;
    const todayAdenaGain =
      body.today_adena_gain !== undefined ? toIntOrNull(body.today_adena_gain) : existing.today_adena_gain;
    const monitorStateRaw = String(body.monitor_state ?? existing.monitor_state ?? 'normal').trim();
    const monitorState = VALID_MONITOR_STATES.has(monitorStateRaw) ? monitorStateRaw : 'normal';
    const minHpPct = body.min_hp_pct !== undefined ? toFloatOrNull(body.min_hp_pct, 1) : existing.min_hp_pct;
    const petMinHpPct = body.pet_min_hp_pct !== undefined ? toFloatOrNull(body.pet_min_hp_pct, 1) : existing.pet_min_hp_pct;
    const highlightItems = String(body.highlight_items ?? existing.highlight_items ?? '').trim().slice(0, 200);
    const summaryMemo = String(body.summary_memo ?? existing.summary_memo).trim().slice(0, 300);
    const partyName = String(body.party_name ?? existing.party_name ?? '').trim().slice(0, 60);

    if (isMain === 1) {
      await db
        .prepare("UPDATE character_records SET is_main = 0 WHERE user_id = ? AND COALESCE(NULLIF(account_label, ''), '계정1') = ? AND id != ?")
        .bind(existing.user_id, accountLabel, id)
        .run();
    }

    await db
      .prepare(
        `UPDATE character_records
         SET character_name = ?, account_label = ?, is_main = ?, server_name = ?, level = ?, exp_total = ?, exp_percent = ?,
             inven_adena = ?, warehouse_adena = ?, total_adena = ?, hunt_location = ?, exp_per_hour = ?,
             today_exp_percent = ?, today_adena_gain = ?, monitor_state = ?, min_hp_pct = ?, pet_min_hp_pct = ?,
             highlight_items = ?, summary_memo = ?, party_name = ?, updated_at = ?
         WHERE id = ?`
      )
      .bind(
        characterName,
        accountLabel,
        isMain,
        serverName,
        level,
        expTotal,
        expPercent,
        invenAdena,
        warehouseAdena,
        totalAdena,
        huntLocation,
        expPerHour,
        todayExpPercent,
        todayAdenaGain,
        monitorState,
        minHpPct,
        petMinHpPct,
        highlightItems,
        summaryMemo,
        partyName,
        nowIso(),
        id
      )
      .run();

    return c.json({ ok: true });
  });

  api.delete('/records/:id', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 번호입니다.' }, 400);

    const existing = await db.prepare('SELECT * FROM character_records WHERE id = ?').bind(id).first();
    if (!existing) return c.json({ error: '기록을 찾을 수 없습니다.' }, 404);
    if (user.role !== 'master' && existing.user_id !== user.id) {
      return c.json({ error: '삭제 권한이 없습니다.' }, 403);
    }

    await db.prepare('DELETE FROM character_records WHERE id = ?').bind(id).run();
    return c.json({ ok: true });
  });

  // --- Daily Summaries (30-day rolling) ---
  api.get('/daily', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const isMaster = user.role === 'master';
    const scope = isMaster && c.req.query('scope') === 'all' ? 'all' : 'mine';
    await cleanupExpiredData(db, false, c.get('env'));

    const query =
      scope === 'all'
        ? `SELECT d.*, u.username, u.nickname, u.role, u.fun_level, u.points
           FROM daily_summaries d
           JOIN users u ON u.id = d.user_id
           ORDER BY d.summary_date DESC, d.updated_at DESC
           LIMIT 200`
        : `SELECT d.*, u.nickname, u.role, u.fun_level, u.points
           FROM daily_summaries d
           JOIN users u ON u.id = d.user_id
           WHERE d.user_id = ?
           ORDER BY d.summary_date DESC, d.account_label ASC
           LIMIT 90`;

    const stmt = scope === 'all' ? db.prepare(query) : db.prepare(query).bind(user.id);
    const { results } = await stmt.all();

    const rows = (results || []).map((r) => ({
      ...r,
      username: isMaster ? r.username : null,
    }));

    return c.json({ scope, isMaster, summaries: rows });
  });

  api.post('/daily', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await c.req.json().catch(() => ({}));
    const targetUserId =
      user.role === 'master' && Number.isInteger(Number(body.user_id)) ? Number(body.user_id) : user.id;

    await upsertDailySummary(db, targetUserId, body);
    return c.json({ ok: true });
  });

  api.delete('/daily/:id', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 번호입니다.' }, 400);

    const existing = await db.prepare('SELECT * FROM daily_summaries WHERE id = ?').bind(id).first();
    if (!existing) return c.json({ error: '일별 요약을 찾을 수 없습니다.' }, 404);
    if (user.role !== 'master' && existing.user_id !== user.id) {
      return c.json({ error: '삭제 권한이 없습니다.' }, 403);
    }

    await db.prepare('DELETE FROM daily_summaries WHERE id = ?').bind(id).run();
    return c.json({ ok: true });
  });

  // --- Hunt Sessions ---
  api.get('/sessions', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const isMaster = user.role === 'master';
    const scope = isMaster && c.req.query('scope') === 'all' ? 'all' : 'mine';
    await cleanupExpiredData(db, false, c.get('env'));

    const query =
      scope === 'all'
        ? `SELECT s.*, u.username, u.nickname, u.role, u.fun_level, u.points
           FROM hunt_sessions s
           JOIN users u ON u.id = s.user_id
           ORDER BY s.started_at DESC
           LIMIT 200`
        : `SELECT s.*, u.nickname, u.role, u.fun_level, u.points
           FROM hunt_sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.user_id = ?
           ORDER BY s.started_at DESC
           LIMIT 100`;

    const stmt = scope === 'all' ? db.prepare(query) : db.prepare(query).bind(user.id);
    const { results } = await stmt.all();

    const rawRows = (results || []).map((r) => ({
      ...r,
      username: isMaster ? r.username : null,
    }));
    const rows = await annotateHuntSessionsEditability(db, rawRows, c.get('env'));

    return c.json({ scope, isMaster, sessions: rows });
  });

  api.post('/sessions', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await c.req.json().catch(() => ({}));
    const targetUserId =
      user.role === 'master' && Number.isInteger(Number(body.user_id)) ? Number(body.user_id) : user.id;

    await upsertHuntSession(db, targetUserId, body);
    return c.json({ ok: true });
  });

  api.patch('/sessions/:id/location', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 번호입니다.' }, 400);

    const existing = await db.prepare('SELECT * FROM hunt_sessions WHERE id = ?').bind(id).first();
    if (!existing) return c.json({ error: '사냥 구간을 찾을 수 없습니다.' }, 404);
    if (user.role !== 'master' && existing.user_id !== user.id) {
      return c.json({ error: '수정 권한이 없습니다.' }, 403);
    }

    const body = await c.req.json().catch(() => ({}));
    const newLoc = String(body.location || '').trim().slice(0, 80);
    const [annotated] = await annotateHuntSessionsEditability(db, [existing], c.get('env'));
    if (!annotated?.can_edit_location) {
      const curLoc = String(existing.hunt_location || '').trim();
      const origLoc = String(existing.original_location || '').trim();
      const isTownEl = isTownLocation(curLoc) || (Number(existing.location_edited) === 1 && isTownLocation(origLoc));
      return c.json(
        {
          error: isTownEl
            ? '최근 사냥 중이었던 기록이 없는 단독 마을 기록은 수정할 수 없습니다.'
            : '마을(XX마을) 위치로 기록된 구간만 사냥터 이름을 변경할 수 있습니다.',
        },
        400
      );
    }

    const allowed = new Set(annotated.editable_locations || []);
    if (!newLoc || !allowed.has(newLoc)) {
      return c.json({ error: '이전에 사냥했던 기록이 남아있는 사냥터 이름으로만 변경할 수 있습니다.' }, 400);
    }

    const origSaved = String(existing.original_location || '').trim() || String(existing.hunt_location || '').trim();
    await db
      .prepare(
        `UPDATE hunt_sessions
         SET hunt_location = ?,
             location_edited = 1,
             original_location = COALESCE(NULLIF(original_location, ''), ?)
         WHERE id = ?`
      )
      .bind(newLoc, origSaved, id)
      .run();

    return c.json({
      ok: true,
      id,
      hunt_location: newLoc,
      location_edited: 1,
      original_location: origSaved,
    });
  });

  api.delete('/sessions/:id', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 번호입니다.' }, 400);

    const existing = await db.prepare('SELECT * FROM hunt_sessions WHERE id = ?').bind(id).first();
    if (!existing) return c.json({ error: '사냥 구간을 찾을 수 없습니다.' }, 404);
    if (user.role !== 'master' && existing.user_id !== user.id) {
      return c.json({ error: '삭제 권한이 없습니다.' }, 403);
    }

    await db.prepare('DELETE FROM hunt_sessions WHERE id = ?').bind(id).run();
    return c.json({ ok: true });
  });

  // --- Guild Rankings ---
  api.get('/rankings', requireAuthOrOpenRead, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const isMaster = user?.role === 'master';
    await cleanupExpiredData(db, false, c.get('env'));
    const rankingPublic = (await getMetaFlag(db, 'ranking_public', '0')) === '1';
    const rankingMembersOnly = await getRankingMembersOnly(db);
    const sortBy = String(c.req.query('sort') || 'level');
    const isGoldenGoblinSort = sortBy === 'golden_goblin';

    if (!isMaster && !rankingPublic && !rankingMembersOnly) {
      return c.json({
        rankingPublic: false,
        rankingMembersOnly: false,
        maskedRecruiting: true,
        detailsPrivate: false,
        sortBy,
        isMaster: false,
        entries: [],
      });
    }

    const { results: userRows } = await db
      .prepare(
        `SELECT u.id, u.username, u.nickname, u.role, u.fun_level, u.points, u.active_days_count, u.last_login_at,
                (SELECT COUNT(*) FROM users inv WHERE inv.invited_by_user_id = u.id AND inv.referral_rewarded_at IS NOT NULL) AS completed_invites
         FROM users u
         WHERE u.status = 'active'
         ORDER BY u.points DESC, u.id ASC`
      )
      .all();

    if (!isMaster && rankingMembersOnly) {
      const privateEntries = (userRows || [])
        .map((u) => ({
          id: null,
          user_id: u.id,
          nickname: u.nickname,
          username: null,
          role: null,
          fun_level: null,
          points: null,
          helmet_level: null,
          active_days_count: null,
          completed_invites: null,
          invite_points: null,
          character_count: null,
          character_id: '',
          character_name: null,
          character_name_masked: false,
          account_label: null,
          server_name: null,
          guild_name: '',
          party_name: '',
          gender_name: '',
          level: null,
          exp_total: null,
          exp_percent: null,
          inven_adena: null,
          warehouse_adena: null,
          total_adena: null,
          adena_distribution: null,
          equip_enhance_sum: null,
          equip_snapshot: '',
          item_breakdown: [],
          equip_item_count: null,
          wallet_score: null,
          wallet_event_count: null,
          wallet_surge_adena: null,
          golden_goblin_score: null,
          today_exp_gain: null,
          today_surge_exp_score: null,
          today_surge_adena_score: null,
          today_surge_score: null,
          character_class: '',
          character_created_at: '',
          is_online: null,
          login_time: '',
          logout_time: '',
          now_hp: null,
          max_hp: null,
          now_mp: null,
          max_mp: null,
          ac: null,
          mr: null,
          pk_count: null,
          lawful: null,
          align: '',
          align_point: null,
          weight: null,
          stat_str: null,
          stat_dex: null,
          stat_int: null,
          stat_con: null,
          stat_wis: null,
          stat_cha: null,
          hunt_location: null,
          current_location: '',
          exp_per_hour: null,
          today_exp_percent: null,
          today_adena_gain: null,
          monitor_state: null,
          highlight_items: null,
          is_hidden: 0,
          updated_at: null,
          details_private: true,
        }))
        .sort((a, b) => String(a.nickname || '').localeCompare(String(b.nickname || ''), 'ko'));

      return c.json({
        rankingPublic,
        rankingMembersOnly: true,
        maskedRecruiting: false,
        detailsPrivate: true,
        sortBy,
        isMaster: false,
        maxRankingEntriesPerUser: RANKING_MAX_ENTRIES_PER_USER,
        entries: privateEntries,
        class_averages: [],
      });
    }

    const hiddenUserIds = new Set();
    if (!isMaster) {
      try {
        const hRes = await db
          .prepare('SELECT DISTINCT user_id FROM character_records WHERE is_hidden = 1')
          .all();
        for (const hr of hRes.results || []) hiddenUserIds.add(Number(hr.user_id));
      } catch {
        // ignore if legacy schema lacks is_hidden
      }
    }

    const charWhere = isMaster ? '' : 'WHERE is_hidden = 0';
    let charRows = [];
    try {
      const res = await db
        .prepare(
          `SELECT id, user_id, character_id, character_name, account_label, is_main, server_name, level, exp_total, exp_percent,
                  inven_adena, warehouse_adena, total_adena, hunt_location, current_location, exp_per_hour, today_exp_percent,
                  today_exp_gain, today_exp_date, today_adena_gain,
                  monitor_state, highlight_items, updated_at, is_hidden,
                  equip_enhance_sum, equip_snapshot, inventory_snapshot, warehouse_snapshot, character_class, character_created_at, guild_name, party_name, gender_name,
                  is_online, login_time, logout_time, now_hp, max_hp, now_mp, max_mp, ac, mr, pk_count, lawful,
                  align, align_point, weight, stat_str, stat_dex, stat_int, stat_con, stat_wis, stat_cha
           FROM character_records
           ${charWhere}
           ORDER BY is_main DESC, COALESCE(exp_total, 0) DESC, COALESCE(level, 0) DESC, updated_at DESC`
        )
        .all();
      charRows = res.results || [];
    } catch {
      // 구형 DB(v22 이하)에서 today_exp_gain/today_exp_date 컬럼 누락 시 자동 보강 후 재조회
      for (const [col, def] of [
        ['today_exp_gain', 'INTEGER'],
        ['today_exp_base', 'INTEGER'],
        ['today_exp_date', "TEXT NOT NULL DEFAULT ''"],
        ['party_name', "TEXT NOT NULL DEFAULT ''"],
      ]) {
        await db.prepare(`ALTER TABLE character_records ADD COLUMN ${col} ${def}`).run().catch(() => {});
      }
      const res = await db
        .prepare(
          `SELECT id, user_id, character_id, character_name, account_label, is_main, server_name, level, exp_total, exp_percent,
                  inven_adena, warehouse_adena, total_adena, hunt_location, current_location, exp_per_hour, today_exp_percent,
                  NULL AS today_exp_gain, '' AS today_exp_date, today_adena_gain,
                  monitor_state, highlight_items, updated_at, is_hidden,
                  equip_enhance_sum, equip_snapshot, inventory_snapshot, warehouse_snapshot, character_class, character_created_at, guild_name, '' AS party_name, gender_name,
                  is_online, login_time, logout_time, now_hp, max_hp, now_mp, max_mp, ac, mr, pk_count, lawful,
                  align, align_point, weight, stat_str, stat_dex, stat_int, stat_con, stat_wis, stat_cha
           FROM character_records
           ${charWhere}
           ORDER BY is_main DESC, COALESCE(exp_total, 0) DESC, COALESCE(level, 0) DESC, updated_at DESC`
        )
        .all();
      charRows = res.results || [];
    }

    const { results: subRows } = await db
      .prepare('SELECT user_id, account_label, character_name, adena FROM sub_characters')
      .all()
      .catch(() => ({ results: [] }));

    await ensureWalletScoreTables(db).catch(() => {});
    const walletRows = await db
      .prepare(
        `SELECT user_id,
                COALESCE(SUM(score_added), 0) AS wallet_score,
                COUNT(*) AS wallet_event_count,
                COALESCE(SUM(delta_adena), 0) AS wallet_surge_adena
         FROM wallet_score_events
         GROUP BY user_id`
      )
      .all()
      .catch(() => ({ results: [] }));
    const walletMap = new Map((walletRows.results || []).map((w) => [Number(w.user_id), w]));

    const priceRows = await db.prepare('SELECT item_key, price_status, price_amount, currency FROM item_price_catalog').all().catch(() => ({ results: [] }));
    const priceMap = new Map((priceRows.results || []).map((p) => [p.item_key, p]));

    const mainCharByUser = new Map();
    const accountMainsByUser = new Map(); // user_id -> Map<account_label, ch>
    const allCharsByUser = new Map();
    const charCountByUser = new Map();
    const classBuckets = new Map();
    for (const ch of charRows || []) {
      const uid = ch.user_id;
      const accLabel = String(ch.account_label || '계정1').trim() || '계정1';
      charCountByUser.set(uid, (charCountByUser.get(uid) || 0) + 1);
      if (!allCharsByUser.has(uid)) allCharsByUser.set(uid, []);
      allCharsByUser.get(uid).push(ch);
      if (!mainCharByUser.has(uid)) {
        mainCharByUser.set(uid, ch);
      }
      if (!accountMainsByUser.has(uid)) accountMainsByUser.set(uid, new Map());
      const accMap = accountMainsByUser.get(uid);
      if (!accMap.has(accLabel)) {
        accMap.set(accLabel, ch);
      }
      if (!ch.is_hidden && ch.character_class) {
        const cls = ch.character_class;
        const b = classBuckets.get(cls) || {
          character_class: cls, count: 0,
          levels: [], acs: [], mrs: [], hps: [], mps: [], enhances: [],
        };
        b.count += 1;
        if (ch.level != null) b.levels.push(Number(ch.level));
        if (ch.ac != null) b.acs.push(Number(ch.ac));
        if (ch.mr != null) b.mrs.push(Number(ch.mr));
        if (ch.max_hp != null) b.hps.push(Number(ch.max_hp));
        if (ch.max_mp != null) b.mps.push(Number(ch.max_mp));
        const chWornEnhance = computeWornEnhanceSum(ch.equip_snapshot || '', ch.equip_enhance_sum);
        if (ch.equip_enhance_sum != null || ch.equip_snapshot) b.enhances.push(chWornEnhance);
        classBuckets.set(cls, b);
      }
    }

    const subsByUser = new Map();
    const ownerCharNamesByUser = new Map();
    const allGuildCharNames = new Set();
    const recordCharNameOwner = (uid, cname) => {
      const s = String(cname || '').trim();
      if (!s) return;
      allGuildCharNames.add(s);
      if (!ownerCharNamesByUser.has(uid)) ownerCharNamesByUser.set(uid, new Set());
      ownerCharNamesByUser.get(uid).add(s);
    };
    for (const ch of charRows || []) recordCharNameOwner(ch.user_id, ch.character_name);
    for (const s of subRows || []) {
      if (!subsByUser.has(s.user_id)) subsByUser.set(s.user_id, []);
      subsByUser.get(s.user_id).push(s);
      recordCharNameOwner(s.user_id, s.character_name);
    }

    const canSeeFullCharName = (ownerUserId) => isMaster || Boolean(user && Number(ownerUserId) === Number(user.id));
    const visibleCharNameOrEmpty = (ownerUserId, rawName, nickname = '', accountLabel = '계정1') => {
      if (!rawName) return '';
      return canSeeFullCharName(ownerUserId) ? rawName : formatMemberAccountCharLabel(nickname, accountLabel);
    };

    const buildAdenaDistribution = (uid, nickname = '') => {
      const recs = allCharsByUser.get(uid) || [];
      const accMap = accountMainsByUser.get(uid) || new Map();
      const subs = subsByUser.get(uid) || [];
      const valOf = (r) => {
        if (!r) return 0;
        const hasSplit = r.inven_adena != null || r.warehouse_adena != null;
        return hasSplit
          ? Math.max(0, Number(r.inven_adena || 0)) + Math.max(0, Number(r.warehouse_adena || 0))
          : Math.max(0, Number(r.total_adena || 0));
      };
      const main1 = accMap.get('계정1') || null;
      const main2 = accMap.get('계정2') || null;
      const orderedLabels = [...new Set(['계정1', '계정2', ...accMap.keys()])].sort(compareAccountLabels);
      const accounts = orderedLabels.map((label) => {
        const m = accMap.get(label) || null;
        return {
          label,
          has: Boolean(m),
          name: visibleCharNameOrEmpty(uid, m?.character_name || '', nickname, label),
          inven: m?.inven_adena ?? null,
          warehouse: m?.warehouse_adena ?? null,
          total: valOf(m),
        };
      });
      const mainIds = new Set([...accMap.values()].map((m) => m?.id).filter(Boolean));
      const allMainsVal = accounts.reduce((acc, a) => acc + a.total, 0);
      const c1Val = valOf(main1);
      const c2Val = valOf(main2);
      const otherRecsVal = recs.filter((r) => !mainIds.has(r.id)).reduce((acc, r) => acc + valOf(r), 0);
      const subOnlyVal = subs
        .filter((sc) => !recs.some((r) => String(r.character_name || '') === String(sc.character_name || '') && (r.account_label || '계정1') === (sc.account_label || '계정1')))
        .reduce((acc, sc) => acc + Math.max(0, Number(sc.adena || 0)), 0);
      const subAllVal = otherRecsVal + subOnlyVal;
      return {
        acc1_has: Boolean(main1),
        acc1_name: visibleCharNameOrEmpty(uid, main1?.character_name || '', nickname, '계정1'),
        acc1_inven: main1?.inven_adena ?? null,
        acc1_warehouse: main1?.warehouse_adena ?? null,
        acc1_total: c1Val,
        acc2_has: Boolean(main2),
        acc2_name: visibleCharNameOrEmpty(uid, main2?.character_name || '', nickname, '계정2'),
        acc2_inven: main2?.inven_adena ?? null,
        acc2_warehouse: main2?.warehouse_adena ?? null,
        acc2_total: c2Val,
        accounts,
        sub_has: subAllVal > 0 || subs.length > 0,
        sub_total: subAllVal,
        grand_total: allMainsVal + subAllVal,
      };
    };

    const avgArr = (arr, decimals = 1) => arr.length
      ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(decimals))
      : null;

    const class_averages = Array.from(classBuckets.values()).map((b) => ({
      character_class: b.character_class,
      count: b.count,
      avg_level: avgArr(b.levels, 1),
      avg_ac: avgArr(b.acs, 1),
      avg_mr: avgArr(b.mrs, 1),
      avg_max_hp: avgArr(b.hps, 0),
      avg_max_mp: avgArr(b.mps, 0),
      avg_enhance_sum: avgArr(b.enhances, 1),
    })).sort((a, b) => b.count - a.count);

    const countEquipmentItems = (raw) => {
      if (!raw) return 0;
      let parsed = raw;
      if (typeof raw === 'string') {
        try { parsed = JSON.parse(raw); } catch { return 0; }
      }
      if (!Array.isArray(parsed)) return 0;
      return parsed.reduce((total, item) => {
        if (typeof item === 'string') return total + (item.trim() ? 1 : 0);
        if (!item || typeof item !== 'object') return total;
        const name = String(item.name || item.item_name || '').trim();
        if (!name) return total;
        const quantityRaw = Number(item.quantity ?? item.count ?? 1);
        const quantity = Number.isFinite(quantityRaw) ? Math.max(1, Math.min(999, Math.floor(quantityRaw))) : 1;
        return total + quantity;
      }, 0);
    };

    const todayKey = kstDateStr(0);
    const buildEntry = (u, ch, adenaDist) => {
      const pts = Number(u.points ?? 0);
      const completedInvites = Number(u.completed_invites ?? 0);
      const wornEnhanceSum = ch ? computeWornEnhanceSum(ch.equip_snapshot || '', ch.equip_enhance_sum ?? 0) : 0;
      const wInfo = walletMap.get(Number(u.id));
      const walletScore = Number(wInfo?.wallet_score || 0);
      const walletEventCount = Number(wInfo?.wallet_event_count || 0);
      const walletSurgeAdena = Number(wInfo?.wallet_surge_adena || 0);
      const isFreshExpGain = ch && ch.today_exp_gain != null && (!ch.today_exp_date || ch.today_exp_date === todayKey);
      const todayExpGain = isFreshExpGain ? Math.max(0, Number(ch.today_exp_gain || 0)) : null;
      const todayAdenaGain = ch?.today_adena_gain ?? null;
      const surgeExpPts = todayExpGain != null ? Math.floor(todayExpGain / 1000) : 0;
      const surgeAdenaPts = todayAdenaGain != null ? Math.max(0, Math.floor(Number(todayAdenaGain) / 100)) : 0;
      const todaySurgeScore = surgeExpPts + surgeAdenaPts;
      const canSeeFull = canSeeFullCharName(u.id);
      const ownerCharSet = ownerCharNamesByUser.get(u.id) || null;
      const acctLbl = ch?.account_label || '계정1';
      return {
        id: ch?.id ?? null,
        user_id: u.id,
        nickname: u.nickname,
        username: isMaster ? u.username : null,
        role: u.role,
        fun_level: Number(u.fun_level ?? 1),
        points: pts,
        helmet_level: computeBoneHelmetLevel(pts),
        active_days_count: Number(u.active_days_count ?? 0),
        completed_invites: completedInvites,
        invite_points: completedInvites * REFERRAL_REWARD_POINTS,
        character_count: charCountByUser.get(u.id) || 0,
        character_id: canSeeFull ? (ch?.character_id || '') : '',
        character_name: ch?.character_name
          ? (canSeeFull ? ch.character_name : formatMemberAccountCharLabel(u.nickname, acctLbl))
          : null,
        character_name_masked: Boolean(ch?.character_name && !canSeeFull),
        account_label: ch?.account_label || null,
        server_name: ch?.server_name || null,
        guild_name: ch?.guild_name || '',
        party_name: ch?.party_name || '',
        gender_name: ch?.gender_name || '',
        level: ch?.level ?? null,
        exp_total: ch?.exp_total ?? null,
        exp_percent: ch?.exp_percent ?? null,
        inven_adena: canSeeFull ? (ch?.inven_adena ?? null) : null,
        warehouse_adena: canSeeFull ? (ch?.warehouse_adena ?? null) : null,
        total_adena: canSeeFull ? (ch?.total_adena ?? null) : null,
        adena_distribution: canSeeFull ? adenaDist : null,
        equip_enhance_sum: wornEnhanceSum,
        equip_snapshot: canSeeFull
          ? stripIconsFromJsonString(ch?.equip_snapshot || '')
          : sanitizeEquipSnapshotForViewer(ch?.equip_snapshot || '', ownerCharSet, allGuildCharNames),
        ...calculateCharacterAssetValuation(ch || {}, priceMap),
        ...(canSeeFull ? {} : { item_breakdown: [] }),
        equip_item_count: countEquipmentItems(ch?.equip_snapshot || ''),
        wallet_score: walletScore,
        wallet_event_count: walletEventCount,
        wallet_surge_adena: walletSurgeAdena,
        wallet_score_basis: 'adena_surge_1m_per_100pts',
        golden_goblin_score: wornEnhanceSum * 2,
        golden_goblin_basis: 'worn_enhance_sum_x2_no_swap',
        today_exp_gain: todayExpGain,
        today_surge_exp_score: surgeExpPts,
        today_surge_adena_score: surgeAdenaPts,
        today_surge_score: todaySurgeScore,
        character_class: ch?.character_class || '',
        character_created_at: canSeeFull ? (ch?.character_created_at || '') : '',
        is_online: ch?.is_online ?? null,
        login_time: canSeeFull ? (ch?.login_time || '') : '',
        logout_time: canSeeFull ? (ch?.logout_time || '') : '',
        now_hp: ch?.now_hp ?? null,
        max_hp: ch?.max_hp ?? null,
        now_mp: ch?.now_mp ?? null,
        max_mp: ch?.max_mp ?? null,
        ac: ch?.ac ?? null,
        mr: ch?.mr ?? null,
        pk_count: ch?.pk_count ?? null,
        lawful: ch?.lawful ?? null,
        align: ch?.align || '',
        align_point: ch?.align_point ?? null,
        weight: ch?.weight ?? null,
        stat_str: ch?.stat_str ?? null,
        stat_dex: ch?.stat_dex ?? null,
        stat_int: ch?.stat_int ?? null,
        stat_con: ch?.stat_con ?? null,
        stat_wis: ch?.stat_wis ?? null,
        stat_cha: ch?.stat_cha ?? null,
        hunt_location: canSeeFull ? (ch?.hunt_location || null) : null,
        current_location: canSeeFull ? (ch?.current_location || '') : '',
        exp_per_hour: ch?.exp_per_hour ?? null,
        today_exp_percent: ch?.today_exp_percent ?? null,
        today_adena_gain: todayAdenaGain,
        monitor_state: ch?.monitor_state || null,
        highlight_items: canSeeFull
          ? (ch?.highlight_items || null)
          : (ch?.highlight_items
            ? ch.highlight_items.split('/').map((s) => stripCrafterNamePrefix(s, ownerCharSet, allGuildCharNames)).join(' / ')
            : null),
        is_hidden: ch?.is_hidden ? 1 : 0,
        updated_at: ch?.updated_at || null,
      };
    };

    // 해골투구 포인트·초대·지갑전사는 홈페이지 아이디(user_id) 1개 기준,
    // 캐릭터 랭킹(레벨/오늘 급상승/황금고블린)은 전체 연동 계정(계정1~6) 대표 중 부문별 유저당 최고점수 상위 2개만 반영
    const isPerUserSort = sortBy === 'points' || sortBy === 'fun_level' || sortBy === 'invites' || sortBy === 'wallet';
    let entries = [];
    for (const u of userRows || []) {
      const adenaDist = buildAdenaDistribution(u.id, u.nickname);
      if (isPerUserSort) {
        const mainCh = mainCharByUser.get(u.id) || null;
        if (!isMaster && !mainCh && hiddenUserIds.has(Number(u.id))) continue;
        entries.push(buildEntry(u, mainCh, adenaDist));
      } else {
        const accMap = accountMainsByUser.get(u.id);
        if (!accMap || accMap.size === 0) {
          if (!isMaster && hiddenUserIds.has(Number(u.id))) continue;
          entries.push(buildEntry(u, null, adenaDist));
        } else {
          const orderedAccs = [...accMap.entries()].sort((a, b) => compareAccountLabels(a[0], b[0]));
          for (const [, ch] of orderedAccs) {
            entries.push(buildEntry(u, ch, adenaDist));
          }
        }
      }
    }

    const compareByLevelOrExp = (a, b) => {
      const hasExpA = a.exp_total != null && Number.isFinite(Number(a.exp_total));
      const hasExpB = b.exp_total != null && Number.isFinite(Number(b.exp_total));
      if (hasExpA && hasExpB && Number(b.exp_total) !== Number(a.exp_total)) {
        return Number(b.exp_total) - Number(a.exp_total);
      }
      return (
        ((b.level ?? -1) - (a.level ?? -1)) ||
        ((b.exp_percent ?? -1) - (a.exp_percent ?? -1)) ||
        (b.points - a.points)
      );
    };

    if (sortBy === 'invites') {
      entries = entries.filter((e) => e.completed_invites > 0);
      entries.sort(
        (a, b) =>
          (b.completed_invites - a.completed_invites) ||
          (b.points - a.points) ||
          compareByLevelOrExp(a, b)
      );
    } else {
      entries.sort((a, b) => {
        if (sortBy === 'points' || sortBy === 'fun_level') {
          return (b.points - a.points) || compareByLevelOrExp(a, b);
        }
        if (sortBy === 'today_surge' || sortBy === 'today_exp' || sortBy === 'today_adena') {
          return (
            ((b.today_surge_score ?? 0) - (a.today_surge_score ?? 0)) ||
            ((b.today_exp_percent ?? -1) - (a.today_exp_percent ?? -1)) ||
            ((b.today_adena_gain ?? -1) - (a.today_adena_gain ?? -1)) ||
            compareByLevelOrExp(a, b)
          );
        }
        if (isGoldenGoblinSort) {
          return (
            ((b.golden_goblin_score ?? 0) - (a.golden_goblin_score ?? 0)) ||
            ((b.equip_enhance_sum ?? 0) - (a.equip_enhance_sum ?? 0)) ||
            compareByLevelOrExp(a, b)
          );
        }
        if (sortBy === 'wallet') {
          return (
            ((b.wallet_score ?? 0) - (a.wallet_score ?? 0)) ||
            ((b.wallet_surge_adena ?? 0) - (a.wallet_surge_adena ?? 0)) ||
            compareByLevelOrExp(a, b)
          );
        }
        return compareByLevelOrExp(a, b);
      });
    }

    if (!isPerUserSort) {
      const seenPerUser = new Map();
      entries = entries.filter((e) => {
        const uid = Number(e.user_id);
        const count = seenPerUser.get(uid) || 0;
        if (count >= RANKING_MAX_ENTRIES_PER_USER) return false;
        seenPerUser.set(uid, count + 1);
        return true;
      });
    }

    if (!isMaster) {
      entries = entries.map((e) => (user && Number(e.user_id) === Number(user.id) ? e : { ...e, today_adena_gain: null }));
    }

    return c.json({
      rankingPublic,
      rankingMembersOnly,
      maskedRecruiting: false,
      detailsPrivate: false,
      sortBy,
      isMaster,
      maxRankingEntriesPerUser: RANKING_MAX_ENTRIES_PER_USER,
      entries,
      class_averages,
    });
  });

  // --- Master Admin APIs ---
  api.get('/admin/users', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    await cleanupExpiredData(db, false, c.get('env'));
    const rankingPublic = (await getMetaFlag(db, 'ranking_public', '0')) === '1';
    const rankingMembersOnly = await getRankingMembersOnly(db);
    const siteOpenMode = await getSiteOpenMode(db);
    const syncIntervalMin = await getSyncIntervalMin(db);
    const maxAccountsPerUser = await getMaxAccountsPerUser(db);
    const signupApprovalRequired = await getSignupApprovalRequired(db);
    const supabaseEnabled = isSupabaseSamplesEnabled(c.get('env'));
    const { results } = await db
      .prepare(
        `SELECT u.id, u.username, u.nickname, u.role, u.status, u.fun_level, u.points, u.active_days_count, u.referral_code, u.invited_by_user_id, u.referral_rewarded_at,
                (SELECT inviter.nickname FROM users inviter WHERE inviter.id = u.invited_by_user_id) AS invited_by_nickname,
                (SELECT COUNT(*) FROM users inv WHERE inv.invited_by_user_id = u.id AND inv.referral_rewarded_at IS NOT NULL) AS completed_invites,
                u.signup_memo, u.agreed_at, u.admin_note, u.upload_token, u.created_at, u.last_login_at,
                u.signup_ip, u.last_ip, u.last_ip_at,
                (SELECT COUNT(*) FROM posts p WHERE p.author_id = u.id) AS post_count,
                (SELECT COUNT(*) FROM comments cm WHERE cm.author_id = u.id) AS comment_count,
                (SELECT COUNT(*) FROM character_records r WHERE r.user_id = u.id) AS record_count
         FROM users u
         ORDER BY CASE u.status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 WHEN 'rejected' THEN 2 ELSE 3 END, u.id DESC`
      )
      .all();

    const { results: deviceRows } = await db
      .prepare(
        `SELECT id, user_id, hwid, device_label, last_ip, first_seen_at, last_seen_at
         FROM user_devices
         ORDER BY last_seen_at DESC, id DESC`
      )
      .all()
      .catch(() => ({ results: [] }));

    const devicesByUser = new Map();
    for (const d of deviceRows || []) {
      const list = devicesByUser.get(d.user_id) || [];
      if (list.length < MAX_DEVICES_PER_USER) {
        list.push(d);
        devicesByUser.set(d.user_id, list);
      }
    }

    const { results: blRows } = await db
      .prepare('SELECT id, kind, value, reason FROM security_blacklist ORDER BY id DESC')
      .all()
      .catch(() => ({ results: [] }));
    const blockedIpSet = new Set(
      (blRows || []).filter((b) => b.kind === 'ip').map((b) => String(b.value || '').toLowerCase())
    );
    const blockedHwidSet = new Set(
      (blRows || []).filter((b) => b.kind === 'hwid').map((b) => String(b.value || '').toUpperCase())
    );

    const users = (results || []).map((u) => {
      const devs = (devicesByUser.get(u.id) || []).map((d) => ({
        ...d,
        is_blacklisted: blockedHwidSet.has(String(d.hwid || '').toUpperCase()),
        last_ip_blacklisted: Boolean(d.last_ip && blockedIpSet.has(String(d.last_ip).toLowerCase())),
      }));
      return {
        ...u,
        signup_ip: u.signup_ip || '',
        last_ip: u.last_ip || '',
        last_ip_at: u.last_ip_at || null,
        signup_ip_blacklisted: Boolean(u.signup_ip && blockedIpSet.has(String(u.signup_ip).toLowerCase())),
        last_ip_blacklisted: Boolean(u.last_ip && blockedIpSet.has(String(u.last_ip).toLowerCase())),
        devices: devs,
      };
    });

    return c.json({ rankingPublic, rankingMembersOnly, siteOpenMode, syncIntervalMin, maxAccountsPerUser, signupApprovalRequired, supabaseEnabled, users });
  });

  api.post('/admin/settings', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const body = await c.req.json().catch(() => ({}));

    if (typeof body.rankingPublic === 'boolean') {
      const flag = body.rankingPublic ? '1' : '0';
      await db
        .prepare("INSERT INTO meta(key, value) VALUES('ranking_public', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(flag)
        .run();
    }

    if (typeof body.rankingMembersOnly === 'boolean') {
      const flag = body.rankingMembersOnly ? '1' : '0';
      await db
        .prepare("INSERT INTO meta(key, value) VALUES('ranking_members_only', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(flag)
        .run();
    }

    if (body.syncIntervalMin !== undefined) {
      const requested = Number.parseInt(String(body.syncIntervalMin), 10);
      if (!ALLOWED_SYNC_INTERVAL_MINS.includes(requested)) {
        return c.json({ error: `전송 주기는 ${ALLOWED_SYNC_INTERVAL_MINS.join(', ')}분 중 선택해 주세요.` }, 400);
      }
      await db
        .prepare("INSERT INTO meta(key, value) VALUES('sync_interval_min', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(String(requested))
        .run();
    }

    if (body.maxAccountsPerUser !== undefined) {
      const requestedMax = Number.parseInt(String(body.maxAccountsPerUser), 10);
      if (!ALLOWED_MAX_ACCOUNTS_PER_USER.includes(requestedMax)) {
        return c.json({ error: `최대 연동 계정 수는 ${ALLOWED_MAX_ACCOUNTS_PER_USER.join(', ')}개 중 선택해 주세요.` }, 400);
      }
      await db
        .prepare("INSERT INTO meta(key, value) VALUES('max_accounts_per_user', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(String(requestedMax))
        .run();
    }

    if (typeof body.signupApprovalRequired === 'boolean') {
      const flag = body.signupApprovalRequired ? '1' : '0';
      await db
        .prepare("INSERT INTO meta(key, value) VALUES('signup_approval_required', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(flag)
        .run();
    }

    if (typeof body.siteOpenMode === 'boolean') {
      const flag = body.siteOpenMode ? '1' : '0';
      await db
        .prepare("INSERT INTO meta(key, value) VALUES('site_open_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(flag)
        .run();
    }

    const rankingPublic = (await getMetaFlag(db, 'ranking_public', '0')) === '1';
    const rankingMembersOnly = await getRankingMembersOnly(db);
    const siteOpenMode = await getSiteOpenMode(db);
    const syncIntervalMin = await getSyncIntervalMin(db);
    const maxAccountsPerUser = await getMaxAccountsPerUser(db);
    const signupApprovalRequired = await getSignupApprovalRequired(db);
    return c.json({ ok: true, rankingPublic, rankingMembersOnly, siteOpenMode, syncIntervalMin, maxAccountsPerUser, signupApprovalRequired });
  });

  api.post('/admin/users/:id/decision', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const master = c.get('user');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 회원 번호입니다.' }, 400);
    if (id === master.id) {
      return c.json({ error: '마스터 본인의 상태는 변경할 수 없습니다.' }, 400);
    }

    const target = await db.prepare('SELECT id, role FROM users WHERE id = ?').bind(id).first();
    if (!target) return c.json({ error: '회원을 찾을 수 없습니다.' }, 404);

    const body = await c.req.json().catch(() => ({}));
    const decision = String(body.decision || '');
    const adminNote = String(body.admin_note || '').trim().slice(0, 200);

    const statusMap = {
      approve: 'active',
      activate: 'active',
      reject: 'rejected',
      block: 'blocked',
    };
    const nextStatus = statusMap[decision];
    if (!nextStatus) return c.json({ error: '허용되지 않은 상태 변경입니다.' }, 400);

    await db
      .prepare('UPDATE users SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?')
      .bind(nextStatus, adminNote, nowIso(), id)
      .run();

    if (nextStatus !== 'active') {
      await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
    }

    return c.json({ ok: true, status: nextStatus });
  });

  api.post('/admin/users/:id/fun-level', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 회원 번호입니다.' }, 400);

    const body = await c.req.json().catch(() => ({}));
    const funLevel = Math.round(Number(body.fun_level));
    if (!Number.isFinite(funLevel) || funLevel < 1 || funLevel > 999) {
      return c.json({ error: '재미용 레벨은 1~999 사이의 숫자여야 합니다.' }, 400);
    }

    const target = await db.prepare('SELECT id FROM users WHERE id = ?').bind(id).first();
    if (!target) return c.json({ error: '회원을 찾을 수 없습니다.' }, 404);

    await db
      .prepare('UPDATE users SET fun_level = ?, updated_at = ? WHERE id = ?')
      .bind(funLevel, nowIso(), id)
      .run();

    return c.json({ ok: true, fun_level: funLevel });
  });

  api.post('/admin/users/:id/points', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 회원 번호입니다.' }, 400);

    const body = await c.req.json().catch(() => ({}));
    const points = Math.round(Number(body.points));
    if (!Number.isFinite(points) || points < 0 || points > 999999) {
      return c.json({ error: '포인트는 0~999,999 사이의 정수여야 합니다.' }, 400);
    }

    const target = await db.prepare('SELECT id FROM users WHERE id = ?').bind(id).first();
    if (!target) return c.json({ error: '회원을 찾을 수 없습니다.' }, 404);

    await db
      .prepare('UPDATE users SET points = ?, updated_at = ? WHERE id = ?')
      .bind(points, nowIso(), id)
      .run();

    return c.json({ ok: true, points, helmet_level: computeBoneHelmetLevel(points) });
  });

  api.post('/admin/users/:id/reset-password', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 회원 번호입니다.' }, 400);

    const body = await c.req.json().catch(() => ({}));
    const newPassword = String(body.newPassword || '');
    if (newPassword.length < 6 || newPassword.length > 64) {
      return c.json({ error: '새 비밀번호는 6~64자로 입력해 주세요.' }, 400);
    }

    const target = await db.prepare('SELECT id FROM users WHERE id = ?').bind(id).first();
    if (!target) return c.json({ error: '회원을 찾을 수 없습니다.' }, 404);

    const pwHash = await hashPassword(newPassword);
    await db
      .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .bind(pwHash, nowIso(), id)
      .run();
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();

    return c.json({ ok: true });
  });

  api.post('/admin/cleanup', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const result = await cleanupExpiredData(db, true, c.get('env'));
    return c.json({ ok: true, ...result });
  });

  // --- Master IP · HWID Security Review & Blacklist APIs ---
  api.get('/admin/users/:id/security-review', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '잘못된 회원 번호입니다.' }, 400);
    }
    const target = await db
      .prepare(
        `SELECT id, username, nickname, role, status, admin_note, created_at, last_login_at, signup_ip, last_ip, last_ip_at
         FROM users WHERE id = ?`
      )
      .bind(id)
      .first();
    if (!target) {
      return c.json({ error: '회원을 찾을 수 없습니다.' }, 404);
    }

    const { results: devicesRaw } = await db
      .prepare(
        `SELECT id, hwid, device_label, last_ip, first_seen_at, last_seen_at
         FROM user_devices
         WHERE user_id = ?
         ORDER BY last_seen_at DESC, id DESC
         LIMIT ?`
      )
      .bind(id, MAX_DEVICES_PER_USER)
      .all();
    const devices = devicesRaw || [];

    const { results: blacklistRows } = await db
      .prepare('SELECT id, kind, value, reason, created_at FROM security_blacklist')
      .all();
    const blIpMap = new Map(
      (blacklistRows || [])
        .filter((b) => b.kind === 'ip')
        .map((b) => [String(b.value || '').toLowerCase(), b])
    );
    const blHwidMap = new Map(
      (blacklistRows || [])
        .filter((b) => b.kind === 'hwid')
        .map((b) => [String(b.value || '').toUpperCase(), b])
    );

    const ipSet = new Set();
    for (const candidate of [target.signup_ip, target.last_ip, ...devices.map((d) => d.last_ip)]) {
      const norm = normalizeIpInput(candidate);
      if (norm) ipSet.add(norm);
    }
    const hwidSet = new Set(devices.map((d) => normalizeHwidInput(d.hwid)).filter(Boolean));

    const { results: otherUsers } = await db
      .prepare('SELECT id, username, nickname, role, status, signup_ip, last_ip FROM users WHERE id != ?')
      .bind(id)
      .all();
    const { results: otherDevices } = await db
      .prepare('SELECT user_id, hwid, last_ip, device_label FROM user_devices WHERE user_id != ?')
      .bind(id)
      .all();

    const otherMap = new Map((otherUsers || []).map((u) => [u.id, u]));
    const sharedMatches = [];
    const seenMatch = new Set();

    const addSharedMatch = (otherUser, matchType, matchedValue, detail = '') => {
      if (!otherUser) return;
      const key = `${otherUser.id}:${matchType}:${matchedValue}`;
      if (seenMatch.has(key)) return;
      seenMatch.add(key);
      sharedMatches.push({
        user_id: otherUser.id,
        username: otherUser.username,
        nickname: otherUser.nickname,
        role: otherUser.role,
        status: otherUser.status,
        matchType,
        matchedValue,
        detail,
      });
    };

    for (const ou of otherUsers || []) {
      const sIp = normalizeIpInput(ou.signup_ip);
      const lIp = normalizeIpInput(ou.last_ip);
      if (sIp && ipSet.has(sIp)) addSharedMatch(ou, 'ip', sIp, '가입 IP 일치');
      if (lIp && ipSet.has(lIp)) addSharedMatch(ou, 'ip', lIp, '최근 IP 일치');
    }
    for (const od of otherDevices || []) {
      const ou = otherMap.get(od.user_id);
      if (!ou) continue;
      const dHwid = normalizeHwidInput(od.hwid);
      const dIp = normalizeIpInput(od.last_ip);
      if (dHwid && hwidSet.has(dHwid)) {
        addSharedMatch(ou, 'hwid', dHwid, od.device_label ? `동일 기기 (${od.device_label})` : '동일 기기 HWID');
      }
      if (dIp && ipSet.has(dIp)) {
        addSharedMatch(ou, 'ip', dIp, 'PC 기기 접속 IP 일치');
      }
    }

    const ipCandidates = Array.from(ipSet).map((ipVal) => {
      const sources = [];
      if (normalizeIpInput(target.signup_ip) === ipVal) sources.push('가입 IP');
      if (normalizeIpInput(target.last_ip) === ipVal) sources.push('최근 접속 IP');
      for (const d of devices) {
        if (normalizeIpInput(d.last_ip) === ipVal) {
          sources.push(d.device_label ? `PC(${d.device_label})` : 'PC 접속 IP');
        }
      }
      const existingBl = blIpMap.get(ipVal.toLowerCase()) || null;
      return {
        value: ipVal,
        sources: Array.from(new Set(sources)),
        is_blacklisted: Boolean(existingBl),
        blacklist_id: existingBl?.id || null,
        blacklist_reason: existingBl?.reason || '',
        shared_user_count: sharedMatches.filter((m) => m.matchType === 'ip' && m.matchedValue.toLowerCase() === ipVal.toLowerCase()).length,
      };
    });

    const devicesWithBl = devices.map((d) => {
      const normH = normalizeHwidInput(d.hwid);
      const existingBl = blHwidMap.get(normH) || null;
      return {
        ...d,
        is_blacklisted: Boolean(existingBl),
        blacklist_id: existingBl?.id || null,
        blacklist_reason: existingBl?.reason || '',
        shared_user_count: sharedMatches.filter((m) => m.matchType === 'hwid' && m.matchedValue === normH).length,
      };
    });

    return c.json({
      ok: true,
      target: {
        ...target,
        signup_ip: target.signup_ip || '',
        last_ip: target.last_ip || '',
      },
      devices: devicesWithBl,
      ipCandidates,
      sharedMatches,
    });
  });

  api.get('/admin/blacklist', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const { results } = await db
      .prepare(
        `SELECT b.id, b.kind, b.value, b.target_user_id, b.reason, b.created_by, b.created_at,
                tu.username AS target_username, tu.nickname AS target_nickname, tu.status AS target_status,
                cu.nickname AS created_by_nickname
         FROM security_blacklist b
         LEFT JOIN users tu ON tu.id = b.target_user_id
         LEFT JOIN users cu ON cu.id = b.created_by
         ORDER BY b.id DESC`
      )
      .all();
    return c.json({ ok: true, items: results || [] });
  });

  api.post('/admin/blacklist', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const master = c.get('user');
    const body = await c.req.json().catch(() => ({}));
    const rawEntries = Array.isArray(body.entries)
      ? body.entries
      : body.kind && body.value
      ? [{ kind: body.kind, value: body.value }]
      : [];
    const reason = String(body.reason || '').trim().slice(0, 200);
    const targetUserIdRaw = Number(body.target_user_id || 0);
    const targetUserId = Number.isInteger(targetUserIdRaw) && targetUserIdRaw > 0 ? targetUserIdRaw : null;
    const alsoBlockUser = Boolean(body.also_block_user);

    if (rawEntries.length === 0 && !alsoBlockUser) {
      return c.json({ error: '차단할 IP 또는 기기(HWID)를 하나 이상 선택해 주세요.' }, 400);
    }

    const validated = [];
    const seenEntry = new Set();
    for (const item of rawEntries) {
      const kind = String(item?.kind || '').trim().toLowerCase();
      if (kind === 'ip') {
        const val = normalizeIpInput(item?.value);
        if (!val) return c.json({ error: `올바른 IP 주소 형식이 아닙니다: ${String(item?.value || '')}` }, 400);
        const k = `ip:${val.toLowerCase()}`;
        if (!seenEntry.has(k)) {
          seenEntry.add(k);
          validated.push({ kind: 'ip', value: val });
        }
      } else if (kind === 'hwid') {
        const val = normalizeHwidInput(item?.value);
        if (!val) return c.json({ error: `올바른 기기(HWID) 형식이 아닙니다: ${String(item?.value || '')}` }, 400);
        const k = `hwid:${val}`;
        if (!seenEntry.has(k)) {
          seenEntry.add(k);
          validated.push({ kind: 'hwid', value: val });
        }
      } else {
        return c.json({ error: '차단 유형은 ip 또는 hwid 여야 합니다.' }, 400);
      }
    }

    // Prevent Master from locking out their own IP or registered HWID
    const masterCurrentIp = extractClientIp(c);
    const { results: masterRows } = await db
      .prepare("SELECT id, signup_ip, last_ip FROM users WHERE role = 'master'")
      .all();
    const { results: masterDevices } = await db
      .prepare("SELECT d.hwid, d.last_ip FROM user_devices d JOIN users u ON u.id = d.user_id WHERE u.role = 'master'")
      .all()
      .catch(() => ({ results: [] }));
    const protectedIps = new Set(
      [
        masterCurrentIp,
        ...(masterRows || []).flatMap((m) => [normalizeIpInput(m.signup_ip), normalizeIpInput(m.last_ip)]),
        ...(masterDevices || []).map((d) => normalizeIpInput(d.last_ip)),
      ]
        .filter(Boolean)
        .map((v) => v.toLowerCase())
    );
    const protectedHwids = new Set(
      (masterDevices || []).map((d) => normalizeHwidInput(d.hwid)).filter(Boolean)
    );

    for (const v of validated) {
      if (v.kind === 'ip' && protectedIps.has(v.value.toLowerCase())) {
        return c.json({ error: `마스터(본인)의 IP(${v.value})는 블랙리스트에 등록할 수 없습니다.` }, 400);
      }
      if (v.kind === 'hwid' && protectedHwids.has(v.value)) {
        return c.json({ error: `마스터(본인)의 기기(${v.value})는 블랙리스트에 등록할 수 없습니다.` }, 400);
      }
    }

    if (targetUserId) {
      const targetUser = await db.prepare('SELECT id, role FROM users WHERE id = ?').bind(targetUserId).first();
      if (!targetUser) return c.json({ error: '대상 회원을 찾을 수 없습니다.' }, 404);
      if (alsoBlockUser && targetUser.role === 'master') {
        return c.json({ error: '마스터 계정은 차단할 수 없습니다.' }, 400);
      }
    }

    const now = nowIso();
    for (const v of validated) {
      await db
        .prepare(
          `INSERT INTO security_blacklist(kind, value, target_user_id, reason, created_by, created_at)
           VALUES(?, ?, ?, ?, ?, ?)
           ON CONFLICT(kind, value) DO UPDATE SET
             target_user_id = COALESCE(excluded.target_user_id, security_blacklist.target_user_id),
             reason = CASE WHEN excluded.reason != '' THEN excluded.reason ELSE security_blacklist.reason END,
             created_by = excluded.created_by,
             created_at = excluded.created_at`
        )
        .bind(v.kind, v.value, targetUserId, reason, master.id, now)
        .run();
    }

    if (alsoBlockUser && targetUserId) {
      await db
        .prepare("UPDATE users SET status = 'blocked', admin_note = ?, updated_at = ? WHERE id = ? AND role != 'master'")
        .bind(reason, now, targetUserId)
        .run();
      await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetUserId).run();
    }

    return c.json({
      ok: true,
      addedCount: validated.length,
      blockedUser: Boolean(alsoBlockUser && targetUserId),
    });
  });

  api.delete('/admin/blacklist/:id', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '잘못된 블랙리스트 ID입니다.' }, 400);
    }
    const existing = await db.prepare('SELECT id FROM security_blacklist WHERE id = ?').bind(id).first();
    if (!existing) {
      return c.json({ error: '블랙리스트 항목을 찾을 수 없습니다.' }, 404);
    }
    await db.prepare('DELETE FROM security_blacklist WHERE id = ?').bind(id).run();
    return c.json({ ok: true });
  });

  // ═══════════════════════════════════════════════════════════
  // 앱 자동 업데이트 (Cloudflare R2: pier-rot)
  // ═══════════════════════════════════════════════════════════
  async function resolveUpdateUser(c) {
    const sess = await getSessionUser(c);
    if (sess?.user) return sess.user;
    const db = c.get('db');
    const authHeader = String(c.req.header('authorization') || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const uploadToken = String(c.req.header('x-upload-token') || bearer || '').trim();
    if (!uploadToken || uploadToken.length < 16) return null;
    const row = await db
      .prepare("SELECT id, username, nickname, role, status, last_ip, last_ip_at FROM users WHERE upload_token = ? AND status = 'active' LIMIT 1")
      .bind(uploadToken)
      .first();
    return row || null;
  }

  api.get('/updates/latest', async (c) => {
    const caller = await resolveUpdateUser(c);
    if (!caller) {
      return c.json({ error: '승인된 회원 인증(로그인 또는 업로드 토큰)이 필요합니다.' }, 401);
    }
    const db = c.get('db');
    const clientIp = extractClientIp(c);
    const clientHwid = extractClientHwid(c);
    const deviceLabel = extractDeviceLabel(c);
    const bl = await checkSecurityBlacklist(db, { ip: clientIp, hwid: clientHwid, user: caller });
    if (bl.blocked) {
      return c.json({ error: bl.message }, 403);
    }
    await recordUserAccessIp(db, caller, clientIp, { throttled: true });
    await recordUserDevice(db, caller.id, clientHwid, deviceLabel, clientIp);

    const product = String(c.req.query('product') || '').trim().toLowerCase();
    if (!VALID_RELEASE_PRODUCTS.has(product)) {
      return c.json({ error: 'product는 standard 또는 advanced 이어야 합니다.' }, 400);
    }
    const row = await db
      .prepare(
        `SELECT * FROM app_releases
         WHERE product = ? AND is_active = 1 AND lower(file_name) LIKE '%.zip'
         ORDER BY id DESC LIMIT 1`
      )
      .bind(product)
      .first();
    if (!row) {
      return c.json({ ok: true, product, hasRelease: false, release: null });
    }
    const rel = formatReleaseRow(row);
    delete rel.r2_key;
    return c.json({ ok: true, product, hasRelease: true, release: rel });
  });

  function extractVersionFromName(name) {
    const m = String(name || '').match(/v?(\d+\.\d+\.\d+)/i);
    return m ? m[1] : '1.0.0';
  }

  function compareSemverDesc(a, b) {
    const pa = String(a || '0.0.0').split('.').map((n) => Number.parseInt(n, 10) || 0);
    const pb = String(b || '0.0.0').split('.').map((n) => Number.parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
      if ((pb[i] || 0) !== (pa[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
    }
    return 0;
  }

  // 로그인 + 승인 회원 전용 다운로드 목록 ('다운' 탭용)
  api.get('/downloads', requireAuth, async (c) => {
    const db = c.get('db');
    const bucket = c.get('env')?.RELEASES_BUCKET;
    const r2Bound = Boolean(bucket && typeof bucket.get === 'function');

    const { results } = await db
      .prepare('SELECT * FROM app_releases WHERE is_active = 1 ORDER BY id DESC LIMIT 60')
      .all()
      .catch(() => ({ results: [] }));
    const rows = results || [];

    let r2Objects = [];
    const r2ByKey = new Map();
    if (bucket && typeof bucket.list === 'function') {
      try {
        const listed = await bucket.list({ limit: 500 });
        r2Objects = (listed?.objects || []).filter((obj) => isSafeR2DownloadKey(obj.key));
        for (const obj of r2Objects) {
          r2ByKey.set(obj.key, obj);
        }
      } catch (err) {
        console.error('R2 list in /downloads failed:', err?.message || err);
      }
    }

    const pickDbItem = (product, ext) => {
      const candidates = rows
        .filter((r) => r.product === product && String(r.file_name || '').toLowerCase().endsWith(ext))
        .filter((r) => !r2Bound || r2ByKey.has(r.r2_key))
        .sort((a, b) => compareSemverDesc(a.version, b.version) || Number(b.id) - Number(a.id));
      const match = candidates[0];
      if (!match) return null;
      const liveObj = r2ByKey.get(match.r2_key);
      return {
        source: 'release',
        id: Number(match.id),
        product: match.product,
        version: match.version,
        file_name: match.file_name,
        file_size: liveObj ? Number(liveObj.size || 0) : Number(match.file_size || 0),
        changelog: match.changelog || '',
        created_at: liveObj?.uploaded ? new Date(liveObj.uploaded).toISOString() : match.created_at,
        download_url: `/api/updates/download/${match.id}`,
      };
    };

    const findR2Best = (prefixRegex, ext) => {
      const matches = r2Objects
        .filter((o) => {
          const base = String(o.key).split('/').pop() || '';
          return prefixRegex.test(base) && base.toLowerCase().endsWith(ext);
        })
        .map((o) => {
          const base = String(o.key).split('/').pop() || o.key;
          return {
            source: 'r2',
            key: o.key,
            version: extractVersionFromName(base),
            file_name: base,
            file_size: Number(o.size || 0),
            changelog: '',
            created_at: o.uploaded ? new Date(o.uploaded).toISOString() : '',
            download_url: `/api/downloads/r2?key=${encodeURIComponent(o.key)}`,
          };
        })
        .sort((a, b) => compareSemverDesc(a.version, b.version) || String(b.created_at).localeCompare(String(a.created_at)));
      return matches[0] || null;
    };

    const pickLatest = (dbItem, r2Item) => {
      if (!dbItem) return r2Item;
      if (!r2Item) return dbItem;
      return compareSemverDesc(r2Item.version, dbItem.version) < 0 ? r2Item : dbItem;
    };

    const result = {
      standard: {
        installer: pickLatest(pickDbItem('standard', '.exe'), findR2Best(/^CircusStandard_Setup/i, '.exe')),
        archive: pickLatest(pickDbItem('standard', '.zip'), findR2Best(/^CircusStandard(?!_Setup)/i, '.zip')),
        android: pickLatest(pickDbItem('standard', '.apk'), findR2Best(/^CircusStandard_Mobile/i, '.apk')),
      },
      advanced: {
        installer: pickLatest(pickDbItem('advanced', '.exe'), findR2Best(/^LinMonitor.*Setup/i, '.exe')),
        archive: pickLatest(pickDbItem('advanced', '.zip'), findR2Best(/^LinMonitor(?!.*Setup)/i, '.zip')),
      },
    };

    return c.json({ ok: true, r2Bound, ...result });
  });

  // 회원 전용 R2 직접 프록시 다운로드 (공개 개발 URL 없이 Worker 인증으로 안전 제공)
  api.get('/downloads/r2', requireAuth, async (c) => {
    const key = String(c.req.query('key') || '').trim();
    if (!isSafeR2DownloadKey(key)) {
      return c.json({ error: '허용되지 않은 다운로드 파일 경로입니다.' }, 400);
    }
    const bucket = c.get('env')?.RELEASES_BUCKET;
    if (!bucket || typeof bucket.get !== 'function') {
      return c.json({ error: 'R2 버킷(pier-rot)이 연결되지 않은 환경입니다.' }, 503);
    }
    const obj = await bucket.get(key);
    if (!obj) {
      return c.json({ error: 'R2 저장소에서 요청한 파일을 찾을 수 없습니다.' }, 404);
    }
    const baseName = String(key).split('/').pop() || 'download.exe';
    const safeName = baseName.replace(/[^A-Za-z0-9._-]/g, '_');
    const contentType = releaseContentType(safeName);
    const headers = new Headers();
    headers.set('Content-Type', contentType);
    headers.set('Content-Disposition', `attachment; filename="${safeName}"`);
    headers.set('Cache-Control', 'no-store');
    if (typeof obj.size === 'number' && obj.size > 0) {
      headers.set('Content-Length', String(obj.size));
    }
    return new Response(obj.body, { status: 200, headers });
  });

  api.get('/updates/download/:id', async (c) => {
    const caller = await resolveUpdateUser(c);
    if (!caller) {
      return c.json({ error: '승인된 회원 인증이 필요합니다.' }, 401);
    }
    const db = c.get('db');
    const clientIp = extractClientIp(c);
    const clientHwid = extractClientHwid(c);
    const deviceLabel = extractDeviceLabel(c);
    const bl = await checkSecurityBlacklist(db, { ip: clientIp, hwid: clientHwid, user: caller });
    if (bl.blocked) {
      return c.json({ error: bl.message }, 403);
    }
    await recordUserAccessIp(db, caller, clientIp, { throttled: true });
    await recordUserDevice(db, caller.id, clientHwid, deviceLabel, clientIp);

    const id = Number.parseInt(String(c.req.param('id') || ''), 10);
    if (!Number.isFinite(id) || id <= 0) {
      return c.json({ error: '잘못된 릴리즈 ID입니다.' }, 400);
    }
    const row = await db
      .prepare('SELECT * FROM app_releases WHERE id = ? AND is_active = 1')
      .bind(id)
      .first();
    if (!row) {
      return c.json({ error: '릴리즈를 찾을 수 없습니다.' }, 404);
    }
    const bucket = c.get('env')?.RELEASES_BUCKET;
    if (!bucket || typeof bucket.get !== 'function') {
      return c.json({ error: 'R2 버킷(pier-rot)이 연결되지 않은 환경입니다.' }, 503);
    }
    const obj = await bucket.get(row.r2_key);
    if (!obj) {
      return c.json({ error: 'R2 저장소에서 배포 파일을 찾을 수 없습니다.' }, 404);
    }
    const safeName = sanitizeReleaseFileName(row.file_name, row.product, row.version);
    const contentType = releaseContentType(safeName);
    const headers = new Headers();
    headers.set('Content-Type', contentType);
    headers.set('Content-Disposition', `attachment; filename="${safeName}"`);
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Content-SHA256', String(row.sha256 || ''));
    if (typeof obj.size === 'number' && obj.size > 0) {
      headers.set('Content-Length', String(obj.size));
    } else if (Number(row.file_size) > 0) {
      headers.set('Content-Length', String(row.file_size));
    }
    return new Response(obj.body, { status: 200, headers });
  });

  api.get('/admin/releases', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const { results } = await db
      .prepare('SELECT * FROM app_releases ORDER BY id DESC LIMIT 50')
      .all();
    const r2Bound = Boolean(c.get('env')?.RELEASES_BUCKET && typeof c.get('env').RELEASES_BUCKET.get === 'function');
    return c.json({
      ok: true,
      r2Bound,
      bucketName: 'pier-rot',
      releases: (results || []).map(formatReleaseRow),
    });
  });

  api.get('/admin/r2-objects', requireAuth, requireMaster, async (c) => {
    const bucket = c.get('env')?.RELEASES_BUCKET;
    if (!bucket || typeof bucket.list !== 'function') {
      return c.json({ ok: false, r2Bound: false, objects: [], error: 'R2 버킷(pier-rot)이 연결되지 않았습니다.' });
    }
    const listed = await bucket.list({ limit: 100 });
    const objects = (listed?.objects || [])
      .filter((o) => /\.(exe|zip|apk)$/i.test(String(o.key || '')))
      .map((o) => ({
        key: o.key,
        size: Number(o.size || 0),
        uploaded: o.uploaded ? new Date(o.uploaded).toISOString() : '',
      }));
    return c.json({ ok: true, r2Bound: true, objects });
  });

  api.post('/admin/releases', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const bucket = c.get('env')?.RELEASES_BUCKET;
    const ct = String(c.req.header('content-type') || '').toLowerCase();

    let product = '';
    let version = '';
    let changelog = '';
    let forceUpdate = 0;
    let maxDefers = 2;
    let fileName = '';
    let fileSize = 0;
    let sha256 = '';
    let r2Key = '';

    if (ct.includes('multipart/form-data')) {
      if (!bucket || typeof bucket.put !== 'function') {
        return c.json(
          { error: 'R2 버킷(pier-rot)이 연결된 Cloudflare Worker 환경에서만 직접 업로드할 수 있습니다.' },
          503
        );
      }
      const form = await c.req.formData().catch(() => null);
      if (!form) return c.json({ error: '업로드 폼 데이터를 읽을 수 없습니다.' }, 400);

      product = String(form.get('product') || '').trim().toLowerCase();
      version = normalizeReleaseVersion(form.get('version'));
      changelog = String(form.get('changelog') || '').trim().slice(0, 4000);
      forceUpdate = ['1', 'true', 'on', 'yes'].includes(String(form.get('force_update') || '').toLowerCase()) ? 1 : 0;
      const rawDefers = Number.parseInt(String(form.get('max_defers') ?? '2'), 10);
      maxDefers = Number.isFinite(rawDefers) ? Math.max(0, Math.min(5, rawDefers)) : 2;

      const file = form.get('file');
      if (!file || typeof file.arrayBuffer !== 'function') {
        return c.json({ error: '배포 파일(.zip, .exe 또는 .apk)을 선택해 주세요.' }, 400);
      }
      if (!VALID_RELEASE_PRODUCTS.has(product)) {
        return c.json({ error: '제품은 standard(보급형) 또는 advanced(고급형)만 가능합니다.' }, 400);
      }
      if (!version) {
        return c.json({ error: '버전은 1.0.0 형식으로 입력해 주세요.' }, 400);
      }
      if (file.size <= 0 || file.size > MAX_WORKER_RELEASE_UPLOAD_BYTES) {
        return c.json(
          { error: '웹 직접 업로드는 최대 95MB까지 지원합니다. 대용량 파일은 R2(wrangler)로 올린 뒤 [R2 키 등록]을 사용해 주세요.' },
          400
        );
      }
      fileName = sanitizeReleaseFileName(file.name, product, version);
      const buf = await file.arrayBuffer();
      fileSize = buf.byteLength;
      sha256 = await sha256HexBuffer(buf);
      r2Key = `releases/${product}/v${version}/${Date.now()}_${fileName}`;
      await bucket.put(r2Key, buf, {
        httpMetadata: {
          contentType: releaseContentType(fileName),
        },
        customMetadata: { product, version, sha256 },
      });
    } else {
      const body = await c.req.json().catch(() => ({}));
      product = String(body.product || '').trim().toLowerCase();
      version = normalizeReleaseVersion(body.version);
      changelog = String(body.changelog || '').trim().slice(0, 4000);
      forceUpdate = body.force_update === true || Number(body.force_update) === 1 ? 1 : 0;
      const rawDefers = Number.parseInt(String(body.max_defers ?? '2'), 10);
      maxDefers = Number.isFinite(rawDefers) ? Math.max(0, Math.min(5, rawDefers)) : 2;
      r2Key = String(body.r2_key || '').trim();
      sha256 = String(body.sha256 || '').trim().toLowerCase();
      fileSize = Math.max(0, Number.parseInt(String(body.file_size || 0), 10) || 0);

      if (!VALID_RELEASE_PRODUCTS.has(product)) {
        return c.json({ error: '제품은 standard(보급형) 또는 advanced(고급형)만 가능합니다.' }, 400);
      }
      if (!version) {
        return c.json({ error: '버전은 1.0.0 형식으로 입력해 주세요.' }, 400);
      }
      if (!isSafeR2ReleaseKey(r2Key, product)) {
        return c.json({ error: 'R2 키는 CircusStandard_..., LinMonitor_... 또는 releases/product/...(.zip/.exe/.apk) 형식이어야 합니다.' }, 400);
      }
      const isZipUpdate = r2Key.toLowerCase().endsWith('.zip');
      if (isZipUpdate && !/^[a-f0-9]{64}$/.test(sha256)) {
        return c.json({ error: '자동 업데이트(.zip)는 SHA-256 해시(64자리 hex)를 정확히 입력해 주세요.' }, 400);
      }
      if (!isZipUpdate && sha256 && !/^[a-f0-9]{64}$/.test(sha256)) {
        return c.json({ error: 'SHA-256 해시를 입력할 경우 64자리 hex 형식이어야 합니다.' }, 400);
      }
      fileName = sanitizeReleaseFileName(body.file_name || r2Key, product, version);
      if (bucket && typeof bucket.head === 'function') {
        const head = await bucket.head(r2Key);
        if (!head) {
          return c.json({ error: `R2 버킷(pier-rot)에서 "${r2Key}" 파일을 찾을 수 없습니다.` }, 404);
        }
        if (typeof head.size === 'number' && head.size > 0) fileSize = head.size;
      }
    }

    const dup = await db.prepare('SELECT id FROM app_releases WHERE r2_key = ?').bind(r2Key).first();
    if (dup) {
      return c.json({ error: '이미 등록된 R2 파일 키입니다.' }, 409);
    }

    const now = nowIso();
    const res = await db
      .prepare(
        `INSERT INTO app_releases(
           product, version, changelog, r2_key, file_name, file_size, sha256,
           force_update, max_defers, is_active, created_by, created_at
         )
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .bind(product, version, changelog, r2Key, fileName, fileSize, sha256, forceUpdate, maxDefers, user.id, now)
      .run();
    const newId = Number(res?.meta?.last_row_id ?? res?.lastInsertRowid);
    const created = await db.prepare('SELECT * FROM app_releases WHERE id = ?').bind(newId).first();
    return c.json({ ok: true, release: formatReleaseRow(created) });
  });

  api.patch('/admin/releases/:id', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const id = Number.parseInt(String(c.req.param('id') || ''), 10);
    if (!Number.isFinite(id) || id <= 0) return c.json({ error: '잘못된 ID입니다.' }, 400);
    const cur = await db.prepare('SELECT * FROM app_releases WHERE id = ?').bind(id).first();
    if (!cur) return c.json({ error: '릴리즈를 찾을 수 없습니다.' }, 404);

    const body = await c.req.json().catch(() => ({}));
    const nextForce = Object.prototype.hasOwnProperty.call(body, 'force_update')
      ? (body.force_update === true || Number(body.force_update) === 1 ? 1 : 0)
      : Number(cur.force_update ? 1 : 0);
    const nextActive = Object.prototype.hasOwnProperty.call(body, 'is_active')
      ? (body.is_active === true || Number(body.is_active) === 1 ? 1 : 0)
      : Number(cur.is_active ? 1 : 0);
    const nextDefers = Object.prototype.hasOwnProperty.call(body, 'max_defers')
      ? Math.max(0, Math.min(5, Number.parseInt(String(body.max_defers), 10) || 0))
      : Number(cur.max_defers ?? 2);
    const nextChangelog = Object.prototype.hasOwnProperty.call(body, 'changelog')
      ? String(body.changelog || '').trim().slice(0, 4000)
      : String(cur.changelog || '');

    await db
      .prepare('UPDATE app_releases SET force_update = ?, is_active = ?, max_defers = ?, changelog = ? WHERE id = ?')
      .bind(nextForce, nextActive, nextDefers, nextChangelog, id)
      .run();
    const updated = await db.prepare('SELECT * FROM app_releases WHERE id = ?').bind(id).first();
    return c.json({ ok: true, release: formatReleaseRow(updated) });
  });

  api.delete('/admin/releases/:id', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const id = Number.parseInt(String(c.req.param('id') || ''), 10);
    if (!Number.isFinite(id) || id <= 0) return c.json({ error: '잘못된 ID입니다.' }, 400);
    const cur = await db.prepare('SELECT * FROM app_releases WHERE id = ?').bind(id).first();
    if (!cur) return c.json({ error: '릴리즈를 찾을 수 없습니다.' }, 404);

    const bucket = c.get('env')?.RELEASES_BUCKET;
    if (bucket && typeof bucket.delete === 'function') {
      await bucket.delete(cur.r2_key).catch(() => {});
    }
    await db.prepare('DELETE FROM app_releases WHERE id = ?').bind(id).run();
    return c.json({ ok: true });
  });

  // ═══════════════════════════════════════════════════════════
  // Phase 2: 시각화 API
  // ═══════════════════════════════════════════════════════════

  // [2-1] 히트맵 - 요일×시간대 집계
  api.get('/heatmap', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const characterName = String(c.req.query('character') || '').trim();
    const accountLabel = String(c.req.query('account_label') || '').trim();
    const serverName = String(c.req.query('server_name') || '').trim();
    const days = Math.min(180, Math.max(1, Number(c.req.query('days')) || 30));
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();

    const where = ['user_id = ?', 'hour_bucket >= ?'];
    const binds = [user.id, cutoff];
    if (characterName) { where.push('character_name = ?'); binds.push(characterName); }
    if (accountLabel) { where.push('account_label = ?'); binds.push(accountLabel); }
    if (serverName) { where.push('server_name = ?'); binds.push(serverName); }
    const stmt = db.prepare(
      `SELECT weekday, hour, SUM(exp_delta) AS exp, SUM(adena_delta) AS adena, SUM(sample_count) AS cnt
       FROM progress_heatmap WHERE ${where.join(' AND ')} GROUP BY weekday, hour`
    ).bind(...binds);

    const { results } = await stmt.all();
    const cells = (results || []).map((r) => ({
      weekday: Number(r.weekday),
      hour: Number(r.hour),
      exp: Number(r.exp || 0),
      adena: Number(r.adena || 0),
      count: Number(r.cnt || 0),
    }));
    return c.json({ days, character: characterName, account_label: accountLabel, server_name: serverName, cells });
  });

  // [2-2] 성장 예측 - 남은 레벨까지 시간 (계정·서버별 분리)
  api.get('/prediction', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const characterName = String(c.req.query('character') || '').trim();
    if (!characterName) return c.json({ error: 'character 파라미터 필요' }, 400);
    const accountLabel = String(c.req.query('account_label') || '').trim().slice(0, 20);
    const serverName = String(c.req.query('server_name') || '').trim().slice(0, 40);

    const recClauses = ['user_id = ?', 'character_name = ?'];
    const recParams = [user.id, characterName];
    if (accountLabel) { recClauses.push('account_label = ?'); recParams.push(accountLabel); }
    if (serverName) { recClauses.push('server_name = ?'); recParams.push(serverName); }

    const record = await db
      .prepare(
        `SELECT level, exp_percent, exp_total, percent_per_hour, today_exp_percent, account_label, server_name
         FROM character_records
         WHERE ${recClauses.join(' AND ')}
         ORDER BY updated_at DESC LIMIT 1`
      )
      .bind(...recParams)
      .first();
    if (!record) return c.json({ error: '캐릭터 기록 없음' }, 404);

    const { results } = await db
      .prepare(
        `SELECT summary_date, exp_gain_percent FROM daily_summaries
         WHERE ${recClauses.join(' AND ')} AND exp_gain_percent IS NOT NULL
         ORDER BY summary_date DESC LIMIT 30`
      )
      .bind(...recParams)
      .all();

    const latestSess = await db
      .prepare(
        `SELECT percent_per_hour FROM hunt_sessions
         WHERE ${recClauses.join(' AND ')} AND percent_per_hour IS NOT NULL AND percent_per_hour > 0
         ORDER BY started_at DESC LIMIT 1`
      )
      .bind(...recParams)
      .first()
      .catch(() => null);

    const rows = (results || []).filter((r) => r.exp_gain_percent != null && Number.isFinite(Number(r.exp_gain_percent)));
    const todayVal = record.today_exp_percent != null && Number(record.today_exp_percent) > 0
      ? Number(record.today_exp_percent)
      : null;
    let usedTodayFallback = false;
    const avgOf = (n) => {
      const slice = rows.slice(0, n);
      if (slice.length) {
        const avg = slice.reduce((s, r) => s + Number(r.exp_gain_percent || 0), 0) / slice.length;
        if (avg > 0) return avg;
      }
      if (todayVal != null) {
        usedTodayFallback = true;
        return todayVal;
      }
      return slice.length ? 0 : null;
    };
    const avg3 = avgOf(3);
    const avg7 = avgOf(7);
    const avg30 = avgOf(30);

    const remain = Math.max(0, 100 - Number(record.exp_percent || 0));
    const eta = (avgPct) => {
      if (!avgPct || avgPct <= 0) return null;
      const hours = (remain / avgPct) * 24;
      const d = Math.floor(hours / 24);
      const h = Math.round(hours % 24);
      return { days: d, hours: h, total_hours: Math.round(hours * 10) / 10 };
    };
    const livePctPerHour = record.percent_per_hour != null && Number(record.percent_per_hour) > 0
      ? Number(record.percent_per_hour)
      : (latestSess?.percent_per_hour != null ? Number(latestSess.percent_per_hour) : null);

    return c.json({
      character: characterName,
      account_label: record.account_label || accountLabel || '계정1',
      server_name: record.server_name || serverName || '',
      current: {
        level: record.level,
        exp_percent: record.exp_percent,
        remain_percent: Math.round(remain * 10000) / 10000,
      },
      latest_percent_per_hour: livePctPerHour,
      today_exp_percent: record.today_exp_percent ?? null,
      avg_3d: avg3,
      avg_7d: avg7,
      avg_30d: avg30,
      eta_3d: eta(avg3),
      eta_7d: eta(avg7),
      eta_30d: eta(avg30),
      samples_used: rows.length > 0 && !usedTodayFallback ? rows.length : (usedTodayFallback ? 1 : 0),
      used_today_fallback: usedTodayFallback,
    });
  });

  // [2-3] 사냥터 비교 (계정·서버별 분리 지원)
  api.get('/hunt-compare', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const characterName = String(c.req.query('character') || '').trim();
    const accountLabel = String(c.req.query('account_label') || '').trim().slice(0, 20);
    const serverName = String(c.req.query('server_name') || '').trim().slice(0, 40);
    const days = Math.min(180, Math.max(1, Number(c.req.query('days')) || 30));
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();

    const clauses = ['user_id = ?', 'started_at >= ?', 'duration_minutes > 0'];
    const params = [user.id, cutoff];
    if (characterName) { clauses.push('character_name = ?'); params.push(characterName); }
    if (accountLabel) { clauses.push('account_label = ?'); params.push(accountLabel); }
    if (serverName) { clauses.push('server_name = ?'); params.push(serverName); }

    const stmt = db
      .prepare(
        `SELECT hunt_location,
                COUNT(*) AS sessions,
                SUM(duration_minutes) AS total_minutes,
                SUM(CASE WHEN exp_per_hour IS NOT NULL THEN exp_per_hour * duration_minutes ELSE 0 END) AS exp_weighted_sum,
                SUM(CASE WHEN exp_per_hour IS NOT NULL THEN duration_minutes ELSE 0 END) AS exp_weighted_minutes,
                SUM(CASE WHEN percent_per_hour IS NOT NULL THEN percent_per_hour * duration_minutes ELSE 0 END) AS pct_weighted_sum,
                SUM(CASE WHEN percent_per_hour IS NOT NULL THEN duration_minutes ELSE 0 END) AS pct_weighted_minutes,
                SUM(CASE WHEN adena_gain IS NOT NULL THEN adena_gain ELSE 0 END) AS total_adena,
                SUM(CASE WHEN adena_gain IS NOT NULL THEN 1 ELSE 0 END) AS adena_session_count,
                SUM(CASE WHEN adena_gain IS NOT NULL THEN duration_minutes ELSE 0 END) AS adena_minutes,
                MIN(min_hp_pct) AS worst_min_hp_pct,
                SUM(alarm_count) AS total_alarms,
                SUM(had_disconnect) AS disconnects,
                SUM(CASE WHEN COALESCE(location_edited, 0) = 1 THEN 1 ELSE 0 END) AS edited_sessions
         FROM hunt_sessions
         WHERE ${clauses.join(' AND ')}
         GROUP BY hunt_location
         ORDER BY total_minutes DESC`
      )
      .bind(...params);

    const { results } = await stmt.all();
    const mergedByLocation = new Map();
    for (const r of results || []) {
      const normalizedLoc = String(r.hunt_location || '').replace(/\s+/g, ' ').trim() || '사냥터 미지정';
      if (isTownLocation(normalizedLoc)) continue;
      let acc = mergedByLocation.get(normalizedLoc);
      if (!acc) {
        acc = {
          location: normalizedLoc,
          sessions: 0,
          total_minutes: 0,
          exp_weighted_sum: 0,
          exp_weighted_minutes: 0,
          pct_weighted_sum: 0,
          pct_weighted_minutes: 0,
          total_adena: 0,
          adena_session_count: 0,
          adena_minutes: 0,
          worst_min_hp_pct: null,
          total_alarms: 0,
          disconnects: 0,
          edited_sessions: 0,
        };
        mergedByLocation.set(normalizedLoc, acc);
      }
      acc.sessions += Number(r.sessions || 0);
      acc.total_minutes += Number(r.total_minutes || 0);
      acc.exp_weighted_sum += Number(r.exp_weighted_sum || 0);
      acc.exp_weighted_minutes += Number(r.exp_weighted_minutes || 0);
      acc.pct_weighted_sum += Number(r.pct_weighted_sum || 0);
      acc.pct_weighted_minutes += Number(r.pct_weighted_minutes || 0);
      acc.total_adena += Number(r.total_adena || 0);
      acc.adena_session_count += Number(r.adena_session_count || 0);
      acc.adena_minutes += Number(r.adena_minutes || 0);
      if (r.worst_min_hp_pct != null) {
        const hp = Number(r.worst_min_hp_pct);
        acc.worst_min_hp_pct = acc.worst_min_hp_pct == null ? hp : Math.min(acc.worst_min_hp_pct, hp);
      }
      acc.total_alarms += Number(r.total_alarms || 0);
      acc.disconnects += Number(r.disconnects || 0);
      acc.edited_sessions += Number(r.edited_sessions || 0);
    }

    const locations = Array.from(mergedByLocation.values())
      .sort((a, b) => b.total_minutes - a.total_minutes)
      .map((acc) => {
        const hours = acc.total_minutes / 60;
        const adenaHours = acc.adena_minutes / 60;
        return {
          location: acc.location,
          sessions: acc.sessions,
          total_minutes: acc.total_minutes,
          total_hours: Math.round(hours * 10) / 10,
          avg_exp_per_hour:
            acc.exp_weighted_minutes > 0 ? Math.round(acc.exp_weighted_sum / acc.exp_weighted_minutes) : null,
          avg_percent_per_hour:
            acc.pct_weighted_minutes > 0
              ? Math.round((acc.pct_weighted_sum / acc.pct_weighted_minutes) * 10000) / 10000
              : null,
          total_adena: acc.total_adena,
          avg_adena_per_hour:
            adenaHours > 0 && acc.adena_session_count > 0 ? Math.round(acc.total_adena / adenaHours) : null,
          worst_min_hp_pct: acc.worst_min_hp_pct,
          total_alarms: acc.total_alarms,
          disconnects: acc.disconnects,
          edited_sessions: acc.edited_sessions,
        };
      });
    return c.json({ days, character: characterName, account_label: accountLabel, server_name: serverName, locations });
  });

  // [2-4] 장비 타임라인 (+ 장비 변경 이벤트 + 인챈트 이벤트 통합)
  api.get('/equip-timeline', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const characterName = String(c.req.query('character') || '').trim().slice(0, 40);
    if (!characterName) return c.json({ error: 'character 파라미터 필요' }, 400);
    const hasAccountParam = c.req.query('account_label') !== undefined;
    const hasServerParam = c.req.query('server_name') !== undefined;
    const accountLabel = String(c.req.query('account_label') || '계정1').trim().slice(0, 20);
    const serverName = String(c.req.query('server_name') || '').trim().slice(0, 40);
    // 마스터가 다른 사용자의 캐릭터 상세창을 열었을 때도 동일한 사용자 범위로 조회한다.
    // 일반 사용자가 user_id를 임의 지정해도 자신의 데이터만 조회할 수 있다.
    const reqUserId = toIntOrNull(c.req.query('user_id'));
    const targetUserId = user.role === 'master' && reqUserId ? reqUserId : user.id;

    const clauses = ['user_id = ?', 'character_name = ?'];
    const params = [targetUserId, characterName];
    if (hasAccountParam) { clauses.push('account_label = ?'); params.push(accountLabel); }
    if (hasServerParam) { clauses.push('server_name = ?'); params.push(serverName); }

    const snapStmt = hasAccountParam && hasServerParam
      ? db
          .prepare(
            `SELECT snapshot_json, enhance_sum, captured_at FROM equip_snapshots_history
             WHERE user_id = ? AND character_name = ?
               AND account_label = ? AND server_name = ?
             ORDER BY captured_at DESC LIMIT 200`
          )
          .bind(targetUserId, characterName, accountLabel, serverName)
      : db
          .prepare(
            `SELECT snapshot_json, enhance_sum, captured_at FROM equip_snapshots_history
             WHERE ${clauses.join(' AND ')}
             ORDER BY captured_at DESC LIMIT 200`
          )
          .bind(...params);
    const { results } = await snapStmt.all();

    const enchantStmt = hasAccountParam && hasServerParam
      ? db
          .prepare(
            `SELECT item_name, scroll_name, before_level, after_level, result, detected_at
             FROM enchant_events
             WHERE user_id = ? AND character_name = ?
               AND account_label = ? AND server_name = ?
             ORDER BY detected_at DESC LIMIT 100`
          )
          .bind(targetUserId, characterName, accountLabel, serverName)
      : db
          .prepare(
            `SELECT item_name, scroll_name, before_level, after_level, result, detected_at
             FROM enchant_events
             WHERE ${clauses.join(' AND ')}
             ORDER BY detected_at DESC LIMIT 100`
          )
          .bind(...params);
    const { results: enchantRows } = await enchantStmt.all().catch(() => ({ results: [] }));

    const eventRes = await db
      .prepare(
        `SELECT event_type, item_name, previous_enchant, current_enchant, captured_at, detail
         FROM equipment_change_events
         WHERE ${clauses.join(' AND ')}
         ORDER BY captured_at DESC LIMIT 100`
      )
      .bind(...params)
      .all()
      .catch(() => ({ results: [] }));

    const itemNameOf = (it) => (typeof it === 'string' ? it : String(it?.name || ''));
    const raw = (results || []).reverse();
    const timeline = [];
    let prevSum = null;
    let prevItemNames = new Set();

    for (const row of raw) {
      let items = [];
      try {
        const parsed = JSON.parse(row.snapshot_json);
        items = Array.isArray(parsed) ? parsed.map(cleanSnapshotItem).filter(Boolean) : [];
      } catch {}
      const currentSum = Number(row.enhance_sum || 0);
      const currentNames = items.map(itemNameOf).filter(Boolean);
      const currentItemSet = new Set(currentNames);

      if (prevSum === null) {
        timeline.push({
          captured_at: row.captured_at,
          enhance_sum: currentSum,
          items,
          added: [],
          removed: [],
          change: 0,
          is_initial: true,
        });
      } else {
        const added = currentNames.filter((x) => !prevItemNames.has(x));
        const removed = [...prevItemNames].filter((x) => !currentItemSet.has(x));
        if (added.length || removed.length || currentSum !== prevSum) {
          timeline.push({
            captured_at: row.captured_at,
            enhance_sum: currentSum,
            items,
            added,
            removed,
            change: currentSum - prevSum,
            is_initial: false,
          });
        }
      }
      prevSum = currentSum;
      prevItemNames = currentItemSet;
    }

    return c.json({
      character: characterName,
      timeline,
      equipment_events: eventRes.results || [],
      enchant_events: enchantRows || [],
      total_snapshots: raw.length,
    });
  });

  // [2-5] 계정 내 부캐 조회 (Lv.10 이상 또는 아데나 1,000 이상, 계정당 최대 10캐릭터)
  api.get('/sub-characters', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const isMaster = user.role === 'master';
    const scope = isMaster && c.req.query('scope') === 'all' ? 'all' : 'mine';
    const reqUserId = toIntOrNull(c.req.query('user_id'));
    const targetUserId = isMaster && reqUserId ? reqUserId : user.id;

    let stmt;
    if (scope === 'all' && !reqUserId) {
      stmt = db.prepare(
        `SELECT s.*, u.nickname, u.username
         FROM sub_characters s
         JOIN users u ON u.id = s.user_id
         WHERE (COALESCE(s.level, 0) >= 10 OR COALESCE(s.adena, 0) >= 1000)
         ORDER BY s.user_id ASC, s.account_label ASC, COALESCE(s.level, 0) DESC, COALESCE(s.adena, 0) DESC, s.character_name ASC`
      );
    } else {
      stmt = db.prepare(
        `SELECT s.*, u.nickname, u.username
         FROM sub_characters s
         JOIN users u ON u.id = s.user_id
         WHERE s.user_id = ? AND (COALESCE(s.level, 0) >= 10 OR COALESCE(s.adena, 0) >= 1000)
         ORDER BY s.account_label ASC, COALESCE(s.level, 0) DESC, COALESCE(s.adena, 0) DESC, s.character_name ASC`
      ).bind(targetUserId);
    }

    const { results } = await stmt.all();
    const perBucketCount = new Map();
    const rows = [];
    for (const r of (results || [])) {
      const bucket = `${r.user_id}||${r.account_label || '계정1'}`;
      const curCount = perBucketCount.get(bucket) || 0;
      if (curCount >= SUB_CHAR_MAX_PER_ACCOUNT) continue;
      perBucketCount.set(bucket, curCount + 1);
      rows.push({
        ...r,
        username: isMaster ? r.username : null,
      });
    }
    let adenaSum = 0;
    let latestUpdatedAt = null;
    for (const r of rows) {
      if (r.adena != null && Number.isFinite(Number(r.adena))) {
        adenaSum += Number(r.adena);
      }
      if (r.updated_at && (!latestUpdatedAt || String(r.updated_at) > String(latestUpdatedAt))) {
        latestUpdatedAt = r.updated_at;
      }
    }
    return c.json({
      scope,
      isMaster,
      user_id: scope === 'all' && !reqUserId ? null : targetUserId,
      count: rows.length,
      adena_sum: adenaSum,
      updated_at: latestUpdatedAt,
      sub_characters: rows,
    });
  });

  // [2-5d] 운영자 전용 진단: 실제 서버 DB 의 sub_characters 테이블 모양/인덱스/행 수 확인 (/api/diag/sub-characters)
  api.get('/diag/sub-characters', requireAuth, requireMaster, async (c) => {
    const db = c.get('db');
    const sqlRow = await db.prepare("SELECT sql FROM sqlite_master WHERE name = 'sub_characters'").first().catch(() => null);
    const cols = await db.prepare('PRAGMA table_info(sub_characters)').all().catch(() => ({ results: [] }));
    const idx = await db.prepare('PRAGMA index_list(sub_characters)').all().catch(() => ({ results: [] }));
    const cnt = await db
      .prepare('SELECT user_id, account_label, COUNT(*) AS n FROM sub_characters GROUP BY user_id, account_label')
      .all()
      .catch(() => ({ results: [] }));
    return c.json({
      table_sql: sqlRow?.sql || null,
      columns: (cols.results || []).map((x) => x.name),
      indexes: (idx.results || []).map((x) => ({ name: x.name, unique: !!x.unique })),
      counts: cnt.results || [],
    });
  });

  // [2-6a] 캐릭터 자산 스냅샷 및 아이템 증감 이력 (본인 또는 운영자 조회)
  api.get('/character-asset-history', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const characterName = String(c.req.query('character') || '').trim();
    if (!characterName) return c.json({ error: 'character 파라미터 필요' }, 400);
    const accountLabel = String(c.req.query('account_label') || '계정1').trim().slice(0, 20);
    const serverName = String(c.req.query('server_name') || '').trim().slice(0, 40);
    const reqUserId = toIntOrNull(c.req.query('user_id'));
    const targetUserId = user.role === 'master' && reqUserId ? reqUserId : user.id;
    const days = Math.min(90, Math.max(1, Number(c.req.query('days')) || 30));
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
    const identityWhere = `user_id = ? AND account_label = ? AND server_name = ? AND character_name = ?`;
    const baseline = await db.prepare(`SELECT id, captured_at, snapshot_json, valuation_json
      FROM character_asset_snapshots WHERE ${identityWhere} AND captured_at < ?
      ORDER BY captured_at DESC, id DESC LIMIT 1`)
      .bind(targetUserId, accountLabel, serverName, characterName, cutoff).first();
    const { results } = await db.prepare(`SELECT id, captured_at, snapshot_json, valuation_json
      FROM character_asset_snapshots WHERE ${identityWhere} AND captured_at >= ?
      ORDER BY captured_at ASC, id ASC LIMIT 2000`)
      .bind(targetUserId, accountLabel, serverName, characterName, cutoff).all();
    const historyRows = [...(baseline ? [baseline] : []), ...(results || [])];
    let previous = null;
    let previousValuation = null;
    const snapshots = historyRows.map((row) => {
      let snapshot = {}; let valuation = {};
      try { snapshot = JSON.parse(row.snapshot_json || '{}'); } catch {}
      try { valuation = JSON.parse(row.valuation_json || '{}'); } catch {}
      const changes = previous ? diffAssetSnapshots(previous, snapshot) : [];
      const valueAnalysis = previous ? analyzeAssetValueChange(previous, snapshot, previousValuation, valuation) : null;
      previous = snapshot;
      previousValuation = valuation;
      return { id: row.id, captured_at: row.captured_at, snapshot, valuation, changes, value_analysis: valueAnalysis };
    }).filter(row => row.captured_at >= cutoff);
    const trendInput = historyRows.map(row => { let snapshot = {}; let valuation = {}; try { snapshot = JSON.parse(row.snapshot_json || '{}'); } catch {} try { valuation = JSON.parse(row.valuation_json || '{}'); } catch {} return { captured_at: row.captured_at, snapshot, valuation }; });
    const trend = buildAssetTrendSeries(trendInput, days, new Date());
    return c.json({ character: characterName, account_label: accountLabel, server_name: serverName, days, snapshots, trend: trend.points, trend_summary: trend.summary });
  });

  // [2-6b] 계정·캐릭터별 최신 자산 비교 (개인 범위)
  api.get('/character-asset-overview', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const reqUserId = toIntOrNull(c.req.query('user_id'));
    const targetUserId = user.role === 'master' && reqUserId ? reqUserId : user.id;
    const accountFilter = String(c.req.query('account_label') || '').trim().slice(0, 20);
    const days = Math.min(90, Math.max(1, Number(c.req.query('days')) || 30));
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
    const accountClause = accountFilter ? ' AND account_label = ?' : '';
    const latestStmt = db.prepare(`SELECT s.account_label, s.server_name, s.character_name, s.captured_at, s.snapshot_json, s.valuation_json
      FROM character_asset_snapshots s
      JOIN (SELECT account_label, server_name, character_name, MAX(captured_at) AS captured_at
        FROM character_asset_snapshots WHERE user_id = ?${accountClause}
        GROUP BY account_label, server_name, character_name) latest
      ON s.account_label = latest.account_label AND s.server_name = latest.server_name
        AND s.character_name = latest.character_name AND s.captured_at = latest.captured_at
      WHERE s.user_id = ? ORDER BY s.account_label, s.server_name, s.character_name`);
    const baselineStmt = db.prepare(`SELECT s.account_label, s.server_name, s.character_name, s.captured_at, s.snapshot_json, s.valuation_json
      FROM character_asset_snapshots s
      JOIN (SELECT account_label, server_name, character_name, MAX(captured_at) AS captured_at
        FROM character_asset_snapshots WHERE user_id = ? AND captured_at < ?${accountClause}
        GROUP BY account_label, server_name, character_name) baseline
      ON s.account_label = baseline.account_label AND s.server_name = baseline.server_name
        AND s.character_name = baseline.character_name AND s.captured_at = baseline.captured_at
      WHERE s.user_id = ? ORDER BY s.account_label, s.server_name, s.character_name`);
    const latestResult = await (accountFilter ? latestStmt.bind(targetUserId, accountFilter, targetUserId) : latestStmt.bind(targetUserId, targetUserId)).all();
    const baselineResult = await (accountFilter ? baselineStmt.bind(targetUserId, cutoff, accountFilter, targetUserId) : baselineStmt.bind(targetUserId, cutoff, targetUserId)).all();
    const identity = row => JSON.stringify([row.account_label || '계정1', row.server_name || '', row.character_name || '']);
    const latestByCharacter = new Map();
    for (const row of latestResult.results || []) {
      const key = identity(row);
      if (!latestByCharacter.has(key)) latestByCharacter.set(key, row);
    }
    const baselineByCharacter = new Map();
    for (const row of baselineResult.results || []) {
      const key = identity(row);
      if (!baselineByCharacter.has(key)) baselineByCharacter.set(key, row);
    }
    const parse = value => { try { return JSON.parse(value || '{}'); } catch { return {}; } };
    const characters = [...latestByCharacter.values()].map(row => {
      const beforeRow = baselineByCharacter.get(identity(row));
      const currentSnapshot = parse(row.snapshot_json);
      const currentValuation = parse(row.valuation_json);
      const beforeSnapshot = beforeRow ? parse(beforeRow.snapshot_json) : null;
      const beforeValuation = beforeRow ? parse(beforeRow.valuation_json) : null;
      const currentValue = currentValuation.asset_value_krw != null && Number.isFinite(Number(currentValuation.asset_value_krw)) ? Number(currentValuation.asset_value_krw) : null;
      const beforeValue = beforeValuation?.asset_value_krw != null && Number.isFinite(Number(beforeValuation.asset_value_krw)) ? Number(beforeValuation.asset_value_krw) : null;
      const currentAdena = currentSnapshot?.adena?.total ?? null;
      const beforeAdena = beforeSnapshot?.adena?.total ?? null;
      const currentUnpriced = currentValuation.asset_unpriced_quantity != null && Number.isFinite(Number(currentValuation.asset_unpriced_quantity)) ? Number(currentValuation.asset_unpriced_quantity) : null;
      return {
        account_label: row.account_label || '계정1', server_name: row.server_name || '', character_name: row.character_name,
        captured_at: row.captured_at, asset_value_krw: currentValue, asset_value_delta_krw: currentValue === null || beforeValue === null ? null : currentValue - beforeValue,
        adena_total: currentAdena, adena_delta: currentAdena == null || beforeAdena == null ? null : Number(currentAdena) - Number(beforeAdena),
        unpriced_quantity: currentUnpriced, has_period_baseline: !!beforeRow,
      };
    }).sort((a,b) => (b.asset_value_krw ?? -1) - (a.asset_value_krw ?? -1) || a.account_label.localeCompare(b.account_label) || a.character_name.localeCompare(b.character_name));
    const accountMap = new Map();
    for (const row of characters) {
      if (!accountMap.has(row.account_label)) accountMap.set(row.account_label, { account_label: row.account_label, character_count: 0, priced_character_count: 0, asset_value_krw: 0, asset_value_complete: true, adena_character_count: 0, adena_total: 0, unpriced_quantity: 0, asset_value_delta_krw: 0, asset_delta_count: 0, adena_delta: 0, adena_delta_count: 0 });
      const a = accountMap.get(row.account_label);
      a.character_count++;
      if (row.asset_value_krw === null) a.asset_value_complete = false;
      else { a.priced_character_count++; a.asset_value_krw += row.asset_value_krw; }
      if (row.unpriced_quantity == null || row.unpriced_quantity > 0) a.asset_value_complete = false;
      if (row.unpriced_quantity !== null) a.unpriced_quantity += row.unpriced_quantity;
      if (row.asset_value_delta_krw !== null) { a.asset_value_delta_krw += row.asset_value_delta_krw; a.asset_delta_count++; }
      if (row.adena_total !== null) { a.adena_character_count++; a.adena_total += Number(row.adena_total); }
      if (row.adena_delta !== null) { a.adena_delta += row.adena_delta; a.adena_delta_count++; }
    }
    const accounts = [...accountMap.values()].map(a => ({ ...a,
      asset_value_krw: a.priced_character_count ? a.asset_value_krw : null,
      asset_value_delta_krw: a.asset_delta_count ? a.asset_value_delta_krw : null,
      adena_total: a.adena_character_count ? a.adena_total : null,
      adena_delta: a.adena_delta_count ? a.adena_delta : null,
      asset_value_complete: a.asset_value_complete && a.priced_character_count === a.character_count,
    }));
    return c.json({ days, account_filter: accountFilter || null, characters, accounts, note: '자산 합계는 가격 평가가 가능한 캐릭터 기준이며, 완전 집계 여부와 아데나 관측 범위를 별도로 제공합니다. 아데나는 캐릭터별 원시 수량 합계입니다.' });
  });

  // [2-6] 캐릭터 상세 분석 (샘플 캔들 + 24h 활동 타임라인 + 세션 + 인챈트)
  api.get('/character-analytics', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const isMaster = user.role === 'master';
    const characterName = String(c.req.query('character') || '').trim();
    if (!characterName) return c.json({ error: 'character 파라미터 필요' }, 400);

    const accountLabel = String(c.req.query('account_label') || '계정1').trim().slice(0, 20);
    const serverName = String(c.req.query('server_name') || '').trim().slice(0, 40);
    const reqUserId = toIntOrNull(c.req.query('user_id'));
    const targetUserId = isMaster && reqUserId ? reqUserId : user.id;
    const days = Math.min(90, Math.max(1, Number(c.req.query('days')) || 30));
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();

    const record = await db
      .prepare(
        `SELECT r.*, u.nickname, u.username
         FROM character_records r
         JOIN users u ON u.id = r.user_id
         WHERE r.user_id = ? AND r.character_name = ?
           AND r.account_label = ?
           AND r.server_name = ?
         ORDER BY r.updated_at DESC LIMIT 1`
      )
      .bind(targetUserId, characterName, accountLabel, serverName)
      .first();

    if (!record) {
      return c.json({ error: '캐릭터 기록 없음' }, 404);
    }

    const env = c.get('env');
    let sampleRows = null;
    if (isSupabaseSamplesEnabled(env)) {
      try {
        const remoteRows = await fetchSupabaseCharacterSamples(env, {
          userId: targetUserId,
          characterName,
          accountLabel,
          serverName,
          cutoff,
          limit: 2000,
        });
        if (Array.isArray(remoteRows) && remoteRows.length > 0) {
          sampleRows = remoteRows;
        }
      } catch (err) {
        console.warn('Supabase progress_samples read fallback to D1:', err?.message || err);
      }
    }
    if (!sampleRows) {
      const { results } = await db
        .prepare(
          `SELECT captured_at, level, exp_percent, total_adena, location, is_online
           FROM progress_samples_log
           WHERE user_id = ? AND character_name = ? AND captured_at >= ?
             AND account_label = ? AND server_name = ?
           ORDER BY captured_at ASC LIMIT 2000`
        )
        .bind(targetUserId, characterName, cutoff, accountLabel, serverName)
        .all();
      sampleRows = results || [];
    }

    const { results: sessionRows } = await db
      .prepare(
        `SELECT * FROM hunt_sessions
         WHERE user_id = ? AND character_name = ? AND started_at >= ?
           AND account_label = ?
           AND server_name = ?
         ORDER BY started_at DESC LIMIT 100`
      )
      .bind(targetUserId, characterName, cutoff, accountLabel, serverName)
      .all();

    const { results: enchantRows } = await db
      .prepare(
        `SELECT item_name, scroll_name, before_level, after_level, result, detected_at
         FROM enchant_events
         WHERE user_id = ? AND character_name = ? AND detected_at >= ?
           AND account_label = ? AND server_name = ?
         ORDER BY detected_at DESC LIMIT 30`
      )
      .bind(targetUserId, characterName, cutoff, accountLabel, serverName)
      .all();

    const annotatedSessions = await annotateHuntSessionsEditability(db, sessionRows || [], env);
    const monitorRows = await db.prepare(`SELECT * FROM advanced_monitor_daily
      WHERE user_id = ? AND character_name = ? AND account_label = ? AND server_name = ?
        AND summary_date >= ? ORDER BY summary_date DESC LIMIT 90`)
      .bind(targetUserId, characterName, accountLabel, serverName, cutoff.slice(0, 10)).all()
      .catch(() => ({ results: [] }));

    // Build per-timestamp item change timeline from consecutive character_asset_snapshots (excludes storage transfers & adena)
    const itemChangeTimeline = [];
    try {
      const baselineSnap = await db.prepare(
        `SELECT captured_at, snapshot_json FROM character_asset_snapshots
         WHERE user_id = ? AND account_label = ? AND server_name = ? AND character_name = ? AND captured_at < ?
         ORDER BY captured_at DESC LIMIT 1`
      ).bind(targetUserId, accountLabel, serverName, characterName, cutoff).first();
      const { results: recentSnaps } = await db.prepare(
        `SELECT captured_at, snapshot_json FROM character_asset_snapshots
         WHERE user_id = ? AND account_label = ? AND server_name = ? AND character_name = ? AND captured_at >= ?
         ORDER BY captured_at ASC LIMIT 80`
      ).bind(targetUserId, accountLabel, serverName, characterName, cutoff).all();
      const allSnaps = [
        ...(baselineSnap ? [baselineSnap] : []),
        ...(recentSnaps || []),
      ];
      let prevParsed = null;
      for (const snapRow of allSnaps) {
        let curParsed = null;
        try { curParsed = JSON.parse(snapRow.snapshot_json || 'null'); } catch { curParsed = null; }
        if (!curParsed) continue;
        if (prevParsed) {
          const diffs = diffAssetSnapshots(prevParsed, curParsed);
          const agg = new Map();
          for (const d of diffs || []) {
            if (!d || d.type === 'transferred' || d.category === 'adena') continue;
            const nm = String(d.name || '').trim();
            const delta = Number(d.delta || 0);
            if (!nm || !Number.isFinite(delta) || delta === 0) continue;
            agg.set(nm, (agg.get(nm) || 0) + delta);
          }
          const items = [...agg.entries()]
            .filter(([, delta]) => delta !== 0)
            .map(([name, delta]) => ({ name, delta }))
            .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
            .slice(0, 15);
          if (items.length) {
            itemChangeTimeline.push({ captured_at: snapRow.captured_at, items });
          }
        }
        prevParsed = curParsed;
      }
    } catch {
      // Missing table or malformed snapshot never blocks analytics response
    }

    return c.json({
      record: {
        ...record,
        username: isMaster ? record.username : null,
        equip_snapshot: stripIconsFromJsonString(record.equip_snapshot),
        inventory_snapshot: stripIconsFromJsonString(record.inventory_snapshot),
        warehouse_snapshot: stripIconsFromJsonString(record.warehouse_snapshot),
      },
      samples: sampleRows || [],
      sessions: annotatedSessions,
      enchant_events: enchantRows || [],
      advanced_monitor: monitorRows.results || [],
      item_change_timeline: itemChangeTimeline,
      days,
    });
  });

  // [2-7] 캐릭터 비교 (본인 or 랭킹 공개 단원 or 마스터)
  api.get('/compare', requireAuthOrOpenRead, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const isMaster = user?.role === 'master';
    const rankingPublic = (await getMetaFlag(db, 'ranking_public', '0')) === '1';
    const rankingMembersOnly = await getRankingMembersOnly(db);

    const idsRaw = String(c.req.query('ids') || '').trim();
    const ids = idsRaw
      .split(',')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 10);

    if (!ids.length) {
      return c.json({ error: 'ids=1,2,3 형태로 최대 10개 필요' }, 400);
    }

    const placeholders = ids.map(() => '?').join(',');
    const { results } = await db
      .prepare(
        `SELECT r.id, r.character_name, r.account_label, r.level, r.exp_percent, r.exp_total,
                r.total_adena, r.equip_enhance_sum, r.equip_snapshot, r.today_exp_percent, r.today_adena_gain,
                r.character_class, r.character_created_at, r.guild_name, r.gender_name,
                r.hunt_location, r.current_location, r.is_online, r.now_hp, r.max_hp, r.now_mp, r.max_mp,
                r.ac, r.mr, r.pk_count, r.lawful, r.align, r.align_point, r.weight,
                r.stat_str, r.stat_dex, r.stat_int, r.stat_con, r.stat_wis, r.stat_cha,
                r.monitor_state, r.updated_at, r.is_hidden,
                u.nickname, u.username, u.id AS user_id
         FROM character_records r
         JOIN users u ON u.id = r.user_id
         WHERE r.id IN (${placeholders})`
      )
      .bind(...ids)
      .all();

    const filteredRows = (results || []).filter((r) => {
      if (isMaster) return true;
      if (user && r.user_id === user.id) return true;
      if (rankingMembersOnly) return false;
      return rankingPublic && !r.is_hidden;
    });
    const allCompareGuildChars = new Set();
    if (!isMaster) {
      const cNames = await db.prepare('SELECT character_name FROM character_records').all().catch(() => ({ results: [] }));
      const sNames = await db.prepare('SELECT character_name FROM sub_characters').all().catch(() => ({ results: [] }));
      for (const row of [...(cNames.results || []), ...(sNames.results || [])]) {
        const s = String(row.character_name || '').trim();
        if (s) allCompareGuildChars.add(s);
      }
    }
    const rows = filteredRows.map((r) => {
      const canSeeFull = isMaster || Boolean(user && Number(r.user_id) === Number(user.id));
      const ownerSet = r.character_name ? new Set([String(r.character_name).trim()]) : null;
      return {
        ...r,
        character_name: r.character_name
          ? (canSeeFull ? r.character_name : formatMemberAccountCharLabel(r.nickname, r.account_label))
          : r.character_name,
        character_name_masked: Boolean(r.character_name && !canSeeFull),
        character_created_at: canSeeFull ? r.character_created_at : '',
        total_adena: canSeeFull ? r.total_adena : null,
        today_adena_gain: canSeeFull ? r.today_adena_gain : null,
        hunt_location: canSeeFull ? r.hunt_location : null,
        current_location: canSeeFull ? r.current_location : '',
        equip_snapshot: canSeeFull
          ? stripIconsFromJsonString(r.equip_snapshot)
          : sanitizeEquipSnapshotForViewer(r.equip_snapshot, ownerSet, allCompareGuildChars),
        username: isMaster ? r.username : null,
      };
    });

    return c.json({ characters: rows, isMaster });
  });

  // ─────────── Phase 3: 목표 진행 현황 ───────────
  api.get('/goals', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const today = kstDateStr(0);
    const dailySum = await db
      .prepare(
        `SELECT COALESCE(SUM(duration_minutes), 0) AS total
         FROM hunt_sessions
         WHERE user_id = ? AND date(started_at) = ? AND duration_minutes > 0`
      )
      .bind(user.id, today)
      .first();
    const dailyRow = await db
      .prepare(
        `SELECT achieved_at FROM daily_goals
         WHERE user_id = ? AND goal_date = ? AND goal_code = 'daily_3h' AND character_name = ''`
      )
      .bind(user.id, today)
      .first();
    const now = new Date();
    const kstNow = new Date(now.getTime() + 9 * 3600_000);
    const dayOfWeek = kstNow.getUTCDay();
    const daysFromMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const monday = new Date(kstNow.getTime() - daysFromMonday * 86400_000);
    monday.setUTCHours(0, 0, 0, 0);
    const weekStart = monday.toISOString().slice(0, 10);
    const weekEndDate = new Date(monday.getTime() + 7 * 86400_000);
    const weekEnd = weekEndDate.toISOString().slice(0, 10);
    const weeklySum = await db
      .prepare(
        `SELECT COALESCE(SUM(duration_minutes), 0) AS total
         FROM hunt_sessions
         WHERE user_id = ? AND date(started_at) >= ? AND date(started_at) < ? AND duration_minutes > 0`
      )
      .bind(user.id, weekStart, weekEnd)
      .first();
    const weeklyRow = await db
      .prepare(
        `SELECT achieved_at FROM daily_goals
         WHERE user_id = ? AND goal_date = ? AND goal_code = 'weekly_20h' AND character_name = ''`
      )
      .bind(user.id, weekStart)
      .first();
    return c.json({
      daily: {
        code: 'daily_3h',
        label: '오늘 사냥 3시간',
        target_minutes: 180,
        current_minutes: Number(dailySum?.total || 0),
        achieved_at: dailyRow?.achieved_at || null,
        points: 1,
      },
      weekly: {
        code: 'weekly_20h',
        label: '이번 주 사냥 20시간',
        target_minutes: 1200,
        current_minutes: Number(weeklySum?.total || 0),
        week_start: weekStart,
        week_end: weekEnd,
        achieved_at: weeklyRow?.achieved_at || null,
        points: 5,
      },
    });
  });

  // ─────────── Phase 3: 배지 (자리만, 로직은 나중에) ───────────
  api.get('/badges', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');

    const { results } = await db
      .prepare(
        `SELECT badge_code, badge_name, awarded_at, meta_json
         FROM badges WHERE user_id = ? ORDER BY awarded_at DESC`
      )
      .bind(user.id)
      .all();

    const catalog = [
      { code: 'weekly_1st', name: '주간 1위', desc: '주간 랭킹 1위 달성', icon: '🏆' },
      { code: 'monthly_1st', name: '월간 1위', desc: '월간 랭킹 1위 달성', icon: '👑' },
      { code: 'streak_7', name: '7일 연속', desc: '7일 연속 사냥 출석', icon: '🔥' },
      { code: 'streak_30', name: '30일 연속', desc: '30일 연속 사냥 출석', icon: '💎' },
      { code: 'enchant_success', name: '강화 성공', desc: '장비 강화 성공', icon: '⚔️' },
      { code: 'level_50', name: 'Lv.50 달성', desc: '레벨 50 달성', icon: '⭐' },
      { code: 'level_60', name: 'Lv.60 달성', desc: '레벨 60 달성', icon: '🌟' },
      { code: 'golden_goblin', name: '황금 고블린', desc: '아이템 시세 1위', icon: '💰' },
    ];

    return c.json({
      catalog,
      awarded: (results || []).map((r) => ({
        code: r.badge_code,
        name: r.badge_name,
        awarded_at: r.awarded_at,
        meta: r.meta_json
          ? (() => {
              try {
                return JSON.parse(r.meta_json);
              } catch {
                return {};
              }
            })()
          : {},
      })),
      total_awarded: (results || []).length,
    });
  });

  // ─────────── Phase 3: 황금고블린 랭킹 (자리만) ───────────
  api.get('/golden-goblin', requireAuthOrOpenRead, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const isMaster = user?.role === 'master';
    const rankingPublic = (await getMetaFlag(db, 'ranking_public', '0')) === '1';
    const rankingMembersOnly = await getRankingMembersOnly(db);

    if (!isMaster && !rankingPublic && !rankingMembersOnly) {
      return c.json({
        rankingPublic: false,
        rankingMembersOnly: false,
        maskedRecruiting: true,
        detailsPrivate: false,
        entries: [],
        note: '랭킹이 비공개 상태입니다.',
      });
    }

    if (!isMaster && rankingMembersOnly) {
      const { results: activeUsers } = await db
        .prepare("SELECT id AS user_id, nickname FROM users WHERE status = 'active' ORDER BY id ASC")
        .all();
      const privateEntries = (activeUsers || [])
        .map((r) => ({
          user_id: r.user_id,
          nickname: r.nickname,
          username: null,
          role: null,
          fun_level: null,
          points: null,
          character_name: '',
          character_name_masked: false,
          account_label: '',
          server_name: '',
          level: null,
          equip_enhance_sum: null,
          score: null,
          details: null,
          updated_at: null,
          details_private: true,
        }))
        .sort((a, b) => String(a.nickname || '').localeCompare(String(b.nickname || ''), 'ko'));
      return c.json({
        rankingPublic,
        rankingMembersOnly: true,
        maskedRecruiting: false,
        detailsPrivate: true,
        entries: privateEntries.slice(0, 100),
        note: '단원명 외 모든 정보가 비공개 상태입니다.',
      });
    }

    const charWhere = isMaster ? '' : 'AND r.is_hidden = 0';
    const { results } = await db
      .prepare(
        `SELECT u.id AS user_id, u.nickname, u.username, u.role, u.points, u.fun_level,
                r.character_name, r.account_label, r.server_name, r.level, r.exp_percent,
                r.equip_enhance_sum, r.equip_snapshot, r.updated_at, r.is_main
         FROM users u
         LEFT JOIN character_records r ON r.user_id = u.id ${charWhere}
         WHERE u.status = 'active'
         ORDER BY u.id ASC, COALESCE(r.is_main, 0) DESC, COALESCE(r.level, 0) DESC, r.updated_at DESC`
      )
      .all();

    const seenUsers = new Set();
    const entries = [];
    for (const r of results || []) {
      if (seenUsers.has(r.user_id)) continue;
      seenUsers.add(r.user_id);
      const wornEnhanceSum = r.character_name ? computeWornEnhanceSum(r.equip_snapshot || '', r.equip_enhance_sum ?? 0) : 0;
      const score = wornEnhanceSum * 2;
      const canSeeFull = isMaster || Boolean(user && Number(r.user_id) === Number(user.id));
      entries.push({
        user_id: r.user_id,
        nickname: r.nickname,
        username: isMaster ? r.username : null,
        role: r.role,
        fun_level: Number(r.fun_level || 1),
        points: Number(r.points || 0),
        character_name: r.character_name
          ? (canSeeFull ? r.character_name : formatMemberAccountCharLabel(r.nickname, r.account_label))
          : '',
        character_name_masked: Boolean(r.character_name && !canSeeFull),
        account_label: r.account_label || '',
        server_name: r.server_name || '',
        level: r.level ?? null,
        equip_enhance_sum: wornEnhanceSum,
        score,
        details: { enhance_sum: wornEnhanceSum, multiplier: 2, exclude_swap: true },
        updated_at: r.updated_at || null,
      });
    }
    entries.sort((a, b) => (b.score - a.score) || ((b.level ?? -1) - (a.level ?? -1)) || (b.points - a.points));

    return c.json({
      rankingPublic,
      rankingMembersOnly,
      maskedRecruiting: false,
      detailsPrivate: false,
      entries: entries.slice(0, 100),
      note: '스왑 장비(+4 이상 인벤 보유)를 제외한 착용 장비 강화합 × 2 기준 황금고블린 랭킹입니다.',
    });
  });

  // ─────────── Phase 3: 인챈트 subtitle (2시간 후 노출) ───────────
  api.get('/subtitle', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
    const enchant = await db
      .prepare(
        `SELECT item_name, scroll_name, result, detected_at, after_level
         FROM enchant_events
         WHERE user_id = ? AND detected_at <= ? AND detected_at >= ?
         ORDER BY detected_at DESC LIMIT 1`
      )
      .bind(user.id, twoHoursAgo, dayAgo)
      .first();
    let subtitle = '';
    let event = null;
    if (enchant) {
      if (enchant.result === 'success') {
        const lv = enchant.after_level != null ? ` +${enchant.after_level}` : '';
        subtitle = `🎉 축하드립니다! ${enchant.item_name}${lv} 강화 성공!`;
      } else if (enchant.result === 'fail') {
        subtitle = `😢 다음엔 성공하실거예요. ${enchant.item_name} 강화 실패`;
      }
      event = {
        item_name: enchant.item_name,
        scroll_name: enchant.scroll_name,
        result: enchant.result,
        detected_at: enchant.detected_at,
      };
    }
    return c.json({ subtitle, event });
  });

  // ─────────── 캐릭터 공개/비공개 토글 (마스터 전용, 본인만) ───────────
  api.post('/records/:id/visibility', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    if (user.role !== 'master') {
      return c.json({ error: '마스터만 사용할 수 있습니다.' }, 403);
    }
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: '잘못된 번호입니다.' }, 400);

    const existing = await db
      .prepare('SELECT id, user_id, is_hidden FROM character_records WHERE id = ?')
      .bind(id)
      .first();
    if (!existing) return c.json({ error: '기록을 찾을 수 없습니다.' }, 404);
    if (existing.user_id !== user.id) {
      return c.json({ error: '본인 캐릭터만 전환할 수 있습니다.' }, 403);
    }

    const newVal = existing.is_hidden ? 0 : 1;
    await db
      .prepare('UPDATE character_records SET is_hidden = ? WHERE id = ?')
      .bind(newVal, id)
      .run();
    return c.json({ ok: true, is_hidden: Boolean(newVal) });
  });

  return api;
}