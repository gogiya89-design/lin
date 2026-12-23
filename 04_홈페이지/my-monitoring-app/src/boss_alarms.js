// ──────────────────────────────────────────────────────────────────────────────
// Boss Timer & Multi-Channel Notification Helper (Discord / Telegram / PC / Web)
// ──────────────────────────────────────────────────────────────────────────────

export const DEFAULT_BOSS_CATALOG = [
  // 카파탐
  { name: '카스파', group: '카파탐', note: '' },
  { name: '메르키오르', group: '카파탐', note: '' },
  { name: '세마', group: '카파탐', note: '' },
  { name: '네크로맨서', group: '카파탐', note: '본던 6층 법진' },
  // 메인탐
  { name: '커츠', group: '메인탐', note: '' },
  { name: '도펠', group: '메인탐', note: '' },
  { name: '데스나이트', group: '메인탐', note: '' },
  { name: '얼음여왕', group: '메인탐', note: '' },
  { name: '개미여왕', group: '메인탐', note: '' },
  { name: '피닉스', group: '메인탐', note: '' },
  { name: '바포메트', group: '메인탐', note: '' },
  { name: '데몬', group: '메인탐', note: '' },
  { name: '흑장로', group: '메인탐', note: '' },
  { name: '베레스', group: '메인탐', note: '' },
  { name: '드레이크', group: '메인탐', note: '' },
  { name: '이프리트', group: '메인탐', note: '' },
  { name: '에이션트 자이언트', group: '메인탐', note: '' },
  // 오만 보스
  { name: '시어', group: '오만 보스', note: '23:00~24:00 랜덤 출현 (제보 참고 ~23:40)' },
  { name: '제니스', group: '오만 보스', note: '23:00~24:00 랜덤 출현 (제보 참고 ~23:40)' },
];

export const ALLOWED_GROUPS = ['카파탐', '메인탐', '드레·이프탐', '오만 보스', '커스텀'];
export const ALLOWED_SOUNDS = ['chime', 'digital', 'urgent', 'mute'];
export const MAX_BOSS_TIMERS = 300;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]; // 0=일 .. 6=토

/**
 * 기본 94개 보스 프리셋 생성
 * - 카파탐 (01,05,07,11,13,17,19,23시 × 4종 = 32)
 * - 메인탐 (03,09,15,21시 × 13종 = 52 — 09:00 에이션트 자이언트 포함!)
 * - 드레·이프탐 (00,06,12,18시 × 2종 = 8)
 * - 오만 보스 (23:00~24:00 랜덤 구간 × 2종 = 2)
 */
export function buildDefaultBossPresets() {
  const list = [];
  let seq = 1;
  const pushItem = (boss, group, hour, minute = 0, opts = {}) => {
    list.push({
      id: `preset_${seq++}`,
      boss,
      group,
      hour,
      minute,
      endHour: opts.endHour ?? null,
      endMinute: opts.endMinute ?? null,
      isRandomWindow: Boolean(opts.isRandomWindow),
      leadMin: opts.leadMin ?? 5,
      days: [...ALL_DAYS],
      note: opts.note || '',
      enabled: true,
    });
  };

  // 1. 카파탐 (32)
  const kapaHours = [1, 5, 7, 11, 13, 17, 19, 23];
  const kapaBosses = [
    { name: '카스파', note: '' },
    { name: '메르키오르', note: '' },
    { name: '세마', note: '' },
    { name: '네크로맨서', note: '본던 6층 법진' },
  ];
  for (const h of kapaHours) {
    for (const b of kapaBosses) {
      pushItem(b.name, '카파탐', h, 0, { note: b.note });
    }
  }

  // 2. 메인탐 (52 — 09:00 포함 전체 시간 13종 모두 등록)
  const mainHours = [3, 9, 15, 21];
  const mainBosses = [
    '커츠',
    '도펠',
    '데스나이트',
    '얼음여왕',
    '개미여왕',
    '피닉스',
    '바포메트',
    '데몬',
    '흑장로',
    '베레스',
    '드레이크',
    '이프리트',
    '에이션트 자이언트',
  ];
  for (const h of mainHours) {
    for (const name of mainBosses) {
      pushItem(name, '메인탐', h, 0);
    }
  }

  // 3. 드레·이프탐 (8)
  const drakeHours = [0, 6, 12, 18];
  for (const h of drakeHours) {
    pushItem('드레이크', '드레·이프탐', h, 0);
    pushItem('이프리트', '드레·이프탐', h, 0);
  }

  // 4. 오만 보스 (2 — 23:00~24:00 랜덤 구간, 23:00 시작 기준 알림)
  for (const name of ['시어', '제니스']) {
    pushItem(name, '오만 보스', 23, 0, {
      endHour: 24,
      endMinute: 0,
      isRandomWindow: true,
      note: '23:00~24:00 랜덤 출현 (제보 참고 ~23:40)',
    });
  }

  return list;
}

