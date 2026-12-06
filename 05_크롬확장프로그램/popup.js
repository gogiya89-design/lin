const $ = (id) => document.getElementById(id);

let currentState = null;
let toastTimer = null;
let countdownTimer = null;

function showToast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg || '';
  if (toastTimer) clearTimeout(toastTimer);
  if (msg) {
    toastTimer = setTimeout(() => {
      el.textContent = '';
    }, 3500);
  }
}

function sendMsg(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, message: chrome.runtime.lastError.message });
        return;
      }
      resolve(resp || { ok: false });
    });
  });
}

function formatNumber(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '-';
  return Number(n).toLocaleString('ko-KR');
}

function updateBuffCountdown() {
  const buff = currentState?.buff;
  const remainEl = $('buffRemain');
  const toggleBtn = $('buffToggleBtn');
  const minInput = $('buffMinutes');
  const muteBtn = $('buffMuteBtn');
  if (!buff || !remainEl || !toggleBtn) return;

  muteBtn.textContent = buff.muted ? '알람 OFF' : '알람 ON';

  if (buff.running && buff.endsAt > Date.now()) {
    const leftSec = Math.max(0, Math.ceil((buff.endsAt - Date.now()) / 1000));
    const mm = String(Math.floor(leftSec / 60)).padStart(2, '0');
    const ss = String(leftSec % 60).padStart(2, '0');
    remainEl.textContent = `${mm}:${ss}`;
    remainEl.classList.remove('timer-expired');
    toggleBtn.textContent = '■ 정지';
    toggleBtn.className = 'btn btn-red';
    minInput.disabled = true;
  } else if (buff.expired) {
    remainEl.textContent = '만료됨!';
    remainEl.classList.add('timer-expired');
    toggleBtn.textContent = '▶ 시작';
    toggleBtn.className = 'btn btn-green';
    minInput.disabled = false;
  } else {
    remainEl.textContent = '--:--';
    remainEl.classList.remove('timer-expired');
    toggleBtn.textContent = '▶ 시작';
    toggleBtn.className = 'btn btn-green';
    minInput.disabled = false;
  }
}

function renderState(st) {
  currentState = st;
  const cfg = st.config || {};
  const effMin = st.effectiveSyncIntervalMin || 30;
  const isRemote = cfg.remoteSyncIntervalMin !== null && cfg.remoteSyncIntervalMin !== undefined;

  // Account switcher
  $('accBtn1').classList.toggle('active', cfg.accountLabel !== '계정2');
  $('accBtn2').classList.toggle('active', cfg.accountLabel === '계정2');

  // Token & URL (only fill if user isn't currently editing)
  if (document.activeElement !== $('tokenInput')) {
    $('tokenInput').value = cfg.uploadToken || '';
  }
  if (document.activeElement !== $('urlInput')) {
    $('urlInput').value = cfg.homepageUrl || 'https://lin.pierrot.workers.dev';
  }

  $('autoSyncChk').checked = Boolean(cfg.autoSync);
  $('autoSyncLabel').textContent = `${effMin}분마다 자동 sync${isRemote ? ' (서버)' : ''}`;
  $('intervalSourceHint').textContent = isRemote
    ? `현재 마스터 서버 주기 ${effMin}분이 적용 중입니다. (로컬 수집은 10분 유지)`
    : `기본 ${effMin}분 묶음 전송 중이며, 서버 응답 시 마스터 설정 주기로 자동 동기화됩니다.`;

  const syncEl = $('syncStatus');
  syncEl.textContent = st.status?.lastSyncMessage || '';
  syncEl.className = 'status-line';
  if (st.status?.lastSyncOk === true) syncEl.classList.add('status-ok');
  else if (st.status?.lastSyncOk === false) syncEl.classList.add('status-err');

  // Buff timer
  if (document.activeElement !== $('buffMinutes') && st.buff?.minutes) {
    $('buffMinutes').value = st.buff.minutes;
  }
  updateBuffCountdown();

  // PlayNC capture summary
  $('autoCollectChk').checked = Boolean(cfg.autoCollect);
  const prof = st.capture?.profile;
  if (prof?.character_name) {
    $('valChar').textContent = prof.server_name
      ? `${prof.character_name} (${prof.server_name})`
      : prof.character_name;
    const lvTxt = prof.level !== null && prof.level !== undefined ? `Lv.${prof.level}` : '-';
    const expTxt =
      prof.exp_percent !== null && prof.exp_percent !== undefined ? ` ${prof.exp_percent}%` : '';
    $('valLvExp').textContent = `${lvTxt}${expTxt}`;
    $('valAdena').textContent = formatNumber(st.totalAdena);
    const pendingCnt = Array.isArray(st.pendingSamples) ? st.pendingSamples.length : 0;
    const locTxt = prof.location || '위치 미확인';
    $('valLoc').textContent = `${locTxt} · ${pendingCnt}건`;
  } else {
    $('valChar').textContent = '미수집';
    $('valLvExp').textContent = '-';
    $('valAdena').textContent = '-';
    $('valLoc').textContent = `대기 ${st.pendingSamples?.length || 0}건`;
  }

  $('collectStatus').textContent = st.status?.lastCollectMessage || '';
}

async function refreshState() {
  const res = await sendMsg({ type: 'GET_STATE' });
  if (res?.ok && res.state) {
    renderState(res.state);
  }
}

