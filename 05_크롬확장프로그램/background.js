import {
  DEFAULT_HOMEPAGE_URL,
  DEFAULT_SYNC_INTERVAL_MIN,
  COLLECT_INTERVAL_MIN,
  normalizeHomepageUrl,
  normalizeSyncIntervalMin,
  parseStructuredItems,
  extractAdena,
  extractProfile,
  extractCharacterList,
  calcEquipEnhanceSum,
  subMeetsCriteria,
  summarizeItemList,
  sha256Hex,
  kstDateKey,
  kstHourBucket,
  classifyWarehouseCapture,
} from './parser.js';

const CHAR_URL = 'https://lineageclassic.plaync.com/ko-kr/my/profile/character';
const ALARM_COLLECT = 'circus_collect_10m';
const ALARM_SYNC = 'circus_sync_server';
const ALARM_BUFF = 'circus_buff_timer';
const STORAGE_KEY = 'circus_collector_state_v1';
const MAX_PENDING_SAMPLES = 120; // up to 20 hours of 10-min samples buffered safely

function defaultState() {
  return {
    config: {
      homepageUrl: DEFAULT_HOMEPAGE_URL,
      uploadToken: '',
      accountLabel: '계정1', // '계정1' | '계정2'
      autoSync: true,
      autoCollect: true,
      localSyncIntervalMin: DEFAULT_SYNC_INTERVAL_MIN,
      remoteSyncIntervalMin: null, // overridden automatically by server sync_interval_min
    },
    buff: {
      minutes: 30,
      running: false,
      endsAt: 0,
      muted: false,
      expired: false,
    },
    capture: {
      profile: null,
      characterList: [],
      equipment: [],
      inventory: null,
      warehouse: null,
      invenAdena: null,
      warehouseAdena: null,
      lastCaptureAt: '',
      lastEndpoint: '',
    },
    pendingSamples: [], // 10-min progress_samples waiting for next batch upload
    dailyBaseline: {}, // { [dateKey||charKey]: { expPercent, totalAdena } }
    hourlyMap: {}, // { [hourBucket||charKey]: { exp_delta, adena_delta, sample_count, lastExp, lastAdena } }
    sentHashes: {
      inventory: '',
      warehouse: '',
      equipment: '',
      subChars: {},
      lastSampleAt: '',
    },
    status: {
      lastSyncAt: '',
      lastSyncOk: null,
      lastSyncMessage: '토큰을 저장하면 연결을 확인합니다.',
      nickname: '',
      lastCollectMessage: 'plaync 캐릭터 페이지를 열면 자동 수집됩니다.',
    },
  };
}

let _syncBusy = false;

async function loadState() {
  const raw = await chrome.storage.local.get(STORAGE_KEY);
  const base = defaultState();
  const saved = raw?.[STORAGE_KEY];
  if (!saved || typeof saved !== 'object') return base;
  return {
    ...base,
    ...saved,
    config: { ...base.config, ...(saved.config || {}) },
    buff: { ...base.buff, ...(saved.buff || {}) },
    capture: { ...base.capture, ...(saved.capture || {}) },
    sentHashes: {
      ...base.sentHashes,
      ...(saved.sentHashes || {}),
      subChars: { ...(saved.sentHashes?.subChars || {}) },
    },
    status: { ...base.status, ...(saved.status || {}) },
    pendingSamples: Array.isArray(saved.pendingSamples) ? saved.pendingSamples : [],
    dailyBaseline: saved.dailyBaseline && typeof saved.dailyBaseline === 'object' ? saved.dailyBaseline : {},
    hourlyMap: saved.hourlyMap && typeof saved.hourlyMap === 'object' ? saved.hourlyMap : {},
  };
}

async function saveState(state) {
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
}

function getEffectiveSyncIntervalMin(config) {
  return (
    normalizeSyncIntervalMin(config?.remoteSyncIntervalMin) ??
    normalizeSyncIntervalMin(config?.localSyncIntervalMin) ??
    DEFAULT_SYNC_INTERVAL_MIN
  );
}

