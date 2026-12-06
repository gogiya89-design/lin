// Shared pure parsing & normalization logic (compatible with MV3 Service Worker & Node tests).

export const DEFAULT_HOMEPAGE_URL = 'https://lin.pierrot.workers.dev';
export const DEFAULT_SYNC_INTERVAL_MIN = 30;
export const MIN_SYNC_INTERVAL_MIN = 10;
export const MAX_SYNC_INTERVAL_MIN = 60;
export const COLLECT_INTERVAL_MIN = 10;
export const SUB_MIN_LEVEL = 10;
export const SUB_MIN_ADENA = 1000;

// Canonical 12-slot equipment order matching 03_GameLog/GameLog/app.py & homepage UI
export const EQUIP_SLOT_ORDER = [
  '무기',
  '투구',
  '방패',
  '티셔츠',
  '갑옷',
  '망토',
  '부츠',
  '벨트',
  '장갑',
  '목걸이',
  '반지1',
  '반지2',
];

const SLOT_KEYWORDS = [
  ['무기', ['무기', 'weapon', '검', '도', '창', '활', '지팡이', '단검', '이도류', '크로우', '도끼', '둔기', '스태프', '블레이드', '소드', '보우', '랜스', '체인', '레이피어', '카타나', '츠루기', '할버드', '브레이커', '싸울아비', '석궁', '완드', '메이스', '해머', '액스', '스피어']],
  ['투구', ['투구', 'helmet', 'helm', '모자', '관', '두건', '마스크', '헬름', '티아라']],
  ['방패', ['방패', 'shield', '가더', 'garder', '버클러']],
  ['티셔츠', ['티셔츠', 't-shirt', 'tshirt', 'shirt', '셔츠', '속옷']],
  ['갑옷', ['갑옷', 'armor', 'armour', '로브', '메일', '플레이트', '튜닉', '레더', '비늘']],
  ['망토', ['망토', 'cloak', 'cape', 'mantle']],
  ['부츠', ['부츠', 'boots', 'boot', '신발', '장화', '그리브']],
  ['벨트', ['벨트', 'belt', '허리띠']],
  ['장갑', ['장갑', 'glove', 'gloves', '건틀릿', '완갑', '글러브']],
  ['목걸이', ['목걸이', 'necklace', 'amulet', '펜던트', '아뮬렛']],
  ['반지1', ['반지1', 'ring1', 'ring_1', '좌반지', '왼쪽 반지']],
  ['반지2', ['반지2', 'ring2', 'ring_2', '우반지', '오른쪽 반지']],
];

export function normalizeHomepageUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return DEFAULT_HOMEPAGE_URL;
  try {
    const u = new URL(trimmed);
    const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
      return '';
    }
    return u.origin;
  } catch {
    return '';
  }
}

export function normalizeSyncIntervalMin(raw) {
  if (raw === null || raw === undefined || typeof raw === 'boolean' || raw === '') return null;
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n)) return null;
  if (n < MIN_SYNC_INTERVAL_MIN || n > MAX_SYNC_INTERVAL_MIN) return null;
  return n;
}

