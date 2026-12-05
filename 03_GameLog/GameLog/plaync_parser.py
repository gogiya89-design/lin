# -*- coding: utf-8 -*-
"""Structured parsers for PLAYNC Lineage Classic API JSON responses."""

from __future__ import annotations

from datetime import datetime
import hashlib
import re
import unicodedata


UI_NON_CHARACTER_LABELS = {
    "리니지 클래식 GRAND OPEN!",
    "리니지 클래식",
    "보유 아이템",
    "기본 정보",
    "상세 정보",
    "착용 장비",
    "인벤토리",
    "일반창고",
    "창고",
    "장비",
    "캐릭터",
    "작성한 글",
    "댓글",
    "북마크",
    "채팅열람 내역",
    "더보기",
    "Open",
    "전체",
    "검색",
}


def _norm_key(key):
    return str(key or "").replace("_", "").replace("-", "").lower()


def _to_int(val):
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, int):
        return val
    if isinstance(val, float):
        return int(val)
    s = str(val).replace(",", "").strip()
    if re.fullmatch(r"-?\d+", s):
        return int(s)
    try:
        number = float(s)
    except Exception:
        return None
    if not number.is_integer():
        return None
    if abs(number) >= 10**15:
        return None
    return int(number)


def _to_float(val):
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val)
    s = str(val).replace(",", "").replace("%", "").strip()
    try:
        return float(s)
    except Exception:
        return None


def _parse_iso(ts):
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.astimezone()
        return dt
    except Exception:
        return None


def compute_is_online(login_time, logout_time):
    """Return True if loginTime is newer than logoutTime, False if offline, None if unknown."""
    dt_in = _parse_iso(login_time)
    dt_out = _parse_iso(logout_time)
    if dt_in is None:
        return None
    if dt_out is None:
        return True
    return dt_in > dt_out


def _walk_dicts(node):
    if isinstance(node, dict):
        yield node
        for v in node.values():
            yield from _walk_dicts(v)
    elif isinstance(node, list):
        for v in node:
            yield from _walk_dicts(v)


def _merged_keys(d):
    """Copy this object's fields and fill blanks from one nested object.

    PLAYNC sometimes splits characterName / level / serverName across the
    character row and a child object. Sibling list items are walked on their
    own and are not merged into each other.
    """
    keys = {_norm_key(k): v for k, v in d.items()}
    for value in d.values():
        if not isinstance(value, dict):
            continue
        for child_key, child_value in value.items():
            normalized = _norm_key(child_key)
            current = keys.get(normalized)
            if normalized not in keys or current is None or current == "":
                keys[normalized] = child_value
    return keys


def character_list_debug_keys(obj, limit=6):
    """Key names only, for logs. Never include response values."""
    found = []
    for d in _walk_dicts(obj):
        if not isinstance(d, dict) or not d:
            continue
        names = sorted({_norm_key(k) for k in d.keys()})
        if any(k in names for k in ("charactername", "charname", "charnm", "name", "level", "characterid", "servername")):
            found.append(names[:40])
        if len(found) >= limit:
            break
    if not found and isinstance(obj, dict):
        found.append(sorted({_norm_key(k) for k in obj.keys()})[:40])
    return found


_NAME_KEYS = ("charactername", "charname", "charnm", "chrname", "characname", "nickname", "name")
_LEVEL_KEYS = ("level", "charlevel", "lv", "charlv", "chrlv")
_EXP_KEYS = ("exp", "experience", "expvalue", "totalexp", "experiencepoint", "exppoint")
_ID_KEYS = ("characterid", "charid", "characterno", "charno", "charsn")
_SERVER_KEYS = ("servername", "worldname", "servernm", "worldnm")


def _character_row_score(row):
    score = 0
    for key in ("character_id", "server_name", "character_class", "location", "login_time"):
        if row.get(key):
            score += 2
    if row.get("level") is not None:
        score += 2
    if row.get("exp_total") is not None:
        score += 1
    return score