async function rescheduleAlarms(state) {
  // 10-minute PlayNC collection alarm
  await chrome.alarms.clear(ALARM_COLLECT);
  if (state.config.autoCollect) {
    chrome.alarms.create(ALARM_COLLECT, {
      delayInMinutes: COLLECT_INTERVAL_MIN,
      periodInMinutes: COLLECT_INTERVAL_MIN,
    });
  }

  // Server batch sync alarm (follows master remote sync_interval_min!)
  await chrome.alarms.clear(ALARM_SYNC);
  if (state.config.autoSync) {
    const syncMin = getEffectiveSyncIntervalMin(state.config);
    chrome.alarms.create(ALARM_SYNC, {
      delayInMinutes: syncMin,
      periodInMinutes: syncMin,
    });
  }

  // Buff timer alarm
  await chrome.alarms.clear(ALARM_BUFF);
  if (state.buff.running && state.buff.endsAt > Date.now()) {
    chrome.alarms.create(ALARM_BUFF, { when: state.buff.endsAt });
  }
}

async function updateBadge(text, color) {
  try {
    await chrome.action.setBadgeText({ text: text || '' });
    if (color) await chrome.action.setBadgeBackgroundColor({ color });
  } catch {
    // Ignore badge errors
  }
}

async function playBuffAlarmSound() {
  try {
    const existing = await chrome.offscreen.hasDocument();
    if (!existing) {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['AUDIO_PLAYBACK'],
        justification: 'Play short alert chime when buff timer expires.',
      });
    }
    await chrome.runtime.sendMessage({ type: 'PLAY_BUFF_ALARM' });
  } catch {
    // Offscreen audio is best-effort
  }
}

function formatHm(date = new Date()) {
  return date.toTimeString().slice(0, 8);
}

function getTotalAdena(capture) {
  const inv = capture.invenAdena;
  const wh = capture.warehouseAdena;
  const prof = capture.profile?.adena;
  if (inv !== null && wh !== null) return inv + wh;
  if (inv !== null) return inv;
  if (prof !== null && prof !== undefined) return prof + (wh || 0);
  if (wh !== null) return wh;
  return null;
}

function recordTenMinuteSample(state, capturedAtIso) {
  const prof = state.capture.profile;
  if (!prof || !prof.character_name) return;

  const stamp = capturedAtIso || new Date().toISOString();
  const bucket10m = stamp.slice(0, 15); // YYYY-MM-DDTHH:M (groups within 10-min window)
  const charKey = `${state.config.accountLabel}|${prof.server_name}|${prof.character_name}`;
  const totalAdena = getTotalAdena(state.capture);

  const sample = {
    character_name: prof.character_name,
    character_id: prof.character_id || '',
    account_label: state.config.accountLabel || '계정1',
    server_name: prof.server_name || '',
    captured_at: stamp,
    level: prof.level,
    exp_percent: prof.exp_percent,
    total_adena: totalAdena,
    location: prof.location || '',
    is_online: prof.is_online,
  };

  // Deduplicate within same 10-min bucket for the same character
  const existingIdx = state.pendingSamples.findIndex(
    (s) =>
      s.character_name === sample.character_name &&
      s.server_name === sample.server_name &&
      s.account_label === sample.account_label &&
      String(s.captured_at || '').slice(0, 15) === bucket10m
  );
  if (existingIdx >= 0) {
    state.pendingSamples[existingIdx] = sample;
  } else {
    state.pendingSamples.push(sample);
    if (state.pendingSamples.length > MAX_PENDING_SAMPLES) {
      state.pendingSamples = state.pendingSamples.slice(-MAX_PENDING_SAMPLES);
    }
  }

  // Update daily baseline (for today_exp_percent / today_adena_gain)
  const dKey = `${kstDateKey()}||${charKey}`;
  if (!state.dailyBaseline[dKey]) {
    state.dailyBaseline[dKey] = {
      expPercent: prof.exp_percent,
      totalAdena,
    };
    // Keep only recent 14 baseline entries
    const keys = Object.keys(state.dailyBaseline).sort();
    if (keys.length > 14) {
      for (const old of keys.slice(0, keys.length - 14)) delete state.dailyBaseline[old];
    }
  }

  // Update hourly heatmap delta
  const hBucket = kstHourBucket();
  const hKey = `${hBucket}||${charKey}`;
  const prev = state.hourlyMap[hKey];
  if (!prev) {
    state.hourlyMap[hKey] = {
      hour_bucket: hBucket,
      character_name: prof.character_name,
      account_label: state.config.accountLabel || '계정1',
      server_name: prof.server_name || '',
      exp_delta: 0,
      adena_delta: 0,
      sample_count: 1,
      lastExp: prof.exp_percent,
      lastAdena: totalAdena,
    };
    const hKeys = Object.keys(state.hourlyMap).sort();
    if (hKeys.length > 48) {
      for (const old of hKeys.slice(0, hKeys.length - 48)) delete state.hourlyMap[old];
    }
  } else {
    if (prof.exp_percent !== null && prev.lastExp !== null && prof.exp_percent >= prev.lastExp) {
      prev.exp_delta = Number((prev.exp_delta + (prof.exp_percent - prev.lastExp)).toFixed(6));
    }
    if (totalAdena !== null && prev.lastAdena !== null) {
      prev.adena_delta += totalAdena - prev.lastAdena;
    }
    prev.lastExp = prof.exp_percent ?? prev.lastExp;
    prev.lastAdena = totalAdena ?? prev.lastAdena;
    prev.sample_count = Math.min(6, prev.sample_count + 1);
  }
}