export function toIntOrNull(val) {
  if (val === null || val === undefined || typeof val === 'boolean' || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? Math.trunc(val) : null;
  const s = String(val).replace(/,/g, '').trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

export function toFloatOrNull(val, decimals = 4) {
  if (val === null || val === undefined || typeof val === 'boolean' || val === '') return null;
  const s = String(val).replace(/[,%]/g, '').trim();
  const n = Number.parseFloat(s);
  if (!Number.isFinite(n)) return null;
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

export function toBoolOrNull(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (['true', '1', 'y', 'yes', 'online', 'on'].includes(s)) return true;
  if (['false', '0', 'n', 'no', 'offline', 'off'].includes(s)) return false;
  return null;
}

export function isSwapItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.is_swap === true || item.swap === true) return true;
  const slot = String(item.slot || item.category || '');
  const name = String(item.name || '');
  return slot.includes('(스왑)') || name.includes('(스왑)');
}

export function stripSwapTag(name) {
  return String(name || '').replace(/\s*\(스왑\)\s*/g, '').trim();
}

export function extractEnchantLevel(name, explicit = null) {
  const num = toIntOrNull(explicit);
  if (num !== null && num >= 0 && num <= 30) return num;
  const m = String(name || '').match(/(?:^|\s)\+(\d{1,2})(?=\s|$|[가-힣A-Za-z])/);
  return m ? Number.parseInt(m[1], 10) : 0;
}

export function classifyEquipSlot(item) {
  const rawSlot = String(item?.slot || item?.equip_slot || item?.slotName || item?.position || '').trim();
  const rawName = stripSwapTag(item?.name || item?.itemName || '');
  const rawCat = String(item?.category || item?.itemType || '').trim();
  const combined = `${rawSlot} ${rawCat}`.toLowerCase();

  for (const exact of EQUIP_SLOT_ORDER) {
    if (rawSlot === exact) return exact;
  }
  for (const [slot, keywords] of SLOT_KEYWORDS) {
    if (keywords.some((kw) => combined.includes(kw))) return slot;
  }
  if (combined.includes('반지') || combined.includes('ring')) return '반지1';

  const nameLower = rawName.toLowerCase();
  for (const [slot, keywords] of SLOT_KEYWORDS) {
    if (keywords.some((kw) => nameLower.includes(kw))) return slot;
  }
  if (nameLower.includes('반지') || nameLower.includes('ring')) return '반지1';
  return '기타';
}

export function sortEquipmentBySlot(items) {
  const normalized = [];
  let seenRing1 = false;
  for (const raw of items || []) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = { ...raw };
    let slot = classifyEquipSlot(entry);
    if (slot === '반지1' && !isSwapItem(entry)) {
      if (seenRing1) slot = '반지2';
      else seenRing1 = true;
    }
    entry.slot = slot;
    normalized.push(entry);
  }
  const orderMap = new Map(EQUIP_SLOT_ORDER.map((s, i) => [s, i]));
  return normalized.sort((a, b) => {
    const swapDiff = Number(isSwapItem(a)) - Number(isSwapItem(b));
    if (swapDiff !== 0) return swapDiff;
    const ia = orderMap.has(a.slot) ? orderMap.get(a.slot) : 99;
    const ib = orderMap.has(b.slot) ? orderMap.get(b.slot) : 99;
    if (ia !== ib) return ia - ib;
    return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
  });
}

export function calcEquipEnhanceSum(equipmentItems) {
  let sum = 0;
  for (const item of equipmentItems || []) {
    if (!item || typeof item !== 'object') continue;
    if (isSwapItem(item)) continue;
    const lv = extractEnchantLevel(item.name, item.enchant ?? item.enchantLevel);
    if (lv > 0) sum += lv;
  }
  return sum;
}

export function parseStructuredItems(obj, { equipment = false } = {}) {
  const out = [];
  const seen = new Set();

  function walk(node) {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el);
      return;
    }
    if (typeof node !== 'object') return;

    const rawName =
      node.itemName ??
      node.item_name ??
      node.name ??
      node.title ??
      node.displayName ??
      null;

    if (typeof rawName === 'string' && rawName.trim().length > 0 && rawName.trim().length <= 100) {
      const hasItemSignal =
        node.itemId !== undefined ||
        node.item_id !== undefined ||
        node.itemCode !== undefined ||
        node.enchant !== undefined ||
        node.enchantLevel !== undefined ||
        node.enchant_level !== undefined ||
        node.count !== undefined ||
        node.quantity !== undefined ||
        node.amount !== undefined ||
        node.slot !== undefined ||
        node.slotName !== undefined ||
        node.equipSlot !== undefined ||
        node.bless !== undefined ||
        node.grade !== undefined ||
        node.category !== undefined;

      if (hasItemSignal) {
        const cleanName = stripSwapTag(rawName);
        const enchant = extractEnchantLevel(
          cleanName,
          node.enchant ?? node.enchantLevel ?? node.enchant_level
        );
        const qty =
          toIntOrNull(node.count ?? node.quantity ?? node.amount ?? node.stackCount) ?? 1;
        const slotRaw = String(
          node.slotName ?? node.equipSlot ?? node.slot ?? node.position ?? ''
        ).trim();
        const category = String(
          node.categoryName ?? node.category ?? node.itemType ?? ''
        ).trim().slice(0, 32);
        const blessRaw = node.bless ?? node.blessType ?? node.blessed ?? '';
        const displayName =
          enchant > 0 && !cleanName.startsWith(`+${enchant}`)
            ? `+${enchant} ${cleanName}`
            : cleanName;
        const entry = {
          name: displayName.slice(0, 80),
          quantity: Math.max(0, qty),
          enchant,
          category,
          ...(blessRaw ? { bless: String(blessRaw).slice(0, 16) } : {}),
          ...(slotRaw ? { slot: slotRaw.slice(0, 24) } : {}),
        };
        const dedupKey = `${entry.slot || ''}|${entry.name}|${entry.quantity}|${node.itemId ?? node.uid ?? out.length}`;
        if (!seen.has(dedupKey)) {
          seen.add(dedupKey);
          out.push(entry);
        }
        return;
      }
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') walk(val);
    }
  }

  walk(obj);
  return equipment ? sortEquipmentBySlot(out) : out;
}