def parse_character_list_payload(obj):
    """Extract normalized character rows from /api/character/list JSON."""
    if not obj:
        return []
    candidates = []
    for d in _walk_dicts(obj):
        keys = _merged_keys(d)
        name = next(
            (
                str(keys[k]).strip()
                for k in _NAME_KEYS
                if isinstance(keys.get(k), str) and str(keys.get(k)).strip()
            ),
            "",
        )
        level = _to_int(next((keys[k] for k in _LEVEL_KEYS if k in keys), None))
        exp = _to_int(next((keys[k] for k in _EXP_KEYS if k in keys), None))
        char_id = next(
            (
                str(keys[k]).strip()
                for k in _ID_KEYS
                if keys.get(k) is not None and not isinstance(keys.get(k), (dict, list, bool)) and str(keys.get(k)).strip()
            ),
            "",
        )
        server_name = next(
            (
                str(keys[k]).strip()
                for k in _SERVER_KEYS
                if isinstance(keys.get(k), str) and str(keys.get(k)).strip()
            ),
            "",
        )
        if not name or (level is None and not (char_id and server_name)):
            continue
        login_time = str(keys.get("logintime") or "").strip()
        logout_time = str(keys.get("logouttime") or "").strip()
        is_online = compute_is_online(login_time, logout_time)
        row = {
            "character_id": char_id,
            "character_name": name,
            "server_id": _to_int(keys.get("serverid")),
            "server_name": server_name,
            "character_class": str(keys.get("pcidname") or keys.get("classname") or "").strip(),
            "gender_name": str(keys.get("gendername") or "").strip(),
            "guild_id": str(keys.get("guildid") or "").strip(),
            "guild_name": str(keys.get("guildname") or "").strip(),
            "level": level,
            "exp_total": exp,
            "adena": _to_int(keys.get("adena") if "adena" in keys else keys.get("gold")),
            "location": str(keys.get("location") or "").strip(),
            "login_time": login_time,
            "logout_time": logout_time,
            "is_online": is_online,
        }
        # 같은 캐릭터의 부모/자식 객체가 둘 다 걸리면 정보가 더 많은 쪽을 남긴다.
        replaced = False
        for index, prev in enumerate(candidates):
            same_id = bool(char_id) and char_id == prev.get("character_id")
            same_name = name == prev.get("character_name") and (
                not server_name or not prev.get("server_name") or server_name == prev.get("server_name")
            )
            if not same_id and not same_name:
                continue
            if _character_row_score(row) > _character_row_score(prev):
                candidates[index] = row
            replaced = True
            break
        if not replaced:
            candidates.append(row)
    return candidates


def parse_character_profile_payload(obj):
    """Extract normalized character profile/stats from /api/character/profile JSON."""
    if not obj:
        return {}
    def _pick_key(mapping, *candidates):
        for cand in candidates:
            if cand in mapping and mapping[cand] is not None and mapping[cand] != "":
                val = mapping[cand]
                if isinstance(val, dict):
                    for subk in ("total", "value", "current", "now", "sum", "base"):
                        if subk in val and val[subk] is not None and val[subk] != "":
                            return val[subk]
                    continue
                return val
        return None

    def _deep_merge(d):
        merged = _merged_keys(d)
        for v in d.values():
            if isinstance(v, dict):
                for sv in v.values():
                    if isinstance(sv, dict):
                        for ck, cv in sv.items():
                            nk = _norm_key(ck)
                            if nk not in merged or merged[nk] is None or merged[nk] == "":
                                merged[nk] = cv
        return merged

    best = None
    best_score = -1
    for d in _walk_dicts(obj):
        keys = _deep_merge(d)
        score = 0
        if any(k in keys for k in ("exppercent", "nowhp", "maxhp", "align", "alignpoint")):
            score += 5
        if any(k in keys for k in ("str", "statstr", "strength", "dex", "statdex", "con", "wis", "cha", "intl", "ac", "armorclass", "mr", "magicresist", "magicresistance")):
            score += 3
        if "level" in keys:
            score += 3
        if any(k in keys for k in ("exp", "experience", "expvalue", "totalexp")):
            score += 3
        if score > best_score:
            best = keys
            best_score = score
    if best is None and isinstance(obj, dict):
        best = _deep_merge(obj)
    if not best:
        return {}

    create_raw = str(best.get("createtime") or best.get("charactercreatedat") or "").strip()
    created_date = ""
    if create_raw:
        m = re.match(r"^(\d{4}-\d{2}-\d{2})", create_raw)
        created_date = m.group(1) if m else create_raw[:32]

    align_str = str(best.get("align") or "").strip()
    align_point = _to_int(best.get("alignpoint"))
    lawful = align_point if align_point is not None else _to_int(best.get("lawful"))

    return {
        "level": _to_int(_pick_key(best, "level", "lv")),
        "exp_total": _to_int(_pick_key(best, "exp", "totalexp", "expvalue", "experience")),
        "exp_percent": _to_float(_pick_key(best, "exppercent", "exprate")),
        "character_class": str(best.get("pcidname") or best.get("classname") or "").strip(),
        "character_created_at": created_date,
        "create_time_raw": create_raw,
        "last_login_time": str(best.get("lastlogintime") or "").strip(),
        "party_name": str(best.get("partyname") or "").strip(),
        "stat_str": _to_int(_pick_key(best, "str", "statstr", "strength", "totalstr", "basestr")),
        "stat_dex": _to_int(_pick_key(best, "dex", "statdex", "dexterity", "totaldex", "basedex")),
        "stat_int": _to_int(_pick_key(best, "intl", "int", "statint", "intelligence", "totalint", "baseint")),
        "stat_con": _to_int(_pick_key(best, "con", "statcon", "constitution", "totalcon", "basecon")),
        "stat_wis": _to_int(_pick_key(best, "wis", "statwis", "wisdom", "totalwis", "basewis")),
        "stat_cha": _to_int(_pick_key(best, "cha", "statcha", "charisma", "totalcha", "basecha")),
        "max_hp": _to_int(_pick_key(best, "maxhp")),
        "max_mp": _to_int(_pick_key(best, "maxmp")),
        "now_hp": _to_int(_pick_key(best, "nowhp", "curhp", "hp")),
        "now_mp": _to_int(_pick_key(best, "nowmp", "curmp", "mp")),
        "ac": _to_int(_pick_key(best, "ac", "armorclass", "totalac", "defense")),
        "mr": _to_int(_pick_key(best, "mr", "magicresist", "magicresistance", "totalmr", "mdef")),
        "weight": _to_int(_pick_key(best, "weight")),
        "pk_count": _to_int(_pick_key(best, "pkcount")),
        "align": align_str,
        "align_point": align_point,
        "lawful": lawful,
    }