async function handlePlayNcCapture(msg) {
  const state = await loadState();
  const { endpoint, url, tabHint, capturedAt, data } = msg;
  const nowIso = capturedAt || new Date().toISOString();

  if (endpoint === '/api/character/list') {
    const chars = extractCharacterList(data);
    if (chars.length > 0) {
      state.capture.characterList = chars;
      state.capture.lastCaptureAt = nowIso;
      state.capture.lastEndpoint = endpoint;
      // Seed profile if not captured yet
      if (!state.capture.profile) {
        const active = chars.find((c) => c.is_active) || chars[0];
        state.capture.profile = { ...active };
        recordTenMinuteSample(state, nowIso);
      }
    }
  } else if (endpoint === '/api/character/profile') {
    const prof = extractProfile(data);
    if (prof) {
      state.capture.profile = { ...(state.capture.profile || {}), ...prof };
      if (prof.adena !== null && state.capture.invenAdena === null) {
        state.capture.invenAdena = prof.adena;
      }
      state.capture.lastCaptureAt = nowIso;
      state.capture.lastEndpoint = endpoint;
      recordTenMinuteSample(state, nowIso);
    }
  } else if (endpoint === '/api/character/equipment') {
    const equip = parseStructuredItems(data, { equipment: true });
    if (equip.length > 0) {
      state.capture.equipment = equip;
      state.capture.lastCaptureAt = nowIso;
      state.capture.lastEndpoint = endpoint;
    }
  } else if (endpoint === '/api/character/warehouse') {
    const kind = classifyWarehouseCapture(url, tabHint, data);
    const items = parseStructuredItems(data, { equipment: false });
    const adena = extractAdena(data);
    if (kind === 'warehouse') {
      state.capture.warehouse = items;
      if (adena !== null) state.capture.warehouseAdena = adena;
    } else {
      state.capture.inventory = items;
      if (adena !== null) state.capture.invenAdena = adena;
    }
    state.capture.lastCaptureAt = nowIso;
    state.capture.lastEndpoint = endpoint;
    if (state.capture.profile) recordTenMinuteSample(state, nowIso);
  }

  const pName = state.capture.profile?.character_name || '캐릭터';
  state.status.lastCollectMessage = `수집됨 (${formatHm()}): ${pName} · 대기 표본 ${state.pendingSamples.length}건`;
  await saveState(state);
  if (!state.buff.expired) await updateBadge('ON', '#16a34a');
}

async function triggerPlayNcCollect({ openIfMissing = false } = {}) {
  const tabs = await chrome.tabs.query({ url: 'https://lineageclassic.plaync.com/*' });
  const target = tabs.find((t) => t.id && !String(t.url || '').toLowerCase().includes('login'));
  if (target?.id) {
    await chrome.tabs.reload(target.id);
    const state = await loadState();
    state.status.lastCollectMessage = `새로고침 수집 요청 (${formatHm()})`;
    await saveState(state);
    return { ok: true, message: '열려 있는 plaync 탭을 새로고침했습니다.' };
  }
  if (openIfMissing) {
    await chrome.tabs.create({ url: CHAR_URL, active: true });
    return { ok: true, message: 'plaync 캐릭터 페이지를 열었습니다. 로그인해 주세요.' };
  }
  const state = await loadState();
  state.status.lastCollectMessage = `대기 (${formatHm()}): plaync 탭이 열려 있지 않음`;
  await saveState(state);
  return { ok: false, message: '열려 있는 plaync 탭이 없습니다. "plaync 열기"로 먼저 로그인해 주세요.' };
}