export const MONITOR_EVENT_LIMITS = {
  redblood: { defaultCooldown: 30, minCooldown: 20, maxCooldown: 3600 },
  monster: { defaultCooldown: 60, minCooldown: 30, maxCooldown: 3600 },
  hp: { defaultCooldown: 120, minCooldown: 60, maxCooldown: 3600 },
  mp: { defaultCooldown: 120, minCooldown: 60, maxCooldown: 3600 },
  pet: { defaultCooldown: 120, minCooldown: 60, maxCooldown: 3600 },
  disconnect: { defaultCooldown: 180, minCooldown: 60, maxCooldown: 3600 },
};

export function defaultMonitorEvents() {
  const out = {};
  for (const [k, cfg] of Object.entries(MONITOR_EVENT_LIMITS)) {
    out[k] = { enabled: false, cooldown_sec: cfg.defaultCooldown };
  }
  return out;
}

export function sanitizeMonitorEvents(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const [k, lim] of Object.entries(MONITOR_EVENT_LIMITS)) {
    const item = src[k] && typeof src[k] === 'object' ? src[k] : {};
    let cd = Number(item.cooldown_sec);
    if (!Number.isFinite(cd)) cd = lim.defaultCooldown;
    cd = Math.round(Math.max(lim.minCooldown, Math.min(lim.maxCooldown, cd)));
    out[k] = {
      enabled: Boolean(item.enabled),
      cooldown_sec: cd,
    };
  }
  return out;
}

export function defaultNotificationPrefs() {
  return {
    channels: {
      discord: false,
      telegram: false,
      pc: true,
      web: false, // 기본값: 홈페이지에서는 알람 울리지 않음
    },
    events: {
      boss_alarm: true,
      level_up: false,
      equip_change: false,
      wallet_surge: false,
      sync_stale: false,
    },
    monitor_events: defaultMonitorEvents(),
    format: {
      prefix: '[서커스단]',
      include_group: true,
      include_location: true,
      include_remaining: true,
      include_time: true,
      sound: 'chime',
    },
  };
}

export function sanitizeNotificationPrefs(raw) {
  const base = defaultNotificationPrefs();
  if (!raw || typeof raw !== 'object') return base;
  const ch = raw.channels && typeof raw.channels === 'object' ? raw.channels : {};
  const ev = raw.events && typeof raw.events === 'object' ? raw.events : {};
  const fm = raw.format && typeof raw.format === 'object' ? raw.format : {};

  const prefix = String(fm.prefix ?? base.format.prefix)
    .replace(/[\r\n\t<>]/g, '')
    .trim()
    .slice(0, 40);
  const sound = ALLOWED_SOUNDS.includes(String(fm.sound || '')) ? String(fm.sound) : base.format.sound;

  return {
    channels: {
      discord: Boolean(ch.discord),
      telegram: Boolean(ch.telegram),
      pc: ch.pc === undefined ? base.channels.pc : Boolean(ch.pc),
      web: Boolean(ch.web),
    },
    events: {
      boss_alarm: ev.boss_alarm === undefined ? base.events.boss_alarm : Boolean(ev.boss_alarm),
      level_up: Boolean(ev.level_up),
      equip_change: Boolean(ev.equip_change),
      wallet_surge: Boolean(ev.wallet_surge),
      sync_stale: Boolean(ev.sync_stale),
    },
    monitor_events: sanitizeMonitorEvents(raw.monitor_events),
    format: {
      prefix,
      include_group: fm.include_group === undefined ? base.format.include_group : Boolean(fm.include_group),
      include_location: fm.include_location === undefined ? base.format.include_location : Boolean(fm.include_location),
      include_remaining: fm.include_remaining === undefined ? base.format.include_remaining : Boolean(fm.include_remaining),
      include_time: fm.include_time === undefined ? base.format.include_time : Boolean(fm.include_time),
      sound,
    },
  };
}