def select_active_character(candidates, profile=None, visible_text=""):
    """Identify the manually selected PlayNC character without guessing from list order."""
    if not candidates:
        return None, []
    profile = profile or {}
    p_exp = profile.get("exp_total")
    p_lv = profile.get("level")
    lines = {re.sub(r"\s+", " ", ln).strip() for ln in visible_text.splitlines() if ln.strip()}

    chosen = None
    matched = []
    if p_exp is not None and p_lv is not None:
        matched = [c for c in candidates if c.get("exp_total") == p_exp and c.get("level") == p_lv]
    if not matched and p_exp is not None:
        matched = [c for c in candidates if c.get("exp_total") == p_exp]
    if len(matched) == 1:
        chosen = matched[0]
    elif matched:
        visible_matches = [c for c in matched if c.get("character_name") in lines]
        if len(visible_matches) == 1:
            chosen = visible_matches[0]
    if chosen is None and lines:
        visible_matches = [c for c in candidates if c.get("character_name") in lines]
        if len(visible_matches) == 1:
            chosen = visible_matches[0]
    # If profile/page evidence is missing or ambiguous, do not use online status
    # or API list ordering as a substitute for the user's manual selection.
    if chosen is None:
        return None, [dict(c, is_active=False) for c in candidates]

    chosen_id = chosen.get("character_id") or chosen.get("character_name")
    annotated = []
    for c in candidates:
        cid = c.get("character_id") or c.get("character_name")
        row = dict(c)
        row["is_active"] = cid == chosen_id
        annotated.append(row)
    return chosen, annotated


def normalize_bless(raw_bless, is_blessed=None):
    """Normalize bless metadata without guessing unknown integer codes."""
    if is_blessed is True:
        return "축복"
    if raw_bless is None:
        return ""
    if isinstance(raw_bless, bool):
        return "축복" if raw_bless else ""
    s = str(raw_bless).strip()
    if not s:
        return ""
    low = s.lower()
    if low in ("bless", "blessed", "축복", "축복받은"):
        return "축복"
    if low in ("curse", "cursed", "저주", "저주받은"):
        return "저주"
    if low in ("normal", "일반"):
        return "일반"
    return ""


def build_item_variant_key(item_id=None, base_name="", enchant=None, bless=None, bless_code=None, raw_bless=None):
    """Return a stable catalog-variant key; never guesses unknown bless codes."""
    stable_id = str(item_id).strip() if item_id is not None and str(item_id).strip() else ""
    normalized_name = " ".join(unicodedata.normalize("NFKC", str(base_name or "")).casefold().split())
    item_identity = f"id:{stable_id}" if stable_id else f"name:{normalized_name}"

    if bless in ("축복", "저주", "일반"):
        bless_identity = bless
    elif bless_code is not None:
        bless_identity = f"code:{bless_code}"
    elif raw_bless is not None and str(raw_bless).strip():
        bless_identity = "raw:" + " ".join(unicodedata.normalize("NFKC", str(raw_bless)).casefold().split())
    else:
        bless_identity = "unknown"

    enchant_identity = "unknown" if enchant is None else str(int(enchant))
    canonical = "|".join(("lineage-item-v1", item_identity, bless_identity, enchant_identity))
    return "li1_" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:32]


