// D1 + Supabase hybrid adapter for 10-minute progress_samples_log.
// Keeps service_role credentials strictly server-side (Worker env / process.env).
// Uses native fetch + URLSearchParams (zero npm dependencies, compatible with Workers & Node).

const DEFAULT_RETENTION_DAYS = 14;
const DEFAULT_CACHE_TTL_SEC = 300; // 5 minutes to protect Supabase free-tier egress (5GB/month)
const MAX_CACHE_ENTRIES = 200;
const REQUEST_TIMEOUT_MS = 8000;

const _readCache = new Map();

function readEnvValue(env, key) {
  const fromEnv = env && typeof env === 'object' ? env[key] : undefined;
  if (fromEnv !== undefined && fromEnv !== null && String(fromEnv).trim() !== '') {
    return String(fromEnv).trim();
  }
  if (typeof process !== 'undefined' && process?.env?.[key]) {
    return String(process.env[key]).trim();
  }
  return '';
}

function normalizeSupabaseBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || /[\r\n\s]/.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

export function getSupabaseConfig(env = null) {
  const url = normalizeSupabaseBaseUrl(readEnvValue(env, 'SUPABASE_URL'));
  const serviceRoleKey = readEnvValue(env, 'SUPABASE_SERVICE_ROLE_KEY');
  const rawRetain = Number.parseInt(readEnvValue(env, 'SUPABASE_SAMPLES_RETENTION_DAYS'), 10);
  const retentionDays = Number.isFinite(rawRetain)
    ? Math.max(3, Math.min(90, rawRetain))
    : DEFAULT_RETENTION_DAYS;
  const rawTtl = Number.parseInt(readEnvValue(env, 'SUPABASE_SAMPLES_CACHE_TTL_SEC'), 10);
  const cacheTtlMs = (Number.isFinite(rawTtl)
    ? Math.max(30, Math.min(1800, rawTtl))
    : DEFAULT_CACHE_TTL_SEC) * 1000;

  return {
    enabled: Boolean(url && serviceRoleKey && serviceRoleKey.length >= 20),
    url,
    serviceRoleKey,
    retentionDays,
    cacheTtlMs,
  };
}

export function isSupabaseSamplesEnabled(env = null) {
  return getSupabaseConfig(env).enabled;
}