async function postIngest(baseUrl, token, payload) {
  const res = await fetch(`${baseUrl}/api/ingest`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text().catch(() => '');
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const errMsg = body?.error || text.slice(0, 120) || `HTTP ${res.status}`;
    return { ok: false, error: `HTTP ${res.status}: ${errMsg}`, body: null };
  }
  return { ok: true, error: '', body };
}

async function applyRemoteSyncInterval(state, respBody) {
  const nextMin = normalizeSyncIntervalMin(respBody?.sync_interval_min);
  if (nextMin === null) return false;
  const changed = state.config.remoteSyncIntervalMin !== nextMin;
  state.config.remoteSyncIntervalMin = nextMin;
  if (changed) {
    await rescheduleAlarms(state);
  }
  return changed;
}

async function verifyToken(homepageUrl, token) {
  const cleanUrl = normalizeHomepageUrl(homepageUrl);
  if (!cleanUrl) return { ok: false, message: '올바른 HTTPS 홈페이지 주소를 입력해 주세요.' };
  const cleanTok = String(token || '').trim();
  if (cleanTok.length < 24) {
    return { ok: false, message: '토큰이 너무 짧습니다. 마이페이지의 업로드 토큰을 확인하세요.' };
  }
  try {
    const { ok, error, body } = await postIngest(cleanUrl, cleanTok, {});
    const state = await loadState();
    state.config.homepageUrl = cleanUrl;
    state.config.uploadToken = cleanTok;
    if (!ok) {
      state.status.lastSyncOk = false;
      state.status.lastSyncMessage = `연결 실패: ${error}`;
      await saveState(state);
      await updateBadge('ERR', '#dc2626');
      return { ok: false, message: state.status.lastSyncMessage };
    }
    const changed = await applyRemoteSyncInterval(state, body);
    const effMin = getEffectiveSyncIntervalMin(state.config);
    state.status.nickname = body?.nickname || '확인됨';
    state.status.lastSyncOk = true;
    state.status.lastSyncMessage = `연결 성공 (${state.status.nickname}) · 전송주기 ${effMin}분${changed ? ' 적용' : ''}`;
    await saveState(state);
    await updateBadge('ON', '#16a34a');
    return { ok: true, message: state.status.lastSyncMessage, syncIntervalMin: effMin };
  } catch (err) {
    return { ok: false, message: `네트워크 오류: ${err?.message || err}` };
  }
}