export function sanitizeBossTimers(rawList) {
  if (!Array.isArray(rawList)) return { ok: false, error: '보스 일정 목록 형식이 올바르지 않습니다.' };
  if (rawList.length > MAX_BOSS_TIMERS) {
    return { ok: false, error: `보스 일정은 최대 ${MAX_BOSS_TIMERS}개까지 등록할 수 있습니다.` };
  }
  const seenIds = new Set();
  const cleaned = [];
  for (let i = 0; i < rawList.length; i++) {
    const it = rawList[i];
    if (!it || typeof it !== 'object') continue;
    const boss = String(it.boss || '').replace(/[\r\n\t<>]/g, '').trim().slice(0, 40);
    if (!boss) continue;
    const rawGroup = String(it.group || '커스텀').replace(/[\r\n\t<>]/g, '').trim().slice(0, 20);
    const group = rawGroup || '커스텀';
    const hour = Number(it.hour);
    const minute = Number(it.minute ?? 0);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) continue;

    let leadMin = Number(it.leadMin ?? 5);
    if (!Number.isInteger(leadMin) || leadMin < 0 || leadMin > 60) leadMin = 5;

    const isRandomWindow = Boolean(it.isRandomWindow);
    let endHour = null;
    let endMinute = null;
    if (isRandomWindow) {
      const eh = Number(it.endHour);
      const em = Number(it.endMinute ?? 0);
      if (Number.isInteger(eh) && eh >= 0 && eh <= 24 && Number.isInteger(em) && em >= 0 && em <= 59) {
        endHour = eh;
        endMinute = eh === 24 ? 0 : em;
      } else {
        endHour = hour === 23 ? 24 : hour + 1;
        endMinute = 0;
      }
    }

    const rawDays = Array.isArray(it.days) ? it.days : ALL_DAYS;
    const days = Array.from(
      new Set(rawDays.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))
    ).sort((a, b) => a - b);

    const note = String(it.note || '').replace(/[\r\n\t<>]/g, '').trim().slice(0, 80);
    let id = String(it.id || `boss_${i + 1}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
    if (!id || seenIds.has(id)) id = `boss_${Date.now().toString(36)}_${i}`;
    seenIds.add(id);

    cleaned.push({
      id,
      boss,
      group,
      hour,
      minute,
      endHour,
      endMinute,
      isRandomWindow,
      leadMin,
      days: days.length ? days : [...ALL_DAYS],
      note,
      enabled: it.enabled === undefined ? true : Boolean(it.enabled),
    });
  }
  cleaned.sort((a, b) => a.hour - b.hour || a.minute - b.minute || a.group.localeCompare(b.group, 'ko') || a.boss.localeCompare(b.boss, 'ko'));
  return { ok: true, items: cleaned };
}

// ── Strict outbound target validators (SSRF protection) ──
const ALLOWED_DISCORD_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'canary.discord.com',
  'ptb.discord.com',
]);

export function validateDiscordWebhookUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return { valid: false, url: '' };
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'https:') return { valid: false, url: '' };
    if (!ALLOWED_DISCORD_HOSTS.has(parsed.hostname.toLowerCase())) return { valid: false, url: '' };
    if (parsed.port) return { valid: false, url: '' };
    if (!/^\/api\/webhooks\/\d{10,25}\/[A-Za-z0-9_-]{20,120}$/.test(parsed.pathname)) {
      return { valid: false, url: '' };
    }
    return { valid: true, url: `https://${parsed.hostname.toLowerCase()}${parsed.pathname}` };
  } catch {
    return { valid: false, url: '' };
  }
}

export function validateTelegramConfig(rawToken, rawChatId) {
  const token = String(rawToken || '').trim();
  const chatId = String(rawChatId || '').trim();
  if (!token || !chatId) return { valid: false, token: '', chatId: '' };
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,80}$/.test(token)) return { valid: false, token: '', chatId: '' };
  if (!/^-?\d{1,20}$|^@[A-Za-z0-9_]{3,64}$/.test(chatId)) return { valid: false, token: '', chatId: '' };
  return { valid: true, token, chatId };
}