def parse_structured_items(obj, equipment=False):
    """Parse /api/character/equipment or /api/character/warehouse JSON preserving rich metadata."""
    name_keys = ("itemname", "name", "displayname", "itemtitle", "goodsname", "productname")
    qty_keys = ("amount", "quantity", "count", "stackcount", "itemcount", "possesscount", "ownedcount", "cnt")
    enchant_keys = ("enchant", "enchantlevel", "enchantvalue", "itemenchant", "itemenchantlevel", "enchantcount", "upgrade", "reinforce", "reinforcelevel")
    icon_keys = ()
    category_keys = ("category", "categoryname", "itemcategory", "type", "itemtype", "typename")
    body_part_keys = ("bodypart", "bodypartname", "slot", "slotname", "equipslot", "part")
    bless_keys = ("bless", "blesstype", "blessname")
    # Template IDs distinguish otherwise identical names; instance IDs identify a
    # particular owned item. Do not treat generic `ident`/`uid` flags as IDs.
    item_id_keys = ("itemid", "itemno", "goodsid", "goodsno", "productid")
    instance_id_keys = (
        "iteminstanceid", "instanceid", "inventoryitemid", "warehouseitemid",
        "itemuid", "uniqueitemid", "itemuniqueid",
    )

    found = {}
    for node in _walk_dicts(obj):
        lowered = {_norm_key(k): v for k, v in node.items()}
        raw_name = next(
            (
                str(lowered[k]).strip()
                for k in name_keys
                if k in lowered and isinstance(lowered[k], str) and str(lowered[k]).strip()
            ),
            None,
        )
        if not raw_name:
            continue

        qty = next(
            (
                _to_int(lowered[k])
                for k in qty_keys
                if k in lowered and _to_int(lowered[k]) is not None
            ),
            None,
        )
        enchant = next(
            (
                _to_int(lowered[k])
                for k in enchant_keys
                if k in lowered and _to_int(lowered[k]) is not None
            ),
            None,
        )
        raw_bless = next((lowered[k] for k in bless_keys if k in lowered and lowered[k] is not None), None)
        bless_label = normalize_bless(raw_bless, lowered.get("isblessed") if "isblessed" in lowered else lowered.get("isbless"))
        bless_code = raw_bless if isinstance(raw_bless, int) and not isinstance(raw_bless, bool) else None
        category = next(
            (
                str(lowered[k]).strip()
                for k in category_keys
                if k in lowered and isinstance(lowered[k], str) and str(lowered[k]).strip()
            ),
            "",
        )
        body_part = next(
            (
                str(lowered[k]).strip()
                for k in body_part_keys
                if k in lowered and isinstance(lowered[k], str) and str(lowered[k]).strip()
            ),
            "",
        )
        ident = lowered.get("ident") if "ident" in lowered else lowered.get("isident") if "isident" in lowered else lowered.get("identified")
        item_id = next((lowered[k] for k in item_id_keys if k in lowered and isinstance(lowered[k], (str, int)) and not isinstance(lowered[k], bool) and str(lowered[k]).strip()), None)
        instance_id = next((lowered[k] for k in instance_id_keys if k in lowered and isinstance(lowered[k], (str, int)) and not isinstance(lowered[k], bool) and str(lowered[k]).strip()), None)
        if item_id is not None:
            item_id = str(item_id).strip()[:80]
        if instance_id is not None:
            instance_id = str(instance_id).strip()[:100]

        base_name = re.sub(r"^\+\d+\s+", "", raw_name).strip()
        if enchant is not None and enchant > 0 and not raw_name.startswith("+"):
            label = f"+{enchant} {raw_name}"
        else:
            label = raw_name

        amount = 1 if equipment else max(0, qty if qty is not None else 1)
        if not equipment and amount == 0:
            continue

        # Instance IDs must never be merged with another owned item. If there is
        # no instance ID, merge stack quantities by the actual available traits.
        dedup_key = (
            ("instance", instance_id) if instance_id is not None else
            ("item", item_id, label, enchant, bless_label or bless_code or "", category, body_part if equipment else "")
        )
        if dedup_key not in found:
            entry = {
                "name": label,
                "base_name": base_name,
                "quantity": amount,
                "enchant": enchant,
                "item_key": build_item_variant_key(
                    item_id=item_id, base_name=base_name, enchant=enchant,
                    bless=bless_label, bless_code=bless_code, raw_bless=raw_bless,
                ),
                "identity_version": 1,
            }
            if bless_label:
                entry["bless"] = bless_label
            if bless_code is not None:
                entry["bless_code"] = bless_code
            if category:
                entry["category"] = category
            if body_part:
                entry["body_part"] = body_part
            if item_id is not None:
                entry["item_id"] = item_id
            if instance_id is not None:
                entry["instance_id"] = instance_id
            if isinstance(ident, bool):
                entry["ident"] = ident
            found[dedup_key] = entry
        else:
            if not (isinstance(dedup_key, tuple) and dedup_key and dedup_key[0] == "instance"):
                found[dedup_key]["quantity"] += amount

    return list(found.values())