async function syncOnce({ forceFull = false } = {}) {
  if (_syncBusy) return { ok: false, message: '이미 동기화 진행 중입니다.' };
  _syncBusy = true;
  try {
    const state = await loadState();
    const baseUrl = normalizeHomepageUrl(state.config.homepageUrl);
    const token = String(state.config.uploadToken || '').trim();
    if (!baseUrl || token.length < 24) {
      state.status.lastSyncOk = false;
      state.status.lastSyncMessage = '업로드 토큰을 먼저 저장해 주세요.';
      await saveState(state);
      return { ok: false, message: state.status.lastSyncMessage };
    }

    const prof = state.capture.profile;
    if (!prof || !prof.character_name) {
      const msg = '수집된 캐릭터 정보가 없습니다. plaync 캐릭터 페이지에 로그인해 주세요.';
      state.status.lastSyncMessage = msg;
      await saveState(state);
      return { ok: false, message: msg };
    }

    await updateBadge('SYNC', '#d97706');

    const accLabel = state.config.accountLabel === '계정2' ? '계정2' : '계정1';
    const isMain = accLabel === '계정1';
    const totalAdena = getTotalAdena(state.capture);
    const charKey = `${accLabel}|${prof.server_name}|${prof.character_name}`;
    const baseline = state.dailyBaseline[`${kstDateKey()}||${charKey}`];

    const todayExp =
      baseline?.expPercent !== null &&
      baseline?.expPercent !== undefined &&
      prof.exp_percent !== null &&
      prof.exp_percent !== undefined
        ? Number((prof.exp_percent - baseline.expPercent).toFixed(4))
        : null;
    const todayAdena =
      baseline?.totalAdena !== null &&
      baseline?.totalAdena !== undefined &&
      totalAdena !== null
        ? totalAdena - baseline.totalAdena
        : null;

    const equipSnap = state.capture.equipment?.length
      ? summarizeItemList(state.capture.equipment)
      : '';
    const enhSum = calcEquipEnhanceSum(state.capture.equipment);

    const charObj = {
      character_id: prof.character_id || '',
      character_name: prof.character_name,
      account_label: accLabel,
      is_main: isMain,
      server_name: prof.server_name || '',
      guild_name: prof.guild_name || '',
      gender_name: prof.gender_name || '',
      character_class: prof.character_class || '',
      level: prof.level,
      exp_total: prof.exp_total,
      exp_percent: prof.exp_percent,
      inven_adena: state.capture.invenAdena,
      warehouse_adena: state.capture.warehouseAdena,
      total_adena: totalAdena,
      hunt_location: prof.location || '',
      current_location: prof.location || '',
      is_online: prof.is_online,
      login_time: prof.login_time || '',
      logout_time: prof.logout_time || '',
      today_exp_percent: todayExp,
      today_adena_gain: todayAdena,
      monitor_state: prof.is_online === false ? 'disconnected' : 'normal',
      stat_str: prof.stat_str,
      stat_dex: prof.stat_dex,
      stat_int: prof.stat_int,
      stat_con: prof.stat_con,
      stat_wis: prof.stat_wis,
      stat_cha: prof.stat_cha,
      ac: prof.ac,
      mr: prof.mr,
      now_hp: prof.now_hp,
      max_hp: prof.max_hp,
      now_mp: prof.now_mp,
      max_mp: prof.max_mp,
      pk_count: prof.pk_count,
      lawful: prof.lawful,
      align: prof.align || '',
      weight: prof.weight,
      equip_enhance_sum: enhSum,
      equip_snapshot: equipSnap,
      inventory_snapshot: '',
      warehouse_snapshot: '',
    };

    const pendingHashes = {};
    if (Array.isArray(state.capture.inventory)) {
      const snap = summarizeItemList(state.capture.inventory);
      const digest = await sha256Hex(snap);
      if (forceFull || state.sentHashes.inventory !== digest) {
        charObj.inventory_snapshot = snap;
        pendingHashes.inventory = digest;
      }
    }
    if (Array.isArray(state.capture.warehouse)) {
      const snap = summarizeItemList(state.capture.warehouse);
      const digest = await sha256Hex(snap);
      if (forceFull || state.sentHashes.warehouse !== digest) {
        charObj.warehouse_snapshot = snap;
        pendingHashes.warehouse = digest;
      }
    }

    // Sub-characters (filtered & deduplicated by hash)
    const subChars = [];
    const pendingSubHashes = {};
    for (const sc of state.capture.characterList || []) {
      if (!subMeetsCriteria(sc)) continue;
      const subRow = {
        ...sc,
        account_label: accLabel,
      };
      const subKey = `${accLabel}|${sc.character_id || `${sc.server_name}|${sc.character_name}`}`;
      const subHash = await sha256Hex(JSON.stringify(subRow));
      if (forceFull || state.sentHashes.subChars[subKey] !== subHash) {
        subChars.push(subRow);
        pendingSubHashes[subKey] = subHash;
      }
    }

    // Equip history snapshot only when changed
    const equipHistory = [];
    if (equipSnap) {
      const eqDigest = await sha256Hex(equipSnap);
      if (state.sentHashes.equipment !== eqDigest) {
        equipHistory.push({
          character_name: prof.character_name,
          account_label: accLabel,
          server_name: prof.server_name || '',
          character_id: prof.character_id || '',
          snapshot_json: equipSnap,
          enhance_sum: enhSum,
          captured_at: state.capture.lastCaptureAt || new Date().toISOString(),
        });
        pendingHashes.equipment = eqDigest;
      }
    }

    const heatmapRows = Object.values(state.hourlyMap)
      .slice(-24)
      .map((h) => ({
        character_name: h.character_name,
        account_label: h.account_label,
        server_name: h.server_name,
        hour_bucket: h.hour_bucket,
        exp_delta: h.exp_delta,
        adena_delta: h.adena_delta,
        sample_count: h.sample_count,
      }));

    const samplesToSend = state.pendingSamples
      .filter((s) => !state.sentHashes.lastSampleAt || s.captured_at > state.sentHashes.lastSampleAt)
      .slice(-60);

    const payload = {
      characters: [charObj],
      sub_characters: subChars.slice(0, 30),
      daily_summaries: [
        {
          summary_date: kstDateKey(),
          character_name: prof.character_name,
          account_label: accLabel,
          server_name: prof.server_name || '',
          level: prof.level,
          exp_percent: prof.exp_percent,
          today_exp_percent: todayExp,
          total_adena: totalAdena,
          today_adena_gain: todayAdena,
        },
      ],
      heatmap: heatmapRows,
      equip_history: equipHistory,
      progress_samples: samplesToSend,
      captured_at: state.capture.lastCaptureAt || new Date().toISOString(),
    };

    const { ok, error, body } = await postIngest(baseUrl, token, payload);
    const hm = formatHm();
    if (!ok) {
      state.status.lastSyncOk = false;
      state.status.lastSyncMessage = `실패 (${hm}): ${error}`;
      await saveState(state);
      await updateBadge('ERR', '#dc2626');
      return { ok: false, message: state.status.lastSyncMessage };
    }

    // Commit cursors/hashes ONLY after confirmed server success
    if (pendingHashes.inventory) state.sentHashes.inventory = pendingHashes.inventory;
    if (pendingHashes.warehouse) state.sentHashes.warehouse = pendingHashes.warehouse;
    if (pendingHashes.equipment) state.sentHashes.equipment = pendingHashes.equipment;
    Object.assign(state.sentHashes.subChars, pendingSubHashes);
    if (samplesToSend.length > 0) {
      const latestSent = samplesToSend[samplesToSend.length - 1].captured_at;
      state.sentHashes.lastSampleAt = latestSent;
      state.pendingSamples = state.pendingSamples.filter((s) => s.captured_at > latestSent);
    }

    const intervalChanged = await applyRemoteSyncInterval(state, body);
    const effMin = getEffectiveSyncIntervalMin(state.config);
    const expTxt = prof.exp_percent !== null && prof.exp_percent !== undefined ? ` ${prof.exp_percent}%` : '';
    const note = intervalChanged ? ` · 주기 ${effMin}분 적용` : '';
    state.status.nickname = body?.nickname || state.status.nickname;
    state.status.lastSyncAt = new Date().toISOString();
    state.status.lastSyncOk = true;
    state.status.lastSyncMessage = `성공 (${hm}): ${prof.character_name}${expTxt} · 표본 ${samplesToSend.length}건${note}`;
    await saveState(state);
    await updateBadge('ON', '#16a34a');
    return { ok: true, message: state.status.lastSyncMessage, syncIntervalMin: effMin };
  } catch (err) {
    const state = await loadState();
    state.status.lastSyncOk = false;
    state.status.lastSyncMessage = `실패 (${formatHm()}): ${err?.message || err}`;
    await saveState(state);
    await updateBadge('ERR', '#dc2626');
    return { ok: false, message: state.status.lastSyncMessage };
  } finally {
    _syncBusy = false;
  }
}