export function maskSecret(value, showHead = 6, showTail = 4) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= showHead + showTail + 2) return '••••••••';
  return `${s.slice(0, showHead)}••••${s.slice(-showTail)}`;
}

// ── Message Formatting ──
const pad2 = (n) => String(n).padStart(2, '0');

export function formatTimeRange(item) {
  const start = `${pad2(item.hour)}:${pad2(item.minute || 0)}`;
  if (item.isRandomWindow && item.endHour !== null && item.endHour !== undefined) {
    return `${start}~${pad2(item.endHour)}:${pad2(item.endMinute || 0)} (랜덤)`;
  }
  return start;
}

export function formatBossAlarmMessage(items, prefs) {
  const safePrefs = sanitizeNotificationPrefs(prefs);
  const fmt = safePrefs.format;
  const first = items[0];
  if (!first) return '';

  const leadLabel = first.leadMin > 0 ? `${first.leadMin}분 전` : '지금 출현';
  const headParts = [];
  if (fmt.prefix) headParts.push(fmt.prefix);
  headParts.push('보스타임 알림');
  if (fmt.include_remaining) headParts.push(`(${leadLabel})`);

  const lines = [`🔔 ${headParts.join(' ')}`];
  if (fmt.include_time) {
    lines.push(`⏰ 예정 시각: ${formatTimeRange(first)}`);
  }

  // Group by group tag for crisp readability
  const byGroup = new Map();
  for (const it of items) {
    const g = it.group || '커스텀';
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(it);
  }
  for (const [grp, groupItems] of byGroup.entries()) {
    const names = groupItems.map((it) => {
      if (fmt.include_location && it.note) return `${it.boss} (${it.note})`;
      return it.boss;
    });
    if (fmt.include_group) {
      lines.push(`• [${grp}] ${names.join(', ')}`);
    } else {
      lines.push(`• ${names.join(', ')}`);
    }
  }
  return lines.join('\n');
}

export function formatEventAlertMessage(title, detailLines, prefs) {
  const safePrefs = sanitizeNotificationPrefs(prefs);
  const prefix = safePrefs.format.prefix ? `${safePrefs.format.prefix} ` : '';
  return [`📣 ${prefix}${title}`, ...detailLines.filter(Boolean)].join('\n');
}

// ── Outbound Senders ──
export async function sendDiscordWebhook(webhookUrl, content) {
  const v = validateDiscordWebhookUrl(webhookUrl);
  if (!v.valid) return { ok: false, error: '유효하지 않은 Discord Webhook URL입니다.' };
  try {
    const res = await fetch(v.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: String(content || '').slice(0, 1900) }),
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, error: `Discord 응답 오류 (HTTP ${res.status})` };
  } catch (err) {
    return { ok: false, error: `Discord 전송 실패: ${err?.message || 'network error'}` };
  }
}

export async function sendTelegramMessage(botToken, chatId, text) {
  const v = validateTelegramConfig(botToken, chatId);
  if (!v.valid) return { ok: false, error: '유효하지 않은 Telegram 연동 정보입니다.' };
  const apiUrl = `https://api.telegram.org/bot${v.token}/sendMessage`;
  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: v.chatId,
        text: String(text || '').slice(0, 3900),
        disable_web_page_preview: true,
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, error: `Telegram 응답 오류 (HTTP ${res.status})` };
  } catch (err) {
    return { ok: false, error: `Telegram 전송 실패: ${err?.message || 'network error'}` };
  }
}

// ── DB Schema Bootstrap ──
let _ensuredBossDbs = new WeakSet();

