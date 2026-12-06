// charcard.js - 캐릭터 상태창 (2단계)
// 기록 표에서 캐릭터 이름을 누르면 접속 상태, HP/MP, 성향, 스탯, 착용 장비, 계정 내 캐릭터를 한 화면에 보여준다.
// 표시 규칙은 서버에 저장된 값만 사용하며, 값이 없으면 칸을 비우고 '-'로 둔다. PlayNC 이미지는 불러오지 않는다.
(function () {
  'use strict';

  // 서버 원격 전송 주기(기본 30분) + 여유 15분을 넘으면 '접속 중'이라고 단정하지 않는다.
  const DEFAULT_SYNC_INTERVAL_MIN = 30;
  const STALE_GRACE_MIN = 15;
  const STALE_MIN = DEFAULT_SYNC_INTERVAL_MIN + STALE_GRACE_MIN;
  function getStaleMin() {
    const raw = Number(typeof window !== 'undefined' ? window.__CIRCUS_SYNC_INTERVAL_MIN : NaN);
    const interval = [10, 20, 30, 60].includes(raw) ? raw : DEFAULT_SYNC_INTERVAL_MIN;
    return interval + STALE_GRACE_MIN;
  }
  const ALIGN_MIN = -32768;
  const ALIGN_MAX = 32767;

  const num = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const fmt = (v) => (num(v) === null ? '-' : Math.round(num(v)).toLocaleString('ko-KR'));

  function ageMinutes(iso, now = Date.now()) {
    const t = Date.parse(iso || '');
    return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 60000)) : null;
  }

  function ageLabel(min) {
    if (min === null) return '';
    if (min < 1) return '방금';
    if (min < 60) return `${min}분 전`;
    if (min < 1440) return `${Math.floor(min / 60)}시간 전`;
    return `${Math.floor(min / 1440)}일 전`;
  }

  // 접속 표시는 '마지막으로 받은 값'이므로 갱신 시각과 함께 해석한다.
  function onlineState(rec, now = Date.now()) {
    const age = ageMinutes(rec.updated_at, now);
    const flag = num(rec.is_online);
    if (flag === null) return { kind: 'unknown', text: '접속 정보 없음', age };
    if (flag === 1 && age !== null && age <= getStaleMin()) return { kind: 'online', text: '접속 중', age };
    if (flag === 1) return { kind: 'stale', text: '마지막 확인 시 접속 중', age };
    return { kind: 'offline', text: '오프라인', age };
  }

  // 성향 점수를 0~100% 위치로 바꾼다.
  function alignPosition(point) {
    const p = num(point);
    if (p === null) return null;
    const clamped = Math.min(ALIGN_MAX, Math.max(ALIGN_MIN, p));
    return ((clamped - ALIGN_MIN) / (ALIGN_MAX - ALIGN_MIN)) * 100;
  }

  // 현재 수치가 최대치를 넘으면(버프 등) 게이지는 가득 채우고 초과분을 따로 표시한다.
  function gaugeParts(now, max) {
    const n = num(now);
    const m = num(max);
    if (n === null && m === null) return null;
    if (n === null) return { fill: 0, over: 0, now: null, max: m };
    if (!m || m <= 0) return { fill: 100, over: 0, now: n, max: m };
    return { fill: Math.min(100, Math.max(0, (n / m) * 100)), over: Math.max(0, n - m), now: n, max: m };
  }

  // ----- 장비 슬롯 -----
  // PlayNC가 주는 부위 이름은 서버·시기에 따라 다를 수 있어, 키워드로 넉넉하게 맞추고 못 맞춘 장비는 아래 목록에 따로 보여준다.
  const SLOT_LAYOUT = [
    '무기', '투구', '방패', '티셔츠', '갑옷', '망토',
    '부츠', '벨트', '장갑', '목걸이', '반지1', '반지2',
  ];
  const SLOT_RULES = [
    ['반지1', /반지\s*1|ring\s*1|left.?ring/i],
    ['반지2', /반지\s*2|ring\s*2|right.?ring/i],
    ['무기', /무기|weapon/i],
    ['투구', /투구|헬름|헬멧|모자|두건|써클릿|면갑|helm|head/i],
    ['방패', /방패|가더|실드|shield|guarder/i],
    ['티셔츠', /티셔츠|셔츠|속옷|내의|shirt/i],
    ['망토', /망토|클록|클로크|cloak|mantle/i],
    ['부츠', /부츠|신발|장화|부트|boot|shoe/i],
    ['벨트', /벨트|허리띠|belt/i],
    ['장갑', /장갑|글러브|건틀렛|암가드|glove|gauntlet/i],
    ['목걸이', /목걸이|아뮬렛|necklace|amulet/i],
    ['반지', /반지|링|ring/i],
    ['갑옷', /갑옷|아머|로브|메일|플레이트|튜닉|흉갑|armor|상의|body/i],
  ];

  function cleanName(it) {
    const raw = String(it.base_name || it.name || '').trim();
    return raw.replace(/^\s*[+-]\d+\s*/, '');
  }

  function slotOf(it) {
    const part = String(it.body_part || '');
    const name = String(it.name || it.base_name || '');
    for (const [slot, re] of SLOT_RULES) {
      if (!re.test(part)) continue;
      // '상의'처럼 갑옷과 티셔츠가 같은 부위로 오는 경우 이름으로 구분한다.
      if (slot === '갑옷' && /티셔츠|셔츠/.test(name)) return '티셔츠';
      return slot;
    }
    for (const [slot, re] of SLOT_RULES) {
      if (slot !== '무기' && re.test(name)) return slot;
    }
    return null;
  }

  // 장비 스냅샷(JSON 문자열)을 장비 목록으로 바꾼다. 예전 형식(쉼표로 나열한 문자열)도 최대한 읽는다.
  function parseEquipment(raw) {
    if (!raw) return [];
    let data = raw;
    if (typeof raw === 'string') {
      try {
        data = JSON.parse(raw);
      } catch {
        return raw.split(/[,\n]/).map((s) => s.trim()).filter(Boolean).map((name) => ({ name }));
      }
    }
    if (!Array.isArray(data)) return [];
    return data
      .map((it) => (it && typeof it === 'object' ? it : { name: String(it ?? '') }))
      .filter((it) => String(it.name || it.base_name || '').trim());
  }

  function assignSlots(items) {
    const slots = SLOT_LAYOUT.map((label) => ({ label, item: null }));
    const rest = [];
    for (const it of items) {
      if (it && (it.swap === true || Number(it.swap) === 1 || it.is_swap === true)) {
        rest.push(it);
        continue;
      }
      const slot = slotOf(it);
      let cell = null;
      if (slot === '반지') {
        cell = slots.find((s) => (s.label === '반지1' || s.label === '반지2') && !s.item) || null;
      } else if (slot) {
        cell = slots.find((s) => s.label === slot && !s.item) || null;
      }
      if (cell) cell.item = it;
      else rest.push(it);
    }
    return { slots, rest };
  }

  const blessKind = (it) => {
    const b = String(it.bless || it.bless_label || '');
    if (/저주|curse/i.test(b)) return 'curse';
    if (/축복|bless/i.test(b)) return 'bless';
    return '';
  };

  // ----- DOM -----
  function h(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    for (const ch of Array.isArray(children) ? children : [children]) {
      if (ch === null || ch === undefined || ch === false) continue;
      node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
    }
    return node;
  }

  let styleReady = false;
  function ensureStyle() {
    if (styleReady) return;
    styleReady = true;
    const css = `
      .cc-head { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:6px 16px; }
      .cc-name { font-size:21px; font-weight:700; margin:0; }
      .cc-sub { color:var(--muted); font-size:13px; margin-top:3px; }
      .cc-state { display:inline-flex; align-items:center; gap:7px; font-size:13px; font-weight:600; }
      .cc-state small { color:var(--muted); font-weight:400; }
      .cc-dot { display:inline-block; width:9px; height:9px; border-radius:50%; border:2px solid var(--muted); box-sizing:border-box; vertical-align:middle; margin-right:6px; }
      .cc-dot.online { background:var(--green-text); border-color:var(--green-text); }
      .cc-dot.stale { background:var(--accent-text); border-color:var(--accent-text); }
      .cc-dot.offline { background:transparent; border-color:var(--muted); }
      .cc-dot.unknown { background:transparent; border-color:var(--border-strong); border-style:dashed; }
      .cc-section { margin-top:20px; }
      .cc-section h4 { margin:0 0 10px; font-size:14px; font-weight:700; }
      .cc-section h4 small { color:var(--muted); font-weight:400; margin-left:6px; }
      .cc-bars { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:12px 18px; }
      .cc-gauge-top { display:flex; justify-content:space-between; font-size:12px; margin-bottom:4px; color:var(--muted); }
      .cc-gauge-top b { color:var(--text); font-family:var(--font-mono); font-weight:600; }
      .cc-track { height:10px; border-radius:5px; background:var(--surface-alt); border:1px solid var(--border); overflow:hidden; }
      .cc-fill { height:100%; }
      .cc-fill.hp { background:#e5484d; }
      .cc-fill.hp.over { background:#22c55e; }
      .cc-fill.mp { background:#4c8df6; }
      .cc-over { color:var(--green-text); font-weight:700; }
      .cc-align { grid-column:1 / -1; }
      .cc-atrack { position:relative; height:10px; border-radius:5px; background:var(--surface-alt); border:1px solid var(--border); }
      .cc-atrack::before { content:''; position:absolute; left:50%; top:-3px; bottom:-3px; width:1px; background:var(--border-strong); }
      .cc-mark { position:absolute; top:-4px; width:6px; height:16px; margin-left:-3px; border-radius:3px; background:var(--accent-text); }
      .cc-ends { display:flex; justify-content:space-between; font-size:11px; color:var(--muted); margin-top:4px; }
      .cc-stats { display:grid; grid-template-columns:repeat(5, minmax(0,1fr)); gap:8px; }
      .cc-stat { background:var(--surface-alt); border:1px solid var(--border); border-radius:8px; padding:8px 10px; }
      .cc-stat span { display:block; font-size:11px; color:var(--muted); }
      .cc-stat b { font-family:var(--font-mono); font-size:15px; }
      .cc-slots { display:grid; grid-template-columns:repeat(6, minmax(0,1fr)); gap:8px; }
      .cc-slot { position:relative; min-height:76px; border:1px dashed var(--border); border-radius:8px; padding:6px 6px 8px; display:flex; flex-direction:column; align-items:center; justify-content:flex-start; gap:5px; text-align:center; }
      .cc-slot.empty .cc-slot-label { margin:auto; }
      .cc-slot.filled { border-style:solid; border-color:var(--border-strong); background:var(--surface-alt); }
      .cc-slot.bless { border-color:var(--accent-text); }
      .cc-slot.curse { border-color:var(--red-text); }
      .cc-slot-label { font-size:11px; color:var(--muted); }
      .cc-item { font-size:12px; line-height:1.35; font-weight:600; word-break:keep-all; overflow-wrap:break-word; }
      .cc-plus { position:absolute; top:4px; right:6px; font-family:var(--font-mono); font-size:12px; font-weight:700; color:var(--accent-text); }
      .cc-tag { font-size:10px; font-weight:700; }
      .cc-tag.bless { color:var(--accent-text); }
      .cc-tag.curse { color:var(--red-text); }
      .cc-rest { display:flex; flex-wrap:wrap; gap:6px; margin-top:10px; }
      .cc-chip { font-size:12px; padding:3px 9px; border:1px solid var(--border); border-radius:999px; background:var(--surface-alt); }
      .cc-cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(210px,1fr)); gap:10px; }
      .cc-card { border:1px solid var(--border); border-radius:8px; padding:10px 12px; background:var(--surface-alt); }
      .cc-card.current { border-color:var(--accent-text); }
      .cc-card-name { font-weight:700; font-size:14px; }
      .cc-card-line { font-size:12px; color:var(--muted); margin-top:3px; }
      .cc-note { font-size:12px; color:var(--muted); margin:6px 0 0; }
      @media (max-width: 640px) {
        .cc-bars { grid-template-columns:1fr; }
        .cc-stats { grid-template-columns:repeat(5, minmax(0,1fr)); gap:6px; }
        .cc-stat { padding:6px 7px; }
        .cc-stat b { font-size:14px; }
        .cc-slots { grid-template-columns:repeat(4, minmax(0,1fr)); }
      }`;
    document.head.appendChild(h('style', { id: 'ccStyle', text: css }));
  }

  function dot(rec) {
    const st = onlineState(rec);
    const tip = st.age === null ? st.text : `${st.text} · ${ageLabel(st.age)} 기준`;
    return h('span', { className: `cc-dot ${st.kind}`, title: tip, role: 'img', 'aria-label': tip });
  }

  function gaugeNode(label, cls, parts) {
    if (!parts) return null;
    const valueText = parts.max ? `${fmt(parts.now)} / ${fmt(parts.max)}` : fmt(parts.now);
    const overColor = cls === 'mp' ? 'color:#38bdf8' : '';
    const top = h('div', { className: 'cc-gauge-top' }, [
      h('span', {}, [
        label,
        parts.over > 0 ? h('span', { className: 'cc-over', style: overColor, text: ` (버프 +${fmt(parts.over)})` }) : null,
      ]),
      h('span', {}, [
        h('b', { text: valueText }),
      ]),
    ]);
    const track = h('div', {
      className: 'cc-track', role: 'progressbar', 'aria-label': label,
      'aria-valuemin': 0, 'aria-valuemax': parts.max || 0, 'aria-valuenow': parts.now ?? 0,
    }, h('div', { className: `cc-fill ${cls}${parts.over > 0 ? ' over' : ''}`, style: `width:${parts.fill.toFixed(1)}%` }));
    return h('div', {}, [top, track]);
  }

  function alignNode(rec) {
    const pos = alignPosition(rec.align_point);
    if (pos === null && !rec.align) return null;
    const label = [rec.align, num(rec.align_point) !== null ? fmt(rec.align_point) : ''].filter(Boolean).join(' · ');
    return h('div', { className: 'cc-align' }, [
      h('div', { className: 'cc-gauge-top' }, [h('span', { text: '성향' }), h('b', { text: label || '-' })]),
      pos === null ? null : h('div', { className: 'cc-atrack' }, h('div', { className: 'cc-mark', style: `left:${pos.toFixed(1)}%` })),
      pos === null ? null : h('div', { className: 'cc-ends' }, [h('span', { text: '카오틱' }), h('span', { text: '라우풀' })]),
    ]);
  }

  function statsNode(rec) {
    const items = [
      ['STR', rec.stat_str], ['DEX', rec.stat_dex], ['INT', rec.stat_int],
      ['CON', rec.stat_con], ['WIS', rec.stat_wis], ['CHA', rec.stat_cha],
      ['AC', rec.ac], ['MR', rec.mr], ['PK', rec.pk_count],
      ['무게', num(rec.weight) === null ? null : `${fmt(rec.weight)}%`],
    ];
    if (items.every(([, v]) => v === null || v === undefined || v === '')) {
      return h('p', { className: 'cc-note', text: '능력치 정보가 아직 없습니다. PC 프로그램이 캐릭터 프로필을 읽어 전송하면 표시됩니다.' });
    }
    return h('div', { className: 'cc-stats' }, items.map(([k, v]) =>
      h('div', { className: 'cc-stat' }, [h('span', { text: k }), h('b', { text: typeof v === 'string' ? v : fmt(v) })])));
  }

  // PlayNC 이미지는 불러오지 않는다. 칸에는 이름과 강화·축복 표시만 둔다.
  function slotNode(slot) {
    const it = slot.item;
    if (!it) return h('div', { className: 'cc-slot empty' }, h('span', { className: 'cc-slot-label', text: slot.label }));
    const kind = blessKind(it);
    const ench = num(it.enchant);
    return h('div', { className: `cc-slot filled ${kind}`, title: [slot.label, it.name].filter(Boolean).join(' · ') }, [
      h('span', { className: 'cc-slot-label', text: slot.label }),
      h('div', { className: 'cc-item', text: cleanName(it) }),
      ench !== null && ench !== 0 ? h('span', { className: 'cc-plus', text: ench > 0 ? `+${ench}` : String(ench) }) : null,
      kind ? h('span', { className: `cc-tag ${kind}`, text: kind === 'bless' ? '축복' : '저주' }) : null,
    ]);
  }

  function equipmentNode(rec) {
    const items = parseEquipment(rec.equip_snapshot);
    if (!items.length) {
      return h('p', { className: 'cc-note', text: '아직 착용 장비 정보가 없습니다. PC 프로그램이 장비를 읽어 전송하면 표시됩니다.' });
    }
    const { slots, rest } = assignSlots(items);
    return h('div', {}, [
      h('div', { className: 'cc-slots' }, slots.map(slotNode)),
      rest.length
        ? h('div', { className: 'cc-rest', title: '부위를 알 수 없어 칸에 넣지 못한 장비' },
          rest.map((it) => h('span', { className: 'cc-chip', text: `${num(it.enchant) > 0 ? `+${num(it.enchant)} ` : ''}${cleanName(it)}` })))
        : null,
    ]);
  }

  function subCharNode(s, rec) {
    const st = onlineState({ is_online: s.is_online, updated_at: s.updated_at });
    const isCurrent = Number(s.is_active) === 1;
    const line1 = [s.character_class, s.level != null ? `Lv.${s.level}` : '', s.server_name].filter(Boolean).join(' · ');
    const line2 = [s.guild_name, s.location].filter(Boolean).join(' · ');
    return h('div', { className: `cc-card${isCurrent ? ' current' : ''}` }, [
      h('div', { className: 'cc-card-name' }, [
        h('span', { className: `cc-dot ${st.kind}`, title: st.text }),
        s.character_name || '-',
      ]),
      h('div', { className: 'cc-card-line', text: line1 || '-' }),
      line2 ? h('div', { className: 'cc-card-line', text: line2 }) : null,
      h('div', { className: 'cc-card-line', text: `${s.account_label || ''}${isCurrent ? ' · 현재 수집 중' : ''} · 아데나 ${fmt(s.adena)}` }),
    ]);
  }

  async function loadSubs(rec, host) {
    host.textContent = '';
    try {
      const forOther = typeof currentUser !== 'undefined' && currentUser && rec.user_id !== currentUser.id;
      const data = await apiFetch(`/api/sub-characters${forOther ? `?user_id=${encodeURIComponent(rec.user_id)}` : ''}`);
      const list = data.sub_characters || [];
      if (!list.length) {
        host.appendChild(h('p', { className: 'cc-note', text: '계정 안의 다른 캐릭터 정보가 아직 없습니다. PC 프로그램이 다음에 전송하면 표시됩니다.' }));
        return;
      }
      const age = ageMinutes(data.updated_at);
      host.appendChild(h('p', {
        className: 'cc-note',
        text: `${list.length}개 캐릭터 · 보유 아데나 합계 ${fmt(data.adena_sum)}${age === null ? '' : ` · ${ageLabel(age)} 기준`}`,
      }));
      host.appendChild(h('div', { className: 'cc-cards', style: 'margin-top:10px;' }, list.map((s) => subCharNode(s, rec))));
    } catch (err) {
      host.appendChild(h('p', { className: 'cc-note', text: `계정 내 캐릭터를 불러오지 못했습니다. ${err.message || ''}` }));
    }
  }

  function open(rec) {
    ensureStyle();
    const st = onlineState(rec);
    const meta = [rec.character_class, rec.server_name, rec.gender_name, rec.guild_name ? `혈맹 ${rec.guild_name}` : '']
      .filter(Boolean).join(' · ');
    const place = rec.current_location || rec.hunt_location || '';
    const lv = rec.level != null ? `Lv.${rec.level}${rec.exp_percent != null ? ` (${Number(rec.exp_percent).toFixed(2)}%)` : ''}` : '';

    const head = h('div', { className: 'cc-head' }, [
      h('div', {}, [
        h('h3', { className: 'cc-name', text: `${rec.character_name || '-'}${lv ? `  ${lv}` : ''}` }),
        h('div', { className: 'cc-sub', text: [meta || '정보 없음', place].filter(Boolean).join(' · ') }),
      ]),
      h('div', { className: 'cc-state' }, [
        h('span', { className: `cc-dot ${st.kind}` }),
        h('span', { text: st.text }),
        st.age !== null ? h('small', { text: `${ageLabel(st.age)} 기준` }) : null,
      ]),
    ]);

    const timeNote = [
      rec.login_time ? `로그인 ${rec.login_time}` : '',
      rec.logout_time ? `로그아웃 ${rec.logout_time}` : '',
    ].filter(Boolean).join(' · ');

    const bars = h('div', { className: 'cc-bars' }, [
      gaugeNode('HP', 'hp', gaugeParts(rec.now_hp, rec.max_hp)),
      gaugeNode('MP', 'mp', gaugeParts(rec.now_mp, rec.max_mp)),
      alignNode(rec),
    ]);

    const subsHost = h('div', {});
    const body = h('div', {}, [
      head,
      timeNote ? h('p', { className: 'cc-note', text: timeNote }) : null,
      h('div', { className: 'cc-section' }, bars),
      h('div', { className: 'cc-section' }, [h('h4', { text: '능력치' }), statsNode(rec)]),
      h('div', { className: 'cc-section' }, [h('h4', { text: '착용 장비' }), equipmentNode(rec)]),
      h('div', { className: 'cc-section' }, [h('h4', { text: '계정 내 캐릭터' }), subsHost]),
    ]);
    openModal('캐릭터 상태창', body, true);
    loadSubs(rec, subsHost);
  }

  window.CharCard = {
    open, dot,
    util: { ageMinutes, ageLabel, onlineState, alignPosition, gaugeParts, slotOf, parseEquipment, assignSlots, STALE_MIN },
  };
})();