function cacheGet(key) {
  const hit = _readCache.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    _readCache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value, ttlMs) {
  if (_readCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = _readCache.keys().next().value;
    if (oldestKey !== undefined) _readCache.delete(oldestKey);
  }
  _readCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export function clearSupabaseSamplesCache(userId = null) {
  if (userId === null || userId === undefined) {
    _readCache.clear();
    return;
  }
  const uidTag = `u:${Number(userId)}|`;
  for (const key of _readCache.keys()) {
    if (key.startsWith(uidTag) || key.startsWith('loc:')) {
      _readCache.delete(key);
    }
  }
}

async function supabaseFetch(cfg, pathWithQuery, init = {}, fetchImpl = globalThis.fetch) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;
  try {
    const headers = {
      apikey: cfg.serviceRoleKey,
      Authorization: `Bearer ${cfg.serviceRoleKey}`,
      ...(init.headers || {}),
    };
    const res = await fetchImpl(`${cfg.url}${pathWithQuery}`, {
      ...init,
      headers,
      signal: controller ? controller.signal : undefined,
    });
    return res;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function deduplicateSampleRows(rows) {
  // PostgREST bulk upsert rejects duplicate conflict keys inside the same request body.
  const byKey = new Map();
  for (const r of rows || []) {
    if (!r || typeof r !== 'object') continue;
    const key = `${r.user_id}||${r.account_label}||${r.server_name}||${r.character_name}||${r.captured_at}`;
    byKey.set(key, r);
  }
  return Array.from(byKey.values());
}

export async function upsertSupabaseProgressSamples(env, rows, fetchImpl = globalThis.fetch) {
  const cfg = getSupabaseConfig(env);
  if (!cfg.enabled) return { used: false, count: 0 };
  const payload = deduplicateSampleRows(rows);
  if (!payload.length) return { used: true, count: 0 };

  const params = new URLSearchParams({
    on_conflict: 'user_id,account_label,server_name,character_name,captured_at',
  });
  const res = await supabaseFetch(
    cfg,
    `/rest/v1/progress_samples_log?${params.toString()}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(payload),
    },
    fetchImpl
  );
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Supabase upsert HTTP ${res.status}: ${errBody.slice(0, 160)}`);
  }

  const touchedUsers = new Set(payload.map((r) => r.user_id));
  for (const uid of touchedUsers) clearSupabaseSamplesCache(uid);
  return { used: true, count: payload.length };
}

export async function fetchSupabaseCharacterSamples(
  env,
  { userId, characterName, accountLabel, serverName, cutoff, limit = 2000 },
  fetchImpl = globalThis.fetch
) {
  const cfg = getSupabaseConfig(env);
  if (!cfg.enabled) return null;

  const uid = Number.parseInt(userId, 10);
  if (!Number.isFinite(uid) || uid <= 0) return [];
  const safeLimit = Math.max(1, Math.min(2500, Number.parseInt(limit, 10) || 2000));
  const cname = String(characterName || '');
  const acc = String(accountLabel || '계정1');
  const srv = String(serverName || '');
  const cut = String(cutoff || '');

  const cacheKey = `u:${uid}|c:${cname}|a:${acc}|s:${srv}|cut:${cut.slice(0, 13)}|lim:${safeLimit}`;
  const cached = cacheGet(cacheKey);
  if (cached !== null) return cached;

  const params = new URLSearchParams();
  params.set('select', 'captured_at,level,exp_percent,total_adena,location,is_online');
  params.set('user_id', `eq.${uid}`);
  params.set('character_name', `eq.${cname}`);
  params.set('account_label', `eq.${acc}`);
  params.set('server_name', `eq.${srv}`);
  if (cut) params.set('captured_at', `gte.${cut}`);
  params.set('order', 'captured_at.asc');
  params.set('limit', String(safeLimit));

  const res = await supabaseFetch(
    cfg,
    `/rest/v1/progress_samples_log?${params.toString()}`,
    { method: 'GET', headers: { Accept: 'application/json' } },
    fetchImpl
  );
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Supabase read HTTP ${res.status}: ${errBody.slice(0, 160)}`);
  }
  const data = await res.json();
  const rows = Array.isArray(data) ? data : [];
  cacheSet(cacheKey, rows, cfg.cacheTtlMs);
  return rows;
}

export async function fetchSupabaseLocationSamples(env, userIds, limit = 1500, fetchImpl = globalThis.fetch) {
  const cfg = getSupabaseConfig(env);
  if (!cfg.enabled) return null;

  const cleanIds = Array.from(
    new Set(
      (userIds || [])
        .map((id) => Number.parseInt(id, 10))
        .filter((id) => Number.isFinite(id) && id > 0)
    )
  ).sort((a, b) => a - b);
  if (!cleanIds.length) return [];

  const safeLimit = Math.max(1, Math.min(2000, Number.parseInt(limit, 10) || 1500));
  const cacheKey = `loc:${cleanIds.join(',')}|lim:${safeLimit}`;
  const cached = cacheGet(cacheKey);
  if (cached !== null) return cached;

  const params = new URLSearchParams();
  params.set('select', 'user_id,character_name,account_label,server_name,location,captured_at');
  params.set('user_id', `in.(${cleanIds.join(',')})`);
  params.set('location', 'neq.');
  params.set('order', 'captured_at.desc');
  params.set('limit', String(safeLimit));

  const res = await supabaseFetch(
    cfg,
    `/rest/v1/progress_samples_log?${params.toString()}`,
    { method: 'GET', headers: { Accept: 'application/json' } },
    fetchImpl
  );
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Supabase location read HTTP ${res.status}: ${errBody.slice(0, 160)}`);
  }
  const data = await res.json();
  const rows = Array.isArray(data) ? data : [];
  cacheSet(cacheKey, rows, cfg.cacheTtlMs);
  return rows;
}

export async function deleteExpiredSupabaseSamples(env, cutoffIso = null, fetchImpl = globalThis.fetch) {
  const cfg = getSupabaseConfig(env);
  if (!cfg.enabled) return { used: false };

  const effectiveCutoff = cutoffIso || new Date(Date.now() - cfg.retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const params = new URLSearchParams();
  params.set('captured_at', `lt.${String(effectiveCutoff)}`);

  const res = await supabaseFetch(
    cfg,
    `/rest/v1/progress_samples_log?${params.toString()}`,
    {
      method: 'DELETE',
      headers: { Prefer: 'return=minimal' },
    },
    fetchImpl
  );
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Supabase cleanup HTTP ${res.status}: ${errBody.slice(0, 160)}`);
  }
  clearSupabaseSamplesCache();
  return { used: true, cutoff: effectiveCutoff, retentionDays: cfg.retentionDays };
}