export function extractAdena(obj) {
  const keys = new Set(['adena', 'adenaamount', 'adenacount', 'gold', 'goldamount']);
  let result = null;
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const nk = String(k).replace(/_/g, '').toLowerCase();
      if (keys.has(nk)) {
        const num = toIntOrNull(v);
        if (num !== null && num >= 0 && (result === null || (result === 0 && num > 0))) {
          result = num;
        }
      } else if (v && typeof v === 'object') {
        walk(v);
      }
    }
  }
  walk(obj);
  return result;
}

function pickFromObj(obj, candidates) {
  if (!obj || typeof obj !== 'object') return null;
  const flat = {};
  function collect(node, depth = 0) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || depth > 4) return;
    for (const [k, v] of Object.entries(node)) {
      const nk = String(k).replace(/_/g, '').toLowerCase();
      if (v !== null && v !== undefined && v !== '' && typeof v !== 'object') {
        if (flat[nk] === undefined) flat[nk] = v;
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        collect(v, depth + 1);
      }
    }
  }
  collect(obj);
  for (const key of candidates) {
    const nk = key.replace(/_/g, '').toLowerCase();
    if (flat[nk] !== undefined) return flat[nk];
  }
  return null;
}

export function extractProfile(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const root = obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data) ? obj.data : obj;
  const charName = String(
    pickFromObj(root, ['characterName', 'charName', 'name', 'nickname']) || ''
  ).trim().slice(0, 40);
  if (!charName) return null;

  const characterId = String(
    pickFromObj(root, ['characterId', 'charId', 'characterSeq', 'id', 'uid']) || ''
  ).trim().slice(0, 80);
  const serverName = String(
    pickFromObj(root, ['serverName', 'worldName', 'server']) || ''
  ).trim().slice(0, 40);
  const guildName = String(
    pickFromObj(root, ['pledgeName', 'guildName', 'clanName', 'bloodPledgeName']) || ''
  ).trim().slice(0, 40);
  const characterClass = String(
    pickFromObj(root, ['className', 'jobName', 'characterClass', 'class']) || ''
  ).trim().slice(0, 32);
  const genderName = String(
    pickFromObj(root, ['genderName', 'gender']) || ''
  ).trim().slice(0, 16);
  const location = String(
    pickFromObj(root, ['location', 'mapName', 'zoneName', 'regionName', 'currentLocation']) || ''
  ).trim().slice(0, 80);

  return {
    character_id: characterId,
    character_name: charName,
    server_name: serverName,
    guild_name: guildName,
    character_class: characterClass,
    gender_name: genderName,
    level: toIntOrNull(pickFromObj(root, ['level', 'lv', 'charLevel'])),
    exp_total: toIntOrNull(pickFromObj(root, ['exp', 'expTotal', 'totalExp', 'experience'])),
    exp_percent: toFloatOrNull(
      pickFromObj(root, ['expPercent', 'expRate', 'expRatio', 'percent']),
      4
    ),
    adena: extractAdena(root),
    location,
    is_online: toBoolOrNull(pickFromObj(root, ['isOnline', 'online', 'loginStatus', 'isConnected'])),
    login_time: String(pickFromObj(root, ['loginTime', 'lastLoginTime', 'loginAt']) || '').slice(0, 40),
    logout_time: String(pickFromObj(root, ['logoutTime', 'lastLogoutTime', 'logoutAt']) || '').slice(0, 40),
    stat_str: toIntOrNull(pickFromObj(root, ['str', 'statStr'])),
    stat_dex: toIntOrNull(pickFromObj(root, ['dex', 'statDex'])),
    stat_int: toIntOrNull(pickFromObj(root, ['int', 'statInt', 'intel'])),
    stat_con: toIntOrNull(pickFromObj(root, ['con', 'statCon'])),
    stat_wis: toIntOrNull(pickFromObj(root, ['wis', 'statWis'])),
    stat_cha: toIntOrNull(pickFromObj(root, ['cha', 'statCha'])),
    ac: toIntOrNull(pickFromObj(root, ['ac', 'armorClass'])),
    mr: toIntOrNull(pickFromObj(root, ['mr', 'magicResist', 'magicDefense'])),
    now_hp: toIntOrNull(pickFromObj(root, ['nowHp', 'hp', 'currentHp'])),
    max_hp: toIntOrNull(pickFromObj(root, ['maxHp', 'totalHp'])),
    now_mp: toIntOrNull(pickFromObj(root, ['nowMp', 'mp', 'currentMp'])),
    max_mp: toIntOrNull(pickFromObj(root, ['maxMp', 'totalMp'])),
    pk_count: toIntOrNull(pickFromObj(root, ['pkCount', 'pk'])),
    lawful: toIntOrNull(pickFromObj(root, ['lawful', 'alignPoint', 'alignment'])),
    align: String(pickFromObj(root, ['align', 'alignName']) || '').slice(0, 32),
    weight: toFloatOrNull(pickFromObj(root, ['weight', 'weightRate', 'weightPercent']), 2),
  };
}

