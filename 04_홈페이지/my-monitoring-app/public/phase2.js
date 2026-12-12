// phase2.js - Stage 3 & Visualization Suite (Candles, 24h Activity, Hunt Matrix, Unified Equip/Enchant Timeline, 6-Stat Radar)
(function() {
  'use strict';

  const fmt = (n) => (n == null || n === '' || !Number.isFinite(Number(n)) ? '-' : Math.round(Number(n)).toLocaleString('ko-KR'));
  const fmtSigned = (n) => {
    if (n == null || n === '' || !Number.isFinite(Number(n))) return '-';
    const v = Math.round(Number(n));
    return `${v > 0 ? '+' : ''}${v.toLocaleString('ko-KR')}`;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const parseJsonArr = (raw) => {
    if (Array.isArray(raw)) return raw;
    if (typeof raw !== 'string' || !raw.trim()) return [];
    try {
      const p = JSON.parse(raw);
      return Array.isArray(p) ? p : [];
    } catch {
      return [];
    }
  };
  const isTownLocation = (loc) => /마을|아지트|여관|광장/i.test(String(loc || ''));

  async function requestJson(url, options = {}) {
    if (window.__CIRCUS_GUEST_PREVIEW && typeof window.__CIRCUS_PREVIEW_API === 'function') {
      return window.__CIRCUS_PREVIEW_API(url, options);
    }
    const headers = { ...(options.headers || {}) };
    if (window.authToken) headers['Authorization'] = `Bearer ${window.authToken}`;
    const r = await fetch(url, { credentials: 'include', ...options, headers });
    if (!r.ok) {
      let msg = `HTTP ${r.status}`;
      try {
        const j = await r.json();
        if (j?.error) msg = j.error;
      } catch {}
      throw new Error(msg);
    }
    return r.json();
  }

  function fetchJson(url) {
    return requestJson(url);
  }

  function patchJson(url, body) {
    return requestJson(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  let _rootReady = false;
  let _activeTab = 'candles';
  let _selectedChar = '';
  let _selectedAccount = '';
  let _selectedServer = '';
  let _selectedIdentity = '';
  let _myChars = [];
  let _candleMinutes = 60;
  let _candleDays = 7;
  let _dailySpan = 30;
  let _selectedDay = '';
  let _highlightedSessionId = null;
  let _ledgerPeriod = 'today';
  let _ledgerMode = 'all';
  let _ledgerOpen = false;
  let _battleMyKey = '';
  let _battleOppKey = '';
  let _battlePinnedOpp = null;
  let _predTargetDelta = 1;
  let _predHoursPerDay = 24;

  const identityOf = (c) => `${c.account_label || '계정1'}||${c.server_name || ''}||${c.character_name || ''}`;
  const buildIdentityQuery = () =>
    `&account_label=${encodeURIComponent(_selectedAccount || '계정1')}&server_name=${encodeURIComponent(_selectedServer || '')}`;

  function restoreHostedPanels() {
    const hostedRoot = document.getElementById('recordsHostedPanels');
    const assetsAnchor = document.getElementById('recPanelAssetsAnchor');
    const assetPanel = document.getElementById('recPanelAssets');
    if (assetPanel && assetsAnchor && assetPanel.parentElement !== assetsAnchor) {
      assetsAnchor.appendChild(assetPanel);
    }
    if (assetPanel) assetPanel.classList.add('hidden');
    for (const id of ['recPanelSubchars', 'recPanelDaily', 'recPanelSessions']) {
      const p = document.getElementById(id);
      if (p) {
        if (hostedRoot && p.parentElement !== hostedRoot) hostedRoot.appendChild(p);
        p.classList.add('hidden');
      }
    }
  }

  function renderItemChip(it) {
    if (typeof it === 'string') {
      return `<span class="item-chip">${esc(it)}</span>`;
    }
    if (!it || typeof it !== 'object') return '';
    const name = String(it.name || '').trim();
    if (!name) return '';
    const bless = String(it.bless || '').trim();
    const blessCls = bless === '축복' ? ' item-bless' : bless === '저주' ? ' item-curse' : '';
    const partTitle = [it.body_part, it.category, it.swap ? '스왑장비' : '', bless && bless !== '일반' ? bless : ''].filter(Boolean).join(' · ');
    return `<span class="item-chip${blessCls}" title="${esc(partTitle || name)}"><span>${esc(name)}</span>${
      it.swap ? `<span style="font-size:10px;color:var(--green-text)">[스왑]</span>` : ''
    }${
      bless && bless !== '일반' ? `<span style="font-size:10px;opacity:0.9">[${esc(bless)}]</span>` : ''
    }</span>`;
  }

  function renderStatRadarSvg(seriesList, size = 250) {
    const axes = [
      { key: 'stat_str', label: 'STR' },
      { key: 'stat_dex', label: 'DEX' },
      { key: 'stat_int', label: 'INT' },
      { key: 'stat_con', label: 'CON' },
      { key: 'stat_wis', label: 'WIS' },
      { key: 'stat_cha', label: 'CHA' },
    ];
    const validSeries = (seriesList || []).filter((s) =>
      axes.some((a) => s.stats?.[a.key] != null && Number.isFinite(Number(s.stats[a.key])))
    );
    if (!validSeries.length) {
      return `<div style="color:var(--muted);font-size:12px;padding:18px 0;text-align:center">6스탯 정보 없음</div>`;
    }
    let maxVal = 25;
    validSeries.forEach((s) => {
      axes.forEach((a) => {
        const v = Number(s.stats?.[a.key] ?? 0);
        if (v > maxVal) maxVal = Math.ceil(v / 5) * 5;
      });
    });

    const cx = size / 2;
    const cy = size / 2;
    const r = size * 0.34;
    const angleAt = (i) => (-Math.PI / 2) + (i * 2 * Math.PI) / 6;
    const pt = (i, ratio) => {
      const a = angleAt(i);
      return [cx + Math.cos(a) * r * ratio, cy + Math.sin(a) * r * ratio];
    };

    let svg = `<svg viewBox="0 0 ${size} ${size}" style="width:100%;max-width:${size}px;height:auto;display:block;margin:0 auto">`;
    [0.25, 0.5, 0.75, 1].forEach((lvl) => {
      const pts = axes.map((_, i) => pt(i, lvl).map((n) => n.toFixed(1)).join(',')).join(' ');
      svg += `<polygon points="${pts}" fill="none" stroke="var(--border)" stroke-width="1"/>`;
    });
    axes.forEach((ax, i) => {
      const [x2, y2] = pt(i, 1);
      const [lx, ly] = pt(i, 1.24);
      svg += `<line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--border)" stroke-width="1"/>`;
      svg += `<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" fill="var(--muted)" font-size="11" font-weight="700">${ax.label}</text>`;
    });

    const palette = ['#f59e0b', '#38bdf8', '#4ade80', '#f472b6'];
    validSeries.forEach((s, idx) => {
      const col = s.color || palette[idx % palette.length];
      const coords = axes.map((ax, i) => {
        const val = Math.max(0, Number(s.stats?.[ax.key] ?? 0));
        return pt(i, Math.min(1, val / maxVal));
      });
      const polyPts = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
      svg += `<polygon points="${polyPts}" fill="${col}" fill-opacity="0.18" stroke="${col}" stroke-width="2"/>`;
      coords.forEach(([x, y]) => {
        svg += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="${col}"/>`;
      });
    });
    svg += `</svg>`;

    const legend = validSeries.map((s, idx) => {
      const col = s.color || palette[idx % palette.length];
      const vals = axes.map((a) => `${a.label} ${s.stats?.[a.key] ?? '-'}`).join(' · ');
      return `<div style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted)">
        <span style="width:10px;height:10px;border-radius:2px;background:${col};display:inline-block;flex:none"></span>
        <b style="color:var(--text)">${esc(s.label)}</b>
        <span>(${esc(vals)})</span>
      </div>`;
    }).join('');
    return `${svg}<div style="display:grid;gap:4px;margin-top:6px">${legend}</div>`;
  }

  function makeCandles(samples, key, minutes) {
    const valid = (samples || [])
      .filter((x) => x[key] != null)
      .map((x) => ({ ...x, _ms: new Date(x.captured_at).getTime(), _v: Number(x[key]) }))
      .filter((x) => Number.isFinite(x._ms) && Number.isFinite(x._v));
    const buckets = new Map();
    for (const x of valid) {
      let bucket;
      if (minutes === 1440) {
        const localDay = new Date(x._ms);
        localDay.setHours(0, 0, 0, 0);
        bucket = localDay.getTime();
      } else {
        bucket = Math.floor(x._ms / (minutes * 60000));
      }
      const group = key === 'exp_percent' ? `${bucket}|${x.level ?? '?'}` : String(bucket);
      if (!buckets.has(group)) buckets.set(group, []);
      buckets.get(group).push(x);
    }
    const out = [];
    const previousByLevel = {};
    for (const [, arr] of [...buckets.entries()].sort((a, b) => a[1][0]._ms - b[1][0]._ms)) {
      arr.sort((a, b) => a._ms - b._ms);
      const level = arr[arr.length - 1].level;
      const previous = key === 'exp_percent' ? previousByLevel[level] : previousByLevel.all;
      const open = previous == null ? arr[0]._v : previous;
      const close = arr[arr.length - 1]._v;
      const high = Math.max(open, ...arr.map((x) => x._v));
      const low = Math.min(open, ...arr.map((x) => x._v));
      if (high !== low) {
        const last = arr[arr.length - 1];
        out.push({
          time: last.captured_at,
          open,
          high,
          low,
          close,
          level: last.level,
        });
      }
      if (key === 'exp_percent') previousByLevel[level] = close;
      else previousByLevel.all = close;
    }
    return out;
  }

  function drawCandlesSvg(rows, kind, minutes) {
    if (!rows.length) {
      return `<svg viewBox="0 0 760 220" style="width:100%;height:220px;display:block"><text x="24" y="115" fill="var(--muted)" font-size="13">선택한 기간에 변화가 발생한 구간이 없습니다.</text></svg>`;
    }
    const vals = rows.flatMap((x) => [Number(x.low), Number(x.high)]).filter(Number.isFinite);
    if (!vals.length) return '';
    let min = Math.min(...vals);
    let max = Math.max(...vals);
    if (min === max) {
      const pad = Math.abs(min) * 0.001 || 1;
      min -= pad;
      max += pad;
    }
    const slot = 40;
    const left = 76;
    const W = Math.max(760, left + rows.length * slot + 28);
    const right = left + rows.length * slot;
    const top = 28;
    const bottom = 188;
    const span = max - min;
    const y = (v) => bottom - ((Number(v) - min) / span) * (bottom - top);

    let out = `<svg viewBox="0 0 ${W} 240" style="width:${W}px;min-width:100%;height:240px;display:block">`;
    for (let j = 0; j <= 4; j++) {
      const v = max - (span * j) / 4;
      const yy = top + ((bottom - top) * j) / 4;
      const axis = kind === 'xp' ? `${Number(v).toFixed(2)}%` : fmt(v);
      out += `<line x1="${left}" y1="${yy.toFixed(1)}" x2="${right}" y2="${yy.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 4"/>`;
      out += `<text x="${left - 8}" y="${(yy + 4).toFixed(1)}" text-anchor="end" fill="var(--muted)" font-size="10">${esc(axis)}</text>`;
    }
    out += `<line x1="${left}" y1="${bottom}" x2="${right}" y2="${bottom}" stroke="var(--border-strong)"/>`;

    rows.forEach((r, i) => {
      const x = left + (i + 0.5) * slot;
      const yo = y(r.open);
      const yc = y(r.close);
      const yh = y(r.high);
      const yl = y(r.low);
      const up = Number(r.close) >= Number(r.open);
      const col = up ? 'var(--green-text)' : 'var(--red-text)';
      const delta = Number(r.close) - Number(r.open);
      const label = kind === 'xp'
        ? `${delta > 0 ? '+' : ''}${delta.toFixed(3)}%p`
        : `${delta > 0 ? '+' : ''}${fmt(delta)}`;
      const bodyTop = Math.min(yo, yc);
      const bodyH = Math.max(2, Math.abs(yc - yo));
      out += `<g>
        <title>${esc(String(r.time).replace('T', ' ').slice(0, 16))} | ${esc(label)}</title>
        <line x1="${x}" y1="${yh.toFixed(1)}" x2="${x}" y2="${yl.toFixed(1)}" stroke="${col}" stroke-width="1.6"/>
        <rect x="${x - 6}" y="${bodyTop.toFixed(1)}" width="12" height="${bodyH.toFixed(1)}" fill="${col}" rx="1.5"/>
        <text x="${x}" y="${Math.max(13, bodyTop - 6).toFixed(1)}" text-anchor="middle" fill="${col}" font-size="9" font-weight="700">${esc(label)}</text>
      </g>`;
    });

    const ticks = [...new Set([0, Math.floor((rows.length - 1) / 2), rows.length - 1])].filter((i) => i >= 0);
    ticks.forEach((i) => {
      const x = left + (i + 0.5) * slot;
      const lbl = minutes === 1440
        ? String(rows[i].time || '').slice(0, 10)
        : String(rows[i].time || '').replace('T', ' ').slice(5, 16);
      out += `<text x="${x}" y="212" text-anchor="middle" fill="var(--muted)" font-size="10">${esc(lbl)}</text>`;
      if (kind === 'xp' && rows[i].level != null) {
        out += `<text x="${x}" y="227" text-anchor="middle" fill="var(--muted)" font-size="9">Lv ${esc(rows[i].level)}</text>`;
      }
    });
    out += `</svg>`;
    return out;
  }

  function render24hActivityTimeline(samples, sessions, mainRecord = null, opts = {}) {
    const selectedDay = String(opts.selectedDay || '').trim();
    const highlightRange = opts.highlightRange || null;
    let now = Date.now();
    let titleText = '⏱ 최근 24시간 위치 기반 활동 타임라인';
    if (selectedDay && /^\d{4}-\d{2}-\d{2}$/.test(selectedDay)) {
      const endOfDay = new Date(`${selectedDay}T23:59:59.999`).getTime();
      if (Number.isFinite(endOfDay)) {
        const isToday = new Date().toLocaleDateString('sv-SE') === selectedDay;
        now = isToday ? Date.now() : (endOfDay + 1);
        titleText = isToday
          ? `⏱ ${selectedDay} (오늘) 24시간 위치 기반 활동 타임라인`
          : `⏱ ${selectedDay} 위치 기반 활동 타임라인 (00~24시)`;
      }
    }
    let slots;
    if (window.LinStatus?.build24hActivitySlots) {
      slots = window.LinStatus.build24hActivitySlots(samples, sessions, mainRecord, now).map((s) => ({
        hourStart: s.hourStart,
        hourEnd: s.hourEnd,
        hourLabel: s.label,
        state: s.st,
        locName: s.locName,
      }));
    } else {
      const start24 = now - 24 * 3600_000;
      const pts = (samples || [])
        .map((s) => ({ ...s, _ms: new Date(s.captured_at).getTime() }))
        .filter((s) => Number.isFinite(s._ms) && s._ms >= start24 && s._ms <= now)
        .sort((a, b) => a._ms - b._ms);

      slots = [];
      for (let h = 23; h >= 0; h--) {
        const bStart = now - (h + 1) * 3600_000;
        const bEnd = now - h * 3600_000;
        const hourLabel = new Date(bEnd).toLocaleTimeString('ko-KR', { hour: '2-digit', hour12: false });
        const inSlot = pts.filter((p) => p._ms >= bStart && p._ms < bEnd);
        let state = 'offline';
        let locName = '활동 기록 없음';
        if (inSlot.length) {
          const anyOnline = inSlot.some((p) => p.is_online === 1 || p.is_online === true);
          const allOffline = inSlot.every((p) => p.is_online === 0 || p.is_online === false);
          const loc = inSlot.map((p) => p.location).filter(Boolean).pop() || '';
          if (allOffline) {
            state = 'offline';
            locName = loc ? `${loc} (오프라인)` : '오프라인';
          } else if (loc && isTownLocation(loc)) {
            state = 'town';
            locName = loc;
          } else if (anyOnline) {
            state = 'hunt';
            locName = loc || '사냥터';
          }
        } else {
          const matchingSess = (sessions || []).find((ss) => {
            const st = new Date(ss.started_at).getTime();
            const en = ss.ended_at ? new Date(ss.ended_at).getTime() : now;
            return Number.isFinite(st) && st < bEnd && en > bStart;
          });
          if (matchingSess) {
            state = isTownLocation(matchingSess.hunt_location) ? 'town' : 'hunt';
            locName = matchingSess.hunt_location || '사냥터';
          }
        }
        slots.push({ hourStart: bStart, hourEnd: bEnd, hourLabel, state, locName });
      }
    }

    let huntMins = 0;
    let townMins = 0;
    let offlineMins = 0;
    for (const s of slots) {
      if (s.state === 'hunt') huntMins += 60;
      else if (s.state === 'town') townMins += 60;
      else offlineMins += 60;
    }

    const colorOf = (st) => st === 'hunt' ? '#22c55e' : st === 'town' ? '#f59e0b' : 'var(--surface-alt)';
    const labelOf = (st) => st === 'hunt' ? '사냥터' : st === 'town' ? '마을/대기' : '오프라인/미수집';

    return `
      <div id="phase2TimelineBox" style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:14px;margin-bottom:16px">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
          <div>
            <div style="font-size:14px;font-weight:700">${esc(titleText)}</div>
            <div style="font-size:12px;color:var(--muted)">사냥터 <b style="color:var(--green-text)">${(huntMins/60).toFixed(0)}h</b> · 마을/대기 <b style="color:var(--accent-text)">${(townMins/60).toFixed(0)}h</b> · 오프라인/미수집 <b>${(offlineMins/60).toFixed(0)}h</b>${highlightRange ? ' · <span style="color:#fbbf24;font-weight:600">선택 사냥 구간 강조 중</span>' : ''}</div>
          </div>
          <div style="display:flex;gap:12px;font-size:11px;color:var(--muted)">
            <span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#22c55e;margin-right:4px"></span>사냥터</span>
            <span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#f59e0b;margin-right:4px"></span>마을/대기</span>
            <span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:var(--surface-alt);border:1px solid var(--border);margin-right:4px"></span>오프라인/미수집</span>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(24,minmax(8px,1fr));gap:3px;align-items:end">
          ${slots.map((s) => {
            const isHi = highlightRange && Number.isFinite(s.hourStart) && Number.isFinite(s.hourEnd)
              && s.hourStart < highlightRange.end && s.hourEnd > highlightRange.start;
            const barStyle = isHi
              ? `height:28px;border-radius:4px;background:${colorOf(s.state)};border:2px solid #fbbf24;box-shadow:0 0 8px rgba(251,191,36,0.55)`
              : `height:26px;border-radius:4px;background:${colorOf(s.state)};border:1px solid var(--border);${highlightRange ? 'opacity:0.45' : ''}`;
            return `
            <div data-slot-start="${s.hourStart ?? ''}" data-slot-end="${s.hourEnd ?? ''}" title="${esc(String(s.hourLabel ?? '').replace(/시+$/, ''))}시 · ${labelOf(s.state)} (${esc(s.locName)})" style="text-align:center;cursor:help">
              <div style="${barStyle}"></div>
              <div style="font-size:9px;color:${isHi ? '#fbbf24' : 'var(--muted)'};font-weight:${isHi ? '700' : '400'};margin-top:3px">${esc(s.hourLabel)}</div>
            </div>
          `;
          }).join('')}
        </div>
      </div>
    `;
  }

  async function refreshCharSelector() {
    try {
      const data = await fetchJson('/api/records?scope=mine');
      _myChars = data.records || [];
      const sel = document.getElementById('phase2CharSelect');
      if (!sel) return;
      if (!_myChars.length) {
        sel.innerHTML = '<option value="">캐릭터 없음</option>';
        _selectedChar = '';
        _selectedAccount = '';
        _selectedServer = '';
        _selectedIdentity = '';
        return;
      }
      if (!_selectedIdentity || !_myChars.some((c) => identityOf(c) === _selectedIdentity)) {
        const main = _myChars.find((c) => Number(c.is_main) === 1) || _myChars[0];
        _selectedIdentity = identityOf(main);
      }
      const selected = _myChars.find((c) => identityOf(c) === _selectedIdentity) || _myChars[0];
      _selectedChar = selected.character_name || '';
      _selectedAccount = selected.account_label || '계정1';
      _selectedServer = selected.server_name || '';
      sel.innerHTML = _myChars.map((c, i) => {
        const mark = Number(c.is_main) === 1 ? '★ ' : '';
        return `<option value="${i}"${identityOf(c) === _selectedIdentity ? ' selected' : ''}>${mark}${esc(c.character_name)} (${esc(c.account_label || '계정1')} · ${esc(c.server_name || '서버 미상')}${c.level != null ? ` · Lv.${c.level}` : ''})</option>`;
      }).join('');
    } catch {}
  }

  function ensureRoot() {
    let root = document.getElementById('phase2');
    if (!root) {
      root = document.createElement('div');
      root.id = 'phase2';
      document.querySelector('#analysisView')?.appendChild(root) ||
        document.querySelector('main')?.appendChild(root) ||
        document.body.appendChild(root);
    }
    if (!_rootReady) {
      root.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px">
          <div class="phase2-tabs" style="display:flex;gap:6px;flex-wrap:wrap">
            <button data-tab="candles" class="seg-tab active" type="button">📈 성장 · 사냥 기록</button>
            <button data-tab="prediction" class="seg-tab" type="button">⏳ 성장 예측</button>
            <button data-tab="hunt-compare" class="seg-tab" type="button">🗺 사냥터 비교</button>
            <button data-tab="equip-timeline" class="seg-tab" type="button">⚔ 장비 · 강화 타임라인</button>
            <button data-tab="battle" class="seg-tab" type="button">⚔ 나 vs 전투</button>
            <button data-tab="subchars" class="seg-tab" type="button">👥 계정 내 부캐</button>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <select id="phase2CharSelect" class="select" style="min-height:36px;padding:6px 10px;font-size:13px;min-width:190px"></select>
            <button id="phase2RefreshBtn" class="btn btn-secondary btn-sm" type="button">새로고침</button>
          </div>
        </div>
        <div id="phase2-content" class="panel"></div>
      `;
      root.querySelectorAll('.phase2-tabs button').forEach((b) => {
        b.onclick = () => {
          root.querySelectorAll('.phase2-tabs button').forEach((x) => x.classList.remove('active'));
          b.classList.add('active');
          _activeTab = b.dataset.tab;
          renderTab(_activeTab);
        };
      });
      const sel = document.getElementById('phase2CharSelect');
      if (sel) {
        sel.onchange = () => {
          const selected = _myChars[Number(sel.value)];
          if (!selected) return;
          _selectedChar = selected.character_name || '';
          _selectedAccount = selected.account_label || '계정1';
          _selectedServer = selected.server_name || '';
          _selectedIdentity = `${_selectedAccount}||${_selectedServer}||${_selectedChar}`;
          _selectedDay = '';
          _highlightedSessionId = null;
          renderTab(_activeTab);
        };
      }
      const refBtn = document.getElementById('phase2RefreshBtn');
      if (refBtn) {
        refBtn.onclick = async () => {
          if (_activeTab === 'subchars') {
            await window.loadMyDashboard?.();
          }
          await refreshCharSelector();
          renderTab(_activeTab);
        };
      }
      _rootReady = true;
    }
    return root;
  }

  async function renderHostedSectionTab(panelId, title, subtitle) {
    const el = document.getElementById('phase2-content');
    const panel = document.getElementById(panelId);
    if (!panel) {
      el.innerHTML = `<p style="color:var(--muted)">${esc(title)} 패널을 찾을 수 없습니다.</p>`;
      return;
    }
    const needsLoad = (
      (panelId === 'recPanelSubchars' && !document.getElementById('mySubcharsContainer')?.innerHTML.trim()) ||
      (panelId === 'recPanelDaily' && !document.getElementById('myDailyBody')?.innerHTML.trim()) ||
      (panelId === 'recPanelSessions' && !document.getElementById('mySessionsBody')?.innerHTML.trim())
    );
    if (needsLoad && typeof window.loadMyDashboard === 'function') {
      el.innerHTML = `<p style="color:var(--muted)">${esc(title)} 데이터를 불러오는 중...</p>`;
      await window.loadMyDashboard();
    }
    el.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px">
        <div>
          <div style="font-size:14px;font-weight:700">${esc(title)}</div>
          <div style="font-size:11px;color:var(--muted)">${esc(subtitle)}</div>
        </div>
      </div>
      <div id="phase2HostedMount"></div>
    `;
    const host = document.getElementById('phase2HostedMount');
    if (host) {
      host.appendChild(panel);
      panel.classList.remove('hidden');
    }
  }

  function renderAssetsTab() {
    const el = document.getElementById('phase2-content');
    const panel = document.getElementById('recPanelAssets');
    if (!panel) {
      el.innerHTML = '<p style="color:var(--muted)">자산 보고서 패널을 찾을 수 없습니다.</p>';
      return;
    }
    el.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px">
        <div>
          <div style="font-size:14px;font-weight:700">💰 다계정 자산 비교 · 월간 자산 보고서</div>
          <div style="font-size:11px;color:var(--muted)">등록 KRW 시세 기준 평가액과 월별 수량·시세 변동 기여를 한곳에서 확인합니다.</div>
        </div>
      </div>
      <div id="phase2AssetsHost"></div>
    `;
    const host = document.getElementById('phase2AssetsHost');
    if (host) {
      host.appendChild(panel);
      panel.classList.remove('hidden');
      window.renderAssetOverview?.();
      window.renderAssetMonthlyReport?.();
    }
  }

  function renderTab(name) {
    restoreHostedPanels();
    switch (name) {
      case 'candles':
      case 'daily':
      case 'sessions':
        return renderCandlesAndActivity();
      case 'prediction': return renderPrediction();
      case 'hunt-compare': return renderHuntCompare();
      case 'equip-timeline': return renderEquipTimeline();
      case 'battle':
      case 'compare': return renderBattle();
      case 'subchars': return renderHostedSectionTab('recPanelSubchars', '👥 계정 내 부캐 (Lv.10+ 또는 아데나 1,000+ · 최대 10캐릭)', '계정별 대표 외 부캐릭터 현황을 확인합니다.');
      default:
        return renderCandlesAndActivity();
    }
  }

  const isPureOrLegacyTownSession = (h) => {
    const loc = String(h?.hunt_location || h?.location || '').trim();
    if (!loc || !isTownLocation(loc)) return false;
    if (Number(h?.location_edited || 0) === 1) return false;
    const dur = Number(h?.duration_minutes || 0);
    const expPct = Number(h?.exp_gain_percent ?? 0);
    const expAbs = Number(h?.exp_gained ?? h?.exp_gain ?? 0);
    const hasExpGain = expPct > 0 || expAbs > 0 || Number(h?.exp_per_hour || 0) > 0;
    return !hasExpGain || dur > 20;
  };

  function renderRecentHuntSegments(sessions, opts = {}) {
    const selectedDay = String(opts.selectedDay || '').trim();
    const highlightedId = opts.highlightedId != null ? String(opts.highlightedId) : '';
    const maxCount = selectedDay ? 24 : (opts.maxCount || 4);
    const visibleSessions = (sessions || []).filter((h) => h.started_at && !isPureOrLegacyTownSession(h));
    const title = selectedDay
      ? `⚔ ${selectedDay} 사냥 구간 · 위험도 (${visibleSessions.length}건)`
      : `⚔ 최근 사냥 구간 요약 (최대 ${maxCount}개)`;
    const rows = visibleSessions.slice(0, maxCount);
    if (!rows.length) {
      return `
        <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:12px;margin-top:14px">
          <div style="font-size:13px;font-weight:700;margin-bottom:4px">${esc(title)}</div>
          <div style="color:var(--muted);font-size:12px">${selectedDay ? '선택한 날짜에 기록된 사냥 구간이 없습니다.' : '아직 기록된 사냥 구간이 없습니다.'}</div>
        </div>
      `;
    }
    const fmtClock = (iso, withDate) => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '-';
      return d.toLocaleString('ko-KR', withDate
        ? { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }
        : { hour: '2-digit', minute: '2-digit' });
    };
    const riskMeta = (h) => {
      const r = String(h.risk_level || '').toLowerCase();
      if (r === 'danger' || r === 'high' || Number(h.alarm_count || 0) >= 5) return { text: '위험', bg: 'rgba(239,68,68,0.16)', col: 'var(--red-text)' };
      if (r === 'warning' || r === 'medium' || Number(h.alarm_count || 0) > 0) return { text: '주의', bg: 'rgba(245,158,11,0.16)', col: 'var(--accent-text)' };
      return { text: '안전', bg: 'rgba(34,197,94,0.14)', col: 'var(--green-text)' };
    };
    const cards = rows.map((h) => {
      const sid = String(h.id ?? `${h.started_at}|${h.hunt_location || ''}`);
      const isSelected = highlightedId && highlightedId === sid;
      const st = fmtClock(h.started_at, true);
      const en = h.ended_at ? fmtClock(h.ended_at, false) : '진행 중';
      const mins = Number(h.duration_minutes || 0);
      const dur = mins > 0 ? `${Math.floor(mins / 60)}시간 ${Math.round(mins % 60)}분` : (h.ended_at ? '1분 미만' : '진행 중');
      const hrs = mins > 0 ? mins / 60 : 0;
      const adenaPerH = hrs > 0 && h.adena_gain != null ? Math.round(Number(h.adena_gain) / hrs) : null;
      const pctPerH = h.percent_per_hour != null
        ? Number(h.percent_per_hour)
        : (hrs > 0 && h.exp_gain_percent != null ? Number(h.exp_gain_percent) / hrs : null);
      const isAutoMerged = Boolean(h.auto_merged) || (String(h.note || '').includes('경계 자동 결합'));
      const editedBadge = Number(h.location_edited) === 1
        ? ` <span style="font-size:10px;padding:1px 6px;border-radius:10px;background:rgba(245,158,11,0.16);color:var(--accent-text);border:1px solid rgba(245,158,11,0.35)" title="${esc(h.original_location ? '기존: ' + h.original_location : '마을 기록에서 수정됨')}">${isAutoMerged ? '(보정)' : '(수정)'}</span>`
        : (isAutoMerged ? ` <span style="font-size:10px;padding:1px 6px;border-radius:10px;background:rgba(34,197,94,0.14);color:var(--green-text);border:1px solid rgba(34,197,94,0.35)" title="마을 경계 10분 경험치 상승이 인접 사냥터에 자동 결합됨">(보정)</span>` : '');
      const risk = riskMeta(h);
      const minHp = h.min_hp_pct != null ? `최저 HP ${Number(h.min_hp_pct).toFixed(1)}%` : '';
      const editableList = Array.isArray(h.editable_locations) ? h.editable_locations : [];
      const editBox = h.can_edit_location && editableList.length ? `
        <div style="display:flex;gap:6px;align-items:center;margin-top:8px" data-no-card-toggle="1">
          <select class="select" data-p2-loc-sel="${h.id}" style="min-height:30px;padding:4px 8px;font-size:11px;flex:1">
            ${editableList.map((loc) => `<option value="${esc(loc)}"${loc === h.hunt_location ? ' selected' : ''}>${esc(loc)}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-secondary btn-sm" data-p2-loc-save="${h.id}" style="white-space:nowrap;font-size:11px;padding:4px 8px">위치 수정</button>
        </div>
      ` : '';
      return `
        <div data-p2-session-card="${esc(sid)}" title="클릭하면 위 24시간 타임라인에서 해당 시간대를 강조합니다" style="background:var(--surface-alt);border:${isSelected ? '2px solid #fbbf24' : '1px solid var(--border)'};border-radius:9px;padding:10px;font-size:12px;cursor:pointer;${isSelected ? 'box-shadow:0 0 10px rgba(251,191,36,0.25)' : ''}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <div style="font-weight:700">${esc(st)} ~ ${esc(en)}</div>
            <span style="font-size:10px;padding:1px 6px;border-radius:10px;background:${risk.bg};color:${risk.col};font-weight:600">${risk.text}</span>
          </div>
          <div style="color:var(--muted);margin-top:3px">${esc(h.hunt_location || '사냥터 미지정')}${editedBadge} · ${esc(dur)}${minHp ? ` · ${minHp}` : ''}</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px">
            <div style="background:var(--bg);padding:6px;border-radius:6px"><span style="color:var(--muted);font-size:11px">획득 경험치</span><br><b style="color:var(--green-text)">${h.exp_gain_percent != null ? `${Number(h.exp_gain_percent) >= 0 ? '+' : ''}${Number(h.exp_gain_percent).toFixed(4)}%` : '-'}</b></div>
            <div style="background:var(--bg);padding:6px;border-radius:6px"><span style="color:var(--muted);font-size:11px">시간당 EXP</span><br><b style="color:var(--green-text)">${h.exp_per_hour != null ? `${fmt(Math.round(Number(h.exp_per_hour)))} EXP/h` : '-'}</b></div>
            <div style="background:var(--bg);padding:6px;border-radius:6px"><span style="color:var(--muted);font-size:11px">시간당 경험치 %</span><br><b style="color:var(--green-text)">${pctPerH != null ? `${pctPerH.toFixed(4)}%/h` : '-'}</b></div>
            <div style="background:var(--bg);padding:6px;border-radius:6px"><span style="color:var(--muted);font-size:11px">시간당 아데나</span><br><b style="color:var(--accent-text)">${adenaPerH != null ? `${fmt(adenaPerH)}/h` : '-'}</b></div>
          </div>
          ${editBox}
          ${Number(h.alarm_count) > 0 ? `<div style="margin-top:6px;color:var(--red-text);font-size:11px">경보 ${h.alarm_count || 0}회</div>` : ''}
        </div>
      `;
    }).join('');
    return `
      <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:12px;margin-top:14px">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px">
          <div style="font-size:13px;font-weight:700">${esc(title)}</div>
          <span style="font-size:11px;color:var(--muted)">카드를 클릭하면 위 타임라인에서 해당 시간대가 강조됩니다</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px">${cards}</div>
      </div>
    `;
  }

  function renderDailySummaryStrip(dailyRows, spanDays, selectedDay) {
    const sorted = (dailyRows || [])
      .slice()
      .sort((a, b) => String(a.summary_date || '').localeCompare(String(b.summary_date || '')));
    const sliced = sorted.slice(-spanDays);
    const maxExp = Math.max(0.01, ...sliced.map((d) => Math.max(0, Number(d.exp_gain_percent || 0))));
    const fmtDur = (mins) => {
      const m = Math.max(0, Math.round(Number(mins || 0)));
      if (!m) return '-';
      const h = Math.floor(m / 60);
      const r = m % 60;
      return h ? `${h}h${r ? ` ${r}m` : ''}` : `${r}m`;
    };
    const barsHtml = sliced.length ? sliced.map((d) => {
      const dateStr = String(d.summary_date || '');
      const exp = Number(d.exp_gain_percent || 0);
      const pctH = exp > 0 ? Math.max(8, Math.min(100, (exp / maxExp) * 100)) : 4;
      const alarms = Number(d.alarm_count || 0);
      const isSel = selectedDay === dateStr;
      const barCol = isSel ? '#fbbf24' : (exp > 0 ? '#22c55e' : 'var(--surface-alt)');
      const tip = `${dateStr} · 경험치 ${exp >= 0 ? '+' : ''}${exp.toFixed(3)}% · 사냥 ${fmtDur(d.hunt_minutes)} · 경보 ${alarms}회`;
      return `
        <button type="button" data-p2-day="${esc(dateStr)}" title="${esc(tip)}" style="flex:1;min-width:22px;background:${isSel ? 'rgba(251,191,36,0.12)' : 'transparent'};border:${isSel ? '1px solid #fbbf24' : '1px solid transparent'};border-radius:6px;padding:4px 2px;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:3px;color:inherit">
          <span style="font-size:9px;color:${alarms > 0 ? 'var(--red-text)' : 'transparent'};line-height:1">${alarms > 0 ? `▲${alarms}` : '·'}</span>
          <div style="width:100%;max-width:24px;height:64px;display:flex;align-items:flex-end;justify-content:center">
            <div style="width:100%;height:${pctH}%;background:${barCol};border-radius:3px 3px 0 0;border:1px solid var(--border)"></div>
          </div>
          <span class="mono" style="font-size:9px;color:${isSel ? '#fbbf24' : 'var(--muted)'};font-weight:${isSel ? '700' : '400'}">${esc(dateStr.slice(5))}</span>
        </button>
      `;
    }).join('') : '<div style="color:var(--muted);font-size:12px;padding:12px 0">아직 일별 성장 요약 기록이 없습니다.</div>';

    const tableRows = sorted.slice().reverse().slice(0, 30).map((d) => {
      const dateStr = String(d.summary_date || '');
      const isSel = selectedDay === dateStr;
      const exp = d.exp_gain_percent != null ? `${Number(d.exp_gain_percent) >= 0 ? '+' : ''}${Number(d.exp_gain_percent).toFixed(4)}%` : '-';
      const adena = d.adena_gain != null ? fmtSigned(d.adena_gain) : '-';
      const alarms = Number(d.alarm_count || 0);
      return `
        <tr data-p2-day="${esc(dateStr)}" style="cursor:pointer;${isSel ? 'background:rgba(251,191,36,0.12)' : ''}">
          <td class="mono" style="padding:6px 8px;border-bottom:1px solid var(--border);font-weight:${isSel ? '700' : '400'};color:${isSel ? '#fbbf24' : 'inherit'}">${esc(dateStr)}</td>
          <td class="mono" style="padding:6px 8px;border-bottom:1px solid var(--border);text-align:right;color:var(--green-text)">${esc(exp)}</td>
          <td class="mono" style="padding:6px 8px;border-bottom:1px solid var(--border);text-align:right">${esc(adena)}</td>
          <td class="mono" style="padding:6px 8px;border-bottom:1px solid var(--border);text-align:right">${esc(fmtDur(d.hunt_minutes))}</td>
          <td class="mono" style="padding:6px 8px;border-bottom:1px solid var(--border);text-align:right;color:${alarms > 0 ? 'var(--red-text)' : 'var(--muted)'}">${alarms}회</td>
        </tr>
      `;
    }).join('');

    return `
      <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin-bottom:14px">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
          <div>
            <div style="font-size:14px;font-weight:700">📅 일별 성장 요약 · 날짜를 클릭해 타임라인·사냥 구간 보기</div>
            <div style="font-size:11px;color:var(--muted)">${selectedDay ? `선택된 날짜: <b style="color:#fbbf24">${esc(selectedDay)}</b> (다시 클릭하면 전체 보기로 돌아갑니다)` : `최근 ${spanDays}일 경험치% · 사냥 시간 · 경보 (막대를 누르면 그날 기록으로 연동됩니다)`}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            ${selectedDay ? '<button type="button" data-p2-day-clear="1" class="btn btn-sm btn-secondary">전체 기간</button>' : ''}
            <button type="button" data-p2-span="7" class="btn btn-sm ${spanDays === 7 ? 'btn-primary' : 'btn-secondary'}">7일</button>
            <button type="button" data-p2-span="30" class="btn btn-sm ${spanDays === 30 ? 'btn-primary' : 'btn-secondary'}">30일</button>
          </div>
        </div>
        <div style="overflow-x:auto;padding-bottom:2px">
          <div style="display:flex;align-items:flex-end;gap:3px;min-width:${Math.max(240, sliced.length * 26)}px;border-bottom:1px solid var(--border)">${barsHtml}</div>
        </div>
        ${sorted.length ? `
          <details style="margin-top:8px">
            <summary style="cursor:pointer;font-size:12px;color:var(--muted)">일별 요약 표 펼쳐보기 (${Math.min(30, sorted.length)}일)</summary>
            <div style="overflow-x:auto;margin-top:6px">
              <table style="width:100%;font-size:12px;border-collapse:collapse;min-width:460px">
                <thead>
                  <tr style="color:var(--muted)">
                    <th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--border)">날짜</th>
                    <th style="text-align:right;padding:6px 8px;border-bottom:1px solid var(--border)">경험치 %</th>
                    <th style="text-align:right;padding:6px 8px;border-bottom:1px solid var(--border)">아데나 증감</th>
                    <th style="text-align:right;padding:6px 8px;border-bottom:1px solid var(--border)">사냥 시간</th>
                    <th style="text-align:right;padding:6px 8px;border-bottom:1px solid var(--border)">경보</th>
                  </tr>
                </thead>
                <tbody>${tableRows}</tbody>
              </table>
            </div>
          </details>
        ` : ''}
      </div>
    `;
  }

  function mergeItemDeltaLists(lists) {
    const agg = new Map();
    for (const list of lists || []) {
      for (const it of list || []) {
        if (!it || !it.name) continue;
        const d = Number(it.delta || 0);
        if (!Number.isFinite(d) || d === 0) continue;
        agg.set(it.name, (agg.get(it.name) || 0) + d);
      }
    }
    return [...agg.entries()]
      .filter(([, delta]) => delta !== 0)
      .map(([name, delta]) => ({ name, delta }))
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  }

  function renderLedgerItemsHtml(items, isFallback = false) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return '<span style="color:var(--muted)">-</span>';
    const fullTitle = list.map((it) => `${it.name} ${it.delta > 0 ? '+' : ''}${fmt(it.delta)}`).join(', ');
    const shown = list.slice(0, 3).map((it) => {
      const cls = it.delta > 0 ? 'var(--green-text)' : 'var(--red-text)';
      const bg = it.delta > 0 ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.12)';
      return `<span style="display:inline-block;padding:1px 5px;border-radius:4px;background:${bg};color:${cls};font-size:11px;margin:1px 2px 1px 0;white-space:nowrap">${esc(it.name)} <b>${it.delta > 0 ? '+' : ''}${fmt(it.delta)}</b></span>`;
    }).join('');
    const rest = list.length > 3 ? `<span style="font-size:10.5px;color:var(--muted);white-space:nowrap">외 ${list.length - 3}건</span>` : '';
    const tag = isFallback ? '<span style="font-size:10px;color:var(--muted);margin-left:3px">(최근)</span>' : '';
    return `<div title="${esc(fullTitle)}" style="display:flex;flex-wrap:wrap;align-items:center;gap:1px;max-width:260px">${shown}${rest}${tag}</div>`;
  }

  function buildLedgerHtml(samples, selectedDay = '', itemChangeTimeline = [], fallbackChanges = []) {
    const sorted = (samples || [])
      .map((s) => ({ ...s, _ms: new Date(s.captured_at).getTime() }))
      .filter((s) => Number.isFinite(s._ms))
      .sort((a, b) => a._ms - b._ms);

    const parsedTimeline = (itemChangeTimeline || [])
      .map((ev) => ({ _ms: new Date(ev.captured_at).getTime(), items: ev.items || [] }))
      .filter((ev) => Number.isFinite(ev._ms) && ev.items.length > 0)
      .sort((a, b) => a._ms - b._ms);

    const rows = [];
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i];
      const prev = i > 0 ? sorted[i - 1] : null;
      const sameLv = prev && prev.level != null && cur.level != null && prev.level === cur.level;
      const expDelta = sameLv && prev.exp_percent != null && cur.exp_percent != null
        ? Number(cur.exp_percent) - Number(prev.exp_percent)
        : null;
      const adenaDelta = prev && prev.total_adena != null && cur.total_adena != null
        ? Number(cur.total_adena) - Number(prev.total_adena)
        : null;
      const winStart = prev ? prev._ms : cur._ms - 35 * 60_000;
      const winEnd = i === sorted.length - 1 ? cur._ms + 35 * 60_000 : cur._ms;
      const matchedItems = parsedTimeline.length
        ? mergeItemDeltaLists(
            parsedTimeline
              .filter((ev) => ev._ms > winStart && ev._ms <= winEnd)
              .map((ev) => ev.items)
          )
        : [];
      rows.push({
        time_start: cur.captured_at,
        time_end: cur.captured_at,
        level: cur.level,
        exp_percent: cur.exp_percent,
        exp_delta: expDelta,
        total_adena: cur.total_adena,
        adena_delta: adenaDelta,
        location: cur.location || '',
        items: matchedItems,
        _itemsFallback: false,
        _ms: cur._ms,
      });
    }
    if (!parsedTimeline.length && Array.isArray(fallbackChanges) && fallbackChanges.length && rows.length) {
      const latestFallback = mergeItemDeltaLists([fallbackChanges]);
      if (latestFallback.length) {
        rows[rows.length - 1].items = latestFallback;
        rows[rows.length - 1]._itemsFallback = true;
      }
    }

    const now = new Date();
    let startMs = null;
    let endMs = null;
    if (!selectedDay) {
      if (_ledgerPeriod === 'today') {
        const d = new Date(now);
        d.setHours(0, 0, 0, 0);
        startMs = d.getTime();
      } else if (_ledgerPeriod === 'yesterday') {
        const d = new Date(now);
        d.setDate(d.getDate() - 1);
        d.setHours(0, 0, 0, 0);
        startMs = d.getTime();
        endMs = startMs + 86400_000 - 1;
      } else if (_ledgerPeriod === '7d') {
        startMs = now.getTime() - 7 * 86400_000;
      }
    }

    const filtered = rows.filter((r) => (!startMs || r._ms >= startMs) && (!endMs || r._ms <= endMs));
    const view = [];
    let idle = [];

    const fmtTime = (iso) => {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? '-' : d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
    };
    const fmtDur = (a, b) => {
      const m = Math.round(Math.max(0, new Date(b).getTime() - new Date(a).getTime()) / 60000);
      if (m < 1) return '1분 미만';
      const h = Math.floor(m / 60);
      const rem = m % 60;
      return `${h ? `${h}시간 ` : ''}${rem ? `${rem}분` : ''}`.trim();
    };

    const flushIdle = () => {
      if (!idle.length) return;
      if (idle.length >= 2) {
        view.push({ idle: true, time_start: idle[0].time_start, time_end: idle[idle.length - 1].time_end });
      } else {
        view.push(idle[0]);
      }
      idle = [];
    };

    if (_ledgerMode === 'xp') {
      let gains = [];
      const flushGains = () => {
        if (!gains.length) return;
        const first = gains[0];
        const last = gains[gains.length - 1];
        let expSum = 0;
        let hasExp = false;
        let adSum = 0;
        let hasAd = false;
        for (const g of gains) {
          if (g.exp_delta != null) { expSum += g.exp_delta; hasExp = true; }
          if (g.adena_delta != null) { adSum += g.adena_delta; hasAd = true; }
        }
        view.push({
          ...last,
          time_start: first.time_start,
          time_end: last.time_end,
          exp_delta: hasExp ? expSum : null,
          adena_delta: hasAd ? adSum : null,
          items: mergeItemDeltaLists(gains.map((g) => g.items)),
          _itemsFallback: gains.some((g) => g._itemsFallback) && gains.every((g) => !g.items?.length || g._itemsFallback),
          bundled: gains.length > 1,
        });
        gains = [];
      };
      for (const r of filtered) {
        if (r.exp_delta == null || Math.abs(r.exp_delta) < 1e-7) {
          flushGains();
          idle.push(r);
        } else {
          flushIdle();
          gains.push(r);
        }
      }
      flushIdle();
      flushGains();
    } else {
      for (const r of filtered) {
        const changed = (r.exp_delta != null && Math.abs(r.exp_delta) >= 1e-7)
          || (r.adena_delta != null && r.adena_delta !== 0)
          || (Array.isArray(r.items) && r.items.length > 0);
        if (!changed) idle.push(r);
        else {
          flushIdle();
          view.push(r);
        }
      }
      flushIdle();
    }

    view.reverse();
    const recentView = view.slice(0, 60);

    const dayBadge = selectedDay
      ? `<span style="font-size:11px;padding:2px 7px;border-radius:10px;background:rgba(251,191,36,0.14);color:#fbbf24;border:1px solid rgba(251,191,36,0.35);margin-left:6px">${esc(selectedDay)} 연동</span>`
      : '';
    return `
      <details data-ledger-details="1"${_ledgerOpen || selectedDay ? ' open' : ''} style="border-top:1px solid var(--border);margin-top:12px;padding-top:10px">
        <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;list-style:none;font-size:13px;font-weight:700">
          <span>📒 시간별 성장 · 재산 변동 기록 (${recentView.length}건)${dayBadge}</span>
          <span style="font-size:11px;color:var(--muted);font-weight:400">클릭하여 펼치기 / 접기 · 무변화 구간 자동 묶음</span>
        </summary>
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin:10px 0">
          <div style="font-size:11px;color:var(--muted)">${selectedDay ? `${esc(selectedDay)} 하루 동안의 표본 기준 (추가 서버 부하 없음)` : '이미 불러온 표본으로 계산되며 무변화 구간은 자동으로 묶어 표시합니다.'}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${!selectedDay ? [['today','오늘'],['yesterday','전날'],['7d','7일'],['all','전체']].map(([p,lbl]) =>
              `<button type="button" data-ledger-period="${p}" class="btn btn-sm ${_ledgerPeriod===p?'btn-primary':'btn-secondary'}">${lbl}</button>`
            ).join('') : ''}
            ${[['all','전체 변동'],['xp','경험치 변화 기준']].map(([m,lbl]) =>
              `<button type="button" data-ledger-mode="${m}" class="btn btn-sm ${_ledgerMode===m?'btn-primary':'btn-secondary'}">${lbl}</button>`
            ).join('')}
          </div>
        </div>
        ${recentView.length ? `
          <div style="overflow-x:auto">
            <table style="width:100%;border-collapse:collapse;font-size:12px;min-width:780px">
              <thead>
                <tr style="background:var(--surface-alt)">
                  <th style="padding:8px;text-align:left;color:var(--muted)">시간</th>
                  <th style="padding:8px;text-align:left;color:var(--muted)">위치</th>
                  <th style="padding:8px;text-align:right;color:var(--muted)">레벨 · 경험치</th>
                  <th style="padding:8px;text-align:right;color:var(--muted)">경험치 증감</th>
                  <th style="padding:8px;text-align:right;color:var(--muted)">아데나 총액</th>
                  <th style="padding:8px;text-align:right;color:var(--muted)">아데나 증감</th>
                  <th style="padding:8px;text-align:left;color:var(--muted)">아이템 증감</th>
                </tr>
              </thead>
              <tbody>
                ${recentView.map((x) => {
                  if (x.idle) {
                    const a = fmtTime(x.time_start);
                    const b = fmtTime(x.time_end);
                    return `<tr style="border-bottom:1px solid var(--border)"><td colspan="7" style="padding:8px;color:var(--muted)">${esc(a)}${a===b?'':' ~ '+esc(b)} (${esc(fmtDur(x.time_start, x.time_end))} 동안 변화 없음)</td></tr>`;
                  }
                  const a = fmtTime(x.time_start);
                  const b = fmtTime(x.time_end);
                  const stamp = a === b ? a : `${a} ~ ${b}`;
                  const xpCls = x.exp_delta > 0 ? 'var(--green-text)' : x.exp_delta < 0 ? 'var(--red-text)' : 'var(--muted)';
                  const adCls = x.adena_delta > 0 ? 'var(--green-text)' : x.adena_delta < 0 ? 'var(--red-text)' : 'var(--muted)';
                  return `
                    <tr style="border-bottom:1px solid var(--border)">
                      <td style="padding:8px;white-space:nowrap">${esc(stamp)}</td>
                      <td style="padding:8px;color:var(--muted)">${esc(x.location || '-')}</td>
                      <td style="padding:8px;text-align:right;white-space:nowrap">${x.level != null ? `Lv ${x.level}` : '-'} · ${x.exp_percent != null ? `${Number(x.exp_percent).toFixed(4)}%` : '-'}</td>
                      <td style="padding:8px;text-align:right;color:${xpCls};font-weight:600;white-space:nowrap">${x.exp_delta != null ? `${x.exp_delta > 0 ? '+' : ''}${x.exp_delta.toFixed(4)}%p` : '-'}</td>
                      <td style="padding:8px;text-align:right;white-space:nowrap">${fmt(x.total_adena)}</td>
                      <td style="padding:8px;text-align:right;color:${adCls};font-weight:600;white-space:nowrap">${x.adena_delta != null ? fmtSigned(x.adena_delta) : '-'}</td>
                      <td style="padding:8px">${renderLedgerItemsHtml(x.items, x._itemsFallback)}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        ` : '<div style="color:var(--muted);font-size:12px;padding:10px 0">선택한 기간에 기록된 변동 내역이 없습니다.</div>'}
      </details>
    `;
  }

  async function renderCandlesAndActivity() {
    const el = document.getElementById('phase2-content');
    if (!_selectedChar) await refreshCharSelector();
    if (!_selectedChar) {
      el.innerHTML = '<p style="color:var(--muted)">먼저 캐릭터를 연동하거나 등록해 주세요.</p>';
      return;
    }
    el.innerHTML = '<p style="color:var(--muted)">성장 · 사냥 기록 데이터를 불러오는 중...</p>';
    try {
      const fetchDays = Math.max(_candleDays, _dailySpan, 30);
      const [data, dailyResp] = await Promise.all([
        fetchJson(`/api/character-analytics?character=${encodeURIComponent(_selectedChar)}&days=${fetchDays}${buildIdentityQuery()}`),
        fetchJson('/api/daily?scope=mine').catch(() => ({ summaries: [] })),
      ]);
      const rec = data.record || {};
      const allSamples = data.samples || [];
      const allSessions = data.sessions || [];
      const curAcct = rec.account_label || _selectedAccount || '계정1';
      const curSrv = rec.server_name || _selectedServer || '';
      const charDaily = (dailyResp.summaries || []).filter((d) =>
        d.character_name === (rec.character_name || _selectedChar)
        && (d.account_label || '계정1') === curAcct
        && (!curSrv || !d.server_name || d.server_name === curSrv)
      );

      const toLocalDateKey = (iso) => {
        const dt = new Date(iso);
        if (Number.isNaN(dt.getTime())) return '';
        return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      };

      let samples = allSamples;
      let sessions = allSessions;
      if (_selectedDay) {
        const dayStartMs = new Date(`${_selectedDay}T00:00:00`).getTime();
        const dayEndMs = new Date(`${_selectedDay}T23:59:59.999`).getTime();
        samples = allSamples.filter((s) => toLocalDateKey(s.captured_at) === _selectedDay);
        sessions = allSessions.filter((s) => {
          const s0 = new Date(s.started_at).getTime();
          const s1 = s.ended_at ? new Date(s.ended_at).getTime() : Date.now();
          return Number.isFinite(s0) && s0 <= dayEndMs && s1 >= dayStartMs;
        });
      } else {
        const cutoffMs = Date.now() - _candleDays * 86400_000;
        samples = allSamples.filter((s) => {
          const t = new Date(s.captured_at).getTime();
          return Number.isFinite(t) && t >= cutoffMs;
        });
      }

      const hiSession = _highlightedSessionId != null
        ? sessions.find((h) => String(h.id ?? `${h.started_at}|${h.hunt_location || ''}`) === String(_highlightedSessionId))
        : null;
      const highlightRange = hiSession
        ? {
            start: new Date(hiSession.started_at).getTime(),
            end: hiSession.ended_at ? new Date(hiSession.ended_at).getTime() : Date.now(),
          }
        : null;

      const effectiveCandleMin = _selectedDay && _candleMinutes === 1440 ? 60 : _candleMinutes;
      const xpCandles = makeCandles(samples, 'exp_percent', effectiveCandleMin);
      const adenaCandles = makeCandles(samples, 'total_adena', effectiveCandleMin);
      const changes = parseJsonArr(rec.item_changes_json);
      const gained = changes.filter((x) => Number(x.delta) > 0);
      const spent = changes.filter((x) => Number(x.delta) < 0);
      const invItems = parseJsonArr(rec.inventory_snapshot);
      const whItems = parseJsonArr(rec.warehouse_snapshot);

      const intervalLabel = _candleMinutes === 1440 ? '1일' : _candleMinutes === 60 ? '1시간' : `${_candleMinutes}분`;
      const actSt = window.LinStatus?.evaluateCharacterActivityState
        ? window.LinStatus.evaluateCharacterActivityState(rec, sessions)
        : null;
      const onDot = actSt
        ? (actSt.kind !== 'unknown' ? `<span class="online-dot ${actSt.dotClass}" title="${esc(actSt.onlineLabel)}"></span>` : '')
        : (rec.is_online === 1 ? '<span class="online-dot is-on" title="접속 중"></span>' : rec.is_online === 0 ? '<span class="online-dot is-off" title="오프라인"></span>' : '');
      const hpNow = rec.now_hp ?? rec.max_hp;
      const hpMax = rec.max_hp;
      const hpPct = hpNow != null && hpMax > 0 ? Math.min(100, Math.round((Number(hpNow) / Number(hpMax)) * 100)) : null;
      const mpNow = rec.now_mp ?? rec.max_mp;
      const mpMax = rec.max_mp;
      const mpPct = mpNow != null && mpMax > 0 ? Math.min(100, Math.round((Number(mpNow) / Number(mpMax)) * 100)) : null;
      const curLoc = rec.current_location || rec.hunt_location || '';
      const hpBuff = window.LinStatus?.formatBuffTagHtml ? window.LinStatus.formatBuffTagHtml(hpNow, hpMax, 'var(--green-text)') : '';
      const mpBuff = window.LinStatus?.formatBuffTagHtml ? window.LinStatus.formatBuffTagHtml(mpNow, mpMax, '#38bdf8') : '';
      const locBadge = actSt
        ? actSt.locBadgeHtml
        : (curLoc ? `<span class="loc-pill ${isTownLocation(curLoc) ? 'is-town' : 'is-hunt'}">${isTownLocation(curLoc) ? '🏠 ' : '⚔ '}${esc(curLoc)}</span>` : '');

      let html = `
        <div style="background:var(--surface-alt);border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">
          <div>
            <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px">
              <strong style="font-size:15px">${onDot}${esc(rec.character_name || _selectedChar)}</strong>
              ${rec.guild_name ? `<span class="loc-pill">[${esc(rec.guild_name)}]</span>` : ''}
              ${rec.party_name && rec.party_name !== rec.guild_name ? `<span class="loc-pill" style="color:var(--accent-text)">혈맹 ${esc(rec.party_name)}</span>` : ''}
              ${actSt ? actSt.onBadgeHtml : ''}
              ${locBadge}
            </div>
            <div style="font-size:11px;color:var(--muted);margin-top:4px">${esc(rec.account_label || _selectedAccount || '계정1')} · ${esc(rec.server_name || _selectedServer || '서버 미상')}${rec.character_class ? ` · ${esc(rec.character_class)}` : ''} · Lv.${rec.level ?? '-'} (${rec.exp_percent != null ? Number(rec.exp_percent).toFixed(4) + '%' : '-'})</div>
          </div>
          <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;font-size:12px">
            ${hpPct != null ? `<div><span style="color:var(--muted)">HP${hpBuff}</span> <b class="mono">${fmt(hpNow)}/${fmt(hpMax)}</b></div>` : ''}
            ${mpPct != null ? `<div><span style="color:var(--muted)">MP${mpBuff}</span> <b class="mono">${fmt(mpNow)}/${fmt(mpMax)}</b></div>` : ''}
            <div><span style="color:var(--muted)">AC / MR</span> <b class="mono">${rec.ac ?? '-'} / ${rec.mr ?? '-'}</b></div>
            <div><span style="color:var(--muted)">강화합</span> <b class="mono" style="color:var(--accent-text)">+${rec.equip_enhance_sum || 0}</b></div>
            ${rec.today_exp_percent != null || rec.today_adena_gain != null ? `<div><span style="color:var(--muted)">오늘</span> <b class="mono" style="color:var(--green-text)">${rec.today_exp_percent != null ? `+${Number(rec.today_exp_percent).toFixed(3)}%` : '-'}</b> · <b class="mono">${rec.today_adena_gain != null ? fmtSigned(rec.today_adena_gain) : '-'}</b></div>` : ''}
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <span style="font-size:12px;color:var(--muted)">기간</span>
            ${[[1,'24시간'],[7,'7일'],[30,'30일'],[90,'전체(90일)']].map(([d,lbl]) =>
              `<button type="button" data-p2-days="${d}" class="btn btn-sm ${_candleDays===d?'btn-primary':'btn-secondary'}">${lbl}</button>`
            ).join('')}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <span style="font-size:12px;color:var(--muted)">캔들 간격</span>
            ${[[1440,'1일'],[60,'1시간']].map(([m,lbl]) =>
              `<button type="button" data-p2-min="${m}" class="btn btn-sm ${_candleMinutes===m?'btn-primary':'btn-secondary'}">${lbl}</button>`
            ).join('')}
          </div>
        </div>
      `;

      const candleStepLbl = effectiveCandleMin === 1440 ? '1일' : '1시간';
      const xpCardHtml = `
        <div style="background:var(--surface-alt);border:1px solid var(--border);border-radius:9px;padding:10px 12px">
          <div style="font-size:13px;font-weight:700">📈 경험치 추이 · ${_selectedDay ? `${esc(_selectedDay)} · ` : ''}${esc(candleStepLbl)} 캔들</div>
          <div style="font-size:11px;color:var(--muted);margin:3px 0 8px">현재 Lv.${rec.level ?? '-'} · ${rec.exp_percent != null ? Number(rec.exp_percent).toFixed(4) + '%' : '-'} · 표본 ${samples.length}건</div>
          <div style="overflow-x:auto">${drawCandlesSvg(xpCandles, 'xp', effectiveCandleMin)}</div>
        </div>
      `;
      const adenaCardHtml = `
        <div style="background:var(--surface-alt);border:1px solid var(--border);border-radius:9px;padding:10px 12px">
          <div style="font-size:13px;font-weight:700">🪙 아데나 총액 추이 · ${_selectedDay ? `${esc(_selectedDay)} · ` : ''}${esc(candleStepLbl)} 캔들</div>
          <div style="font-size:11px;color:var(--muted);margin:3px 0 8px">총 ${fmt(rec.total_adena)} (인벤 ${fmt(rec.inven_adena)} / 창고 ${fmt(rec.warehouse_adena)})</div>
          <div style="overflow-x:auto">${drawCandlesSvg(adenaCandles, 'adena', effectiveCandleMin)}</div>
        </div>
      `;

      html += `
        <div style="background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:16px">
          <div style="margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid var(--border)">
            <div style="font-size:15px;font-weight:700">📊 성장 · 자산 통합 요약</div>
            <div style="font-size:11px;color:var(--muted)">일별 요약에서 날짜를 클릭하면 아래 1시간 캔들·변동 기록·타임라인·사냥 구간이 함께 연동됩니다.</div>
          </div>
          ${renderDailySummaryStrip(charDaily, _dailySpan, _selectedDay)}
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:12px">
            ${xpCardHtml}
            ${adenaCardHtml}
          </div>
          <div id="phase2LedgerBox">${buildLedgerHtml(samples, _selectedDay, data.item_change_timeline || [], changes)}</div>
        </div>
      `;

      html += render24hActivityTimeline(allSamples, allSessions, rec, {
        selectedDay: _selectedDay,
        highlightRange,
      });

      html += renderRecentHuntSegments(sessions, {
        selectedDay: _selectedDay,
        highlightedId: _highlightedSessionId,
        maxCount: 8,
      });

      html += `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr));gap:12px">
          <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:12px">
            <div style="font-size:13px;font-weight:700;margin-bottom:8px">🎒 최근 사냥 아이템 증감 (득템 vs 소모)</div>
            ${changes.length ? `
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px">
                <div>
                  <div style="color:var(--green-text);font-weight:600;margin-bottom:4px">획득 (+${gained.length}종)</div>
                  ${gained.length ? gained.slice(0, 12).map((x) => `<div style="display:flex;justify-content:space-between;gap:6px;padding:3px 0;border-bottom:1px solid var(--border)"><span>${esc(x.name)}</span><b style="color:var(--green-text)">${fmtSigned(x.delta)}</b></div>`).join('') : '<div style="color:var(--muted)">없음</div>'}
                </div>
                <div>
                  <div style="color:var(--red-text);font-weight:600;margin-bottom:4px">소모 (${spent.length}종)</div>
                  ${spent.length ? spent.slice(0, 12).map((x) => `<div style="display:flex;justify-content:space-between;gap:6px;padding:3px 0;border-bottom:1px solid var(--border)"><span>${esc(x.name)}</span><b style="color:var(--red-text)">${fmtSigned(x.delta)}</b></div>`).join('') : '<div style="color:var(--muted)">없음</div>'}
                </div>
              </div>
            ` : '<div style="color:var(--muted);font-size:12px">최근 아이템 증감 데이터가 아직 없습니다.</div>'}
          </div>
          <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:12px">
            <div style="font-size:13px;font-weight:700;margin-bottom:8px">📦 보유 인벤토리 (${invItems.length}) · 일반창고 (${whItems.length})</div>
            ${invItems.length || whItems.length ? `
              <div style="font-size:12px;color:var(--muted);margin-bottom:6px">주요 인벤토리</div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">
                ${invItems.slice(0, 12).map((it) => `<span class="item-chip">${esc(it.name)}${it.quantity > 1 ? ` ×${fmt(it.quantity)}` : ''}</span>`).join('') || '<span style="color:var(--muted)">없음</span>'}
              </div>
              <div style="font-size:12px;color:var(--muted);margin-bottom:6px">주요 일반창고</div>
              <div style="display:flex;flex-wrap:wrap;gap:6px">
                ${whItems.slice(0, 12).map((it) => `<span class="item-chip">${esc(it.name)}${it.quantity > 1 ? ` ×${fmt(it.quantity)}` : ''}</span>`).join('') || '<span style="color:var(--muted)">없음</span>'}
              </div>
            ` : '<div style="color:var(--muted);font-size:12px">인벤토리·창고 스냅샷이 수집되면 표시됩니다.</div>'}
          </div>
        </div>
      `;

      el.innerHTML = html;
      el.querySelectorAll('[data-p2-days]').forEach((b) => {
        b.onclick = () => {
          _candleDays = Number(b.dataset.p2Days);
          _selectedDay = '';
          _highlightedSessionId = null;
          renderCandlesAndActivity();
        };
      });
      el.querySelectorAll('[data-p2-min]').forEach((b) => {
        b.onclick = () => { _candleMinutes = Number(b.dataset.p2Min); renderCandlesAndActivity(); };
      });
      el.querySelectorAll('[data-p2-span]').forEach((b) => {
        b.onclick = () => { _dailySpan = Number(b.dataset.p2Span); renderCandlesAndActivity(); };
      });
      el.querySelectorAll('[data-p2-day]').forEach((b) => {
        b.onclick = () => {
          const picked = b.dataset.p2Day || '';
          _selectedDay = _selectedDay === picked ? '' : picked;
          _highlightedSessionId = null;
          renderCandlesAndActivity();
        };
      });
      el.querySelectorAll('[data-p2-day-clear]').forEach((b) => {
        b.onclick = () => {
          _selectedDay = '';
          _highlightedSessionId = null;
          renderCandlesAndActivity();
        };
      });
      el.querySelectorAll('[data-p2-session-card]').forEach((card) => {
        card.onclick = (evt) => {
          if (evt.target.closest('[data-no-card-toggle]') || ['SELECT', 'OPTION', 'BUTTON'].includes(evt.target.tagName)) return;
          const sid = card.dataset.p2SessionCard;
          _highlightedSessionId = String(_highlightedSessionId || '') === String(sid) ? null : sid;
          renderCandlesAndActivity();
        };
      });
      el.querySelectorAll('[data-p2-loc-save]').forEach((b) => {
        b.onclick = async () => {
          const sid = b.dataset.p2LocSave;
          const selEl = el.querySelector(`[data-p2-loc-sel="${sid}"]`);
          if (!selEl || !selEl.value) return;
          b.disabled = true;
          b.textContent = '저장 중...';
          try {
            await patchJson(`/api/sessions/${sid}/location`, { location: selEl.value });
            renderCandlesAndActivity();
          } catch (err) {
            b.disabled = false;
            b.textContent = '위치 수정';
            const note = document.createElement('div');
            note.style.cssText = 'color:var(--red-text);font-size:11px;margin-top:4px';
            note.textContent = err.message || '위치 수정 실패';
            b.parentElement?.parentElement?.appendChild(note);
          }
        };
      });

      const bindLedgerEvents = () => {
        const box = document.getElementById('phase2LedgerBox');
        if (!box) return;
        const det = box.querySelector('[data-ledger-details]');
        if (det) {
          det.ontoggle = () => { _ledgerOpen = det.open; };
        }
        box.querySelectorAll('[data-ledger-period]').forEach((b) => {
          b.onclick = () => {
            _ledgerPeriod = b.dataset.ledgerPeriod;
            _ledgerOpen = true;
            box.innerHTML = buildLedgerHtml(samples, _selectedDay, data.item_change_timeline || [], changes);
            bindLedgerEvents();
          };
        });
        box.querySelectorAll('[data-ledger-mode]').forEach((b) => {
          b.onclick = () => {
            _ledgerMode = b.dataset.ledgerMode;
            _ledgerOpen = true;
            box.innerHTML = buildLedgerHtml(samples, _selectedDay, data.item_change_timeline || [], changes);
            bindLedgerEvents();
          };
        });
      };
      bindLedgerEvents();
    } catch (e) {
      el.innerHTML = `<p style="color:var(--red-text)">캔들·활동 오류: ${esc(e.message)}</p>`;
    }
  }

  async function renderHeatmap() {
    const el = document.getElementById('phase2-content');
    el.innerHTML = '<p style="color:var(--muted)">히트맵 불러오는 중...</p>';
    try {
      const charQ = _selectedChar ? `&character=${encodeURIComponent(_selectedChar)}` : '';
      const accountQ = _selectedAccount ? `&account_label=${encodeURIComponent(_selectedAccount)}` : '';
      const serverQ = _selectedServer ? `&server_name=${encodeURIComponent(_selectedServer)}` : '';
      const data = await fetchJson(`/api/heatmap?days=30${charQ}${accountQ}${serverQ}`);
      const cells = data.cells || [];
      if (!cells.length) return el.innerHTML = '<p style="color:var(--muted)">아직 히트맵 데이터가 없습니다 (수집 후 표시됩니다)</p>';
      const maxExp = Math.max(0.001, ...cells.map((c) => c.exp));
      const weekdays = ['월', '화', '수', '목', '금', '토', '일'];
      const grid = {};
      cells.forEach((c) => { grid[`${c.weekday}-${c.hour}`] = c; });
      let html = '<div style="overflow-x:auto"><table style="border-collapse:collapse;font-size:11px;min-width:600px">';
      html += '<tr><th></th>';
      for (let h = 0; h < 24; h++) html += `<th style="padding:2px 4px;color:var(--muted);font-weight:400">${h}</th>`;
      html += '</tr>';
      for (let d = 0; d < 7; d++) {
        html += `<tr><td style="padding:2px 6px;color:var(--muted);font-weight:600">${weekdays[d]}</td>`;
        for (let h = 0; h < 24; h++) {
          const c = grid[`${d}-${h}`];
          const intensity = c ? Math.min(1, c.exp / maxExp) : 0;
          const bg = intensity > 0.01 ? `rgba(217, 119, 6, ${0.15 + intensity * 0.85})` : 'var(--surface-alt)';
          const title = c ? `경험치 +${c.exp.toFixed(3)}% / 아데나 ${fmt(c.adena)}` : '데이터 없음';
          html += `<td title="${esc(title)}" style="width:22px;height:22px;background:${bg};border:1px solid var(--border);cursor:help"></td>`;
        }
        html += '</tr>';
      }
      html += '</table></div>';
      html += `<p style="color:var(--muted);font-size:12px;margin-top:8px">${esc(_selectedChar || '전체')} · ${esc(_selectedAccount || '전체 계정')} · ${esc(_selectedServer || '전체 서버')} · 최근 ${data.days}일 · 진할수록 경험치 증가가 많음</p>`;
      el.innerHTML = html;
    } catch (e) {
      el.innerHTML = `<p style="color:var(--red-text)">히트맵 오류: ${esc(e.message)}</p>`;
    }
  }

  async function renderPrediction() {
    const el = document.getElementById('phase2-content');
    if (!_selectedChar) await refreshCharSelector();
    if (!_selectedChar) return el.innerHTML = '<p style="color:var(--muted)">캐릭터 기록 없음</p>';
    el.innerHTML = '<p style="color:var(--muted)">예측 계산 중...</p>';
    try {
      const data = await fetchJson(`/api/prediction?character=${encodeURIComponent(_selectedChar)}${buildIdentityQuery()}`);
      const fmtEta = (eta) => eta ? `${eta.days}일 ${eta.hours}시간` : '계산 불가';
      const livePace = data.latest_percent_per_hour != null && Number(data.latest_percent_per_hour) > 0
        ? Number(data.latest_percent_per_hour)
        : null;
      const liveHours = livePace ? data.current.remain_percent / livePace : null;
      const liveEta = liveHours != null ? { days: Math.floor(liveHours / 24), hours: Math.round(liveHours % 24) } : null;

      el.innerHTML = `
        <div style="background:var(--surface-alt);padding:16px;border-radius:12px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">
          <div>
            <div style="color:var(--muted);font-size:13px">${esc(_selectedChar)} · ${esc(data.account_label || _selectedAccount || '계정1')} · ${esc(data.server_name || _selectedServer || '서버 미상')}</div>
            <div style="font-size:24px;font-weight:700">Lv ${data.current.level ?? '-'} · ${data.current.exp_percent != null ? Number(data.current.exp_percent).toFixed(4) : '-'}%</div>
            <div style="color:var(--muted);font-size:13px;margin-top:4px">레벨업까지 <b style="color:var(--green-text)">${data.current.remain_percent.toFixed(4)}%</b> 남음${data.today_exp_percent != null ? ` · 오늘 획득 <b class="mono">+${Number(data.today_exp_percent).toFixed(4)}%</b>` : ''}</div>
          </div>
          ${livePace ? `<div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:10px 14px;text-align:right">
            <div style="font-size:11px;color:var(--muted)">최근 사냥 실시간 페이스</div>
            <div class="mono" style="font-size:18px;font-weight:700;color:var(--accent-text)">+${livePace.toFixed(4)}%/h</div>
            <div style="font-size:12px;color:var(--green-text);margin-top:2px">연속 사냥 시 ${fmtEta(liveEta)}</div>
          </div>` : ''}
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:14px">
          <div style="background:var(--bg);padding:14px;border-radius:10px;border:1px solid var(--border)">
            <div style="color:var(--muted);font-size:12px">최근 3일 평균</div>
            <div style="font-size:18px;font-weight:700;color:var(--green-text)">+${(data.avg_3d || 0).toFixed(4)}%/일</div>
            <div style="color:var(--accent-text);font-size:13px;margin-top:6px">→ ${fmtEta(data.eta_3d)}</div>
          </div>
          <div style="background:var(--bg);padding:14px;border-radius:10px;border:1px solid var(--border)">
            <div style="color:var(--muted);font-size:12px">최근 7일 평균</div>
            <div style="font-size:18px;font-weight:700;color:var(--green-text)">+${(data.avg_7d || 0).toFixed(4)}%/일</div>
            <div style="color:var(--accent-text);font-size:13px;margin-top:6px">→ ${fmtEta(data.eta_7d)}</div>
          </div>
          <div style="background:var(--bg);padding:14px;border-radius:10px;border:1px solid var(--border)">
            <div style="color:var(--muted);font-size:12px">최근 30일 평균</div>
            <div style="font-size:18px;font-weight:700;color:var(--green-text)">+${(data.avg_30d || 0).toFixed(4)}%/일</div>
            <div style="color:var(--accent-text);font-size:13px;margin-top:6px">→ ${fmtEta(data.eta_30d)}</div>
          </div>
        </div>
        <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:14px">
          <div style="font-size:13px;font-weight:700;margin-bottom:8px">🎯 목표 레벨 · 일일 사냥시간 시뮬레이터</div>
          <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:10px;font-size:12px">
            <label style="color:var(--muted)">목표 레벨 증분
              <select id="predTargetDelta" class="select" style="margin-left:6px;min-height:30px;padding:4px 8px">
                ${[1, 2, 3, 5].map((d) => `<option value="${d}"${_predTargetDelta===d?' selected':''}>Lv ${(data.current.level || 0) + d} (+${d}업)</option>`).join('')}
              </select>
            </label>
            <label style="color:var(--muted)">하루 사냥시간
              <select id="predHoursPerDay" class="select" style="margin-left:6px;min-height:30px;padding:4px 8px">
                ${[6, 12, 16, 20, 24].map((h) => `<option value="${h}"${_predHoursPerDay===h?' selected':''}>${h}시간/일</option>`).join('')}
              </select>
            </label>
          </div>
          <div id="predSimResult" style="font-size:13px"></div>
        </div>
        <p style="color:var(--muted);font-size:12px;margin-top:12px">${data.used_today_fallback ? '일별 기록 부족으로 오늘 획득률 기반 계산' : `확보된 데이터 ${data.samples_used}일 평균 기반`} · <b>${esc(_selectedChar)}</b> (${esc(data.account_label || _selectedAccount || '계정1')})</p>
      `;

      const updateSim = () => {
        const resBox = document.getElementById('predSimResult');
        if (!resBox) return;
        const pctNeeded = data.current.remain_percent + Math.max(0, _predTargetDelta - 1) * 100;
        const hourlyRate = livePace || (data.avg_7d ? data.avg_7d / 24 : (data.avg_3d ? data.avg_3d / 24 : 0));
        if (!hourlyRate || hourlyRate <= 0) {
          resBox.innerHTML = '<span style="color:var(--muted)">시간당 경험치 또는 일일 평균 성장률 데이터가 쌓이면 예상 달성일이 계산됩니다.</span>';
          return;
        }
        const totalHours = pctNeeded / hourlyRate;
        const calDays = totalHours / Math.max(1, _predHoursPerDay);
        const targetDate = new Date(Date.now() + calDays * 86400_000).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
        resBox.innerHTML = `필요 경험치 <b class="mono">${pctNeeded.toFixed(2)}%</b> · 적용 속도 <b class="mono">+${hourlyRate.toFixed(4)}%/h</b> (${livePace ? '실시간 사냥 속도' : '7일 평균 환산'}) → 실사냥 <b style="color:var(--accent-text)">${Math.round(totalHours).toLocaleString('ko-KR')}시간</b> · 하루 ${_predHoursPerDay}시간 기준 약 <b style="color:var(--green-text)">${calDays.toFixed(1)}일</b> (예상 ${esc(targetDate)})`;
      };
      document.getElementById('predTargetDelta')?.addEventListener('change', (ev) => { _predTargetDelta = Number(ev.target.value) || 1; updateSim(); });
      document.getElementById('predHoursPerDay')?.addEventListener('change', (ev) => { _predHoursPerDay = Number(ev.target.value) || 24; updateSim(); });
      updateSim();
    } catch (e) {
      el.innerHTML = `<p style="color:var(--red-text)">예측 오류: ${esc(e.message)}</p>`;
    }
  }

  function renderHuntMatrixSvg(locs) {
    const plotLocs = locs.filter((l) => l.avg_exp_per_hour != null || l.avg_adena_per_hour != null);
    if (!plotLocs.length) return '';
    const W = 720, H = 260, L = 76, R = 690, T = 24, B = 220;
    const maxX = Math.max(1, ...plotLocs.map((l) => Number(l.avg_exp_per_hour || 0)));
    const maxY = Math.max(1, ...plotLocs.map((l) => Number(l.avg_adena_per_hour || 0)));
    const maxHrs = Math.max(1, ...plotLocs.map((l) => Number(l.total_hours || 0.5)));

    let svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:780px;height:auto;display:block">`;
    for (let j = 0; j <= 4; j++) {
      const yy = T + ((B - T) * j) / 4;
      const valY = maxY * (1 - j / 4);
      svg += `<line x1="${L}" y1="${yy}" x2="${R}" y2="${yy}" stroke="var(--border)" stroke-dasharray="3 4"/>`;
      svg += `<text x="${L - 8}" y="${yy + 4}" text-anchor="end" fill="var(--muted)" font-size="10">${esc(fmt(valY))}</text>`;
    }
    svg += `<line x1="${L}" y1="${B}" x2="${R}" y2="${B}" stroke="var(--border-strong)"/>`;
    svg += `<line x1="${L}" y1="${T}" x2="${L}" y2="${B}" stroke="var(--border-strong)"/>`;
    svg += `<text x="${(L + R) / 2}" y="${H - 6}" text-anchor="middle" fill="var(--muted)" font-size="11">시간당 경험치 (EXP/h) →</text>`;

    const colors = ['#4ade80', '#fbbf24', '#38bdf8', '#f472b6', '#a78bfa', '#fb7185'];
    plotLocs.slice(0, 12).forEach((l, i) => {
      const xVal = Number(l.avg_exp_per_hour || 0);
      const yVal = Number(l.avg_adena_per_hour || 0);
      const x = L + (xVal / maxX) * (R - L - 20) + 10;
      const y = B - (yVal / maxY) * (B - T - 14) - 7;
      const r = 7 + Math.sqrt(Math.max(0.1, Number(l.total_hours || 0.5)) / maxHrs) * 16;
      const col = colors[i % colors.length];
      svg += `<g>
        <title>${esc(l.location)} | ${l.total_hours}h | EXP/h ${fmt(l.avg_exp_per_hour)} | 아데나/h ${fmt(l.avg_adena_per_hour)}</title>
        <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${col}" fill-opacity="0.32" stroke="${col}" stroke-width="2"/>
        <text x="${x.toFixed(1)}" y="${(y - r - 4).toFixed(1)}" text-anchor="middle" fill="var(--text)" font-size="10" font-weight="600">${esc(l.location)}</text>
      </g>`;
    });
    svg += `</svg>`;
    return `
      <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:14px;margin-bottom:16px">
        <div style="font-size:14px;font-weight:700;margin-bottom:4px">🎯 사냥터 효율 2D 매트릭스 (경험치/h × 아데나/h × 누적시간)</div>
        <div style="font-size:11px;color:var(--muted);margin-bottom:8px">우측 상단일수록 경험치·아데나 효율이 동시에 높으며, 원 크기는 누적 사냥 시간입니다.</div>
        ${svg}
      </div>
    `;
  }

  async function renderHuntCompare() {
    const el = document.getElementById('phase2-content');
    el.innerHTML = '<p style="color:var(--muted)">사냥터 분석 중...</p>';
    try {
      const charQ = _selectedChar ? `&character=${encodeURIComponent(_selectedChar)}` : '';
      const idQ = _selectedChar ? buildIdentityQuery() : '';
      const data = await fetchJson(`/api/hunt-compare?days=30${charQ}${idQ}`);
      const locs = data.locations || [];
      if (!locs.length) return el.innerHTML = '<p style="color:var(--muted)">최근 30일 사냥 기록 없음</p>';
      let html = `<div style="font-size:12px;color:var(--muted);margin-bottom:10px">대상: <b>${esc(_selectedChar || '전체 캐릭터')}</b>${_selectedChar ? ` (${esc(_selectedAccount || '계정1')} · ${esc(_selectedServer || '서버 미상')})` : ''} · 최근 30일 사냥터 <b>${locs.length}</b>곳</div>`;
      html += renderHuntMatrixSvg(locs);
      html += '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:13px">';
      html += '<thead><tr style="background:var(--surface-alt)">';
      html += ['사냥터','세션','총 시간','%/h','경험치/h','아데나/h','총 아데나','최저 HP','경보'].map((h, i) =>
        `<th style="padding:10px 8px;text-align:${i===0?'left':'right'};color:var(--muted);font-weight:600">${h}</th>`).join('');
      html += '</tr></thead><tbody>';
      locs.forEach((l) => {
        const editedBadge = Number(l.edited_sessions) > 0
          ? ` <span style="font-size:11px;color:var(--accent-text)">(수정 ${l.edited_sessions}건)</span>`
          : '';
        const pctHr = l.avg_percent_per_hour != null ? `${Number(l.avg_percent_per_hour).toFixed(4)}%` : '-';
        const minHp = l.worst_min_hp_pct != null ? `${Number(l.worst_min_hp_pct).toFixed(1)}%` : '-';
        const minHpCol = l.worst_min_hp_pct != null && Number(l.worst_min_hp_pct) < 35 ? 'var(--red-text)' : 'var(--text)';
        const riskBad = Number(l.total_alarms || 0) >= 3 || (l.worst_min_hp_pct != null && Number(l.worst_min_hp_pct) < 30);
        html += `<tr style="border-bottom:1px solid var(--border)">
          <td style="padding:10px 8px;font-weight:600">${esc(l.location)}${editedBadge} ${riskBad ? '<span style="font-size:10px;color:var(--red-text);margin-left:4px">[주의]</span>' : ''}</td>
          <td style="padding:10px 8px;text-align:right">${l.sessions}</td>
          <td style="padding:10px 8px;text-align:right">${l.total_hours}h</td>
          <td style="padding:10px 8px;text-align:right;color:var(--green-text)">${esc(pctHr)}</td>
          <td style="padding:10px 8px;text-align:right;color:var(--green-text)">${l.avg_exp_per_hour != null ? fmt(l.avg_exp_per_hour) : '-'}</td>
          <td style="padding:10px 8px;text-align:right;color:var(--accent-text)">${l.avg_adena_per_hour != null ? fmt(l.avg_adena_per_hour) : '-'}</td>
          <td style="padding:10px 8px;text-align:right">${fmt(l.total_adena)}</td>
          <td style="padding:10px 8px;text-align:right;color:${minHpCol}">${esc(minHp)}</td>
          <td style="padding:10px 8px;text-align:right;color:${l.total_alarms > 0 ? 'var(--red-text)' : 'var(--muted)'}">${l.total_alarms || 0}</td>
        </tr>`;
      });
      html += '</tbody></table></div>';
      el.innerHTML = html;
    } catch (e) {
      el.innerHTML = `<p style="color:var(--red-text)">사냥터 비교 오류: ${esc(e.message)}</p>`;
    }
  }

  async function renderEquipTimeline() {
    const el = document.getElementById('phase2-content');
    if (!_selectedChar) await refreshCharSelector();
    if (!_selectedChar) return el.innerHTML = '<p style="color:var(--muted)">캐릭터 기록 없음</p>';
    el.innerHTML = '<p style="color:var(--muted)">장비 · 강화 이력 불러오는 중...</p>';
    try {
      // 캐릭터 이름만으로 조회하면 계정1/계정2 또는 서버가 다른 동명이인이 섞일 수 있어
      // 현재 선택된 전체 식별 조합을 항상 전달한다.
      const identityQuery = `&account_label=${encodeURIComponent(_selectedAccount || '계정1')}&server_name=${encodeURIComponent(_selectedServer || '')}`;
      const data = await fetchJson(`/api/equip-timeline?character=${encodeURIComponent(_selectedChar)}${identityQuery}`);
      const tl = (data.timeline || []).map((e) => ({ kind: 'snapshot', ts: e.captured_at, data: e }));
      const enchants = (data.enchant_events || []).map((ev) => ({ kind: 'enchant', ts: ev.detected_at, data: ev }));
      const equipmentEvents = (data.equipment_events || []).map((ev) => ({ kind: 'equipment_event', ts: ev.captured_at, data: ev }));
      const merged = [...tl, ...enchants, ...equipmentEvents].sort((a, b) => String(b.ts).localeCompare(String(a.ts)));

      if (!merged.length) return el.innerHTML = '<p style="color:var(--muted)">장비·강화 이력 없음 (수집 후 표시됩니다)</p>';

      const okCnt = enchants.filter((e) => e.data.result === 'success').length;
      const failCnt = enchants.filter((e) => e.data.result === 'fail').length;
      const judgedCnt = okCnt + failCnt;
      const successRate = judgedCnt > 0 ? `${Math.round((okCnt / judgedCnt) * 100)}%` : '-';
      const scrollTypes = [...new Set(enchants.map((e) => String(e.data.scroll_name || '').trim()).filter(Boolean))];

      let html = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin-bottom:14px">
          <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:10px 12px">
            <div style="font-size:11px;color:var(--muted)">장비 스냅샷</div>
            <div class="mono" style="font-size:18px;font-weight:700;margin-top:2px">${tl.length}건</div>
            <div style="font-size:11px;color:var(--muted)">변경 감지 ${equipmentEvents.length}건</div>
          </div>
          <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:10px 12px">
            <div style="font-size:11px;color:var(--muted)">인챈트 시도</div>
            <div class="mono" style="font-size:18px;font-weight:700;color:var(--accent-text);margin-top:2px">${enchants.length}건</div>
            <div style="font-size:11px;color:var(--muted)">성공 ${okCnt} · 실패 ${failCnt}</div>
          </div>
          <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:10px 12px">
            <div style="font-size:11px;color:var(--muted)">판정 성공률</div>
            <div class="mono" style="font-size:18px;font-weight:700;color:var(--green-text);margin-top:2px">${esc(successRate)}</div>
            <div style="font-size:11px;color:var(--muted)">성공/실패 확정 기준</div>
          </div>
          <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:10px 12px">
            <div style="font-size:11px;color:var(--muted)">감지된 주문서</div>
            <div class="mono" style="font-size:18px;font-weight:700;margin-top:2px">${scrollTypes.length}종</div>
            <div style="font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(scrollTypes.join(', '))}">${esc(scrollTypes[0] || '미감지')}</div>
          </div>
        </div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:12px"><b>${esc(_selectedChar)}</b> · ${esc(_selectedAccount || '계정1')} · ${esc(_selectedServer || '서버 미상')} · 장비 스냅샷 ${tl.length}건 · 변경 감지 ${equipmentEvents.length}건 · 인챈트 감지 ${enchants.length}건</div>
      `;
      if (tl.length >= 2) {
        const values = tl.map((entry) => Number(entry.data.enhance_sum || 0));
        const minValue = Math.min(...values);
        const maxValue = Math.max(...values);
        const span = Math.max(1, maxValue - minValue);
        const chartPoints = values.map((value, i) => {
          const x = 18 + (i * 564 / Math.max(1, values.length - 1));
          const y = 104 - ((value - minValue) / span) * 78;
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        }).join(' ');
        const firstDate = new Date(tl[0].ts).toLocaleDateString('ko-KR');
        const lastDate = new Date(tl[tl.length - 1].ts).toLocaleDateString('ko-KR');
        html += `<section style="border:1px solid var(--border);border-radius:10px;padding:12px;margin-bottom:14px"><div style="font-size:13px;font-weight:700;margin-bottom:6px">강화합 변화 추이</div><svg viewBox="0 0 600 132" role="img" aria-label="장비 강화합 변화 그래프" style="width:100%;height:auto;display:block"><line x1="18" y1="104" x2="582" y2="104" stroke="var(--border)" stroke-width="1"/><polyline points="${chartPoints}" fill="none" stroke="var(--accent-text)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>${values.map((value, i) => { const x = 18 + (i * 564 / Math.max(1, values.length - 1)); const y = 104 - ((value - minValue) / span) * 78; return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="var(--accent-text)"><title>${esc(new Date(tl[i].ts).toLocaleString('ko-KR'))} · 강화합 +${value}</title></circle>`; }).join('')}<text x="18" y="124" fill="var(--muted)" font-size="11">${esc(firstDate)}</text><text x="582" y="124" text-anchor="end" fill="var(--muted)" font-size="11">${esc(lastDate)}</text><text x="582" y="14" text-anchor="end" fill="var(--muted)" font-size="11">최고 +${maxValue}</text><text x="18" y="14" fill="var(--muted)" font-size="11">최저 +${minValue}</text></svg></section>`;
      }
      // 날짜별 스냅샷 두 개를 선택해 장비 구성과 강화합을 직접 비교한다.
      if (tl.length >= 2) {
        const options = tl.map((entry, i) => `<option value="${i}">${esc(new Date(entry.ts).toLocaleString('ko-KR'))} · 강화합 +${Number(entry.data.enhance_sum || 0)}</option>`).join('');
        html += `<section style="border:1px solid var(--border);border-radius:10px;padding:12px;margin:0 0 16px;background:var(--surface,transparent)">
          <div style="font-size:14px;font-weight:700;margin-bottom:8px">📊 장비 구성 시점 비교</div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px">
            <label style="font-size:12px;color:var(--muted)">이전 시점<select id="equipCompareFrom" class="select" style="display:block;width:100%;margin-top:4px">${options}</select></label>
            <label style="font-size:12px;color:var(--muted)">비교 시점<select id="equipCompareTo" class="select" style="display:block;width:100%;margin-top:4px">${options}</select></label>
          </div><div id="equipCompareResult" style="margin-top:10px"></div></section>`;
      } else {
        html += '<div class="notice-banner info" style="margin-bottom:14px">장비 구성 비교는 서로 다른 시점의 스냅샷이 2개 이상 쌓이면 사용할 수 있습니다.</div>';
      }
      html += '<div style="position:relative;padding-left:22px">';
      html += '<div style="position:absolute;left:7px;top:0;bottom:0;width:2px;background:var(--border)"></div>';

      merged.forEach((entry) => {
        const time = new Date(entry.ts).toLocaleString('ko-KR', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
        if (entry.kind === 'equipment_event') {
          const ev = entry.data;
          const labels = { enchant_changed: '강화 단계 변경', equipped_or_added: '착용/스왑 목록 추가', unequipped_or_replaced: '착용 해제/교체 감지', equipment_changed: '장비 구성 변경' };
          const color = ev.event_type === 'equipped_or_added' ? 'var(--green-text)' : ev.event_type === 'unequipped_or_replaced' ? 'var(--muted)' : 'var(--accent-text)';
          html += `<div style="position:relative;padding:10px 0 12px 18px"><div style="position:absolute;left:-14px;top:15px;width:14px;height:14px;border-radius:50%;background:${color};border:2px solid var(--bg)"></div><div style="color:var(--muted);font-size:11px">${esc(time)} · 장비 변경 감지</div><div style="font-size:14px;font-weight:700;margin-top:2px;color:${color}">${esc(labels[ev.event_type] || '장비 변경')} · ${esc(ev.item_name || '')}</div>${ev.previous_enchant != null || ev.current_enchant != null ? `<div style="font-size:12px">+${ev.previous_enchant ?? '?'} → +${ev.current_enchant ?? '?'}</div>` : ''}<div style="font-size:11px;color:var(--muted);margin-top:3px">${esc(ev.detail || '')}</div></div>`;
        } else if (entry.kind === 'enchant') {
          const ev = entry.data;
          const isOk = ev.result === 'success';
          const isFail = ev.result === 'fail';
          const color = isOk ? 'var(--green-text)' : isFail ? 'var(--red-text)' : 'var(--accent-text)';
          const lvDiff = ev.before_level != null && ev.after_level != null ? `+${ev.before_level} → +${ev.after_level}` : (ev.after_level != null ? `+${ev.after_level}` : '');
          html += `
            <div style="position:relative;padding:10px 0 12px 18px">
              <div style="position:absolute;left:-14px;top:15px;width:14px;height:14px;border-radius:50%;background:${color};border:2px solid var(--bg)"></div>
              <div style="color:var(--muted);font-size:11px">${esc(time)} · 강화 이벤트</div>
              <div style="font-size:14px;font-weight:700;margin-top:2px;color:${color}">
                ${isOk ? '🎉 강화 성공' : isFail ? '💥 강화 실패' : '🔨 강화 감지'} · ${esc(ev.item_name)} ${esc(lvDiff)}
              </div>
              ${ev.scroll_name ? `<div style="font-size:12px;color:var(--muted);margin-top:2px">주문서: ${esc(ev.scroll_name)}</div>` : ''}
            </div>
          `;
        } else {
          const e = entry.data;
          const color = e.is_initial ? 'var(--muted)' : e.change > 0 ? 'var(--green-text)' : e.change < 0 ? 'var(--red-text)' : 'var(--accent-text)';
          const diffHtml = [
            ...(e.added || []).map((n) => `<span style="color:var(--green-text);font-size:12px;margin-right:8px">+ 장착: ${esc(n)}</span>`),
            ...(e.removed || []).map((n) => `<span style="color:var(--red-text);font-size:12px;margin-right:8px">- 해제: ${esc(n)}</span>`),
          ].join('');
          html += `
            <div style="position:relative;padding:10px 0 12px 18px">
              <div style="position:absolute;left:-14px;top:15px;width:14px;height:14px;border-radius:50%;background:${color};border:2px solid var(--bg)"></div>
              <div style="color:var(--muted);font-size:11px">${esc(time)} · 장비 스냅샷</div>
              <div style="font-size:14px;font-weight:600;margin-top:2px">
                강화합 <span style="color:${color}">+${e.enhance_sum}</span>
                ${!e.is_initial && e.change !== 0 ? `<span style="color:${color};font-size:13px"> (${e.change > 0 ? '+' : ''}${e.change})</span>` : ''}
              </div>
              ${diffHtml ? `<div style="margin-top:4px">${diffHtml}</div>` : ''}
              <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">${parseEquipList(e.items || []).map(renderItemChip).join('')}</div>
            </div>
          `;
        }
      });

      html += '</div>';
      el.innerHTML = html;

      if (tl.length >= 2) {
        const fromSelect = el.querySelector('#equipCompareFrom');
        const toSelect = el.querySelector('#equipCompareTo');
        const result = el.querySelector('#equipCompareResult');
        if (fromSelect && toSelect && result) {
          fromSelect.value = String(Math.max(0, tl.length - 2));
          toSelect.value = String(tl.length - 1);
          const renderSnapshotDiff = () => {
            const fromIndex = Number(fromSelect.value);
            const toIndex = Number(toSelect.value);
            if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex) || !tl[fromIndex] || !tl[toIndex]) return;
            if (fromIndex === toIndex) {
              result.innerHTML = '<div class="notice-banner info">서로 다른 시점을 선택해야 비교할 수 있습니다.</div>';
              return;
            }
            const before = tl[fromIndex].data;
            const after = tl[toIndex].data;
            const counts = (items) => {
              const map = new Map();
              parseEquipList(items || []).forEach((item) => {
                const name = String(item?.name || '').trim();
                if (name) map.set(name, (map.get(name) || 0) + 1);
              });
              return map;
            };
            const a = counts(before.items);
            const b = counts(after.items);
            const added = [];
            const removed = [];
            for (const [name, count] of b) for (let i = a.get(name) || 0; i < count; i++) added.push(name);
            for (const [name, count] of a) for (let i = b.get(name) || 0; i < count; i++) removed.push(name);
            const sumDiff = Number(after.enhance_sum || 0) - Number(before.enhance_sum || 0);
            const diffRows = [
              ...added.map((name) => `<div style="color:var(--green-text);font-size:12px">＋ 추가/목록 진입 · ${esc(name)}</div>`),
              ...removed.map((name) => `<div style="color:var(--muted);font-size:12px">－ 목록에서 제외 · ${esc(name)} <span style="opacity:.8">(소지 여부 미확인)</span></div>`),
            ];
            result.innerHTML = `<div style="display:flex;flex-wrap:wrap;gap:12px;font-size:13px;margin-bottom:8px"><span>강화합: <b>+${Number(before.enhance_sum || 0)}</b> → <b>+${Number(after.enhance_sum || 0)}</b></span><span style="color:${sumDiff > 0 ? 'var(--green-text)' : sumDiff < 0 ? 'var(--red-text)' : 'var(--muted)'}">변화 ${sumDiff > 0 ? '+' : ''}${sumDiff}</span></div>
              ${diffRows.length ? `<div style="display:grid;gap:4px">${diffRows.join('')}</div>` : '<div style="font-size:12px;color:var(--muted)">두 시점의 장비 목록에 차이가 없습니다.</div>'}
              <div style="font-size:11px;color:var(--muted);margin-top:7px">목록에서 제외된 장비는 착용/스왑 목록에서 확인되지 않았다는 뜻이며, 인벤토리·창고 이동 또는 분실을 의미하지 않습니다.</div>`;
          };
          fromSelect.addEventListener('change', renderSnapshotDiff);
          toSelect.addEventListener('change', renderSnapshotDiff);
          renderSnapshotDiff();
        }
      }
    } catch (e) {
      el.innerHTML = `<p style="color:var(--red-text)">타임라인 오류: ${esc(e.message)}</p>`;
    }
  }

  function ensureBattleStyle() {
    if (document.getElementById('p2BattleStyle')) return;
    const st = document.createElement('style');
    st.id = 'p2BattleStyle';
    st.textContent = `
      .p2-vs-grid { display:grid; grid-template-columns:minmax(0,1fr) 54px minmax(0,1fr); gap:12px; align-items:stretch; }
      .p2-vs-badge-col { display:flex; align-items:center; justify-content:center; }
      .p2-vs-badge { width:46px; height:46px; border-radius:999px; display:flex; align-items:center; justify-content:center; font-weight:900; font-size:15px; letter-spacing:0.05em; background:var(--surface-alt); border:2px solid var(--accent-text); color:var(--accent-text); }
      .p2-vs-card { background:var(--bg); border:1px solid var(--border); border-radius:12px; padding:14px; display:flex; flex-direction:column; gap:12px; }
      .p2-vs-card.is-me { border-color:rgba(74,222,128,0.45); }
      .p2-vs-card.is-opp { border-color:rgba(248,113,113,0.45); }
      .p2-vs-metrics { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
      .p2-vs-metric { background:var(--surface); border:1px solid var(--border); border-radius:8px; padding:8px 10px; }
      .p2-vs-metric.is-win { border-color:var(--accent-text); }
      .p2-vs-metric-k { font-size:10px; color:var(--muted); }
      .p2-vs-metric-v { font-family:var(--font-mono); font-size:14px; font-weight:700; margin-top:2px; }
      .p2-vs-stats6 { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); gap:4px; }
      .p2-vs-stat6 { background:var(--surface); border:1px solid var(--border); border-radius:6px; padding:5px 2px; text-align:center; }
      .p2-vs-equip-list { display:grid; grid-template-columns:repeat(auto-fill,minmax(130px,1fr)); gap:6px; }
      .p2-vs-equip-item { background:var(--surface); border:1px solid var(--border); border-radius:7px; padding:6px 8px; font-size:11px; font-weight:600; overflow-wrap:anywhere; }
      .p2-vs-equip-item.is-swap { border-style:dashed; opacity:0.88; }
      .p2-vs-arena { margin-top:16px; min-height:210px; border:2px dashed var(--border-strong, var(--border)); border-radius:14px; background:var(--bg); padding:24px 18px; display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; gap:10px; }
      @media (max-width: 820px) {
        .p2-vs-grid { grid-template-columns:1fr; }
        .p2-vs-badge-col { padding:2px 0; }
        .p2-vs-badge { width:40px; height:40px; font-size:13px; }
      }
      @media (max-width: 520px) {
        .p2-vs-stats6 { grid-template-columns:repeat(3,minmax(0,1fr)); }
        .p2-vs-equip-list { grid-template-columns:repeat(2,minmax(0,1fr)); }
        .p2-vs-card { padding:12px; }
      }
    `;
    document.head.appendChild(st);
  }

  function battleKeyOf(c) {
    if (!c) return '';
    return `${c.user_id ?? ''}||${c.account_label || '계정1'}||${c.server_name || ''}||${c.character_name || ''}`;
  }

  function formatMemberAccountCharLabelP2(c) {
    const nick = String(c?.nickname || '').trim() || '단원';
    const acct = String(c?.account_label || '계정1').trim() || '계정1';
    return `${nick} ${acct}`;
  }

  function isMaskedBattleChar(c, isMasterEff, curUid, forceOwn = false) {
    if (!c?.character_name) return false;
    if (forceOwn || isMasterEff) return false;
    if (!c?.character_name_masked && curUid != null && c?.user_id != null && Number(c.user_id) === Number(curUid)) {
      return false;
    }
    return true;
  }

  function visibleBattleCharName(c, isMasterEff, curUid, forceOwn = false) {
    const raw = String(c?.character_name || '');
    if (!raw) return '';
    if (!isMaskedBattleChar(c, isMasterEff, curUid, forceOwn)) return raw;
    return formatMemberAccountCharLabelP2(c);
  }

  const SAFE_P2_ITEM_PREFIXES = new Set([
    '사냥꾼', '마법사', '기사', '요정', '군주', '전사', '다크엘프', '용기사', '환술사',
    '오크', '엘프', '거인', '난쟁이', '고대', '축복', '저주', '신성', '신성한', '빛나는',
    '수호', '지혜', '민첩', '완력', '체력', '마력', '영혼', '생명', '파멸', '죽음', '어둠',
    '빛', '용', '드래곤', '해골', '악마', '천사', '왕', '여왕', '황제', '진명황',
    '데스나이트', '커츠', '바포메트', '베레스', '케레니스', '발라카스', '안타라스', '파푸리온', '린드비오르',
    '그랑카인', '아인하사드', '실렌', '에바', '파아그리오', '마프르', '사이하', '테베', '쿠쿨칸',
    '마족', '악마왕', '강철', '황금', '은', '태풍', '바람', '불', '물', '땅',
    '화령', '수령', '풍령', '지령', '지옥', '혼돈', '심연', '영원', '불멸', '붉은', '푸른', '검은', '하얀',
  ]);

  function stripCrafterNamePrefixP2(rawName, row = null) {
    const original = String(rawName || '').trim();
    if (!original) return '';
    let lead = '';
    let rest = original;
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
    const ownerName = String(row?.character_name || '').trim();
    let stripped = false;
    if (ownerName && !row?.character_name_masked) {
      const escaped = ownerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`^${escaped}의\\s+`);
      if (re.test(rest)) {
        rest = rest.replace(re, '').trimStart();
        stripped = true;
      }
    }
    if (!stripped) {
      const m = rest.match(/^([^\s]+?)의\s+(.+의\s+.+)$/);
      if (m && !SAFE_P2_ITEM_PREFIXES.has(m[1])) {
        rest = m[2].trimStart();
      }
    }
    return `${lead}${rest}`.replace(/\s{2,}/g, ' ').trim();
  }

  const P2_SLOT_ORDER = ['무기', '투구', '방패', '티셔츠', '갑옷', '망토', '부츠', '벨트', '장갑', '목걸이', '반지1', '반지2'];

  function classifyP2Slot(it) {
    const bp = String(it?.body_part || it?.slot || '').trim();
    const name = String(it?.name || it?.base_name || '').trim();
    const cat = String(it?.category || '').trim();
    const rules = [
      ['반지1', /반지\s*1|ring\s*1|left.?ring/i],
      ['반지2', /반지\s*2|ring\s*2|right.?ring/i],
      ['티셔츠', /티셔츠|셔츠|속옷|내의|shirt/i],
      ['방패', /방패|가더|실드|shield|guarder/i],
      ['투구', /투구|모자|헬름|헬멧|써클릿|면갑|두건|helm|head/i],
      ['갑옷', /갑옷|상의|아머|로브|메일|플레이트|튜닉|흉갑|armor|body/i],
      ['망토', /망토|클록|클로크|cloak|mantle/i],
      ['부츠', /부츠|장화|신발|부트|boot|shoe/i],
      ['벨트', /벨트|허리띠|belt/i],
      ['장갑', /장갑|글러브|건틀렛|암가드|glove|gauntlet/i],
      ['목걸이', /목걸이|아뮬렛|necklace|amulet/i],
      ['반지', /반지|링|ring/i],
      ['무기', /무기|활|검|지팡이|단검|창|이도류|크로우|도끼|둔기|오브|보우|소드|스태프|weapon/i],
    ];
    for (const src of [bp, `${cat} ${name}`]) {
      if (!src.trim()) continue;
      for (const [slot, re] of rules) {
        if (!re.test(src)) continue;
        if (slot === '갑옷' && /티셔츠|셔츠|속옷|내의/i.test(name)) return '티셔츠';
        return slot;
      }
    }
    return '';
  }

  function sortP2Equip(list) {
    const orderMap = new Map(P2_SLOT_ORDER.map((s, i) => [s, i]));
    const ringUsed = { 1: false, 2: false };
    const tagged = (list || []).map((it, idx) => {
      const slot = classifyP2Slot(it);
      if (slot === '반지1') ringUsed[1] = true;
      else if (slot === '반지2') ringUsed[2] = true;
      return { it, idx, slot };
    });
    return tagged
      .map(({ it, idx, slot }) => {
        let resolved = slot;
        if (resolved === '반지') {
          if (!ringUsed[1]) { resolved = '반지1'; ringUsed[1] = true; }
          else if (!ringUsed[2]) { resolved = '반지2'; ringUsed[2] = true; }
        }
        const rank = orderMap.has(resolved) ? orderMap.get(resolved) : P2_SLOT_ORDER.length;
        return { rank, idx, item: resolved ? { ...it, _slotLabel: resolved } : it };
      })
      .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
      .map((x) => x.item);
  }

  function parseEquipList(raw, invRaw = null) {
    if (!raw) return [];
    let arr = raw;
    if (typeof raw === 'string') {
      try { arr = JSON.parse(raw); } catch { return []; }
    }
    if (!Array.isArray(arr)) return [];
    let invArr = null;
    if (invRaw != null && invRaw !== '') {
      invArr = invRaw;
      if (typeof invRaw === 'string') {
        try { invArr = JSON.parse(invRaw); } catch { invArr = null; }
      }
      if (!Array.isArray(invArr)) invArr = null;
    }
    const normName = (it) => String(it?.name || '').trim().replace(/\s+/g, ' ').replace(/^(\+\d+)\s*/, '$1 ').trim();
    const normKey = (it) => {
      const bless = String(it?.bless || '').trim();
      return `${normName(it)}||${bless && bless !== '일반' ? bless : ''}`;
    };
    const cleaned = arr
      .map((it) => (typeof it === 'string' ? { name: it } : (it || {})))
      .filter((it) => String(it.name || '').trim());
    const hasInvSnapshot = Array.isArray(invArr) && invArr.length > 0;
    const invNames = hasInvSnapshot
      ? new Set(invArr.map((it) => normName(typeof it === 'string' ? { name: it } : (it || {}))).filter(Boolean))
      : null;

    const worn = [];
    const wornKeys = new Set();
    const wornNames = new Set();
    const rawSwaps = [];
    for (const it of cleaned) {
      const isSwap = it.swap === true || Number(it.swap) === 1 || it.is_swap === true;
      if (isSwap) rawSwaps.push({ ...it, swap: true });
      else {
        worn.push({ ...it, swap: false });
        wornKeys.add(normKey(it));
        wornNames.add(normName(it));
      }
    }
    const swaps = [];
    const swapKeys = new Set();
    for (const it of rawSwaps) {
      const k = normKey(it);
      const nm = normName(it);
      if (wornKeys.has(k) || wornNames.has(nm) || swapKeys.has(k)) continue;
      if (hasInvSnapshot && !invNames.has(nm)) continue;
      swapKeys.add(k);
      swaps.push(it);
    }
    return [...sortP2Equip(worn), ...sortP2Equip(swaps)];
  }

  function calcWornEnhance(c) {
    const items = parseEquipList(c?.equip_snapshot, c?.inventory_snapshot);
    if (!items.length) return Number(c?.equip_enhance_sum || 0);
    let sum = 0;
    for (const it of items) {
      if (it.swap === true || Number(it.swap) === 1 || it.is_swap === true || it._fromInv === true) continue;
      if (it.enchant !== undefined && it.enchant !== null && it.enchant !== '') {
        const n = Number(it.enchant);
        if (Number.isFinite(n) && n > 0) { sum += Math.floor(n); continue; }
      }
      const m = String(it.name || '').match(/(?:^|\s)\+(\d+)/);
      if (m) sum += Math.max(0, parseInt(m[1], 10) || 0);
    }
    return sum;
  }

  async function renderBattle() {
    ensureBattleStyle();
    const el = document.getElementById('phase2-content');
    el.innerHTML = '<p style="color:var(--muted)">전투 비교 데이터를 불러오는 중...</p>';
    try {
      const [myRes, rankRes] = await Promise.all([
        fetchJson('/api/records'),
        fetchJson('/api/rankings?sort=level').catch(() => ({ entries: [] })),
      ]);
      const authH = window.__linAuthHelpers || {};
      const isMasterEff = Boolean(authH.isMasterEffective?.());
      const isPreview = Boolean(authH.isPreviewAsUser?.());
      const curUid = authH.currentUserId?.();
      const myList = (myRes.records || []).filter((r) => r && r.character_name);
      const rankEntries = (rankRes.entries || []).filter((e) => {
        if (!e || !e.character_name || e.details_private) return false;
        if ((!isMasterEff || isPreview) && Number(e.is_hidden) === 1) return false;
        return true;
      });

      // 상대 후보 목록: 단원 랭킹에서 직접 넘어온 캐릭터 + 랭킹 전체 대표 캐릭터 + 내 다른 캐릭터
      const oppMap = new Map();
      if (_battlePinnedOpp && _battlePinnedOpp.character_name && (isMasterEff || Number(_battlePinnedOpp.is_hidden) !== 1)) {
        oppMap.set(battleKeyOf(_battlePinnedOpp), _battlePinnedOpp);
      }
      for (const e of rankEntries) {
        const k = battleKeyOf(e);
        if (!oppMap.has(k)) oppMap.set(k, e);
      }
      for (const m of myList) {
        if ((!isMasterEff || isPreview) && Number(m.is_hidden) === 1) continue;
        const k = battleKeyOf(m);
        if (!oppMap.has(k)) oppMap.set(k, m);
      }
      const oppList = [...oppMap.values()];

      if (!myList.length && !oppList.length) {
        el.innerHTML = '<div class="empty-state">비교할 캐릭터가 없습니다. 먼저 캐릭터를 연동해 주세요.</div>';
        return;
      }

      if (!_battleMyKey || !myList.some((c) => battleKeyOf(c) === _battleMyKey)) {
        const curSel = myList.find((c) => identityOf(c) === _selectedIdentity)
          || myList.find((c) => Number(c.is_main) === 1)
          || myList[0];
        _battleMyKey = curSel ? battleKeyOf(curSel) : '';
      }

      if (_battlePinnedOpp && _battlePinnedOpp.character_name) {
        _battleOppKey = battleKeyOf(_battlePinnedOpp);
      } else if (!_battleOppKey || !oppList.some((c) => battleKeyOf(c) === _battleOppKey)) {
        const firstOther = oppList.find((c) => battleKeyOf(c) !== _battleMyKey) || oppList[0];
        _battleOppKey = firstOther ? battleKeyOf(firstOther) : '';
      }

      const drawBattle = () => {
        const me = myList.find((c) => battleKeyOf(c) === _battleMyKey) || null;
        const opp = oppList.find((c) => battleKeyOf(c) === _battleOppKey) || null;

        const numOrNull = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
        const fmtInt = (v) => (numOrNull(v) === null ? '-' : Math.round(Number(v)).toLocaleString('ko-KR'));
        const cmpWin = (a, b, lowerBetter = false) => {
          const na = numOrNull(a), nb = numOrNull(b);
          if (na === null || nb === null || na === nb) return false;
          return lowerBetter ? na < nb : na > nb;
        };

        const renderFighterCard = (c, other, side) => {
          const isMe = side === 'me';
          const badge = isMe
            ? '<span class="loc-pill" style="color:var(--green-text);border-color:rgba(74,222,128,0.45)">나 (LEFT)</span>'
            : '<span class="loc-pill" style="color:var(--red-text);border-color:rgba(248,113,113,0.45)">상대 (RIGHT)</span>';
          const opts = isMe ? myList : oppList;
          const curKey = isMe ? _battleMyKey : _battleOppKey;
          const selectId = isMe ? 'battleMySelect' : 'battleOppSelect';
          const selectHtml = `<select id="${selectId}" class="select" style="min-height:34px;padding:5px 8px;font-size:12px;width:100%">
            ${opts.length ? opts.map((x) => {
              const k = battleKeyOf(x);
              const maskedOpt = isMaskedBattleChar(x, isMasterEff, curUid, isMe);
              const dispName = visibleBattleCharName(x, isMasterEff, curUid, isMe);
              const label = maskedOpt
                ? `${dispName}${x.server_name ? ` · ${x.server_name}` : ''}${x.level != null ? ` · Lv.${x.level}` : ''}`
                : `${!isMe && x.nickname ? `[${x.nickname}] ` : ''}${dispName} (${x.account_label || '계정1'}${x.server_name ? ` · ${x.server_name}` : ''}${x.level != null ? ` · Lv.${x.level}` : ''})`;
              return `<option value="${esc(k)}" ${k === curKey ? 'selected' : ''}>${esc(label)}</option>`;
            }).join('') : '<option value="">선택 가능한 캐릭터 없음</option>'}
          </select>`;

          if (!c) {
            return `<div class="p2-vs-card ${isMe ? 'is-me' : 'is-opp'}">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">${badge}</div>
              ${selectHtml}
              <div class="empty-state" style="padding:28px 0">캐릭터를 선택해 주세요.</div>
            </div>`;
          }

          const hpNow = c.now_hp ?? c.max_hp;
          const hpMax = c.max_hp;
          const hpPct = hpNow != null && hpMax > 0 ? Math.min(100, Math.round((Number(hpNow) / Number(hpMax)) * 100)) : 0;
          const mpNow = c.now_mp ?? c.max_mp;
          const mpMax = c.max_mp;
          const mpPct = mpNow != null && mpMax > 0 ? Math.min(100, Math.round((Number(mpNow) / Number(mpMax)) * 100)) : 0;
          const alignPoint = numOrNull(c.align_point ?? c.lawful);
          const alignLabel = [c.align || '', alignPoint !== null ? `${alignPoint > 0 ? '+' : ''}${Math.round(alignPoint).toLocaleString('ko-KR')}` : ''].filter(Boolean).join(' · ') || '-';
          const enhSum = calcWornEnhance(c);
          const otherEnhSum = other ? calcWornEnhance(other) : null;
          const equipItems = parseEquipList(c.equip_snapshot, c.inventory_snapshot);
          const wornCnt = equipItems.filter((it) => !it.swap).length;
          const swapCnt = equipItems.length - wornCnt;
          const expPctStr = c.exp_percent != null && Number.isFinite(Number(c.exp_percent)) ? `${Number(c.exp_percent).toFixed(4)}%` : '-';

          const stat6 = [
            ['STR', c.stat_str], ['DEX', c.stat_dex], ['INT', c.stat_int],
            ['CON', c.stat_con], ['WIS', c.stat_wis], ['CHA', c.stat_cha],
          ];

          const canToggleVis = Boolean(isMasterEff && c.id && (isMe || (curUid != null && Number(c.user_id) === Number(curUid))));
          const isHidden = Number(c.is_hidden) === 1;
          const visBtnHtml = canToggleVis
            ? `<button type="button" data-p2-vis-id="${esc(c.id)}" class="btn btn-sm ${isHidden ? 'btn-primary' : 'btn-secondary'}" style="padding:2px 7px;font-size:10px;min-height:22px" title="단원 랭킹·나 vs 전투·나 vs 랭커에서 본인 캐릭터 공개/비공개 전환">${isHidden ? '🔒 비공개' : '🌐 공개'}</button>`
            : '';

          return `<div class="p2-vs-card ${isMe ? 'is-me' : 'is-opp'}">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
              ${badge}
              <div style="display:flex;align-items:center;gap:6px">
                ${visBtnHtml}
                ${!isMe && c.nickname ? `<span style="font-size:11px;color:var(--muted)">단원 <b style="color:var(--text)">${esc(c.nickname)}</b></span>` : ''}
              </div>
            </div>
            ${selectHtml}

            <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--border)">
              <div style="min-width:0">
                <div style="font-size:18px;font-weight:800;overflow-wrap:anywhere">${esc(visibleBattleCharName(c, isMasterEff, curUid, isMe))}</div>
                <div style="font-size:11px;color:var(--muted);margin-top:2px">
                  ${[c.guild_name ? `[${c.guild_name}]` : '', c.character_class || '', c.server_name || '', c.account_label || '계정1'].filter(Boolean).map(esc).join(' · ')}
                </div>
              </div>
              <div style="text-align:right;flex:none">
                <div class="mono" style="font-size:20px;font-weight:800;color:${cmpWin(c.exp_total ?? c.level, other?.exp_total ?? other?.level) ? 'var(--accent-text)' : 'var(--text)'}">Lv.${c.level ?? '-'}</div>
                <div class="mono" style="font-size:11px;color:var(--green-text)">${esc(expPctStr)}</div>
              </div>
            </div>

            <div style="display:grid;gap:8px">
              <div>
                <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px">
                  <span style="color:var(--muted)">HP</span>
                  <b class="mono">${fmtInt(hpNow)} / ${fmtInt(hpMax)}</b>
                </div>
                <div class="rpg-bar-track"><div class="rpg-bar-fill" style="width:${hpPct}%;background:${hpNow != null && hpMax != null && Number(hpNow) > Number(hpMax) ? '#22c55e' : '#ef4444'}"></div></div>
              </div>
              <div>
                <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px">
                  <span style="color:var(--muted)">MP</span>
                  <b class="mono">${fmtInt(mpNow)} / ${fmtInt(mpMax)}</b>
                </div>
                <div class="rpg-bar-track"><div class="rpg-bar-fill" style="width:${mpPct}%;background:#3b82f6"></div></div>
              </div>
            </div>

            <div class="p2-vs-metrics">
              <div class="p2-vs-metric ${cmpWin(c.ac, other?.ac, true) ? 'is-win' : ''}">
                <div class="p2-vs-metric-k">AC (낮을수록 유리)</div>
                <div class="p2-vs-metric-v">${fmtInt(c.ac)}</div>
              </div>
              <div class="p2-vs-metric ${cmpWin(c.mr, other?.mr) ? 'is-win' : ''}">
                <div class="p2-vs-metric-k">MR</div>
                <div class="p2-vs-metric-v">${fmtInt(c.mr)}</div>
              </div>
              <div class="p2-vs-metric">
                <div class="p2-vs-metric-k">성향</div>
                <div class="p2-vs-metric-v" style="font-size:12px">${esc(alignLabel)}</div>
              </div>
              <div class="p2-vs-metric ${cmpWin(enhSum, otherEnhSum) ? 'is-win' : ''}">
                <div class="p2-vs-metric-k">강화합 (스왑 제외)</div>
                <div class="p2-vs-metric-v" style="color:var(--accent-text)">+${fmtInt(enhSum)}</div>
              </div>
            </div>

            <div>
              <div style="font-size:11px;color:var(--muted);margin-bottom:5px">6스탯</div>
              <div class="p2-vs-stats6">
                ${stat6.map(([k, v]) => `<div class="p2-vs-stat6"><div style="font-size:9px;color:var(--muted)">${k}</div><div class="mono" style="font-size:12px;font-weight:700">${fmtInt(v)}</div></div>`).join('')}
              </div>
            </div>

            <div>
              <div style="font-size:11px;color:var(--muted);margin-bottom:6px">착용 장비 <b>${wornCnt}</b>개${swapCnt ? ` · 스왑 <b style="color:var(--green-text)">${swapCnt}</b>개` : ''}</div>
              ${equipItems.length ? `<div class="p2-vs-equip-list">
                ${equipItems.map((it) => {
                  const bless = String(it.bless || '').trim();
                  const bTag = bless && bless !== '일반' ? ` <span style="font-size:9px;color:${bless === '축복' ? '#7dd3fc' : 'var(--red-text)'}">[${esc(bless)}]</span>` : '';
                  const sTag = it.swap ? ' <span style="font-size:9px;color:var(--green-text)">(스왑)</span>' : '';
                  const eqDisplayName = isMaskedBattleChar(c, isMasterEff, curUid, isMe)
                    ? stripCrafterNamePrefixP2(it.name, c)
                    : it.name;
                  return `<div class="p2-vs-equip-item${it.swap ? ' is-swap' : ''}">${esc(eqDisplayName)}${sTag}${bTag}</div>`;
                }).join('')}
              </div>` : '<div style="font-size:12px;color:var(--muted);padding:10px 0">수집된 착용 장비가 없습니다.</div>'}
            </div>
          </div>`;
        };

        const pairTitle = me && opp
          ? `${esc(visibleBattleCharName(me, isMasterEff, curUid, true))} (Lv.${me.level ?? '-'})  VS  ${esc(visibleBattleCharName(opp, isMasterEff, curUid, false))} (Lv.${opp.level ?? '-'})`
          : '좌·우 캐릭터를 선택하면 대진 정보가 표시됩니다.';

        el.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px">
            <div>
              <h3 style="margin:0;font-size:16px">⚔ 나 vs 전투</h3>
              <div style="font-size:12px;color:var(--muted);margin-top:2px">내 캐릭터와 단원 랭커의 핵심 스펙·착용 장비를 좌우로 비교합니다. (단원 랭킹 프로필의 <b>나 vs 랭커</b> 버튼으로도 바로 이동 가능)</div>
            </div>
          </div>

          <div class="p2-vs-grid">
            ${renderFighterCard(me, opp, 'me')}
            <div class="p2-vs-badge-col"><div class="p2-vs-badge">VS</div></div>
            ${renderFighterCard(opp, me, 'opp')}
          </div>

          <div class="p2-vs-arena" id="battleArenaPlaceholder">
            <div style="font-size:26px;line-height:1">⚔</div>
            <div style="font-size:15px;font-weight:700">임시 가상전투 영역 (준비 중)</div>
            <div class="mono" style="font-size:13px;color:var(--accent-text)">${pairTitle}</div>
            <div style="font-size:12px;color:var(--muted);max-width:460px">레벨·AC·MR·HP·MP·6스탯·착용 장비를 기반으로 한 모의 전투 시뮬레이션이 이 영역에 추가될 예정입니다.</div>
            <button type="button" class="btn btn-secondary btn-sm" disabled style="margin-top:4px;opacity:0.6;cursor:not-allowed">가상전투 시작 (추후 업데이트 예정)</button>
          </div>
        `;

        const mySel = document.getElementById('battleMySelect');
        if (mySel) {
          mySel.onchange = () => {
            _battleMyKey = mySel.value;
            drawBattle();
          };
        }
        const oppSel = document.getElementById('battleOppSelect');
        if (oppSel) {
          oppSel.onchange = () => {
            _battlePinnedOpp = null;
            _battleOppKey = oppSel.value;
            drawBattle();
          };
        }
        el.querySelectorAll('[data-p2-vis-id]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const rid = Number(btn.dataset.p2VisId);
            if (!rid) return;
            btn.disabled = true;
            try {
              const res = await fetchJson(`/api/records/${rid}/visibility`, { method: 'POST' });
              const nv = res.is_hidden ? 1 : 0;
              myList.forEach((x) => { if (Number(x.id) === rid) x.is_hidden = nv; });
              oppList.forEach((x) => { if (Number(x.id) === rid) x.is_hidden = nv; });
              if (_battlePinnedOpp && Number(_battlePinnedOpp.id) === rid) _battlePinnedOpp.is_hidden = nv;
              authH.refreshRankings?.();
              authH.refreshMyDashboard?.();
              drawBattle();
            } catch (err) {
              btn.disabled = false;
              console.error(err);
            }
          });
        });
      };

      drawBattle();
    } catch (e) {
      el.innerHTML = `<p style="color:var(--red-text)">전투 비교 오류: ${esc(e.message)}</p>`;
    }
  }

  window.Phase2 = {
    _inited: false,
    init: async function() {
      if (this._inited) return this.refresh();
      this._inited = true;
      ensureRoot();
      await refreshCharSelector();
      renderTab(_activeTab);
    },
    refresh: async function() {
      ensureRoot();
      await refreshCharSelector();
      renderTab(_activeTab);
    },
    selectCharacter: async function(characterName, accountLabel = '계정1', serverName = '', tabName = 'candles') {
      this._inited = true;
      ensureRoot();
      await refreshCharSelector();
      const wanted = `${accountLabel || '계정1'}||${serverName || ''}||${characterName || ''}`;
      let idx = _myChars.findIndex((c) => identityOf(c) === wanted);
      if (idx < 0 && characterName) {
        idx = _myChars.findIndex((c) => String(c.character_name || '') === String(characterName));
      }
      if (idx >= 0) {
        const picked = _myChars[idx];
        _selectedChar = picked.character_name || '';
        _selectedAccount = picked.account_label || '계정1';
        _selectedServer = picked.server_name || '';
        _selectedIdentity = identityOf(picked);
        const sel = document.getElementById('phase2CharSelect');
        if (sel) sel.value = String(idx);
      } else if (characterName) {
        _selectedChar = characterName;
        _selectedAccount = accountLabel || '계정1';
        _selectedServer = serverName || '';
        _selectedIdentity = wanted;
      }
      if (tabName) {
        _activeTab = tabName;
        document.querySelectorAll('#phase2 .phase2-tabs button').forEach((b) => {
          b.classList.toggle('active', b.dataset.tab === tabName);
        });
      }
      renderTab(_activeTab);
    },
    openBattle: async function(opponentRecord = null) {
      this._inited = true;
      ensureRoot();
      await refreshCharSelector();
      if (opponentRecord && opponentRecord.character_name) {
        _battlePinnedOpp = { ...opponentRecord };
        _battleOppKey = battleKeyOf(_battlePinnedOpp);
      }
      _activeTab = 'battle';
      document.querySelectorAll('#phase2 .phase2-tabs button').forEach((b) => {
        b.classList.toggle('active', b.dataset.tab === 'battle');
      });
      renderTab('battle');
    },
    restoreAssetsPanel: restoreHostedPanels,
    reset: function() {
      this._inited = false;
      _rootReady = false;
      _activeTab = 'candles';
      _selectedChar = '';
      _selectedAccount = '';
      _selectedServer = '';
      _selectedIdentity = '';
      _myChars = [];
      _selectedDay = '';
      _highlightedSessionId = null;
      _battleMyKey = '';
      _battleOppKey = '';
      _battlePinnedOpp = null;
      const root = document.getElementById('phase2');
      if (root) root.innerHTML = '';
    },
  };
})();