export async function ensureBossAlarmTables(db) {
  if (db && typeof db === 'object' && _ensuredBossDbs.has(db)) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS user_boss_timers (
        user_id INTEGER PRIMARY KEY,
        timers_json TEXT NOT NULL,
        prefs_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS boss_alarm_dispatch_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        dispatch_key TEXT NOT NULL,
        channel TEXT NOT NULL,
        sent_at TEXT NOT NULL,
        UNIQUE(user_id, dispatch_key, channel)
      )`
    )
    .run();
  if (db && typeof db === 'object') _ensuredBossDbs.add(db);
}

export function resetBossAlarmTableFlagForTest() {
  _ensuredBossDbs = new WeakSet();
}

export async function loadUserBossState(db, userId) {
  await ensureBossAlarmTables(db);
  const row = await db
    .prepare('SELECT timers_json, prefs_json, updated_at FROM user_boss_timers WHERE user_id = ?')
    .bind(userId)
    .first();
  if (!row) {
    return {
      timers: buildDefaultBossPresets(),
      prefs: defaultNotificationPrefs(),
      updatedAt: null,
      isDefault: true,
    };
  }
  let timers;
  let prefs;
  try {
    const parsed = JSON.parse(row.timers_json || '[]');
    const check = sanitizeBossTimers(parsed);
    timers = check.ok ? check.items : buildDefaultBossPresets();
  } catch {
    timers = buildDefaultBossPresets();
  }
  try {
    prefs = sanitizeNotificationPrefs(JSON.parse(row.prefs_json || '{}'));
  } catch {
    prefs = defaultNotificationPrefs();
  }
  return { timers, prefs, updatedAt: row.updated_at || null, isDefault: false };
}

export async function saveUserBossState(db, userId, timers, prefs) {
  await ensureBossAlarmTables(db);
  const now = new Date().toISOString();
  const safePrefs = sanitizeNotificationPrefs(prefs);
  await db
    .prepare(
      `INSERT INTO user_boss_timers (user_id, timers_json, prefs_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         timers_json = excluded.timers_json,
         prefs_json = excluded.prefs_json,
         updated_at = excluded.updated_at`
    )
    .bind(userId, JSON.stringify(timers), JSON.stringify(safePrefs), now)
    .run();
  return now;
}

// ── KST Time Helpers & Due-Alarm Matching ──
export function getKstParts(date = new Date()) {
  const kstMs = date.getTime() + 9 * 60 * 60 * 1000;
  const d = new Date(kstMs);
  return {
    dateKey: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
    dayOfWeek: d.getUTCDay(), // 0=일 .. 6=토
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    totalMin: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

/**
 * 현재 KST 분(minute)에 울려야 하는 보스 일정 목록을 반환 (자정 wrap-around 지원)
 */
export function findDueBossTimers(timers, nowDate = new Date()) {
  const now = getKstParts(nowDate);
  const due = [];
  for (const it of timers || []) {
    if (!it || !it.enabled) continue;
    const spawnMin = it.hour * 60 + (it.minute || 0);
    const lead = Number(it.leadMin ?? 5);
    let triggerMin = spawnMin - lead;
    let targetDay = now.dayOfWeek;
    if (triggerMin < 0) {
      triggerMin += 1440;
      // trigger fires on previous day before midnight, so check tomorrow's dayOfWeek
      targetDay = (now.dayOfWeek + 1) % 7;
    }
    if (triggerMin !== now.totalMin) continue;
    const days = Array.isArray(it.days) && it.days.length ? it.days : ALL_DAYS;
    if (!days.includes(targetDay)) continue;
    due.push(it);
  }
  return due;
}

/**
 * 매 1분 Cron에서 호출: Discord / Telegram을 직접 ON한 유저에게만 보스 알람 발송
 */
export async function dispatchDueBossAlarms(db, nowDate = new Date()) {
  await ensureBossAlarmTables(db);
  const kst = getKstParts(nowDate);
  const rows = await db
    .prepare(
      `SELECT u.id AS user_id, u.notification_config_enc, t.timers_json, t.prefs_json
       FROM users u
       INNER JOIN user_boss_timers t ON t.user_id = u.id
       WHERE u.status = 'active' AND u.notification_config_enc IS NOT NULL AND u.notification_config_enc != ''`
    )
    .all();

  const results = { checkedUsers: 0, sentDiscord: 0, sentTelegram: 0, errors: 0 };
  for (const row of rows?.results || []) {
    results.checkedUsers++;
    let config = {};
    let prefs;
    let timers = [];
    try {
      config = JSON.parse(row.notification_config_enc || '{}');
    } catch {
      continue;
    }
    try {
      prefs = sanitizeNotificationPrefs(JSON.parse(row.prefs_json || '{}'));
    } catch {
      continue;
    }
    if (!prefs.events.boss_alarm) continue;
    const wantDiscord = Boolean(prefs.channels.discord && config.discordWebhook);
    const wantTelegram = Boolean(prefs.channels.telegram && config.telegramBotToken && config.telegramChatId);
    if (!wantDiscord && !wantTelegram) continue;

    try {
      const parsed = JSON.parse(row.timers_json || '[]');
      timers = Array.isArray(parsed) ? parsed : [];
    } catch {
      continue;
    }

    const due = findDueBossTimers(timers, nowDate);
    if (!due.length) continue;

    // Group by spawn time + leadMin so a single wave sends 1 clean message
    const buckets = new Map();
    for (const it of due) {
      const bKey = `${pad2(it.hour)}:${pad2(it.minute || 0)}_${it.isRandomWindow ? 'R' : 'F'}_${it.leadMin}`;
      if (!buckets.has(bKey)) buckets.set(bKey, []);
      buckets.get(bKey).push(it);
    }

    for (const [bKey, bucketItems] of buckets.entries()) {
      const dispatchKey = `${kst.dateKey}_${pad2(kst.hour)}${pad2(kst.minute)}_${bKey}`;
      const message = formatBossAlarmMessage(bucketItems, prefs);
      const sentAt = nowDate.toISOString();

      if (wantDiscord) {
        const claim = await db
          .prepare('INSERT OR IGNORE INTO boss_alarm_dispatch_log (user_id, dispatch_key, channel, sent_at) VALUES (?, ?, ?, ?)')
          .bind(row.user_id, dispatchKey, 'discord', sentAt)
          .run();
        if (Number(claim?.meta?.changes ?? 0) === 1) {
          const r = await sendDiscordWebhook(config.discordWebhook, message);
          if (r.ok) {
            results.sentDiscord++;
          } else {
            results.errors++;
            await db
              .prepare('DELETE FROM boss_alarm_dispatch_log WHERE user_id = ? AND dispatch_key = ? AND channel = ?')
              .bind(row.user_id, dispatchKey, 'discord')
              .run();
          }
        }
      }

      if (wantTelegram) {
        const claim = await db
          .prepare('INSERT OR IGNORE INTO boss_alarm_dispatch_log (user_id, dispatch_key, channel, sent_at) VALUES (?, ?, ?, ?)')
          .bind(row.user_id, dispatchKey, 'telegram', sentAt)
          .run();
        if (Number(claim?.meta?.changes ?? 0) === 1) {
          const r = await sendTelegramMessage(config.telegramBotToken, config.telegramChatId, message);
          if (r.ok) {
            results.sentTelegram++;
          } else {
            results.errors++;
            await db
              .prepare('DELETE FROM boss_alarm_dispatch_log WHERE user_id = ? AND dispatch_key = ? AND channel = ?')
              .bind(row.user_id, dispatchKey, 'telegram')
              .run();
          }
        }
      }
    }
  }

  // Prune old dispatch logs (> 3 days) once an hour at :00
  if (kst.minute === 0) {
    const cutoff = new Date(nowDate.getTime() - 3 * 86400000).toISOString();
    await db.prepare('DELETE FROM boss_alarm_dispatch_log WHERE sent_at < ?').bind(cutoff).run();
  }

  return results;
}

/**
 * 인제스트 이벤트 알림 발송 (유저가 해당 이벤트 & Discord/Telegram 채널을 ON한 경우만)
 */
export async function dispatchUserEventAlert(db, userId, eventKey, title, detailLines) {
  await ensureBossAlarmTables(db);
  const userRow = await db
    .prepare('SELECT notification_config_enc FROM users WHERE id = ? AND status = ?')
    .bind(userId, 'active')
    .first();
  if (!userRow?.notification_config_enc) return;

  let config = {};
  try {
    config = JSON.parse(userRow.notification_config_enc);
  } catch {
    return;
  }
  const state = await loadUserBossState(db, userId);
  const prefs = state.prefs;
  if (!prefs.events?.[eventKey]) return;

  const wantDiscord = Boolean(prefs.channels.discord && config.discordWebhook);
  const wantTelegram = Boolean(prefs.channels.telegram && config.telegramBotToken && config.telegramChatId);
  if (!wantDiscord && !wantTelegram) return;

  const text = formatEventAlertMessage(title, detailLines, prefs);
  const tasks = [];
  if (wantDiscord) tasks.push(sendDiscordWebhook(config.discordWebhook, text));
  if (wantTelegram) tasks.push(sendTelegramMessage(config.telegramBotToken, config.telegramChatId, text));
  await Promise.allSettled(tasks);
}