export function extractCharacterList(obj) {
  const list = [];
  const seen = new Set();

  function walk(node) {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const el of node) {
        if (el && typeof el === 'object' && !Array.isArray(el)) {
          const name = String(el.characterName ?? el.charName ?? el.name ?? '').trim().slice(0, 40);
          const hasCharSignal =
            el.serverName !== undefined ||
            el.worldName !== undefined ||
            el.characterId !== undefined ||
            el.level !== undefined ||
            el.className !== undefined;
          if (name && hasCharSignal) {
            const cid = String(el.characterId ?? el.charId ?? el.id ?? '').trim().slice(0, 80);
            const srv = String(el.serverName ?? el.worldName ?? '').trim().slice(0, 40);
            const key = cid || `${srv}|${name}`;
            if (!seen.has(key)) {
              seen.add(key);
              list.push({
                character_id: cid,
                character_name: name,
                server_name: srv,
                character_class: String(el.className ?? el.jobName ?? '').trim().slice(0, 32),
                gender_name: String(el.genderName ?? el.gender ?? '').trim().slice(0, 16),
                guild_name: String(el.pledgeName ?? el.guildName ?? el.clanName ?? '').trim().slice(0, 40),
                level: toIntOrNull(el.level ?? el.lv),
                exp_total: toIntOrNull(el.exp ?? el.expTotal),
                adena: extractAdena(el),
                location: String(el.location ?? el.mapName ?? '').trim().slice(0, 80),
                login_time: String(el.loginTime ?? el.lastLoginTime ?? '').slice(0, 40),
                logout_time: String(el.logoutTime ?? el.lastLogoutTime ?? '').slice(0, 40),
                is_online: toBoolOrNull(el.isOnline ?? el.online),
                is_active: Boolean(el.isRepresentative ?? el.isMain ?? el.isActive ?? false),
              });
            }
          }
        }
        walk(el);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const v of Object.values(node)) {
        if (v && typeof v === 'object') walk(v);
      }
    }
  }

  walk(obj);
  return list;
}

export function subMeetsCriteria(row) {
  if (!row || typeof row !== 'object') return false;
  const lv = toIntOrNull(row.level);
  const adena = toIntOrNull(row.adena);
  return (lv !== null && lv >= SUB_MIN_LEVEL) || (adena !== null && adena >= SUB_MIN_ADENA);
}

export function summarizeItemList(items) {
  const clean = (items || [])
    .filter((it) => it && typeof it === 'object' && it.name)
    .map((it) => ({
      name: String(it.name).trim().slice(0, 80),
      quantity: Math.max(0, toIntOrNull(it.quantity) ?? 1),
      enchant: toIntOrNull(it.enchant) ?? 0,
      ...(it.slot ? { slot: String(it.slot).trim().slice(0, 24) } : {}),
      ...(it.category ? { category: String(it.category).trim().slice(0, 32) } : {}),
      ...(it.bless ? { bless: String(it.bless).trim().slice(0, 16) } : {}),
    }));
  return JSON.stringify(clean);
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function kstDateKey(date = new Date()) {
  const ms = date.getTime() + 9 * 3600_000;
  return new Date(ms).toISOString().slice(0, 10);
}

export function kstHourBucket(date = new Date()) {
  const ms = date.getTime() + 9 * 3600_000;
  return new Date(ms).toISOString().slice(0, 13); // YYYY-MM-DDTHH
}

export function classifyWarehouseCapture(url, tabHint, data) {
  const lowerUrl = String(url || '').toLowerCase();
  const lowerHint = String(tabHint || '').toLowerCase();
  const typeField = String(data?.type ?? data?.storageType ?? data?.data?.storageType ?? '').toLowerCase();
  const combined = `${lowerUrl} ${lowerHint} ${typeField}`;
  if (combined.includes('inventory') || combined.includes('inven') || combined.includes('인벤') || combined.includes('가방')) {
    return 'inventory';
  }
  if (combined.includes('warehouse') || combined.includes('storage') || combined.includes('창고')) {
    return 'warehouse';
  }
  return 'inventory';
}