async function requestOriginPermissionIfNeeded(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.origin === 'https://lin.pierrot.workers.dev') return true;
    const pattern = `${u.origin}/*`;
    const has = await chrome.permissions.contains({ origins: [pattern] });
    if (has) return true;
    return await chrome.permissions.request({ origins: [pattern] });
  } catch {
    return false;
  }
}

// --- Event bindings ---
$('openHomeBtn').addEventListener('click', () => {
  const url = currentState?.config?.homepageUrl || 'https://lin.pierrot.workers.dev';
  chrome.tabs.create({ url });
});

$('openPlayNcBtn').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://lineageclassic.plaync.com/ko-kr/my/profile/character' });
});

for (const btnId of ['accBtn1', 'accBtn2']) {
  $(btnId).addEventListener('click', async (e) => {
    const label = e.currentTarget.getAttribute('data-acc');
    const res = await sendMsg({ type: 'SAVE_CONFIG', accountLabel: label });
    if (res.ok) {
      showToast(`${label}로 설정했습니다.`);
      await refreshState();
    }
  });
}

$('saveTokenBtn').addEventListener('click', async () => {
  const btn = $('saveTokenBtn');
  const token = $('tokenInput').value.trim();
  const homepageUrl = $('urlInput').value.trim() || 'https://lin.pierrot.workers.dev';
  btn.disabled = true;
  $('syncStatus').textContent = '연결 확인 중...';
  $('syncStatus').className = 'status-line status-warn';
  try {
    const granted = await requestOriginPermissionIfNeeded(homepageUrl);
    if (!granted) {
      showToast('홈페이지 도메인 접근 권한이 필요합니다.');
      return;
    }
    const res = await sendMsg({ type: 'VERIFY_AND_SAVE_TOKEN', homepageUrl, token });
    showToast(res.ok ? '토큰 저장 및 연결 완료!' : '연결 실패');
    await refreshState();
  } finally {
    btn.disabled = false;
  }
});

$('saveUrlBtn').addEventListener('click', async () => {
  const homepageUrl = $('urlInput').value.trim();
  const granted = await requestOriginPermissionIfNeeded(homepageUrl);
  if (!granted) {
    showToast('올바른 HTTPS 주소와 도메인 권한을 허용해 주세요.');
    return;
  }
  const res = await sendMsg({ type: 'SAVE_CONFIG', homepageUrl });
  showToast(res.ok ? '홈페이지 주소를 변경했습니다.' : res.message || '변경 실패');
  await refreshState();
});

$('autoSyncChk').addEventListener('change', async (e) => {
  const autoSync = Boolean(e.target.checked);
  await sendMsg({ type: 'SAVE_CONFIG', autoSync });
  const effMin = currentState?.effectiveSyncIntervalMin || 30;
  showToast(autoSync ? `${effMin}분마다 자동 sync 켜짐` : '자동 sync 꺼짐');
  await refreshState();
});

$('autoCollectChk').addEventListener('change', async (e) => {
  const autoCollect = Boolean(e.target.checked);
  await sendMsg({ type: 'SAVE_CONFIG', autoCollect });
  showToast(autoCollect ? '10분 자동 수집 켜짐' : '자동 수집 꺼짐');
  await refreshState();
});

$('syncNowBtn').addEventListener('click', async () => {
  const btn = $('syncNowBtn');
  btn.disabled = true;
  $('syncStatus').textContent = '홈페이지 전송 중...';
  $('syncStatus').className = 'status-line status-warn';
  try {
    const res = await sendMsg({ type: 'SYNC_NOW', forceFull: true });
    showToast(res.ok ? '동기화 완료!' : res.message || '동기화 실패');
    await refreshState();
  } finally {
    btn.disabled = false;
  }
});

$('collectNowBtn').addEventListener('click', async () => {
  const btn = $('collectNowBtn');
  btn.disabled = true;
  try {
    const res = await sendMsg({ type: 'COLLECT_NOW', openIfMissing: true });
    showToast(res.message || '수집 요청 완료');
    setTimeout(refreshState, 1500);
  } finally {
    btn.disabled = false;
  }
});

$('buffToggleBtn').addEventListener('click', async () => {
  if (currentState?.buff?.running && currentState.buff.endsAt > Date.now()) {
    await sendMsg({ type: 'BUFF_STOP' });
    showToast('버프 타이머 정지');
  } else {
    const minutes = Number.parseInt($('buffMinutes').value, 10) || 30;
    await sendMsg({ type: 'BUFF_START', minutes });
    showToast(`버프 타이머 ${minutes}분 시작`);
  }
  await refreshState();
});

$('buffMuteBtn').addEventListener('click', async () => {
  const res = await sendMsg({ type: 'BUFF_TOGGLE_MUTE' });
  if (res.ok) {
    showToast(res.muted ? '알람 소리 꺼짐' : '알람 소리 켜짐');
    await refreshState();
  }
});

$('exportBtn').addEventListener('click', async () => {
  const res = await sendMsg({ type: 'EXPORT_BACKUP' });
  if (!res?.ok || !res.data) {
    showToast('백업 데이터를 불러오지 못했습니다.');
    return;
  }
  const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `circus-collector-backup-${stamp}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('JSON 백업 저장 완료 (토큰 제외)');
});

// Init & live countdown tick
refreshState();
countdownTimer = setInterval(updateBuffCountdown, 1000);
window.addEventListener('unload', () => {
  if (countdownTimer) clearInterval(countdownTimer);
});
