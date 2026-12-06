import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSupabaseConfig,
  isSupabaseSamplesEnabled,
  clearSupabaseSamplesCache,
  deduplicateSampleRows,
  upsertSupabaseProgressSamples,
  fetchSupabaseCharacterSamples,
  fetchSupabaseLocationSamples,
  deleteExpiredSupabaseSamples,
} from '../src/supabase_samples.js';

const VALID_KEY = 'sb_secret_test_key_with_sufficient_length_123456';
const VALID_ENV = {
  SUPABASE_URL: 'https://example-project.supabase.co/some/ignored/path',
  SUPABASE_SERVICE_ROLE_KEY: VALID_KEY,
  SUPABASE_SAMPLES_RETENTION_DAYS: '14',
  SUPABASE_SAMPLES_CACHE_TTL_SEC: '300',
};

test('getSupabaseConfig disables adapter when unset or invalid URL/key', () => {
  assert.equal(isSupabaseSamplesEnabled({}), false);
  assert.equal(
    isSupabaseSamplesEnabled({
      SUPABASE_URL: 'http://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: VALID_KEY,
    }),
    false
  );
  assert.equal(
    isSupabaseSamplesEnabled({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'too-short',
    }),
    false
  );
  const localCfg = getSupabaseConfig({
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_SERVICE_ROLE_KEY: VALID_KEY,
    SUPABASE_SAMPLES_RETENTION_DAYS: '1',
  });
  assert.equal(localCfg.enabled, true);
  assert.equal(localCfg.url, 'http://127.0.0.1:54321');
  assert.equal(localCfg.retentionDays, 3); // clamped min 3

  const prodCfg = getSupabaseConfig(VALID_ENV);
  assert.equal(prodCfg.enabled, true);
  assert.equal(prodCfg.url, 'https://example-project.supabase.co');
  assert.equal(prodCfg.retentionDays, 14);
  assert.equal(prodCfg.cacheTtlMs, 300_000);
});

test('deduplicateSampleRows keeps latest row per conflict key', () => {
  const rows = [
    {
      user_id: 1,
      account_label: '계정1',
      server_name: '데포로쥬',
      character_name: '기사A',
      captured_at: '2026-12-01T10:00:00Z',
      level: 50,
    },
    {
      user_id: 1,
      account_label: '계정1',
      server_name: '데포로쥬',
      character_name: '기사A',
      captured_at: '2026-12-01T10:00:00Z',
      level: 51,
    },
    {
      user_id: 1,
      account_label: '계정1',
      server_name: '데포로쥬',
      character_name: '기사A',
      captured_at: '2026-12-01T10:10:00Z',
      level: 51,
    },
  ];
  const deduped = deduplicateSampleRows(rows);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].level, 51);
});

test('upsertSupabaseProgressSamples sends deduplicated bulk upsert and invalidates read cache', async () => {
  clearSupabaseSamplesCache();
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    if (init.method === 'GET') {
      return new Response(JSON.stringify([{ captured_at: '2026-12-01T10:00:00Z', level: 50 }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 201 });
  };

  // Prime cache
  const firstRead = await fetchSupabaseCharacterSamples(
    VALID_ENV,
    {
      userId: 7,
      characterName: '기사A',
      accountLabel: '계정1',
      serverName: '데포로쥬',
      cutoff: '2026-12-01T00:00:00Z',
    },
    mockFetch
  );
  assert.equal(firstRead.length, 1);
  // Second read hits cache (no extra fetch)
  await fetchSupabaseCharacterSamples(
    VALID_ENV,
    {
      userId: 7,
      characterName: '기사A',
      accountLabel: '계정1',
      serverName: '데포로쥬',
      cutoff: '2026-12-01T00:00:00Z',
    },
    mockFetch
  );
  assert.equal(calls.length, 1);

  // Upsert for user 7 invalidates cache
  const upRes = await upsertSupabaseProgressSamples(
    VALID_ENV,
    [
      {
        user_id: 7,
        account_label: '계정1',
        server_name: '데포로쥬',
        character_name: '기사A',
        captured_at: '2026-12-01T10:00:00Z',
        level: 50,
      },
      {
        user_id: 7,
        account_label: '계정1',
        server_name: '데포로쥬',
        character_name: '기사A',
        captured_at: '2026-12-01T10:00:00Z',
        level: 52,
      },
    ],
    mockFetch
  );
  assert.deepEqual(upRes, { used: true, count: 1 });
  assert.equal(calls[1].init.method, 'POST');
  assert.match(calls[1].url, /\/rest\/v1\/progress_samples_log\?on_conflict=/);
  assert.equal(calls[1].init.headers.apikey, VALID_KEY);
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${VALID_KEY}`);
  assert.equal(calls[1].init.headers.Prefer, 'resolution=merge-duplicates,return=minimal');
  const sentBody = JSON.parse(calls[1].init.body);
  assert.equal(sentBody.length, 1);
  assert.equal(sentBody[0].level, 52);

  // Read after upsert should miss cache and call fetch again
  await fetchSupabaseCharacterSamples(
    VALID_ENV,
    {
      userId: 7,
      characterName: '기사A',
      accountLabel: '계정1',
      serverName: '데포로쥬',
      cutoff: '2026-12-01T00:00:00Z',
    },
    mockFetch
  );
  assert.equal(calls.length, 3);
});

test('fetchSupabaseLocationSamples sanitizes userIds and encodes query safely', async () => {
  clearSupabaseSamplesCache();
  let seenUrl = '';
  const mockFetch = async (url) => {
    seenUrl = url;
    return new Response(JSON.stringify([{ user_id: 2, location: '기란 감옥' }]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const rows = await fetchSupabaseLocationSamples(
    VALID_ENV,
    ['10', 2, 'invalid;drop', -5, 0, 2],
    500,
    mockFetch
  );
  assert.equal(rows.length, 1);
  const parsed = new URL(seenUrl);
  assert.equal(parsed.searchParams.get('user_id'), 'in.(2,10)');
  assert.equal(parsed.searchParams.get('location'), 'neq.');
  assert.equal(parsed.searchParams.get('limit'), '500');
});

test('deleteExpiredSupabaseSamples sends DELETE with lt cutoff and clears cache', async () => {
  clearSupabaseSamplesCache();
  let seenUrl = '';
  let seenMethod = '';
  const mockFetch = async (url, init) => {
    seenUrl = url;
    seenMethod = init.method;
    return new Response(null, { status: 204 });
  };

  const cutoff = '2026-11-20T00:00:00.000Z';
  const res = await deleteExpiredSupabaseSamples(VALID_ENV, cutoff, mockFetch);
  assert.equal(res.used, true);
  assert.equal(res.cutoff, cutoff);
  assert.equal(seenMethod, 'DELETE');
  const parsed = new URL(seenUrl);
  assert.equal(parsed.searchParams.get('captured_at'), `lt.${cutoff}`);
});
