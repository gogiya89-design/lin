(() => {
  'use strict';

  const DAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'];
  const GROUPS = ['카파탐', '메인탐', '드레·이프탐', '오만 보스', '커스텀'];
  const SOUND_LABELS = {
    chime: '맑은 종',
    digital: '전자 알림',
    urgent: '긴급 경보',
    mute: '무음',
  };
  const MONITOR_EVENT_META = [
    { key: 'redblood', icon: '🩸', label: '적혈 감지', desc: '적혈 이미지 감지 시', defCd: 30, options: [20, 30, 60, 120, 300] },
    { key: 'monster', icon: '👹', label: '선공몹 감지', desc: '선공몹 기준 마릿수 이상', defCd: 60, options: [30, 60, 120, 180, 300] },
    { key: 'hp', icon: '❤️', label: 'HP 위험', desc: '잦을 수 있음 · 120초 권장', defCd: 120, options: [60, 120, 180, 300, 600], noisy: true },
    { key: 'mp', icon: '💧', label: 'MP 가득 참', desc: '잦을 수 있음 · 120초 권장', defCd: 120, options: [60, 120, 180, 300, 600], noisy: true },
    { key: 'pet', icon: '🐾', label: '펫 HP 위험', desc: '잦을 수 있음 · 120초 권장', defCd: 120, options: [60, 120, 180, 300, 600], noisy: true },
    { key: 'disconnect', icon: '🔌', label: '감시 연결 끊김', desc: '창 닫힘·캡처 불가 시', defCd: 180, options: [60, 120, 180, 300, 600] },
  ];
  const fmtCd = (sec) => (sec >= 60 ? `${Math.round(sec / 60)}분` : `${sec}초`);

  const state = {
    initialized: false,
    loaded: false,
    subTab: 'quick', // 'quick' | 'schedule' | 'settings'
    _pendingSubTab: null,
    timers: [],
    prefs: {
      channels: { discord: false, telegram: false, pc: true, web: false },
      events: { boss_alarm: true, level_up: false, equip_change: false, wallet_surge: false, sync_stale: false },
      format: { prefix: '[서커스단]', include_group: true, include_location: true, include_remaining: true, include_time: true, sound: 'chime' },
    },
    catalog: [],
    hasDiscord: false,
    hasTelegram: false,
    configChangedAt: null,
    configNextChangeAt: null,
    configMasked: { discordWebhook: '', telegramBotToken: '' },
    rawTelegramChatId: '',
    // Quick simplified alarm selections (time + one-line memo)
    quickHours: new Set(),
    quickMinute: 0,
    quickMemo: '',
    // Builder selections
    selectedHours: new Set(),
    selectedBosses: new Set(),
    selectedDays: new Set([0, 1, 2, 3, 4, 5, 6]),
    builderMinute: 0,
    builderGroup: '커스텀',
    builderLeadMin: 5,
    builderRandom: false,
    builderEndHour: 24,
    builderNote: '',
    // List filters
    filterGroup: 'all',
    filterHour: 'all',
    filterOnlyEnabled: false,
    filterQuery: '',
    // Save-batch & anti-spam state
    dirty: false,
    savedTimersSnapshot: [],
    busy: false,
    // Browser alarm ticker dedup (only fires if prefs.channels.web === true)
    firedKeys: new Set(),
    tickTimer: null,
    statusMsg: '',
    statusType: 'info',
  };

  const pad2 = (n) => String(n).padStart(2, '0');
  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  async function api(url, opts = {}) {
    if (window.__CIRCUS_GUEST_PREVIEW && typeof window.__CIRCUS_PREVIEW_API === 'function') {
      return window.__CIRCUS_PREVIEW_API(url, opts);
    }
    const res = await fetch(url, {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.headers || {}),
      },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `요청 실패 (HTTP ${res.status})`);
    return data;
  }

  function setStatus(msg, type = 'info') {
    state.statusMsg = msg;
    state.statusType = type;
    const el = document.getElementById('bossStatusBanner');
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.className = `notice-banner ${type}`;
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function playSound(kind) {
    if (!kind || kind === 'mute') return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const beep = (freq, start, dur, type = 'sine', gainVal = 0.14) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now + start);
        g.gain.setValueAtTime(0.001, now + start);
        g.gain.exponentialRampToValueAtTime(gainVal, now + start + 0.015);
        g.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now + start);
        osc.stop(now + start + dur + 0.02);
      };
      if (kind === 'chime') {
        beep(880, 0, 0.35, 'sine', 0.14);
        beep(1318.5, 0.16, 0.45, 'sine', 0.12);
      } else if (kind === 'digital') {
        beep(1046, 0, 0.12, 'square', 0.08);
        beep(1046, 0.18, 0.12, 'square', 0.08);
        beep(1396, 0.36, 0.22, 'square', 0.08);
      } else if (kind === 'urgent') {
        for (let i = 0; i < 3; i++) {
          beep(920, i * 0.24, 0.11, 'sawtooth', 0.09);
          beep(680, i * 0.24 + 0.11, 0.11, 'sawtooth', 0.09);
        }
      }
      setTimeout(() => { try { ctx.close(); } catch {} }, 1200);
    } catch {}
  }

  function getKstNow() {
    const ms = Date.now() + 9 * 60 * 60 * 1000;
    const d = new Date(ms);
    return {
      dateKey: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
      day: d.getUTCDay(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
      totalMin: d.getUTCHours() * 60 + d.getUTCMinutes(),
    };
  }

  function formatTimeRange(it) {
    const start = `${pad2(it.hour)}:${pad2(it.minute || 0)}`;
    if (it.isRandomWindow && it.endHour != null) {
      return `${start}~${pad2(it.endHour)}:${pad2(it.endMinute || 0)} 랜덤`;
    }
    return start;
  }

  function computeNextWave() {
    const enabled = state.timers.filter((t) => t.enabled);
    if (!enabled.length) return null;
    const now = getKstNow();
    const nowSec = now.totalMin * 60 + now.second;
    let bestDiff = Infinity;
    let bestItems = [];
    for (let offsetDay = 0; offsetDay <= 7; offsetDay++) {
      const checkDay = (now.day + offsetDay) % 7;
      for (const it of enabled) {
        const days = Array.isArray(it.days) && it.days.length ? it.days : [0, 1, 2, 3, 4, 5, 6];
        if (!days.includes(checkDay)) continue;
        const targetSec = offsetDay * 86400 + it.hour * 3600 + (it.minute || 0) * 60;
        const diff = targetSec - nowSec;
        if (diff <= 0) continue;
        if (diff < bestDiff) {
          bestDiff = diff;
          bestItems = [it];
        } else if (diff === bestDiff) {
          bestItems.push(it);
        }
      }
      if (bestItems.length) break;
    }
    if (!bestItems.length) return null;
    const hrs = Math.floor(bestDiff / 3600);
    const mins = Math.floor((bestDiff % 3600) / 60);
    const secs = bestDiff % 60;
    return {
      items: bestItems,
      diffText: hrs > 0 ? `${hrs}시간 ${pad2(mins)}분 ${pad2(secs)}초` : `${mins}분 ${pad2(secs)}초`,
      timeText: formatTimeRange(bestItems[0]),
    };
  }

  function buildPreviewMessage(fmt) {
    const headParts = [];
    if (fmt.prefix && fmt.prefix.trim()) headParts.push(fmt.prefix.trim());
    headParts.push('보스타임 알림');
    if (fmt.include_remaining) headParts.push('(5분 전)');
    const lines = [`🔔 ${headParts.join(' ')}`];
    if (fmt.include_time) lines.push('⏰ 예정 시각: 21:00');
    const sample1 = '카스파';
    const sample2 = fmt.include_location ? '네크로맨서 (본던 6층 법진)' : '네크로맨서';
    lines.push(fmt.include_group ? `• [카파탐] ${sample1}, ${sample2}` : `• ${sample1}, ${sample2}`);
    return lines.join('\n');
  }

  function ensureTicker() {
    if (state.tickTimer) return;
    state.tickTimer = setInterval(() => {
      // Update countdown label if visible
      const cdEl = document.getElementById('bossNextCountdown');
      if (cdEl && state.loaded) {
        const next = computeNextWave();
        cdEl.textContent = next
          ? `${next.timeText} · ${next.diffText} 남음 (${next.items.map((x) => x.boss).slice(0, 4).join(', ')}${next.items.length > 4 ? ` 외 ${next.items.length - 4}종` : ''})`
          : '활성화된 알람 일정이 없습니다.';
      }
      // Browser alarm ONLY runs if user explicitly enabled prefs.channels.web
      if (!state.loaded || !state.prefs.channels.web || !state.prefs.events.boss_alarm) return;
      const now = getKstNow();
      const due = [];
      for (const it of state.timers) {
        if (!it.enabled) continue;
        const spawnMin = it.hour * 60 + (it.minute || 0);
        let trig = spawnMin - (it.leadMin ?? 5);
        let checkDay = now.day;
        if (trig < 0) {
          trig += 1440;
          checkDay = (now.day + 1) % 7;
        }
        if (trig !== now.totalMin) continue;
        const days = Array.isArray(it.days) && it.days.length ? it.days : [0, 1, 2, 3, 4, 5, 6];
        if (!days.includes(checkDay)) continue;
        due.push(it);
      }
      if (!due.length) return;
      const fireKey = `${now.dateKey}_${pad2(now.hour)}:${pad2(now.minute)}`;
      if (state.firedKeys.has(fireKey)) return;
      state.firedKeys.add(fireKey);
      if (state.firedKeys.size > 50) state.firedKeys.clear();

      playSound(state.prefs.format.sound);
      const names = due.map((d) => d.boss).join(', ');
      const title = `${state.prefs.format.prefix ? state.prefs.format.prefix + ' ' : ''}알람 알림`;
      const body = `${formatTimeRange(due[0])} · ${names}`;
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try { new Notification(title, { body }); } catch {}
      }
      setStatus(`🔔 ${body}`, 'info');
    }, 1000);
  }

  async function loadData(silent = false) {
    try {
      const [bossRes, cfgRes] = await Promise.all([
        api('/api/boss-timers'),
        api('/api/notifications/config'),
      ]);
      state.timers = bossRes.timers || [];
      state.savedTimersSnapshot = JSON.parse(JSON.stringify(state.timers));
      state.dirty = false;
      state.prefs = bossRes.prefs || state.prefs;
      state.catalog = bossRes.catalog || [];
      state.hasDiscord = Boolean(cfgRes.hasDiscord);
      state.hasTelegram = Boolean(cfgRes.hasTelegram);
      state.configChangedAt = cfgRes.changedAt || null;
      state.configNextChangeAt = cfgRes.nextChangeAt || null;
      state.configMasked = cfgRes.masked || { discordWebhook: '', telegramBotToken: '' };
      state.rawTelegramChatId = cfgRes.config?.telegramChatId || '';
      state.loaded = true;
      ensureTicker();
      if (!silent) render();
    } catch (err) {
      if (!silent) {
        render();
        setStatus(err.message || '알람 설정 정보를 불러오지 못했습니다.', 'error');
      }
    }
  }

  function markDirty(note) {
    state.dirty = JSON.stringify(state.timers) !== JSON.stringify(state.savedTimersSnapshot);
    render();
    if (note) setStatus(note, 'info');
  }

  async function runBusy(fn) {
    if (state.busy) return;
    state.busy = true;
    render();
    try {
      await fn();
    } finally {
      state.busy = false;
      render();
    }
  }

  async function persistTimers(successMsg) {
    await runBusy(async () => {
      try {
        const res = await api('/api/boss-timers', {
          method: 'PUT',
          body: JSON.stringify({ timers: state.timers }),
        });
        state.timers = res.timers || state.timers;
        state.savedTimersSnapshot = JSON.parse(JSON.stringify(state.timers));
        state.dirty = false;
        if (successMsg) setStatus(successMsg, 'success');
      } catch (err) {
        if (window.__CIRCUS_GUEST_PREVIEW) {
          state.timers = JSON.parse(JSON.stringify(state.savedTimersSnapshot));
        }
        setStatus(err.message, 'error');
      }
    });
  }

  async function persistPrefs(nextPrefs, successMsg) {
    await runBusy(async () => {
      try {
        const res = await api('/api/notifications/prefs', {
          method: 'PUT',
          body: JSON.stringify({ prefs: nextPrefs }),
        });
        state.prefs = res.prefs || nextPrefs;
        if (successMsg) setStatus(successMsg, 'success');
      } catch (err) {
        setStatus(err.message, 'error');
      }
    });
  }

  function channelBadgesHtml() {
    const ch = state.prefs.channels;
    const item = (label, on, note = '') =>
      `<span style="display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:6px;font-size:11px;font-weight:600;border:1px solid ${on ? 'var(--green-text)' : 'var(--border)'};color:${on ? 'var(--green-text)' : 'var(--muted)'};background:var(--surface-alt);">${on ? '●' : '○'} ${esc(label)}${note ? ` <small style="font-weight:400;opacity:.8">${esc(note)}</small>` : ''}</span>`;
    return [
      item('PC 프로그램', ch.pc),
      item('Discord', ch.discord, state.hasDiscord ? '' : '미등록'),
      item('Telegram', ch.telegram, state.hasTelegram ? '' : '미등록'),
      item('홈페이지 알림', ch.web, ch.web ? '' : '기본 꺼짐'),
    ].join('');
  }

  function getFilteredTimers() {
    const q = state.filterQuery.trim().toLowerCase();
    return state.timers.filter((t) => {
      if (state.filterGroup !== 'all' && t.group !== state.filterGroup) return false;
      if (state.filterHour !== 'all' && Number(state.filterHour) !== t.hour) return false;
      if (state.filterOnlyEnabled && !t.enabled) return false;
      if (q && !t.boss.toLowerCase().includes(q) && !(t.note || '').toLowerCase().includes(q) && !t.group.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderQuickTab() {
    const hourButtons = Array.from({ length: 24 }, (_, h) => {
      const sel = state.quickHours.has(h);
      return `<button type="button" class="btn btn-sm ${sel ? 'btn-primary' : 'btn-secondary'}" data-quick-hour="${h}" style="min-width:46px;min-height:36px;padding:6px 7px;font-size:12px;">${pad2(h)}시</button>`;
    }).join('');

    const minPresetButtons = [0, 10, 20, 30, 40, 50].map((m) => {
      const sel = Number(state.quickMinute) === m;
      return `<button type="button" class="btn btn-sm ${sel ? 'btn-primary' : 'btn-secondary'}" data-quick-min="${m}" style="min-height:36px;padding:6px 9px;font-size:12px;">${pad2(m)}분</button>`;
    }).join('');

    const customTimers = state.timers
      .filter((t) => t.group === '커스텀')
      .slice()
      .sort((a, b) => a.hour - b.hour || (a.minute || 0) - (b.minute || 0) || a.boss.localeCompare(b.boss, 'ko'));
    const activeCustomCount = customTimers.filter((t) => t.enabled).length;

    const listHtml = customTimers.length
      ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,250px),1fr));gap:8px;">
          ${customTimers.map((it) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;border-radius:8px;border:1px solid ${it.enabled ? 'var(--border)' : 'transparent'};background:${it.enabled ? 'var(--bg)' : 'var(--surface-alt)'};opacity:${it.enabled ? '1' : '0.58'};">
              <label style="display:flex;align-items:center;gap:9px;cursor:pointer;flex:1;min-width:0;">
                <input type="checkbox" data-quick-toggle="${esc(it.id)}" ${it.enabled ? 'checked' : ''} />
                <span style="min-width:0;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">
                  <span class="mono" style="font-size:14px;font-weight:700;color:var(--accent-text);flex:none;">${pad2(it.hour)}:${pad2(it.minute || 0)}</span>
                  <span style="font-size:13px;font-weight:600;word-break:break-word;">${esc(it.boss)}</span>
                </span>
              </label>
              <button type="button" class="btn btn-secondary btn-sm" data-quick-del="${esc(it.id)}" title="삭제" style="padding:2px 8px;font-size:11px;flex:none;">✕</button>
            </div>
          `).join('')}
        </div>`
      : '<div class="empty-state" style="padding:24px 0;">등록된 한줄메모 알람이 없습니다. 위에서 시간과 한줄메모를 입력해 등록해 보세요.</div>';

    return `
      <div class="panel" style="margin-bottom:16px;">
        <div style="margin-bottom:12px;">
          <h3 style="margin:0;font-size:16px;">⏰ 간편 알람 등록</h3>
          <p class="section-sub" style="margin:3px 0 0;font-size:12px;">알림 받을 시간과 본인이 확인할 한줄메모만 조합해 바로 등록·저장합니다.</p>
        </div>

        <div style="margin-bottom:14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
            <strong style="font-size:12px;">1) 시간 선택 (${state.quickHours.size}개 선택됨)</strong>
            <div style="display:flex;gap:4px;flex-wrap:wrap;">
              <button type="button" class="btn btn-secondary btn-sm" data-quick-preset="all" style="font-size:11px;padding:2px 8px;">전체(24h)</button>
              <button type="button" class="btn btn-secondary btn-sm" data-quick-preset="even" style="font-size:11px;padding:2px 8px;">짝수시</button>
              <button type="button" class="btn btn-secondary btn-sm" data-quick-preset="odd" style="font-size:11px;padding:2px 8px;">홀수시</button>
              <button type="button" class="btn btn-secondary btn-sm" data-quick-preset="clear" style="font-size:11px;padding:2px 8px;">해제</button>
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:10px;">${hourButtons}</div>

          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="font-size:12px;font-weight:600;">분 선택:</span>
            <div style="display:flex;gap:4px;flex-wrap:wrap;">${minPresetButtons}</div>
            <div style="display:inline-flex;align-items:center;gap:4px;">
              <input id="quickAlarmMinute" class="input mono" type="number" min="0" max="59" value="${state.quickMinute}" style="width:68px;min-height:30px;padding:4px 8px;font-size:12px;" aria-label="알람 분 직접 입력" />
              <span style="font-size:12px;color:var(--muted);">분</span>
            </div>
          </div>
        </div>

        <div style="margin-bottom:4px;">
          <label for="quickAlarmMemo" style="display:block;font-size:12px;font-weight:700;margin-bottom:6px;">2) 한줄메모</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <input id="quickAlarmMemo" class="input" type="text" maxlength="40" value="${esc(state.quickMemo)}" placeholder="예: 물약 보충, 아덴 정산, 카파탐 준비, 혈맹 레이드 (최대 40자)" style="flex:1 1 220px;min-width:0;" />
            <button id="quickAlarmAddBtn" type="button" class="btn btn-primary" style="flex:0 0 auto;" ${state.busy ? 'disabled' : ''}>${state.busy ? '저장 중...' : '알람 등록 및 저장'}</button>
          </div>
        </div>
      </div>

      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          <div>
            <h3 style="margin:0;font-size:15px;">📝 내 한줄메모 알람 (${activeCustomCount} / ${customTimers.length}개 활성)</h3>
            <p class="section-sub" style="margin:2px 0 0;font-size:12px;">체크 해제·삭제 시 즉시 저장됩니다. 기본 보스 시간표(94종)는 <b>[📋 보스 시간표 · 등록]</b> 탭에서 확인할 수 있습니다.</p>
          </div>
        </div>
        ${listHtml}
      </div>
    `;
  }

  function renderScheduleTab() {
    const enabledCount = state.timers.filter((t) => t.enabled).length;
    const filtered = getFilteredTimers();

    const hourButtons = Array.from({ length: 24 }, (_, h) => {
      const sel = state.selectedHours.has(h);
      return `<button type="button" class="btn btn-sm ${sel ? 'btn-primary' : 'btn-secondary'}" data-boss-hour="${h}" style="min-width:44px;padding:4px 6px;font-size:12px;">${pad2(h)}시</button>`;
    }).join('');

    const bossNames = Array.from(new Set(state.catalog.map((c) => c.name)));
    const bossChips = bossNames.map((name) => {
      const sel = state.selectedBosses.has(name);
      return `<button type="button" class="btn btn-sm ${sel ? 'btn-primary' : 'btn-secondary'}" data-boss-pick="${esc(name)}" style="padding:4px 9px;font-size:12px;">${esc(name)}</button>`;
    }).join('');

    const dayChips = DAY_LABELS.map((lbl, idx) => {
      const sel = state.selectedDays.has(idx);
      return `<button type="button" class="btn btn-sm ${sel ? 'btn-primary' : 'btn-secondary'}" data-boss-day="${idx}" style="min-width:32px;padding:3px 6px;font-size:11px;">${lbl}</button>`;
    }).join('');

    // Group filtered timers by hour:minute
    const byTime = new Map();
    for (const t of filtered) {
      const key = `${pad2(t.hour)}:${pad2(t.minute || 0)}${t.isRandomWindow ? '_R' : ''}`;
      if (!byTime.has(key)) byTime.set(key, { label: formatTimeRange(t), isRandom: t.isRandomWindow, items: [] });
      byTime.get(key).items.push(t);
    }

    const listHtml = byTime.size
      ? Array.from(byTime.values()).map((bucket) => `
          <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:var(--bg);margin-bottom:10px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="mono" style="font-size:15px;font-weight:700;color:var(--accent-text);">${esc(bucket.label)}</span>
                <span style="font-size:11px;color:var(--muted);">${bucket.items.filter((x) => x.enabled).length}/${bucket.items.length} 활성</span>
                ${bucket.isRandom ? '<span style="font-size:11px;padding:1px 6px;border-radius:4px;border:1px solid var(--accent-text);color:var(--accent-text);">랜덤 구간 · 시작 시각 기준</span>' : ''}
              </div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr));gap:8px;">
              ${bucket.items.map((it) => `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:8px;border:1px solid ${it.enabled ? 'var(--border)' : 'transparent'};background:${it.enabled ? 'var(--surface)' : 'var(--surface-alt)'};opacity:${it.enabled ? '1' : '0.58'};">
                  <label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;flex:1;min-width:0;">
                    <input type="checkbox" data-boss-toggle="${esc(it.id)}" ${it.enabled ? 'checked' : ''} style="margin-top:3px;" />
                    <span style="min-width:0;">
                      <span style="font-weight:600;font-size:13px;display:block;word-break:keep-all;">${esc(it.boss)}</span>
                      <span style="font-size:11px;color:var(--muted);display:block;">${esc(it.group)} · ${it.leadMin > 0 ? `${it.leadMin}분 전` : '정각'}${it.days.length < 7 ? ` · ${it.days.map((d) => DAY_LABELS[d]).join('')}` : ''}${it.note ? ` · ${esc(it.note)}` : ''}</span>
                    </span>
                  </label>
                  <button type="button" class="btn btn-secondary btn-sm" data-boss-del="${esc(it.id)}" title="삭제" style="padding:2px 7px;font-size:11px;flex:none;">✕</button>
                </div>
              `).join('')}
            </div>
          </div>
        `).join('')
      : '<div class="empty-state" style="padding:28px 0;">조건에 맞는 보스 일정이 없습니다.</div>';

    return `
      <div class="panel" style="margin-bottom:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          <div>
            <h3 style="margin:0;font-size:15px;">➕ 1시간 단위 커스텀 보스 알람 추가</h3>
            <p class="section-sub" style="margin:2px 0 0;font-size:12px;">원하는 시각(00~23시 다중 선택)과 보스를 골라 한 번에 등록합니다. 중복된 시간·보스는 자동 제외됩니다.</p>
          </div>
        </div>

        <div style="margin-bottom:12px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
            <strong style="font-size:12px;">1) 시간 선택 (${state.selectedHours.size}개 선택됨)</strong>
            <div style="display:flex;gap:4px;flex-wrap:wrap;">
              <button type="button" class="btn btn-secondary btn-sm" data-hour-preset="all" style="font-size:11px;padding:2px 7px;">전체(24h)</button>
              <button type="button" class="btn btn-secondary btn-sm" data-hour-preset="even" style="font-size:11px;padding:2px 7px;">짝수시</button>
              <button type="button" class="btn btn-secondary btn-sm" data-hour-preset="odd" style="font-size:11px;padding:2px 7px;">홀수시</button>
              <button type="button" class="btn btn-secondary btn-sm" data-hour-preset="kapa" style="font-size:11px;padding:2px 7px;">카파탐</button>
              <button type="button" class="btn btn-secondary btn-sm" data-hour-preset="main" style="font-size:11px;padding:2px 7px;">메인탐</button>
              <button type="button" class="btn btn-secondary btn-sm" data-hour-preset="drake" style="font-size:11px;padding:2px 7px;">드레·이프</button>
              <button type="button" class="btn btn-secondary btn-sm" data-hour-preset="clear" style="font-size:11px;padding:2px 7px;">해제</button>
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:5px;">${hourButtons}</div>
        </div>

        <div style="margin-bottom:12px;">
          <strong style="font-size:12px;display:block;margin-bottom:6px;">2) 보스 선택 (${state.selectedBosses.size}종 선택됨)</strong>
          <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px;">${bossChips}</div>
          <div style="display:flex;gap:6px;max-width:380px;">
            <input id="bossCustomNameInput" class="input" type="text" maxlength="40" placeholder="목록에 없는 보스명 직접 입력 (쉼표로 여러 개 가능)" style="font-size:12px;padding:6px 10px;" />
          </div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;align-items:end;margin-bottom:12px;">
          <div class="field" style="margin:0;">
            <label for="bossBuilderMinute" style="font-size:11px;">출현 분 (00~59)</label>
            <input id="bossBuilderMinute" class="input" type="number" min="0" max="59" value="${state.builderMinute}" style="font-size:12px;padding:6px 8px;" />
          </div>
          <div class="field" style="margin:0;">
            <label for="bossBuilderLead" style="font-size:11px;">사전 알림</label>
            <select id="bossBuilderLead" class="input" style="font-size:12px;padding:6px 8px;">
              ${[0, 1, 3, 5, 10, 15, 30].map((m) => `<option value="${m}" ${state.builderLeadMin === m ? 'selected' : ''}>${m === 0 ? '정각 (0분 전)' : `${m}분 전`}</option>`).join('')}
            </select>
          </div>
          <div class="field" style="margin:0;">
            <label for="bossBuilderGroup" style="font-size:11px;">그룹 분류</label>
            <select id="bossBuilderGroup" class="input" style="font-size:12px;padding:6px 8px;">
              ${GROUPS.map((g) => `<option value="${esc(g)}" ${state.builderGroup === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
            </select>
          </div>
          <div class="field" style="margin:0;">
            <label for="bossBuilderNote" style="font-size:11px;">위치 / 메모 (선택)</label>
            <input id="bossBuilderNote" class="input" type="text" maxlength="80" value="${esc(state.builderNote)}" placeholder="예: 본던 6층 법진" style="font-size:12px;padding:6px 8px;" />
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:4px;">
              <span style="font-size:11px;color:var(--muted);margin-right:2px;">요일:</span>
              ${dayChips}
            </div>
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
              <input id="bossBuilderRandom" type="checkbox" ${state.builderRandom ? 'checked' : ''} />
              랜덤 출현 구간 (+1시간)
            </label>
          </div>
          <button id="bossAddBatchBtn" type="button" class="btn btn-primary btn-sm" ${state.busy ? 'disabled' : ''}>목록에 추가</button>
        </div>
      </div>

      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
          <div>
            <h3 style="margin:0;font-size:15px;">📋 등록된 보스 일정 (${enabledCount} / ${state.timers.length}개 활성)${state.dirty ? ' <span style="font-size:11px;color:#d97706;font-weight:700;">● 저장되지 않은 변경사항</span>' : ''}</h3>
            <p class="section-sub" style="margin:2px 0 0;font-size:12px;">기본 프리셋 94개 (09:00 에이션트 자이언트 포함 · 오만 보스 23:00~24:00 랜덤 구간). 체크·추가·삭제 후 <b>[변경사항 저장]</b>을 눌러 반영하세요.</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button id="bossSaveTimersBtn" type="button" class="btn btn-primary btn-sm" ${(!state.dirty || state.busy) ? 'disabled' : ''}>${state.busy ? '저장 중...' : '💾 변경사항 저장'}</button>
            ${state.dirty ? `<button id="bossRevertTimersBtn" type="button" class="btn btn-secondary btn-sm" ${state.busy ? 'disabled' : ''}>↩ 되돌리기</button>` : ''}
            <button id="bossEnableFilteredBtn" type="button" class="btn btn-secondary btn-sm" ${state.busy ? 'disabled' : ''}>필터 전체 ON</button>
            <button id="bossDisableFilteredBtn" type="button" class="btn btn-secondary btn-sm" ${state.busy ? 'disabled' : ''}>필터 전체 OFF</button>
            <button id="bossResetPresetsBtn" type="button" class="btn btn-secondary btn-sm" ${state.busy ? 'disabled' : ''}>기본 94개 복원</button>
            <button id="bossClearAllBtn" type="button" class="btn btn-danger btn-sm" ${state.busy ? 'disabled' : ''}>전체 삭제</button>
          </div>
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">
          <select id="bossFilterGroup" class="input" style="width:auto;font-size:12px;padding:6px 10px;">
            <option value="all" ${state.filterGroup === 'all' ? 'selected' : ''}>전체 그룹</option>
            ${GROUPS.map((g) => `<option value="${esc(g)}" ${state.filterGroup === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
          </select>
          <select id="bossFilterHour" class="input" style="width:auto;font-size:12px;padding:6px 10px;">
            <option value="all" ${state.filterHour === 'all' ? 'selected' : ''}>전체 시간</option>
            ${Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${String(state.filterHour) === String(h) ? 'selected' : ''}>${pad2(h)}시</option>`).join('')}
          </select>
          <input id="bossFilterQuery" class="input" type="search" value="${esc(state.filterQuery)}" placeholder="보스명·메모 검색..." style="max-width:220px;font-size:12px;padding:6px 10px;" />
          <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
            <input id="bossFilterOnlyOn" type="checkbox" ${state.filterOnlyEnabled ? 'checked' : ''} />
            활성만 보기
          </label>
        </div>

        ${listHtml}
      </div>
    `;
  }

  function renderSettingsTab() {
    const ch = state.prefs.channels;
    const ev = state.prefs.events;
    const fm = state.prefs.format;
    const locked = Boolean(state.configChangedAt && state.configNextChangeAt && Date.now() < new Date(state.configNextChangeAt).getTime());

    return `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;">
        <div class="panel">
          <h3 style="margin:0 0 6px;font-size:15px;">1. 알림 수신 채널 선택</h3>
          <p class="section-sub" style="margin:0 0 12px;font-size:12px;">
            기본값은 <b>PC 프로그램만 ON</b>이며, Discord·Telegram은 주소 등록 후 직접 켰을 때만 발송됩니다. 홈페이지 알림도 기본 OFF입니다.
          </p>
          <div style="display:flex;flex-direction:column;gap:10px;">
            <label style="display:flex;align-items:flex-start;gap:10px;padding:10px;border:1px solid var(--border);border-radius:8px;cursor:pointer;background:var(--bg);">
              <input id="prefChPc" type="checkbox" ${ch.pc ? 'checked' : ''} style="margin-top:3px;" />
              <span>
                <strong style="font-size:13px;">💻 PC 프로그램 (보급형 · 고급형)</strong>
                <span style="display:block;font-size:11px;color:var(--muted);">업로드 토큰으로 보스 일정을 자동 동기화해 PC에서 알림을 울립니다.</span>
              </span>
            </label>
            <label style="display:flex;align-items:flex-start;gap:10px;padding:10px;border:1px solid var(--border);border-radius:8px;cursor:${state.hasDiscord ? 'pointer' : 'not-allowed'};background:var(--bg);opacity:${state.hasDiscord ? '1' : '0.65'};">
              <input id="prefChDiscord" type="checkbox" ${ch.discord && state.hasDiscord ? 'checked' : ''} ${state.hasDiscord ? '' : 'disabled'} style="margin-top:3px;" />
              <span>
                <strong style="font-size:13px;">💬 Discord 웹훅 ${state.hasDiscord ? '<span style="color:var(--green-text);font-size:11px;">(연동됨)</span>' : '<span style="color:var(--muted);font-size:11px;">(주소 미등록)</span>'}</strong>
                <span style="display:block;font-size:11px;color:var(--muted);">브라우저가 꺼져 있어도 서버에서 1분마다 체크해 Discord로 발송합니다.</span>
              </span>
            </label>
            <label style="display:flex;align-items:flex-start;gap:10px;padding:10px;border:1px solid var(--border);border-radius:8px;cursor:${state.hasTelegram ? 'pointer' : 'not-allowed'};background:var(--bg);opacity:${state.hasTelegram ? '1' : '0.65'};">
              <input id="prefChTelegram" type="checkbox" ${ch.telegram && state.hasTelegram ? 'checked' : ''} ${state.hasTelegram ? '' : 'disabled'} style="margin-top:3px;" />
              <span>
                <strong style="font-size:13px;">✈️ Telegram 봇 ${state.hasTelegram ? '<span style="color:var(--green-text);font-size:11px;">(연동됨)</span>' : '<span style="color:var(--muted);font-size:11px;">(주소 미등록)</span>'}</strong>
                <span style="display:block;font-size:11px;color:var(--muted);">브라우저가 꺼져 있어도 서버에서 Telegram 봇 메시지로 발송합니다.</span>
              </span>
            </label>
            <label style="display:flex;align-items:flex-start;gap:10px;padding:10px;border:1px solid var(--border);border-radius:8px;cursor:pointer;background:var(--bg);">
              <input id="prefChWeb" type="checkbox" ${ch.web ? 'checked' : ''} style="margin-top:3px;" />
              <span>
                <strong style="font-size:13px;">🌐 홈페이지 브라우저 알림 <span style="color:var(--muted);font-size:11px;">(기본 꺼짐)</span></strong>
                <span style="display:block;font-size:11px;color:var(--muted);">켰을 때만 홈페이지 탭이 열려 있는 동안 알림음·팝업을 표시합니다.</span>
              </span>
            </label>
          </div>
        </div>

        <div class="panel">
          <h3 style="margin:0 0 6px;font-size:15px;">2-A. 공통 알림 <span style="font-size:11px;font-weight:500;color:var(--accent-text);">(보급형 · 고급형 · 서버 발송)</span></h3>
          <p class="section-sub" style="margin:0 0 12px;font-size:12px;">PC가 꺼져 있어도 서버에서 Discord / Telegram으로 전송합니다. (보스타임은 PC/웹 포함)</p>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg);cursor:pointer;">
              <input id="prefEvBoss" type="checkbox" ${ev.boss_alarm ? 'checked' : ''} />
              <span><b>⏰ 보스타임 알림</b> <small style="color:var(--muted);">· 등록한 보스 출현 사전 알림</small></span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg);cursor:pointer;">
              <input id="prefEvLevel" type="checkbox" ${ev.level_up ? 'checked' : ''} />
              <span><b>🎉 레벨업 알림</b> <small style="color:var(--muted);">· 캐릭터 레벨 상승 감지 시</small></span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg);cursor:pointer;">
              <input id="prefEvEquip" type="checkbox" ${ev.equip_change ? 'checked' : ''} />
              <span><b>⚔️ 착용 장비 변경 알림</b> <small style="color:var(--muted);">· 강화/교체/착용 변경 시</small></span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg);cursor:pointer;">
              <input id="prefEvWallet" type="checkbox" ${ev.wallet_surge ? 'checked' : ''} />
              <span><b>💳 아데나 급증 알림</b> <small style="color:var(--muted);">· 10분 내 100만+ 증가 감지 시</small></span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg);cursor:pointer;">
              <input id="prefEvStale" type="checkbox" ${ev.sync_stale ? 'checked' : ''} />
              <span><b>⚠️ 연동 확인 지연 알림</b> <small style="color:var(--muted);">· 수집 주기 +15분 초과 표시용</small></span>
            </label>
          </div>
        </div>
      </div>

      <div class="panel" style="margin-top:16px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          <div>
            <h3 style="margin:0 0 4px;font-size:15px;">2-B. 고급형 전용 · 실시간 화면 감시 외부 알림 <span style="font-size:11px;font-weight:600;padding:1px 6px;border-radius:4px;border:1px solid var(--accent-text);color:var(--accent-text);margin-left:4px;">PC 직접 발송 · 서버 부담 0</span></h3>
            <p class="section-sub" style="margin:0;font-size:12px;">
              <b>LinMonitor 고급형 실행 시에만 동작</b>합니다. (보급형은 화면 감시 미지원) · PC 내부 소리 알림과는 <b>완전히 별개</b>이며, 기본은 모두 OFF입니다.
            </p>
          </div>
        </div>
        <div class="notice-banner info" style="margin-bottom:12px;font-size:12px;">
          🛡 <b>차단(도배) 방지 3중 안전장치 자동 적용</b>: ① 정상→위험 전환 시에만 발송 ② 항목별 최소 쿨다운 강제 ③ 분당 최대 6건 상한 및 429 응답 시 자동 대기. (웹훅/봇 토큰은 PC 메모리에만 보관되며 파일로 저장하지 않습니다.)
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:8px;">
          ${MONITOR_EVENT_META.map((m) => {
            const cur = (state.prefs.monitor_events && state.prefs.monitor_events[m.key]) || { enabled: false, cooldown_sec: m.defCd };
            return `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 11px;border:1px solid var(--border);border-radius:8px;background:var(--bg);">
                <label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;flex:1;min-width:0;">
                  <input id="prefMon_${m.key}" type="checkbox" ${cur.enabled ? 'checked' : ''} style="margin-top:3px;" />
                  <span style="min-width:0;">
                    <strong style="font-size:13px;display:block;">${m.icon} ${esc(m.label)}</strong>
                    <small style="font-size:11px;color:${m.noisy ? '#d97706' : 'var(--muted)'};display:block;">${esc(m.desc)}</small>
                  </span>
                </label>
                <div style="display:flex;align-items:center;gap:4px;flex:none;">
                  <span style="font-size:11px;color:var(--muted);">쿨다운</span>
                  <select id="prefMonCd_${m.key}" class="input" style="width:auto;font-size:11px;padding:3px 6px;">
                    ${m.options.map((sec) => `<option value="${sec}" ${Number(cur.cooldown_sec || m.defCd) === sec ? 'selected' : ''}>${fmtCd(sec)}</option>`).join('')}
                  </select>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div class="panel" style="margin-top:16px;">
        <h3 style="margin:0 0 6px;font-size:15px;">3. 전송 메시지 내용 설정 · 미리보기</h3>
        <p class="section-sub" style="margin:0 0 12px;font-size:12px;">Discord / Telegram / PC 알림에 포함할 정보를 고릅니다. (쿨다운 없이 언제든 즉시 저장)</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;align-items:start;">
          <div>
            <div class="field">
              <label for="prefFmtPrefix" style="font-size:12px;">메시지 머릿말 (최대 40자, 비우면 생략)</label>
              <input id="prefFmtPrefix" class="input" type="text" maxlength="40" value="${esc(fm.prefix)}" placeholder="[서커스단]" />
            </div>
            <div style="display:flex;flex-direction:column;gap:7px;margin:10px 0;">
              <label style="display:flex;align-items:center;gap:7px;font-size:13px;cursor:pointer;"><input id="prefFmtTime" type="checkbox" ${fm.include_time ? 'checked' : ''} /> 예정 시각 포함 (예: 21:00)</label>
              <label style="display:flex;align-items:center;gap:7px;font-size:13px;cursor:pointer;"><input id="prefFmtRemain" type="checkbox" ${fm.include_remaining ? 'checked' : ''} /> 남은 시간 포함 (예: 5분 전)</label>
              <label style="display:flex;align-items:center;gap:7px;font-size:13px;cursor:pointer;"><input id="prefFmtGroup" type="checkbox" ${fm.include_group ? 'checked' : ''} /> 그룹명 포함 (예: [카파탐])</label>
              <label style="display:flex;align-items:center;gap:7px;font-size:13px;cursor:pointer;"><input id="prefFmtLoc" type="checkbox" ${fm.include_location ? 'checked' : ''} /> 위치·메모 포함 (예: 본던 6층 법진)</label>
            </div>
            <div style="display:flex;align-items:end;gap:8px;">
              <div class="field" style="flex:1;margin:0;">
                <label for="prefFmtSound" style="font-size:12px;">알림음 (PC / 브라우저 알림 ON 시)</label>
                <select id="prefFmtSound" class="input">
                  ${Object.entries(SOUND_LABELS).map(([k, v]) => `<option value="${k}" ${fm.sound === k ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
              </div>
              <button id="bossPreviewSoundBtn" type="button" class="btn btn-secondary btn-sm">미리듣기</button>
            </div>
          </div>
          <div>
            <div style="font-size:12px;font-weight:600;margin-bottom:6px;">전송 미리보기</div>
            <pre id="bossMsgPreview" class="code-block" style="white-space:pre-wrap;min-height:110px;margin:0;font-size:12.5px;line-height:1.55;">${esc(buildPreviewMessage(fm))}</pre>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
              <button id="bossSavePrefsBtn" type="button" class="btn btn-primary btn-sm" ${state.busy ? 'disabled' : ''}>${state.busy ? '저장 중...' : '알림 설정 저장'}</button>
              <button id="bossTestDiscordBtn" type="button" class="btn btn-secondary btn-sm" ${(state.hasDiscord && !state.busy) ? '' : 'disabled'}>Discord 테스트</button>
              <button id="bossTestTelegramBtn" type="button" class="btn btn-secondary btn-sm" ${(state.hasTelegram && !state.busy) ? '' : 'disabled'}>Telegram 테스트</button>
            </div>
          </div>
        </div>
      </div>

      <div class="panel" style="margin-top:16px;">
        <h3 style="margin:0 0 6px;font-size:15px;">4. Discord / Telegram 연동 주소 등록</h3>
        <p class="section-sub" style="margin:0 0 12px;font-size:12px;">
          마이페이지 외부 알림 연동과 동일한 설정입니다. 주소 저장 후 위 1번에서 원하는 채널을 ON 하세요.
          ${state.hasDiscord ? ` · Discord: <code class="mono">${esc(state.configMasked.discordWebhook)}</code>` : ''}
          ${state.hasTelegram ? ` · Telegram: <code class="mono">${esc(state.configMasked.telegramBotToken)}</code> (Chat: ${esc(state.rawTelegramChatId)})` : ''}
        </p>
        <form id="bossWebhookForm">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;">
            <div class="field" style="margin:0;">
              <label for="bossDiscordUrl" style="font-size:12px;">Discord Webhook URL</label>
              <input id="bossDiscordUrl" class="input" type="url" placeholder="https://discord.com/api/webhooks/..." autocomplete="off" ${locked ? 'disabled' : ''} />
            </div>
            <div class="field" style="margin:0;">
              <label for="bossTgToken" style="font-size:12px;">Telegram Bot Token</label>
              <input id="bossTgToken" class="input" type="password" placeholder="BotFather 발급 토큰" autocomplete="off" ${locked ? 'disabled' : ''} />
            </div>
            <div class="field" style="margin:0;">
              <label for="bossTgChat" style="font-size:12px;">Telegram Chat ID</label>
              <input id="bossTgChat" class="input" type="text" placeholder="예: 123456789 또는 -100..." value="${esc(state.rawTelegramChatId)}" autocomplete="off" ${locked ? 'disabled' : ''} />
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px;">
            <button type="submit" class="btn btn-primary btn-sm" ${(locked || state.busy) ? 'disabled' : ''}>${state.busy ? '처리 중...' : '연동 주소 저장'}</button>
            ${(state.hasDiscord || state.hasTelegram) ? `<button id="bossClearWebhookBtn" type="button" class="btn btn-danger btn-sm" ${state.busy ? 'disabled' : ''}>연동 주소 삭제 (OFF)</button>` : ''}
            ${locked ? `<span style="font-size:11px;color:var(--muted);">주소 변경은 24시간마다 1회 가능합니다. (다음 가능: ${esc(new Date(state.configNextChangeAt).toLocaleString('ko-KR'))})</span>` : ''}
          </div>
        </form>
      </div>
    `;
  }

  function render() {
    const root = document.getElementById('bossViewRoot');
    if (!root) return;
    if (!state.loaded) {
      root.innerHTML = '<div class="panel"><div class="empty-state">알람 설정을 불러오는 중...</div></div>';
      return;
    }
    const next = computeNextWave();
    const tabContent =
      state.subTab === 'schedule'
        ? renderScheduleTab()
        : state.subTab === 'settings'
          ? renderSettingsTab()
          : renderQuickTab();
    root.innerHTML = `
      <div class="section-head">
        <div>
          <h2 class="section-title">⏰ 알람설정</h2>
          <p class="section-sub">원하는 시간과 본인의 한줄메모만 조합해 간편하게 알람을 등록하거나, 보스 시간표·외부 알림 채널을 설정합니다.</p>
        </div>
        <div class="inline-actions">
          <div class="seg-bar" role="tablist">
            <button type="button" class="seg-tab ${state.subTab === 'quick' ? 'active' : ''}" data-boss-subtab="quick">⏰ 간편 알람 설정</button>
            <button type="button" class="seg-tab ${state.subTab === 'schedule' ? 'active' : ''}" data-boss-subtab="schedule">📋 보스 시간표 · 등록</button>
            <button type="button" class="seg-tab ${state.subTab === 'settings' ? 'active' : ''}" data-boss-subtab="settings">🔔 알림 채널 · 내용 설정</button>
          </div>
        </div>
      </div>

      <div id="bossStatusBanner" class="notice-banner ${esc(state.statusType)} ${state.statusMsg ? '' : 'hidden'}" style="margin-bottom:12px;">${esc(state.statusMsg)}</div>

      <div class="panel" style="margin-bottom:16px;padding:12px 16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
          <div style="font-size:13px;">
            <span style="color:var(--muted);margin-right:6px;">다음 예정 알람:</span>
            <strong id="bossNextCountdown" class="mono">${next ? esc(`${next.timeText} · ${next.diffText} 남음 (${next.items.map((x) => x.boss).slice(0, 4).join(', ')}${next.items.length > 4 ? ` 외 ${next.items.length - 4}종` : ''})`) : '활성화된 알람 일정이 없습니다.'}</strong>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            ${channelBadgesHtml()}
          </div>
        </div>
      </div>

      ${tabContent}
    `;
    bindEvents(root);
  }

  function readPrefsFromForm() {
    const monitorEvents = {};
    for (const m of MONITOR_EVENT_META) {
      monitorEvents[m.key] = {
        enabled: Boolean(document.getElementById(`prefMon_${m.key}`)?.checked),
        cooldown_sec: Number(document.getElementById(`prefMonCd_${m.key}`)?.value || m.defCd),
      };
    }
    return {
      channels: {
        pc: Boolean(document.getElementById('prefChPc')?.checked),
        discord: Boolean(document.getElementById('prefChDiscord')?.checked),
        telegram: Boolean(document.getElementById('prefChTelegram')?.checked),
        web: Boolean(document.getElementById('prefChWeb')?.checked),
      },
      events: {
        boss_alarm: Boolean(document.getElementById('prefEvBoss')?.checked),
        level_up: Boolean(document.getElementById('prefEvLevel')?.checked),
        equip_change: Boolean(document.getElementById('prefEvEquip')?.checked),
        wallet_surge: Boolean(document.getElementById('prefEvWallet')?.checked),
        sync_stale: Boolean(document.getElementById('prefEvStale')?.checked),
      },
      monitor_events: monitorEvents,
      format: {
        prefix: String(document.getElementById('prefFmtPrefix')?.value ?? '').slice(0, 40),
        include_time: Boolean(document.getElementById('prefFmtTime')?.checked),
        include_remaining: Boolean(document.getElementById('prefFmtRemain')?.checked),
        include_group: Boolean(document.getElementById('prefFmtGroup')?.checked),
        include_location: Boolean(document.getElementById('prefFmtLoc')?.checked),
        sound: String(document.getElementById('prefFmtSound')?.value || 'chime'),
      },
    };
  }

  function bindEvents(root) {
    root.querySelectorAll('[data-boss-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.subTab = btn.dataset.bossSubtab;
        setStatus('');
        render();
      });
    });

    if (state.subTab === 'quick') {
      root.querySelectorAll('[data-quick-hour]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const h = Number(btn.dataset.quickHour);
          if (state.quickHours.has(h)) state.quickHours.delete(h);
          else state.quickHours.add(h);
          render();
        });
      });

      root.querySelectorAll('[data-quick-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const p = btn.dataset.quickPreset;
          state.quickHours.clear();
          if (p === 'all') for (let h = 0; h < 24; h++) state.quickHours.add(h);
          else if (p === 'even') for (let h = 0; h < 24; h += 2) state.quickHours.add(h);
          else if (p === 'odd') for (let h = 1; h < 24; h += 2) state.quickHours.add(h);
          render();
        });
      });

      root.querySelectorAll('[data-quick-min]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.quickMinute = Math.max(0, Math.min(59, Number(btn.dataset.quickMin) || 0));
          render();
        });
      });

      document.getElementById('quickAlarmMinute')?.addEventListener('change', (e) => {
        state.quickMinute = Math.max(0, Math.min(59, Number(e.target.value) || 0));
      });

      const memoEl = document.getElementById('quickAlarmMemo');
      memoEl?.addEventListener('input', (e) => {
        state.quickMemo = e.target.value;
      });
      memoEl?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          document.getElementById('quickAlarmAddBtn')?.click();
        }
      });

      document.getElementById('quickAlarmAddBtn')?.addEventListener('click', async () => {
        if (state.busy) return;
        const memo = String(document.getElementById('quickAlarmMemo')?.value ?? state.quickMemo ?? '').trim().slice(0, 40);
        const minute = Math.max(0, Math.min(59, Number(document.getElementById('quickAlarmMinute')?.value ?? state.quickMinute) || 0));
        state.quickMinute = minute;
        state.quickMemo = memo;
        const hours = Array.from(state.quickHours).sort((a, b) => a - b);
        if (!hours.length) return setStatus('알림 받을 시간(00~23시)을 1개 이상 선택해 주세요.', 'error');
        if (!memo) return setStatus('본인이 확인할 한줄메모를 입력해 주세요.', 'error');

        const existingKeys = new Set(state.timers.map((t) => `${t.hour}:${t.minute || 0}|${t.boss}|${t.group}`));
        let added = 0;
        let skipped = 0;
        for (const h of hours) {
          const k = `${h}:${minute}|${memo}|커스텀`;
          if (existingKeys.has(k)) { skipped++; continue; }
          if (state.timers.length >= 300) break;
          existingKeys.add(k);
          state.timers.push({
            id: `custom_quick_${Date.now().toString(36)}_${h}_${added}`,
            boss: memo,
            group: '커스텀',
            hour: h,
            minute,
            endHour: null,
            endMinute: null,
            isRandomWindow: false,
            leadMin: 0,
            days: [0, 1, 2, 3, 4, 5, 6],
            note: '',
            enabled: true,
          });
          added++;
        }
        if (!added) {
          if (state.timers.length >= 300) return setStatus('알람 일정은 최대 300개까지 등록할 수 있습니다.', 'error');
          return setStatus('선택한 시간과 동일한 한줄메모 알람이 이미 등록되어 있습니다.', 'info');
        }
        state.timers.sort((a, b) => a.hour - b.hour || (a.minute || 0) - (b.minute || 0) || a.boss.localeCompare(b.boss, 'ko'));
        state.quickHours.clear();
        state.quickMemo = '';
        await persistTimers(`✅ ${added}개 한줄메모 알람("${memo}")을 저장했습니다.${skipped ? ` (중복 ${skipped}개 제외)` : ''}`);
      });

      root.querySelectorAll('[data-quick-toggle]').forEach((cb) => {
        cb.addEventListener('change', async () => {
          const it = state.timers.find((x) => x.id === cb.dataset.quickToggle);
          if (!it) return;
          it.enabled = Boolean(cb.checked);
          await persistTimers(`✅ "${it.boss}" (${pad2(it.hour)}:${pad2(it.minute || 0)}) 알람을 ${it.enabled ? 'ON' : 'OFF'} 저장했습니다.`);
        });
      });

      root.querySelectorAll('[data-quick-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const target = state.timers.find((x) => x.id === btn.dataset.quickDel);
          state.timers = state.timers.filter((x) => x.id !== btn.dataset.quickDel);
          await persistTimers(target ? `🗑 "${target.boss}" (${pad2(target.hour)}:${pad2(target.minute || 0)}) 알람을 삭제했습니다.` : '선택한 알람을 삭제했습니다.');
        });
      });
    } else if (state.subTab === 'schedule') {
      root.querySelectorAll('[data-boss-hour]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const h = Number(btn.dataset.bossHour);
          if (state.selectedHours.has(h)) state.selectedHours.delete(h);
          else state.selectedHours.add(h);
          render();
        });
      });

      root.querySelectorAll('[data-hour-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const p = btn.dataset.hourPreset;
          state.selectedHours.clear();
          if (p === 'all') for (let h = 0; h < 24; h++) state.selectedHours.add(h);
          else if (p === 'even') for (let h = 0; h < 24; h += 2) state.selectedHours.add(h);
          else if (p === 'odd') for (let h = 1; h < 24; h += 2) state.selectedHours.add(h);
          else if (p === 'kapa') [1, 5, 7, 11, 13, 17, 19, 23].forEach((h) => state.selectedHours.add(h));
          else if (p === 'main') [3, 9, 15, 21].forEach((h) => state.selectedHours.add(h));
          else if (p === 'drake') [0, 6, 12, 18].forEach((h) => state.selectedHours.add(h));
          render();
        });
      });

      root.querySelectorAll('[data-boss-pick]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const name = btn.dataset.bossPick;
          if (state.selectedBosses.has(name)) state.selectedBosses.delete(name);
          else state.selectedBosses.add(name);
          render();
        });
      });

      root.querySelectorAll('[data-boss-day]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const d = Number(btn.dataset.bossDay);
          if (state.selectedDays.has(d)) {
            if (state.selectedDays.size > 1) state.selectedDays.delete(d);
          } else {
            state.selectedDays.add(d);
          }
          render();
        });
      });

      document.getElementById('bossBuilderMinute')?.addEventListener('change', (e) => {
        state.builderMinute = Math.max(0, Math.min(59, Number(e.target.value) || 0));
      });
      document.getElementById('bossBuilderLead')?.addEventListener('change', (e) => {
        state.builderLeadMin = Number(e.target.value) || 0;
      });
      document.getElementById('bossBuilderGroup')?.addEventListener('change', (e) => {
        state.builderGroup = e.target.value;
      });
      document.getElementById('bossBuilderNote')?.addEventListener('input', (e) => {
        state.builderNote = e.target.value;
      });
      document.getElementById('bossBuilderRandom')?.addEventListener('change', (e) => {
        state.builderRandom = Boolean(e.target.checked);
      });

      document.getElementById('bossAddBatchBtn')?.addEventListener('click', async () => {
        const customRaw = String(document.getElementById('bossCustomNameInput')?.value || '').trim();
        const customNames = customRaw ? customRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
        const bosses = Array.from(new Set([...state.selectedBosses, ...customNames]));
        const hours = Array.from(state.selectedHours).sort((a, b) => a - b);
        if (!hours.length) return setStatus('추가할 시간(00~23시)을 1개 이상 선택해 주세요.', 'error');
        if (!bosses.length) return setStatus('보스를 선택하거나 직접 입력해 주세요.', 'error');

        const existingKeys = new Set(state.timers.map((t) => `${t.hour}:${t.minute || 0}|${t.boss}|${t.group}`));
        const days = Array.from(state.selectedDays).sort((a, b) => a - b);
        let added = 0;
        let skipped = 0;
        for (const h of hours) {
          for (const b of bosses) {
            const k = `${h}:${state.builderMinute}|${b}|${state.builderGroup}`;
            if (existingKeys.has(k)) { skipped++; continue; }
            existingKeys.add(k);
            state.timers.push({
              id: `custom_${Date.now().toString(36)}_${h}_${added}`,
              boss: b.slice(0, 40),
              group: state.builderGroup,
              hour: h,
              minute: state.builderMinute,
              endHour: state.builderRandom ? (h === 23 ? 24 : h + 1) : null,
              endMinute: state.builderRandom ? state.builderMinute : null,
              isRandomWindow: state.builderRandom,
              leadMin: state.builderLeadMin,
              days: [...days],
              note: state.builderNote.trim().slice(0, 80),
              enabled: true,
            });
            added++;
          }
        }
        if (!added) return setStatus('선택한 시간·보스가 이미 모두 등록되어 있습니다.', 'info');
        if (state.timers.length > 300) {
          state.timers.splice(300);
          return setStatus('보스 일정은 최대 300개까지 등록할 수 있습니다.', 'error');
        }
        state.timers.sort((a, b) => a.hour - b.hour || (a.minute || 0) - (b.minute || 0) || a.boss.localeCompare(b.boss, 'ko'));
        markDirty(`📝 ${added}개 일정을 목록에 추가했습니다.${skipped ? ` (중복 ${skipped}개 제외)` : ''} [변경사항 저장]을 눌러 반영하세요.`);
      });

      document.getElementById('bossSaveTimersBtn')?.addEventListener('click', async () => {
        if (!state.dirty || state.busy) return;
        await persistTimers(`✅ 보스 일정 ${state.timers.length}개(활성 ${state.timers.filter((t) => t.enabled).length}개)를 저장했습니다.`);
      });

      document.getElementById('bossRevertTimersBtn')?.addEventListener('click', () => {
        if (state.busy) return;
        state.timers = JSON.parse(JSON.stringify(state.savedTimersSnapshot));
        state.dirty = false;
        render();
        setStatus('마지막 저장 상태로 되돌렸습니다.', 'info');
      });

      root.querySelectorAll('[data-boss-toggle]').forEach((cb) => {
        cb.addEventListener('change', () => {
          const it = state.timers.find((x) => x.id === cb.dataset.bossToggle);
          if (!it) return;
          it.enabled = Boolean(cb.checked);
          markDirty();
        });
      });

      root.querySelectorAll('[data-boss-del]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.timers = state.timers.filter((x) => x.id !== btn.dataset.bossDel);
          markDirty('선택한 일정을 목록에서 제거했습니다. [변경사항 저장]을 눌러 반영하세요.');
        });
      });

      document.getElementById('bossFilterGroup')?.addEventListener('change', (e) => {
        state.filterGroup = e.target.value;
        render();
      });
      document.getElementById('bossFilterHour')?.addEventListener('change', (e) => {
        state.filterHour = e.target.value;
        render();
      });
      document.getElementById('bossFilterQuery')?.addEventListener('input', (e) => {
        state.filterQuery = e.target.value;
        render();
      });
      document.getElementById('bossFilterOnlyOn')?.addEventListener('change', (e) => {
        state.filterOnlyEnabled = Boolean(e.target.checked);
        render();
      });

      document.getElementById('bossEnableFilteredBtn')?.addEventListener('click', () => {
        const ids = new Set(getFilteredTimers().map((t) => t.id));
        if (!ids.size) return;
        state.timers.forEach((t) => { if (ids.has(t.id)) t.enabled = true; });
        markDirty(`필터된 ${ids.size}개를 ON 했습니다. [변경사항 저장]을 눌러 반영하세요.`);
      });
      document.getElementById('bossDisableFilteredBtn')?.addEventListener('click', () => {
        const ids = new Set(getFilteredTimers().map((t) => t.id));
        if (!ids.size) return;
        state.timers.forEach((t) => { if (ids.has(t.id)) t.enabled = false; });
        markDirty(`필터된 ${ids.size}개를 OFF 했습니다. [변경사항 저장]을 눌러 반영하세요.`);
      });
      document.getElementById('bossResetPresetsBtn')?.addEventListener('click', async () => {
        await runBusy(async () => {
          try {
            const res = await api('/api/boss-timers/reset', { method: 'POST' });
            state.timers = res.timers || [];
            state.savedTimersSnapshot = JSON.parse(JSON.stringify(state.timers));
            state.dirty = false;
            setStatus(`✅ 기본 프리셋 ${state.timers.length}개(09:00 에이션트 자이언트 포함)로 복원·저장했습니다.`, 'success');
          } catch (err) {
            setStatus(err.message, 'error');
          }
        });
      });
      document.getElementById('bossClearAllBtn')?.addEventListener('click', () => {
        if (!state.timers.length) return;
        state.timers = [];
        markDirty('목록을 모두 비웠습니다. [변경사항 저장]을 누르면 반영됩니다. (되돌리기 가능)');
      });
    } else {
      const updatePreview = () => {
        const pre = document.getElementById('bossMsgPreview');
        if (pre) pre.textContent = buildPreviewMessage(readPrefsFromForm().format);
      };
      ['prefFmtPrefix', 'prefFmtTime', 'prefFmtRemain', 'prefFmtGroup', 'prefFmtLoc'].forEach((id) => {
        document.getElementById(id)?.addEventListener('input', updatePreview);
        document.getElementById(id)?.addEventListener('change', updatePreview);
      });

      document.getElementById('bossPreviewSoundBtn')?.addEventListener('click', () => {
        playSound(document.getElementById('prefFmtSound')?.value || 'chime');
      });

      document.getElementById('bossSavePrefsBtn')?.addEventListener('click', async () => {
        if (state.busy) return;
        const nextPrefs = readPrefsFromForm();
        if (nextPrefs.channels.web && typeof Notification !== 'undefined' && Notification.permission === 'default') {
          try { await Notification.requestPermission(); } catch {}
        }
        await persistPrefs(nextPrefs, '✅ 알림 수신 채널 · 이벤트 · 메시지 설정을 저장했습니다.');
      });

      const sendTest = async (channel) => {
        const fmt = readPrefsFromForm().format;
        await runBusy(async () => {
          try {
            const res = await api('/api/notifications/test', {
              method: 'POST',
              body: JSON.stringify({ channel, format: fmt }),
            });
            setStatus(`✅ ${channel === 'discord' ? 'Discord' : 'Telegram'} 테스트 알림을 발송했습니다!`, res.ok ? 'success' : 'error');
          } catch (err) {
            setStatus(err.message, 'error');
          }
        });
      };
      document.getElementById('bossTestDiscordBtn')?.addEventListener('click', () => sendTest('discord'));
      document.getElementById('bossTestTelegramBtn')?.addEventListener('click', () => sendTest('telegram'));

      document.getElementById('bossWebhookForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const discordWebhook = document.getElementById('bossDiscordUrl')?.value || '';
        const telegramBotToken = document.getElementById('bossTgToken')?.value || '';
        const telegramChatId = document.getElementById('bossTgChat')?.value || '';
        await runBusy(async () => {
          try {
            await api('/api/notifications/config', {
              method: 'PUT',
              body: JSON.stringify({ discordWebhook, telegramBotToken, telegramChatId }),
            });
            await loadData(true);
            setStatus('✅ 연동 주소를 저장했습니다. 이제 위 1번에서 원하는 채널을 ON 후 저장하세요.', 'success');
          } catch (err) {
            setStatus(err.message, 'error');
          }
        });
      });

      document.getElementById('bossClearWebhookBtn')?.addEventListener('click', async () => {
        await runBusy(async () => {
          try {
            await api('/api/notifications/config', {
              method: 'PUT',
              body: JSON.stringify({ clearAll: true }),
            });
            await loadData(true);
            setStatus('연동 주소를 삭제하고 Discord·Telegram 알림을 OFF 처리했습니다.', 'info');
          } catch (err) {
            setStatus(err.message, 'error');
          }
        });
      });
    }
  }

  window.BossTimerUI = {
    async init(subTab) {
      if (subTab === 'quick' || subTab === 'schedule' || subTab === 'settings') {
        state.subTab = subTab;
      } else if (state._pendingSubTab) {
        state.subTab = state._pendingSubTab;
        state._pendingSubTab = null;
      } else {
        state.subTab = 'quick';
      }
      render();
      await loadData();
    },
    openSettings() {
      if (typeof window.switchView === 'function') {
        state._pendingSubTab = 'settings';
        window.switchView('boss');
      }
    },
    async preloadSilent() {
      if (!state.loaded) await loadData(true);
    },
    reset() {
      state.loaded = false;
      state.timers = [];
      state.savedTimersSnapshot = [];
      state.dirty = false;
      state.statusMsg = '';
      if (state.tickTimer) {
        clearInterval(state.tickTimer);
        state.tickTimer = null;
      }
      const root = document.getElementById('bossViewRoot');
      if (root) root.innerHTML = '';
    },
  };
})();