// --- Lifecycle & Alarms ---
chrome.runtime.onInstalled.addListener(async () => {
  const state = await loadState();
  await saveState(state);
  await rescheduleAlarms(state);
});

chrome.runtime.onStartup.addListener(async () => {
  const state = await loadState();
  await rescheduleAlarms(state);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_COLLECT) {
    await triggerPlayNcCollect({ openIfMissing: false });
    return;
  }
  if (alarm.name === ALARM_SYNC) {
    const state = await loadState();
    if (state.config.autoSync && state.config.uploadToken.length >= 24 && state.capture.profile) {
      await syncOnce();
    }
    return;
  }
  if (alarm.name === ALARM_BUFF) {
    const state = await loadState();
    state.buff.running = false;
    state.buff.endsAt = 0;
    state.buff.expired = true;
    await saveState(state);
    await updateBadge('BUFF', '#dc2626');
    try {
      await chrome.notifications.create('circus_buff_done', {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: '린클 서커스단 · 버프 시간 만료',
        message: `설정한 ${state.buff.minutes}분 버프 타이머가 완료되었습니다.`,
        priority: 2,
      });
    } catch {
      // Notifications may be disabled by user
    }
    if (!state.buff.muted) {
      await playBuffAlarmSound();
    }
  }
});

// --- Message Router ---
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (!msg || !msg.type) {
      sendResponse({ ok: false });
      return;
    }

    if (msg.type === 'PLAYNC_API_CAPTURE') {
      await handlePlayNcCapture(msg);
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'GET_STATE') {
      const state = await loadState();
      sendResponse({
        ok: true,
        state: {
          ...state,
          effectiveSyncIntervalMin: getEffectiveSyncIntervalMin(state.config),
          totalAdena: getTotalAdena(state.capture),
          hasToken: state.config.uploadToken.length >= 24,
        },
      });
      return;
    }

    if (msg.type === 'SAVE_CONFIG') {
      const state = await loadState();
      if (msg.accountLabel === '계정1' || msg.accountLabel === '계정2') {
        state.config.accountLabel = msg.accountLabel;
      }
      if (typeof msg.autoSync === 'boolean') state.config.autoSync = msg.autoSync;
      if (typeof msg.autoCollect === 'boolean') state.config.autoCollect = msg.autoCollect;
      if (msg.homepageUrl !== undefined) {
        const clean = normalizeHomepageUrl(msg.homepageUrl);
        if (!clean) {
          sendResponse({ ok: false, message: '올바른 HTTPS 주소를 입력해 주세요.' });
          return;
        }
        state.config.homepageUrl = clean;
      }
      await saveState(state);
      await rescheduleAlarms(state);
      sendResponse({
        ok: true,
        effectiveSyncIntervalMin: getEffectiveSyncIntervalMin(state.config),
      });
      return;
    }

    if (msg.type === 'VERIFY_AND_SAVE_TOKEN') {
      const res = await verifyToken(msg.homepageUrl, msg.token);
      sendResponse(res);
      return;
    }

    if (msg.type === 'SYNC_NOW') {
      const res = await syncOnce({ forceFull: Boolean(msg.forceFull) });
      sendResponse(res);
      return;
    }

    if (msg.type === 'COLLECT_NOW') {
      const res = await triggerPlayNcCollect({ openIfMissing: Boolean(msg.openIfMissing) });
      sendResponse(res);
      return;
    }

    if (msg.type === 'BUFF_START') {
      const state = await loadState();
      const mins = Math.max(1, Math.min(240, Number.parseInt(String(msg.minutes || 30), 10) || 30));
      state.buff.minutes = mins;
      state.buff.running = true;
      state.buff.expired = false;
      state.buff.endsAt = Date.now() + mins * 60_000;
      await saveState(state);
      await rescheduleAlarms(state);
      await updateBadge(`${mins}m`, '#d97706');
      sendResponse({ ok: true, buff: state.buff });
      return;
    }

    if (msg.type === 'BUFF_STOP') {
      const state = await loadState();
      state.buff.running = false;
      state.buff.endsAt = 0;
      state.buff.expired = false;
      await saveState(state);
      await rescheduleAlarms(state);
      await updateBadge(state.capture.profile ? 'ON' : '', '#16a34a');
      sendResponse({ ok: true, buff: state.buff });
      return;
    }

    if (msg.type === 'BUFF_TOGGLE_MUTE') {
      const state = await loadState();
      state.buff.muted = !state.buff.muted;
      await saveState(state);
      sendResponse({ ok: true, muted: state.buff.muted });
      return;
    }

    if (msg.type === 'EXPORT_BACKUP') {
      const state = await loadState();
      // Never include uploadToken in exported backup JSON
      const safeBackup = {
        exportedAt: new Date().toISOString(),
        accountLabel: state.config.accountLabel,
        homepageUrl: state.config.homepageUrl,
        effectiveSyncIntervalMin: getEffectiveSyncIntervalMin(state.config),
        capture: state.capture,
        pendingSamples: state.pendingSamples,
        hourlyMap: state.hourlyMap,
        status: state.status,
      };
      sendResponse({ ok: true, data: safeBackup });
      return;
    }

    sendResponse({ ok: false });
  })();
  return true;
});
