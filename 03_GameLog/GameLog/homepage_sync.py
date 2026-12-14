# -*- coding: utf-8 -*-
"""홈페이지 자동 연동. 기존 HomepageSyncService 를 그대로 쓴다."""
from __future__ import annotations

import json
import re
import sqlite3
import hashlib
import os
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:
    from character_identity import ALLOWED_ACCOUNT_LABELS, character_uid, normalize_account_label
except Exception:
    ALLOWED_ACCOUNT_LABELS = ("계정1", "계정2", "계정3", "계정4", "계정5", "계정6")
    def normalize_account_label(value, default="계정1"):
        raw = str(value or "").strip()
        return raw if raw in ALLOWED_ACCOUNT_LABELS else default
    def character_uid(account_label, server_name, character_id=None, character_name=None):
        import hashlib, json
        raw = json.dumps([normalize_account_label(account_label), str(server_name or "").strip(), str(character_id or "").strip() or str(character_name or "").strip()], ensure_ascii=False, separators=(",", ":"))
        return "ltc1_" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]

try:
    from plaync_parser import UI_NON_CHARACTER_LABELS
except Exception:
    UI_NON_CHARACTER_LABELS = {
        "리니지 클래식 GRAND OPEN!", "리니지 클래식", "보유 아이템", "기본 정보",
        "상세 정보", "착용 장비", "인벤토리", "일반창고", "창고", "장비", "캐릭터",
        "작성한 글", "댓글", "북마크", "채팅열람 내역", "더보기", "Open", "전체", "검색",
    }

# Shared module: independent of either product's private core package.
DEFAULT_HOMEPAGE = "https://lin.pierrot.workers.dev"

# 부캐 연동 기준 (app.py 와 동일): 레벨 10 이상 이거나 아데나 1,000 이상, 대표 포함 최대 10캐릭
SUB_MIN_LEVEL = 10
SUB_MIN_ADENA = 1000
SUB_MAX_CHARACTERS = 10
DEFAULT_ACCOUNTS = {
    "1": {"key": "1", "account_label": "계정1", "is_main": True, "port": 8765, "db": "gamelog.sqlite3"},
    "2": {"key": "2", "account_label": "계정2", "is_main": False, "port": 8766, "db": "gamelog-account2.sqlite3"},
}

def get_local_data_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    return Path(base) / "GameLogLocal"

SYNC_INTERVAL_SEC = 1800  # 30분 (로컬 GameLog 수집은 10분 유지, 서버 전송만 묶음 처리)
SYNC_INTERVAL_MIN_MINUTES = 10
SYNC_INTERVAL_MAX_MINUTES = 60

class HomepageSyncService:
    """보급형 홈페이지 연동 서비스 (30분 자동 묶음 + 즉시 수동 동기화)."""

    def __init__(
        self,
        config,
        local_dir: Path | None = None,
        on_status=None,
        extra_payload_provider=None,
        on_boss_alarm=None,
        client_mode: str = "standard",
        on_monitor_alert_log=None,
        on_auth_revoked=None,
    ):
        self.config = config
        self.local_dir = Path(local_dir) if local_dir else get_local_data_dir()
        self.on_status = on_status
        self.extra_payload_provider = extra_payload_provider
        self.on_boss_alarm = on_boss_alarm
        self.client_mode = "advanced" if str(client_mode).lower() == "advanced" else "standard"
        self.on_monitor_alert_log = on_monitor_alert_log
        self.on_auth_revoked = on_auth_revoked
        self._process_lock_path = self.local_dir / "homepage_sync.lock"
        self.stop_evt = threading.Event()
        self.trigger_evt = threading.Event()
        self._sync_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self.thread: threading.Thread | None = None
        self.last_run_ts = 0.0
        self.last_result = ""
        self._local_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self._heatmap_sent: dict[tuple[str, str, str, str], tuple[float, int, int]] = {}
        self._equip_sent: dict[str, str] = {}
        self._samples_sent: dict[str, str] = {}
        self._enchant_sent: set[tuple] = set()
        self._sync_state_path = self.local_dir / "homepage_sync_state.json"
        self._snapshot_hashes: dict[str, str] = {}
        self._pending_snapshot_hashes: dict[str, str] = {}
        self._sub_character_hashes: dict[str, str] = {}
        self._pending_sub_character_hashes: dict[str, str] = {}
        self._last_sub_full_sync_ts: float = 0.0
        self._last_sub_diag: dict[str, int] = {"eligible": 0, "raw": 0, "skipped": 0}
        self._hunt_session_hashes: dict[str, str] = {}
        self._pending_hunt_session_hashes: dict[str, str] = {}
        self._remote_sync_interval_min: int | None = None
        self._session_char_synced: bool = False
        self._last_initial_nudge_ts: float = 0.0
        self._load_sync_state()

    def _load_sync_state(self):
        """Load successful-send cursors so restarts do not resend unchanged data."""
        try:
            raw = json.loads(self._sync_state_path.read_text(encoding="utf-8"))
            self._snapshot_hashes = dict(raw.get("snapshot_hashes") or {})
            self._sub_character_hashes = dict(raw.get("sub_character_hashes") or {})
            self._hunt_session_hashes = dict(raw.get("hunt_session_hashes") or {})
            self._heatmap_sent = {
                tuple(k.split("||", 3)): tuple(v)
                for k, v in (raw.get("heatmap_sent") or {}).items()
                if len(k.split("||", 3)) == 4 and isinstance(v, list) and len(v) == 3
            }
            self._equip_sent = dict(raw.get("equip_sent") or {})
            self._samples_sent = dict(raw.get("samples_sent") or {})
            self._enchant_sent = {tuple(x) for x in (raw.get("enchant_sent") or []) if isinstance(x, list)}
            saved_min = raw.get("remote_sync_interval_min")
            if isinstance(saved_min, int) and SYNC_INTERVAL_MIN_MINUTES <= saved_min <= SYNC_INTERVAL_MAX_MINUTES:
                self._remote_sync_interval_min = saved_min
        except Exception:
            pass

    def _save_sync_state(self):
        """Atomic local state write; only called after the server confirms success."""
        try:
            self.local_dir.mkdir(parents=True, exist_ok=True)
            payload = {
                "version": 1,
                "snapshot_hashes": self._snapshot_hashes,
                "sub_character_hashes": self._sub_character_hashes,
                "hunt_session_hashes": self._hunt_session_hashes,
                "heatmap_sent": {"||".join(k): list(v) for k, v in self._heatmap_sent.items()},
                "equip_sent": self._equip_sent,
                "samples_sent": self._samples_sent,
                "enchant_sent": [list(x) for x in sorted(self._enchant_sent)],
                "remote_sync_interval_min": self._remote_sync_interval_min,
            }
            temp = self._sync_state_path.with_suffix(".tmp")
            temp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            os.replace(temp, self._sync_state_path)
        except Exception:
            pass

    @staticmethod
    def _snapshot_state_key(account_label: str, server_name: str, character_id: str, character_name: str, kind: str) -> str:
        identity = character_id or f"{server_name}|{character_name}"
        return f"{account_label}|{identity}|{kind}"

    @staticmethod
    def _sub_meets_criteria(row: dict) -> bool:
        """부캐 연동 기준: 레벨 10 이상 이거나 아데나 1,000 이상 (app.py 의 기준과 동일해야 함)."""
        def _i(v):
            try:
                return int(v) if v is not None else None
            except Exception:
                return None
        lv = _i(row.get("level"))
        adena = _i(row.get("adena"))
        return (lv is not None and lv >= SUB_MIN_LEVEL) or (adena is not None and adena >= SUB_MIN_ADENA)

    @staticmethod
    def _sub_character_state_key(account_label: str, row: dict) -> str:
        identity = str(row.get("character_id") or f"{row.get('server_name') or ''}|{row.get('character_name') or ''}")
        return f"{account_label}|{identity}"

    def _emit_status(self, text: str, fg: str = "#b07820", running: bool = False):
        if self.on_status:
            try:
                self.on_status(text, fg, running)
            except Exception:
                pass

    def get_homepage_url(self) -> str:
        raw = str(self.config.get("homepage_url") or DEFAULT_HOMEPAGE).strip()
        return (raw or DEFAULT_HOMEPAGE).rstrip("/")

    def get_token(self) -> str:
        return str(self.config.get("homepage_upload_token") or "").strip()

    def get_slot_account_label(self, slot_key: str) -> str:
        """로컬 슬롯(1/2)을 서버 전송용 계정 라벨(계정1~계정6)로 매핑한다."""
        key = "2" if str(slot_key) == "2" else "1"
        raw1 = self.config.get("homepage_slot1_label")
        raw2 = self.config.get("homepage_slot2_label")
        lbl1 = normalize_account_label(raw1, default="계정1")
        if lbl1 not in ALLOWED_ACCOUNT_LABELS:
            lbl1 = "계정1"
        lbl2 = normalize_account_label(raw2, default="계정2")
        if lbl2 not in ALLOWED_ACCOUNT_LABELS:
            lbl2 = "계정2"
        if lbl2 == lbl1:
            lbl2 = next((a for a in ALLOWED_ACCOUNT_LABELS if a != lbl1), "계정2")
        return lbl1 if key == "1" else lbl2

    def is_auto_enabled(self) -> bool:
        return bool(self.config.get("homepage_auto_sync", True))

    def _apply_server_sync_interval(self, body: dict | None) -> bool:
        if not isinstance(body, dict):
            return False
        raw = body.get("sync_interval_min")
        if raw is None or isinstance(raw, bool):
            return False
        try:
            minutes = int(raw)
        except Exception:
            return False
        if not (SYNC_INTERVAL_MIN_MINUTES <= minutes <= SYNC_INTERVAL_MAX_MINUTES):
            return False
        changed = self._remote_sync_interval_min != minutes
        self._remote_sync_interval_min = minutes
        return changed

    def get_sync_interval_sec(self) -> int:
        if (
            isinstance(self._remote_sync_interval_min, int)
            and SYNC_INTERVAL_MIN_MINUTES <= self._remote_sync_interval_min <= SYNC_INTERVAL_MAX_MINUTES
        ):
            return self._remote_sync_interval_min * 60
        raw = self.config.get("homepage_sync_interval_min")
        if raw is None or raw == "":
            return SYNC_INTERVAL_SEC
        try:
            minutes = int(raw)
        except Exception:
            return SYNC_INTERVAL_SEC
        minutes = max(SYNC_INTERVAL_MIN_MINUTES, min(SYNC_INTERVAL_MAX_MINUTES, minutes))
        return minutes * 60

    def start(self):
        if self.thread and self.thread.is_alive():
            return
        self.stop_evt.clear()
        self.thread = threading.Thread(target=self._loop, daemon=True, name="std-homepage-sync")
        self.thread.start()
        try:
            from boss_alarm_client import BossAlarmClient
            if not getattr(self, "_boss_alarm", None):
                def _handle_boss_alarm(msg, items):
                    if self.on_boss_alarm:
                        try:
                            self.on_boss_alarm(msg, items)
                            return
                        except Exception:
                            pass
                    self._emit_status(msg, "#d97706", False)

                self._boss_alarm = BossAlarmClient(
                    get_base_url=self.get_homepage_url,
                    get_token=self.get_token,
                    on_alarm=_handle_boss_alarm,
                    get_refresh_interval_sec=self.get_sync_interval_sec,
                    client_mode=self.client_mode,
                    on_monitor_alert_log=self.on_monitor_alert_log,
                    on_auth_revoked=self.on_auth_revoked,
                )
            self._boss_alarm.start()
        except Exception:
            pass

    def set_external_alerts_paused(self, paused: bool):
        ba = getattr(self, "_boss_alarm", None)
        if ba and getattr(ba, "direct_alerts", None):
            ba.direct_alerts.set_paused(bool(paused))

    def report_monitor_alert(self, event_key: str, state_key: str, is_danger: bool, title: str, detail: str = "") -> bool:
        ba = getattr(self, "_boss_alarm", None)
        if ba and getattr(ba, "direct_alerts", None):
            return ba.direct_alerts.report_state(event_key, state_key, is_danger, title, detail)
        return False

    def stop(self):
        self.stop_evt.set()
        self.trigger_evt.set()
        ba = getattr(self, "_boss_alarm", None)
        if ba:
            try:
                ba.stop()
            except Exception:
                pass
        if self.thread:
            try:
                self.thread.join(timeout=3.0)
            except Exception:
                pass

    def sync_async(self):
        threading.Thread(target=lambda: self.sync_once(force_sub=True), daemon=True, name="std-manual-sync").start()

    def request_initial_sync(self, cooldown_sec: float = 15.0):
        if not self._session_char_synced and self.is_auto_enabled() and len(self.get_token()) >= 24:
            now = time.monotonic()
            if now - getattr(self, "_last_initial_nudge_ts", 0.0) < max(0.0, float(cooldown_sec)):
                return False
            self._last_initial_nudge_ts = now
            self.trigger_evt.set()
            return True
        return False

    def _loop(self):
        if self.stop_evt.wait(10):
            return
        while not self.stop_evt.is_set():
            synced_ok = False
            if self.is_auto_enabled() and len(self.get_token()) >= 24:
                synced_ok, _ = self.sync_once()
            wait_sec = self.get_sync_interval_sec() if (synced_ok or self._session_char_synced) else 15
            self.trigger_evt.wait(wait_sec)
            self.trigger_evt.clear()

    def _resolve_account_port(self, key: str, default_port: int) -> int:
        port_file = self.local_dir / f"worker-account{key}.port"
        try:
            if port_file.is_file():
                data = json.loads(port_file.read_text(encoding="utf-8"))
                port_val = int((data or {}).get("port") or 0)
                if 1 <= port_val <= 65535:
                    return port_val
        except Exception:
            pass
        return int(default_port)

    def _fetch_local(self, port: int, path: str) -> dict | None:
        try:
            with self._local_opener.open(f"http://127.0.0.1:{port}{path}", timeout=4) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception:
            return None

    def _post_api(self, path: str, payload: dict, token: str) -> tuple[bool, str, dict | None]:
        self._last_sub_server_failed = 0
        url = f"{self.get_homepage_url()}{path}"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "LinStandard/1.0",
        }
        try:
            from update_client import get_device_headers
            headers.update(get_device_headers())
        except Exception:
            pass
        req = urllib.request.Request(
            url,
            data=data,
            method="POST",
            headers=headers,
        )
        try:
            with urllib.request.urlopen(req, timeout=25) as r:
                body = json.loads(r.read().decode("utf-8"))
                saved = body.get("saved") or {}
                sub_saved = int(saved.get("sub_characters", 0) or 0)
                # 서버가 부캐 저장에 실패하면 실패 건수/사유를 알려준다 (예전 서버는 이 필드가 없음)
                sub_failed = int(saved.get("sub_characters_failed", 0) or 0)
                sub_error = str(saved.get("sub_characters_error") or "").strip()[:70]
                self._last_sub_server_failed = sub_failed
                diag = getattr(self, "_last_sub_diag", None) or {}
                if sub_failed > 0:
                    sub_txt = f"{sub_saved}(서버 저장 실패 {sub_failed}건: {sub_error or '원인 불명'})"
                elif sub_saved == 0 and payload:
                    if diag.get("eligible", 0) > 0 and diag.get("skipped", 0) > 0:
                        sub_txt = f"0(변동없음 {diag['eligible']}건)"
                    elif diag.get("raw", 0) > 0:
                        sub_txt = f"0(기준미달 {diag['raw']}건)"
                    else:
                        sub_txt = "0(수집 0건)"
                else:
                    sub_txt = str(sub_saved)
                if saved.get("sub_characters_schema_fixed"):
                    sub_txt += "·서버 부캐 테이블 보정됨"
                msg = (
                    f"캐릭터={saved.get('characters', 0)}, "
                    f"부캐={sub_txt}, "
                    f"사냥={saved.get('hunt_sessions', 0)}, "
                    f"표본={saved.get('progress_samples', 0)}"
                )
                return True, msg, body
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", errors="replace")
            try:
                err_msg = json.loads(raw).get("error") or raw[:120]
            except Exception:
                err_msg = raw[:120]
            if e.code in (401, 403) and callable(getattr(self, "on_auth_revoked", None)):
                try:
                    self.on_auth_revoked(int(e.code), str(err_msg))
                except Exception:
                    pass
            return False, f"HTTP {e.code}: {err_msg}", None
        except Exception as e:
            return False, f"{type(e).__name__}: {e}", None

    def verify_token(self, token: str | None = None) -> tuple[bool, str]:
        tok = str(token if token is not None else self.get_token()).strip()
        if len(tok) < 24:
            return False, "토큰이 너무 짧습니다. 홈페이지 [다운] 탭의 연동 토큰을 확인하세요."
        ok, msg, body = self._post_api("/api/ingest", {}, tok)
        if not ok:
            return False, msg
        if self._apply_server_sync_interval(body):
            self._save_sync_state()
        nick = (body or {}).get("nickname") or "확인됨"
        return True, f"연결 성공 ({nick})"

    _PLACEHOLDER_CHAR_NAMES = {
        "기본 캐릭터",
        "캐릭터 없음",
        "캐릭터 선택",
        "캐릭터선택",
        "미확인",
        "미지정",
        "알 수 없음",
        "로그인",
        "PlayNC",
    }

    @classmethod
    def _is_placeholder_character_name(cls, name: str | None) -> bool:
        s = str(name or "").strip()
        if not s:
            return True
        if s in cls._PLACEHOLDER_CHAR_NAMES or s in UI_NON_CHARACTER_LABELS:
            return True
        if re.fullmatch(r"(?:계정)+\s*\d*", s):
            return True
        if re.fullmatch(r"account\s*\d*", s, flags=re.IGNORECASE):
            return True
        return False

    @staticmethod
    def _pick(*vals):
        for v in vals:
            if v is not None and v != "":
                return v
        return None

    @staticmethod
    def _bool_or_none(val):
        if val is None:
            return None
        if isinstance(val, bool):
            return val
        if isinstance(val, (int, float)):
            return bool(int(val))
        s = str(val).strip().lower()
        if s in ("1", "true", "yes"):
            return True
        if s in ("0", "false", "no"):
            return False
        return None

    @staticmethod
    def _calc_today_delta(samples):
        if not samples:
            return None, None
        today = datetime.now().date()
        day_samples = []
        for x in samples:
            stamp = x.get("captured_at") or x.get("time")
            if not stamp:
                continue
            try:
                dt = datetime.fromisoformat(str(stamp).replace("Z", "+00:00")).replace(tzinfo=None)
                if dt.date() == today:
                    day_samples.append((dt, x))
            except Exception:
                continue
        if len(day_samples) < 2:
            return None, None
        day_samples.sort(key=lambda p: p[0])
        first, last = day_samples[0][1], day_samples[-1][1]
        exp_delta = None
        pct_samples = [
            s for _, s in day_samples
            if s.get("level") is not None and s.get("exp_percent") is not None
        ]
        if len(pct_samples) >= 2:
            total_pct = 0.0
            valid_segments = 0
            for prev_s, cur_s in zip(pct_samples, pct_samples[1:]):
                try:
                    lv0 = int(prev_s["level"])
                    lv1 = int(cur_s["level"])
                    p0 = float(prev_s["exp_percent"])
                    p1 = float(cur_s["exp_percent"])
                except Exception:
                    continue
                if lv1 == lv0:
                    total_pct += (p1 - p0)
                    valid_segments += 1
                elif lv1 > lv0 and (lv1 - lv0) <= 5:
                    total_pct += (100.0 - p0) + ((lv1 - lv0 - 1) * 100.0) + p1
                    valid_segments += 1
            if valid_segments > 0:
                exp_delta = total_pct
        adena_delta = None
        if first.get("total_adena") is not None and last.get("total_adena") is not None:
            adena_delta = int(last["total_adena"]) - int(first["total_adena"])
        return exp_delta, adena_delta

    @staticmethod
    def _calc_today_exp_abs_delta(samples):
        if not samples:
            return None
        today = datetime.now().date()
        day_samples = []
        for x in samples:
            stamp = x.get("captured_at") or x.get("time")
            if not stamp or x.get("exp_total") is None:
                continue
            try:
                dt = datetime.fromisoformat(str(stamp).replace("Z", "+00:00")).replace(tzinfo=None)
                if dt.date() == today:
                    day_samples.append((dt, int(x["exp_total"])))
            except Exception:
                continue
        if len(day_samples) < 2:
            return None
        day_samples.sort(key=lambda p: p[0])
        return max(0, day_samples[-1][1] - day_samples[0][1])

    @staticmethod
    def _summarize_equipment(items_data, analytics):
        equip_list = (items_data or {}).get("장비") or []
        if equip_list:
            enhance_sum = 0
            compact = []
            for item in equip_list:
                if isinstance(item, dict):
                    name = str(item.get("name") or "").strip()
                    if not name:
                        continue
                    ench = item.get("enchant")
                    if ench is None:
                        m = re.match(r"^\s*\+(\d+)", name)
                        ench = int(m.group(1)) if m else None
                    if isinstance(ench, int) and ench > 0 and not item.get("swap"):
                        enhance_sum += ench
                    entry = {"name": name}
                    if item.get("base_name"):
                        entry["base_name"] = str(item.get("base_name"))[:100]
                    if ench is not None:
                        entry["enchant"] = ench
                    for k in ("bless", "bless_code", "category", "body_part", "item_id", "instance_id", "item_key", "identity_version"):
                        val = item.get(k)
                        if val is not None and val != "":
                            entry[k] = val
                    if item.get("quantity") is not None:
                        try:
                            entry["quantity"] = max(1, int(item.get("quantity")))
                        except (TypeError, ValueError):
                            entry["quantity"] = 1
                    if item.get("ident") is not None:
                        entry["ident"] = bool(item.get("ident"))
                    if item.get("swap"):
                        entry["swap"] = True
                    compact.append(entry)
                else:
                    name = str(item).strip()
                    if not name:
                        continue
                    m = re.match(r"^\s*\+(\d+)", name)
                    if m:
                        enhance_sum += int(m.group(1))
                    compact.append({"name": name})
            trimmed = compact
            serialized = json.dumps(trimmed, ensure_ascii=False, separators=(",", ":"))
            while len(serialized) > 8000 and trimmed:
                trimmed.pop()
                serialized = json.dumps(trimmed, ensure_ascii=False, separators=(",", ":"))
            return enhance_sum, serialized
        equip_hist = (analytics or {}).get("equip_history") or []
        if equip_hist:
            last = equip_hist[-1] or {}
            return int(last.get("enhance_sum") or 0), str(last.get("snapshot_json") or "")[:8000]
        return 0, ""

    @staticmethod
    def _summarize_item_list(items):
        """Compact every item without count/byte truncation; caller retains source data locally."""
        if items is None:
            return ""
        compact = []
        for item in items:
            if isinstance(item, dict):
                name = str(item.get("name") or "").strip()
                if not name:
                    continue
                entry = {"name": name}
                for key in ("quantity", "enchant", "bless_code"):
                    if item.get(key) is not None:
                        try:
                            entry[key] = int(item[key]) if key in ("quantity", "enchant", "bless_code") else item[key]
                        except Exception:
                            entry[key] = item[key]
                for key in ("bless", "category", "body_part", "item_id", "instance_id", "item_key", "identity_version", "base_name"):
                    value = item.get(key)
                    if value is not None and value != "":
                        entry[key] = str(value) if key.endswith("_id") else value
                if item.get("ident") is not None:
                    entry["ident"] = bool(item.get("ident"))
                compact.append(entry)
            else:
                name = str(item).strip()
                if name:
                    compact.append({"name": name, "quantity": 1})
        # Stable order means API/page order changes do not trigger a false update.
        compact.sort(key=lambda x: (
            str(x.get("instance_id") or ""), str(x.get("item_id") or ""),
            str(x.get("name") or ""), str(x.get("enchant") or ""),
            str(x.get("bless") or x.get("bless_code") or ""),
            str(x.get("category") or ""), str(x.get("body_part") or ""),
        ))
        return json.dumps(compact, ensure_ascii=False, separators=(",", ":"))

    def _build_heatmap_rows(self, analytics, character_name: str, account_label: str = "공용", server_name: str = ""):
        samples = list(analytics.get("samples") or [])
        samples.sort(key=lambda x: str(x.get("captured_at") or x.get("time") or ""))
        buckets = {}
        previous = None
        kst = timezone(timedelta(hours=9))
        for sample in samples:
            stamp = sample.get("captured_at") or sample.get("time")
            if not stamp:
                continue
            try:
                dt = datetime.fromisoformat(str(stamp).replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.astimezone()
                dt = dt.astimezone(kst)
            except Exception:
                continue
            if previous is not None:
                p = previous
                bucket = p["dt"].strftime("%Y-%m-%dT%H")
                exp_delta = 0.0
                adena_delta = 0
                if (
                    sample.get("level") == p["sample"].get("level")
                    and sample.get("exp_percent") is not None
                    and p["sample"].get("exp_percent") is not None
                ):
                    delta = float(sample["exp_percent"]) - float(p["sample"]["exp_percent"])
                    if 0 < delta < 50:
                        exp_delta = delta
                if sample.get("total_adena") is not None and p["sample"].get("total_adena") is not None:
                    delta_adena = int(sample["total_adena"]) - int(p["sample"]["total_adena"])
                    if 0 < delta_adena < 100_000_000:
                        adena_delta = delta_adena
                if exp_delta or adena_delta:
                    row = buckets.setdefault(
                        bucket,
                        {
                            "character_name": character_name,
                            "account_label": account_label,
                            "server_name": server_name,
                            "hour_bucket": bucket,
                            "weekday": p["dt"].weekday(),
                            "hour": p["dt"].hour,
                            "exp_delta": 0.0,
                            "adena_delta": 0,
                            "sample_count": 0,
                        },
                    )
                    row["exp_delta"] += exp_delta
                    row["adena_delta"] += adena_delta
                    row["sample_count"] += 1
            previous = {"dt": dt, "sample": sample}
        cutoff = (datetime.now(kst) - timedelta(hours=48)).strftime("%Y-%m-%dT%H")
        changed = []
        for bucket, row in sorted(buckets.items()):
            if bucket < cutoff:
                continue
            key = (account_label, server_name, character_name, bucket)
            fp = (round(float(row["exp_delta"]), 6), int(row["adena_delta"]), int(row["sample_count"]))
            if self._heatmap_sent.get(key) != fp:
                changed.append(row)
        return changed

    def _fetch_enchant_events(self, db_name: str, label: str, character_key: str = ""):
        db_path = self.local_dir / db_name
        if not db_path.is_file():
            return []
        cutoff = (datetime.now() - timedelta(days=7)).isoformat(timespec="seconds")
        try:
            conn = sqlite3.connect(db_path, timeout=3)
            try:
                if character_key:
                    rows = conn.execute(
                        "SELECT character_name, item_name, scroll_name, before_level, after_level, result, detected_at, server_name "
                        "FROM enchant_events WHERE detected_at >= ? AND character_key=? ORDER BY detected_at DESC LIMIT 10",
                        (cutoff, character_key),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT character_name, item_name, scroll_name, before_level, after_level, result, detected_at, server_name "
                        "FROM enchant_events WHERE detected_at >= ? AND COALESCE(character_key,'')='' ORDER BY detected_at DESC LIMIT 10",
                        (cutoff,),
                    ).fetchall()
            finally:
                conn.close()
            return [
                {
                    "character_name": r[0] or "",
                    "account_label": label,
                    "item_name": r[1] or "",
                    "scroll_name": r[2] or "",
                    "before_level": r[3],
                    "after_level": r[4],
                    "result": r[5] or "unknown",
                    "detected_at": r[6] or "",
                    "server_name": r[7] or "",
                }
                for r in rows
            ]
        except Exception:
            return []

    def build_payload(self, force_sub: bool = False) -> tuple[dict | None, str]:
        characters, sessions, dailies = [], [], []
        sub_characters = []
        sub_raw_total, sub_eligible_total, sub_skipped_total = 0, 0, 0
        self._pending_sub_character_hashes = {}
        self._pending_hunt_session_hashes = {}
        heatmap_rows, equip_history, equipment_events, enchant_events, progress_samples = [], [], [], [], []
        self._pending_snapshot_hashes = {}
        reachable_workers = 0

        for acc in DEFAULT_ACCOUNTS.values():
            acc_port = self._resolve_account_port(acc["key"], acc["port"])
            data = self._fetch_local(acc_port, "/api/analytics")
            if not data and acc_port != acc["port"]:
                acc_port = acc["port"]
                data = self._fetch_local(acc_port, "/api/analytics")
            if not data:
                continue
            reachable_workers += 1
            latest = data.get("latest") or {}
            cs = data.get("character_summary") or {}
            ext = data.get("extended") or {}
            acc_label = self.get_slot_account_label(acc["key"])
            raw_char_name = self._pick(latest.get("character_name"), cs.get("character_name"), ext.get("character_name"))
            char_name = str(raw_char_name or "").strip()[:40]
            # PlayNC 로그인·캐릭터 수집 완료 전에는 빈 값 또는 임시 라벨을 업로드하지 않는다.
            if self._is_placeholder_character_name(char_name):
                continue
            items_data = self._fetch_local(acc_port, "/api/items")
            server_name = (self._pick(latest.get("server_name"), cs.get("server_name"), ext.get("server_name")) or "")[:40]
            character_id = str(self._pick(cs.get("character_id"), ext.get("character_id"), latest.get("character_id")) or "")[:40]
            sync_identity_key = self._snapshot_state_key(acc_label, server_name, character_id, char_name, "history")
            guild_name = (self._pick(latest.get("guild_name"), cs.get("guild_name"), ext.get("guild_name")) or "")[:40]
            character_class = (self._pick(latest.get("character_class"), cs.get("character_class"), ext.get("character_class")) or "")[:40]
            gender_name = (self._pick(cs.get("gender_name"), ext.get("gender_name")) or "")[:16]
            current_location = (self._pick(latest.get("location"), cs.get("location"), ext.get("location")) or "").strip()[:80]
            sess_list = data.get("sessions") or []
            latest_session = sess_list[0] if sess_list else {}
            session_location = (latest_session.get("location") or "").strip()[:80]
            hunt_location = (session_location or current_location)[:80]
            is_online = self._bool_or_none(self._pick(latest.get("is_online"), cs.get("is_online"), ext.get("is_online")))

            raw_samples = data.get("samples") or []
            cur_sample_ck = str(latest.get("character_key") or "").strip()
            samples = [
                smp for smp in raw_samples
                if not (cur_sample_ck and isinstance(smp, dict) and smp.get("character_key") and smp.get("character_key") != cur_sample_ck)
            ]
            today_exp, today_adena = self._calc_today_delta(samples)
            today_exp_abs = self._calc_today_exp_abs_delta(samples)
            enh_sum, equip_snap = self._summarize_equipment(items_data, data)

            item_changes = data.get("item_changes") or []
            highlights = []
            for it in sorted(item_changes, key=lambda x: -abs(x.get("delta", 0)))[:3]:
                nm = it.get("name", "")
                dl = it.get("delta", 0)
                if nm and dl:
                    highlights.append(f"{nm} {dl:+d}")

            net_signals = data.get("network_signals") or {}
            captcha_required = bool(net_signals.get("captcha_required"))
            adv = data.get("advanced_monitor") or {}
            adv_stats = adv.get("stats") or {}
            adv_hp = [adv_stats.get(k, {}).get("min_pct") for k in ("hp1", "hp2") if adv_stats.get(k, {}).get("min_pct") is not None]
            adv_min_hp = round(min(adv_hp), 1) if adv_hp else None
            adv_pet_hp = round(float(adv_stats["pet"]["min_pct"]), 1) if adv_stats.get("pet", {}).get("min_pct") is not None else None
            adv_alarms = sum(int(adv_stats.get(k, {}).get("alarm_count") or 0) for k in ("hp1", "hp2", "mp", "pet", "monster", "redblood"))
            adv_disconnects = sum(int(adv_stats.get(k, {}).get("disconnect_count") or 0) for k in ("hp1", "hp2", "mp", "pet", "monster", "redblood"))
            adv_present = bool(adv.get("available"))

            # 샘플 기반 금일 최저 HP(%) 보조 계산
            if adv_min_hp is None:
                today_prefix = datetime.now().date().isoformat()
                hp_pcts = []
                for smp in samples:
                    if not isinstance(smp, dict):
                        continue
                    if not str(smp.get("captured_at") or "").startswith(today_prefix):
                        continue
                    nh, mh = smp.get("now_hp"), smp.get("max_hp")
                    if nh is not None and mh:
                        try:
                            hp_pcts.append(max(0.0, min(100.0, (float(nh) / float(mh)) * 100.0)))
                        except Exception:
                            pass
                if hp_pcts:
                    adv_min_hp = round(min(hp_pcts), 1)

            monitor_state = "warning" if (captcha_required or adv_alarms > 0) else ("disconnected" if adv_disconnects > 0 else "normal")
            summary_memo_parts = []
            if captcha_required:
                summary_memo_parts.append("캡차 인증 필요")
            if net_signals.get("unread_notifications"):
                summary_memo_parts.append(f"알림 {int(net_signals['unread_notifications'])}건")

            char_obj = {
                "character_id": character_id,
                "character_name": char_name,
                "account_label": acc_label,
                "_local_account_label": acc["account_label"],
                "is_main": acc["is_main"],
                "server_name": server_name,
                "guild_name": guild_name,
                "party_name": (self._pick(ext.get("party_name"), cs.get("party_name")) or "")[:40],
                "gender_name": gender_name,
                "level": self._pick(latest.get("level"), cs.get("level")),
                "exp_total": self._pick(latest.get("exp_total"), cs.get("exp_total")),
                "exp_percent": round(float(latest["exp_percent"]), 4)
                if latest.get("exp_percent") is not None
                else (round(float(cs["exp_percent"]), 4) if cs.get("exp_percent") is not None else None),
                "inven_adena": latest.get("inventory_adena"),
                "warehouse_adena": latest.get("warehouse_adena"),
                "total_adena": latest.get("total_adena"),
                "hunt_location": hunt_location,
                "current_location": current_location,
                "is_online": is_online,
                "login_time": (self._pick(latest.get("login_time"), cs.get("login_time"), ext.get("login_time")) or "")[:40],
                "logout_time": (self._pick(latest.get("logout_time"), cs.get("logout_time"), ext.get("logout_time")) or "")[:40],
                "exp_per_hour": round(float(latest_session["exp_per_hour"]), 2)
                if latest_session.get("exp_per_hour") is not None
                else None,
                "percent_per_hour": round(float(latest_session["percent_per_hour"]), 4)
                if latest_session.get("percent_per_hour") is not None
                else None,
                "today_exp_percent": round(today_exp, 4) if today_exp is not None else None,
                "today_exp_gain": today_exp_abs,
                "today_adena_gain": today_adena,
                "monitor_state": monitor_state,
                "advanced_monitor_present": adv_present,
                "min_hp_pct": adv_min_hp,
                "pet_min_hp_pct": adv_pet_hp,
                "highlight_items": " / ".join(highlights)[:200],
                "summary_memo": " · ".join(summary_memo_parts)[:300],
                "alarm_count": adv_alarms,
                "disconnect_count": adv_disconnects,
                "character_class": character_class,
                "character_created_at": (ext.get("character_created_at") or "")[:40],
                "stat_str": self._pick(ext.get("stat_str"), cs.get("stat_str"), latest.get("stat_str")),
                "stat_dex": self._pick(ext.get("stat_dex"), cs.get("stat_dex"), latest.get("stat_dex")),
                "stat_int": self._pick(ext.get("stat_int"), cs.get("stat_int"), latest.get("stat_int")),
                "stat_con": self._pick(ext.get("stat_con"), cs.get("stat_con"), latest.get("stat_con")),
                "stat_wis": self._pick(ext.get("stat_wis"), cs.get("stat_wis"), latest.get("stat_wis")),
                "stat_cha": self._pick(ext.get("stat_cha"), cs.get("stat_cha"), latest.get("stat_cha")),
                "ac": self._pick(ext.get("ac"), cs.get("ac"), latest.get("ac")),
                "mr": self._pick(ext.get("mr"), cs.get("mr"), latest.get("mr")),
                "now_hp": self._pick(latest.get("now_hp"), cs.get("now_hp"), ext.get("now_hp")),
                "max_hp": self._pick(latest.get("max_hp"), cs.get("max_hp"), ext.get("max_hp")),
                "now_mp": self._pick(latest.get("now_mp"), cs.get("now_mp"), ext.get("now_mp")),
                "max_mp": self._pick(latest.get("max_mp"), cs.get("max_mp"), ext.get("max_mp")),
                "pk_count": self._pick(ext.get("pk_count"), cs.get("pk_count"), latest.get("pk_count")),
                "lawful": self._pick(ext.get("lawful"), cs.get("lawful"), ext.get("align_point"), cs.get("align_point")),
                "align": (self._pick(ext.get("align"), cs.get("align"), latest.get("align")) or "")[:32],
                "align_point": self._pick(ext.get("align_point"), cs.get("align_point"), latest.get("align_point")),
                "weight": self._pick(ext.get("weight"), cs.get("weight"), latest.get("weight")),
                "equip_enhance_sum": enh_sum,
                "equip_snapshot": equip_snap,
                "inventory_snapshot": "",
                "warehouse_snapshot": "",
                "item_changes": [
                    {
                        "name": str(it.get("name") or "").strip()[:80],
                        "delta": it.get("delta"),
                        "quantity": it.get("quantity"),
                        "category": str(it.get("category") or "").strip()[:32],
                    }
                    for it in item_changes[:40]
                    if isinstance(it, dict) and it.get("name") and it.get("delta")
                ],
            }
            # Send full inventory/warehouse snapshots only on first sync or when
            # the normalized complete list changes. Missing /api/items data is
            # not interpreted as an empty inventory (never erase on scan failure).
            if isinstance(items_data, dict):
                stable_char_id = str(char_obj.get("character_id") or "")
                for label, field, state_kind in (
                    ("인벤토리", "inventory_snapshot", "inventory"),
                    ("일반창고", "warehouse_snapshot", "warehouse"),
                ):
                    item_rows = items_data.get(label)
                    complete_map = items_data.get("_scan_complete") or {}
                    if not isinstance(item_rows, list) or complete_map.get(label, True) is not True:
                        continue
                    snapshot = self._summarize_item_list(item_rows)
                    digest = hashlib.sha256(snapshot.encode("utf-8")).hexdigest()
                    state_key = self._snapshot_state_key(acc_label, server_name, stable_char_id, char_name, state_kind)
                    if self._snapshot_hashes.get(state_key) != digest:
                        char_obj[field] = snapshot
                        self._pending_snapshot_hashes[state_key] = digest

            characters.append(char_obj)

            today_str = datetime.now().date().isoformat()
            for s in sess_list[:10]:
                if not s.get("started_at"):
                    continue
                s_start = str(s.get("started_at") or "")
                s_end = str(s.get("ended_at") or "")
                sess_hp_pcts = []
                for smp in samples:
                    if not isinstance(smp, dict):
                        continue
                    t = str(smp.get("captured_at") or "")
                    if not t or t < s_start or (s_end and t > s_end):
                        continue
                    nh, mh = smp.get("now_hp"), smp.get("max_hp")
                    if nh is not None and mh:
                        try:
                            sess_hp_pcts.append(max(0.0, min(100.0, (float(nh) / float(mh)) * 100.0)))
                        except Exception:
                            pass
                s_min_hp = round(min(sess_hp_pcts), 1) if sess_hp_pcts else (adv_min_hp if s_start.startswith(today_str) else None)
                s_pet_hp = adv_pet_hp if s_start.startswith(today_str) else None
                s_alarms = adv_alarms if (s_start.startswith(today_str) and s == latest_session) else 0
                s_disc = bool(adv_disconnects > 0) if (s_start.startswith(today_str) and s == latest_session) else False
                if s_disc or (s_min_hp is not None and s_min_hp < 30) or s_alarms >= 3:
                    s_risk = "danger"
                elif s_alarms >= 1 or (s_min_hp is not None and s_min_hp < 55) or (s_pet_hp is not None and s_pet_hp < 45):
                    s_risk = "caution"
                else:
                    s_risk = "safe"

                sess_char_name = str(s.get("character_name") or char_name).strip()[:40]
                if self._is_placeholder_character_name(sess_char_name):
                    sess_char_name = char_name
                session_row = {
                    "character_name": sess_char_name,
                    "account_label": acc_label,
                    "server_name": (s.get("server_name") or server_name)[:40],
                    "hunt_location": (s.get("location") or "사냥터 미지정")[:80],
                    "location_edited": bool(s.get("location_edited")),
                    "original_location": (s.get("original_location") or "")[:80],
                    "started_at": s.get("started_at"),
                    "ended_at": s.get("ended_at") or "",
                    "duration_minutes": int(s.get("duration_minutes") or 0),
                    "exp_gain_percent": round(float(s["percent_gained"]), 4)
                    if s.get("percent_gained") is not None
                    else None,
                    "exp_per_hour": round(float(s["exp_per_hour"]), 2)
                    if s.get("exp_per_hour") is not None
                    else None,
                    "percent_per_hour": round(float(s["percent_per_hour"]), 4)
                    if s.get("percent_per_hour") is not None
                    else None,
                    "adena_gain": s.get("adena_gained"),
                    "min_hp_pct": s_min_hp,
                    "pet_min_hp_pct": s_pet_hp,
                    "alarm_count": s_alarms,
                    "had_disconnect": s_disc,
                    "risk_level": s_risk,
                    "note": "",
                }
                session_key = f"{acc_label}|{session_row['character_name']}|{session_row['started_at']}"
                session_hash = hashlib.sha256(json.dumps(session_row, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
                if self._hunt_session_hashes.get(session_key) != session_hash:
                    sessions.append(session_row)
                    self._pending_hunt_session_hashes[session_key] = session_hash

            today = datetime.now().date()
            hunt_minutes = 0
            for s in sess_list:
                try:
                    st = datetime.fromisoformat(str(s.get("started_at", "")).replace("Z", "+00:00")).replace(tzinfo=None)
                    if st.date() == today:
                        hunt_minutes += int(s.get("duration_minutes") or 0)
                except Exception:
                    pass
            daily_highlights = list(highlights)
            for ev in (data.get("enchant_events") or [])[:2]:
                if str(ev.get("detected_at") or "").startswith(today_str):
                    res_ko = "성공" if ev.get("result") == "success" else ("실패" if ev.get("result") == "fail" else str(ev.get("result") or ""))
                    daily_highlights.append(f"{ev.get('item_name', '')} {res_ko}".strip())
            dailies.append(
                {
                    "character_name": char_name,
                    "summary_date": today.strftime("%Y-%m-%d"),
                    "account_label": acc_label,
                    "server_name": server_name,
                    "end_level": self._pick(latest.get("level"), cs.get("level")),
                    "exp_gain_percent": round(today_exp, 4) if today_exp is not None else None,
                    "adena_gain": today_adena,
                    "inven_adena": latest.get("inventory_adena"),
                    "warehouse_adena": latest.get("warehouse_adena"),
                    "hunt_minutes": hunt_minutes,
                    "alarm_count": adv_alarms,
                    "disconnect_count": adv_disconnects,
                    "highlights": " / ".join(daily_highlights)[:250],
                }
            )

            raw_sub_rows = data.get("sub_characters_raw") or data.get("sub_characters") or []
            sub_raw_total += len(raw_sub_rows)
            eligible_subs = [
                row for row in (data.get("sub_characters") or [])
                if not self._is_placeholder_character_name(row.get("character_name")) and self._sub_meets_criteria(row)
            ]
            sub_eligible_total += len(eligible_subs)
            eligible_subs.sort(
                key=lambda r: (
                    -(1 if r.get("is_active") else 0),
                    -(1 if r.get("is_online") in (1, True) else 0),
                    -(int(r.get("level") or 0)),
                    str(r.get("character_name") or ""),
                )
            )
            force_sub_resync = force_sub or (time.time() - getattr(self, "_last_sub_full_sync_ts", 0.0)) >= 3600
            for row in eligible_subs[:SUB_MAX_CHARACTERS]:
                nm = (row.get("character_name") or "").strip()
                sub_row = {
                    "character_id": (row.get("character_id") or "")[:40],
                    "character_name": nm[:40],
                    "account_label": acc_label,
                    "server_name": (row.get("server_name") or "")[:40],
                    "character_class": (row.get("character_class") or "")[:40],
                    "gender_name": (row.get("gender_name") or "")[:16],
                    "guild_name": (row.get("guild_name") or "")[:40],
                    "level": row.get("level"),
                    "exp_total": row.get("exp_total"),
                    "adena": row.get("adena"),
                    "location": (row.get("location") or "")[:80],
                    "login_time": (row.get("login_time") or "")[:40],
                    "logout_time": (row.get("logout_time") or "")[:40],
                    "is_online": self._bool_or_none(row.get("is_online")),
                    "is_active": bool(row.get("is_active")),
                    "updated_at": (row.get("updated_at") or "")[:40],
                }
                sub_key = self._sub_character_state_key(acc_label, sub_row)
                hash_input = dict(sub_row)
                hash_input.pop("updated_at", None)
                sub_hash = hashlib.sha256(json.dumps(hash_input, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
                if force_sub_resync or self._sub_character_hashes.get(sub_key) != sub_hash:
                    sub_characters.append(sub_row)
                    self._pending_sub_character_hashes[sub_key] = sub_hash
                else:
                    sub_skipped_total += 1

            heatmap_rows.extend(self._build_heatmap_rows(data, char_name, acc_label, server_name))

            latest_sample_sent = self._samples_sent.get(sync_identity_key, "")
            for s in samples[-60:]:
                if not isinstance(s, dict):
                    continue
                stamp = str(s.get("captured_at") or s.get("time") or "").strip()[:40]
                if not stamp or (latest_sample_sent and stamp <= latest_sample_sent):
                    continue
                progress_samples.append(
                    {
                        "character_name": char_name,
                        "character_id": character_id,
                        "account_label": acc_label,
                        "server_name": server_name,
                        "captured_at": stamp,
                        "level": s.get("level"),
                        "exp_percent": round(float(s["exp_percent"]), 4) if s.get("exp_percent") is not None else None,
                        "total_adena": s.get("total_adena"),
                        "location": str(s.get("location") or "").strip()[:80],
                        "is_online": self._bool_or_none(s.get("is_online")),
                    }
                )

            latest_equip_sent = self._equip_sent.get(sync_identity_key, "")
            for item in (data.get("equip_history") or [])[-25:]:
                captured_at = item.get("captured_at") or ""
                if captured_at and captured_at > latest_equip_sent:
                    equip_history.append(
                        {
                            "character_name": char_name,
                            "account_label": acc_label,
                            "server_name": server_name,
                            "character_id": character_id,
                            "snapshot_json": item.get("snapshot_json") or "[]",
                            "enhance_sum": int(item.get("enhance_sum") or 0),
                            "captured_at": captured_at,
                        }
                    )

            event_state_key = self._snapshot_state_key(acc_label, server_name, character_id, char_name, "equipment_events")
            latest_event_sent = self._equip_sent.get(event_state_key, "")
            for ev in (data.get("equipment_events") or [])[-100:]:
                if not isinstance(ev, dict) or not ev.get("captured_at") or not ev.get("item_name"):
                    continue
                if str(ev.get("captured_at") or "") <= latest_event_sent:
                    continue
                equipment_events.append({
                    "character_name": char_name,
                    "character_id": character_id,
                    "account_label": acc_label,
                    "server_name": server_name,
                    "event_type": str(ev.get("event_type") or "equipment_changed")[:32],
                    "item_name": str(ev.get("item_name") or "")[:100],
                    "previous_enchant": ev.get("previous_enchant"),
                    "current_enchant": ev.get("current_enchant"),
                    "captured_at": str(ev.get("captured_at") or "")[:40],
                    "detail": str(ev.get("detail") or "")[:240],
                })

            current_character_key = str(latest.get("character_key") or "")
            for ev in self._fetch_enchant_events(acc["db"], acc_label, current_character_key):
                if self._is_placeholder_character_name(ev.get("character_name")):
                    ev["character_name"] = char_name
                ek = (acc_label, server_name, ev.get("character_name", ""), ev.get("detected_at", ""), ev.get("item_name", ""), ev.get("result", ""))
                if ek not in self._enchant_sent:
                    enchant_events.append(ev)

        self._last_sub_diag = {
            "eligible": sub_eligible_total,
            "raw": sub_raw_total,
            "skipped": sub_skipped_total,
        }
        if not characters:
            if reachable_workers > 0:
                return None, "PlayNC 로그인 및 캐릭터 정보 수집 대기 중입니다 (로그인 완료 후 자동 반영됩니다)."
            return None, "실행 중인 GameLog 수집기가 없습니다 (계정1 또는 계정2를 먼저 시작하세요)."

        payload = {
            "characters": characters,
            "sub_characters": sub_characters[:30],
            "hunt_sessions": sessions[:20],
            "daily_summaries": dailies,
            "heatmap": heatmap_rows[:120],
            "equip_history": equip_history[:50],
            "equipment_events": equipment_events[:100],
            "enchant_events": enchant_events[:20],
            "progress_samples": progress_samples[:120],
        }
        # 모든 전송 데이터에 동일한 캐릭터 UID를 부여한다.
        # 하위 테이블이 기존 이름 기반 키를 유지하더라도 계정/서버/캐릭터 ID를
        # 기준으로 동일 인물을 추적할 수 있도록 계약 필드를 함께 전달한다.
        identity_collections = (
            "characters", "sub_characters", "hunt_sessions", "daily_summaries",
            "heatmap", "equip_history", "equipment_events", "enchant_events", "progress_samples",
        )
        for collection_name in identity_collections:
            for row in payload.get(collection_name, []):
                if not isinstance(row, dict):
                    continue
                row["account_label"] = normalize_account_label(row.get("account_label"), default="미지정")
                row["character_uid"] = character_uid(
                    row.get("account_label"), row.get("server_name"),
                    row.get("character_id"), row.get("character_name"),
                )

        # 고급형은 LinMonitor의 일일 감시 집계를 같은 payload에 추가한다.
        # 공급자가 실패해도 기본 GameLog 데이터 업로드는 계속한다.
        if self.extra_payload_provider:
            try:
                extra = self.extra_payload_provider(payload) or {}
                if isinstance(extra, dict):
                    payload.update(extra)
            except Exception as exc:
                self._emit_status(f"◐ 고급 감시 통계 제외 후 기본 데이터 전송: {type(exc).__name__}", "#b07820", True)
        for ch_row in payload.get("characters", []):
            if isinstance(ch_row, dict):
                ch_row.pop("_local_account_label", None)
        return payload, ""

    def _acquire_process_lock(self):
        """두 제품이 동시에 실행돼도 동일 홈페이지로 중복 업로드하지 않도록 OS 파일 잠금."""
        try:
            self.local_dir.mkdir(parents=True, exist_ok=True)
            fh = open(self._process_lock_path, "a+b")
            fh.seek(0, os.SEEK_END)
            if fh.tell() == 0:
                fh.write(b"0")
                fh.flush()
            fh.seek(0)
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fh
        except (BlockingIOError, OSError):
            try:
                fh.close()
            except Exception:
                pass
            return None
        except Exception:
            try:
                fh.close()
            except Exception:
                pass
            return None

    @staticmethod
    def _release_process_lock(fh):
        if not fh:
            return
        try:
            fh.seek(0)
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        except Exception:
            pass
        try:
            fh.close()
        except Exception:
            pass

    def sync_once(self, force_sub: bool = False) -> tuple[bool, str]:
        if not self._sync_lock.acquire(blocking=False):
            return False, "이미 동기화 실행 중입니다."
        process_lock = self._acquire_process_lock()
        if process_lock is None:
            self._sync_lock.release()
            return False, "다른 보급형/고급형 프로그램이 홈페이지 전송 중입니다."
        try:
            # 다른 제품 프로세스가 직전에 성공한 전송 커서를 최신 상태로 다시 읽는다.
            self._load_sync_state()
            token = self.get_token()
            if len(token) < 24:
                msg = "실패: 업로드 토큰 없음 (24자 이상 입력 후 저장)"
                with self._state_lock:
                    self.last_run_ts = time.time()
                    self.last_result = msg
                self._emit_status(f"● {msg}", "#b02a37", False)
                return False, msg

            self._emit_status("◐ GameLog 데이터 조회 중...", "#b07820", True)
            payload, err = self.build_payload(force_sub=force_sub)
            if err or not payload:
                is_waiting_login = str(err or "").startswith("PlayNC 로그인 및 캐릭터 정보 수집 대기")
                msg = err if is_waiting_login else f"실패: {err}"
                with self._state_lock:
                    self.last_run_ts = time.time()
                    self.last_result = msg
                self._emit_status(
                    f"◐ {msg}" if is_waiting_login else f"○ {msg}",
                    "#b07820" if is_waiting_login else "#b02a37",
                    False,
                )
                return False, msg

            chars = payload["characters"]
            self._emit_status(
                f"◐ 홈페이지 전송 중... (캐릭터 {len(chars)}, 표본 {len(payload['progress_samples'])})",
                "#b07820",
                True,
            )
            ok, msg, resp_body = self._post_api("/api/ingest", payload, token)
            interval_changed = False
            if ok:
                interval_changed = self._apply_server_sync_interval(resp_body)
                for row in payload["heatmap"]:
                    k = (row.get("account_label", "공용"), row.get("server_name", ""), row.get("character_name", ""), row.get("hour_bucket", ""))
                    self._heatmap_sent[k] = (
                        round(float(row.get("exp_delta", 0)), 6),
                        int(row.get("adena_delta", 0)),
                        int(row.get("sample_count", 0)),
                    )
                for row in payload["equip_history"]:
                    ch = row.get("character_name", "")
                    state_key = self._snapshot_state_key(row.get("account_label", "계정1"), row.get("server_name", ""), row.get("character_id", ""), ch, "history")
                    self._equip_sent[state_key] = max(self._equip_sent.get(state_key, ""), row.get("captured_at", ""))
                for row in payload["progress_samples"]:
                    ch = row.get("character_name", "")
                    state_key = self._snapshot_state_key(row.get("account_label", "계정1"), row.get("server_name", ""), row.get("character_id", ""), ch, "history")
                    self._samples_sent[state_key] = max(self._samples_sent.get(state_key, ""), row.get("captured_at", ""))
                for ev in payload.get("equipment_events", []):
                    state_key = self._snapshot_state_key(ev.get("account_label", "계정1"), ev.get("server_name", ""), ev.get("character_id", ""), ev.get("character_name", ""), "equipment_events")
                    self._equip_sent[state_key] = max(self._equip_sent.get(state_key, ""), ev.get("captured_at", ""))
                for ev in payload["enchant_events"]:
                    self._enchant_sent.add((ev.get("account_label", ""), ev.get("server_name", ""), ev.get("character_name", ""), ev.get("detected_at", ""), ev.get("item_name", ""), ev.get("result", "")))
                self._snapshot_hashes.update(self._pending_snapshot_hashes)
                if not getattr(self, "_last_sub_server_failed", 0):
                    self._sub_character_hashes.update(self._pending_sub_character_hashes)
                    if payload.get("sub_characters"):
                        self._last_sub_full_sync_ts = time.time()
                self._hunt_session_hashes.update(self._pending_hunt_session_hashes)
                if chars:
                    self._session_char_synced = True
                self._save_sync_state()

            exp_txt = ", ".join(
                f"{c.get('character_name')} {c.get('exp_percent')}%"
                for c in chars
                if c.get("exp_percent") is not None
            )
            now_hm = datetime.now().strftime("%H:%M:%S")
            if ok:
                interval_note = f" · 전송주기 {self._remote_sync_interval_min}분 적용" if interval_changed and self._remote_sync_interval_min else ""
                skipped = (resp_body or {}).get("skipped_accounts") if isinstance(resp_body, dict) else None
                skip_note = f" · 상한 초과 제외({','.join(str(x) for x in skipped)})" if isinstance(skipped, list) and skipped else ""
                res = f"성공 ({now_hm}): {exp_txt + ' · ' if exp_txt else ''}{msg}{interval_note}{skip_note}"
                self._emit_status(f"● {res}", "#198754", False)
                ba = getattr(self, "_boss_alarm", None)
                if ba:
                    threading.Thread(target=ba.refresh_now, daemon=True, name="pc-boss-refresh").start()
            else:
                res = f"실패 ({now_hm}): {msg}"
                self._emit_status(f"● {res}", "#b02a37", False)
            with self._state_lock:
                self.last_run_ts = time.time()
                self.last_result = res
            return ok, res
        except Exception as exc:
            msg = f"실패: {type(exc).__name__}: {exc}"
            with self._state_lock:
                self.last_run_ts = time.time()
                self.last_result = msg
            self._emit_status(f"● {msg}", "#b02a37", False)
            return False, msg
        finally:
            self._release_process_lock(process_lock)
            self._sync_lock.release()


def format_account_summary(analytics: dict | None) -> str:
    if not analytics:
        return "수집기 실행 전이거나 아직 데이터가 없습니다."
    latest = analytics.get("latest") or {}
    cs = analytics.get("character_summary") or {}
    samples = analytics.get("samples") or []

    name = latest.get("character_name") or cs.get("character_name") or "-"
    server = latest.get("server_name") or cs.get("server_name") or ""
    cls = latest.get("character_class") or cs.get("character_class") or ""
    lv = latest.get("level") or cs.get("level")
    exp_pct = latest.get("exp_percent") if latest.get("exp_percent") is not None else cs.get("exp_percent")
    loc = latest.get("location") or cs.get("location") or "위치 미확인"
    is_online = latest.get("is_online") if latest.get("is_online") is not None else cs.get("is_online")
    online_str = "접속 중" if is_online is True or is_online == 1 else ("오프라인" if is_online is False or is_online == 0 else "상태 미확인")
    total_ad = latest.get("total_adena")
    inv_ad = latest.get("inventory_adena")
    wh_ad = latest.get("warehouse_adena")
    today_exp, today_ad = HomepageSyncService._calc_today_delta(samples)

    tracked = analytics.get("tracked_characters") or []
    head = f"{name}"
    if server or cls:
        head += f" ({' · '.join([x for x in (server, cls) if x])})"
    if len(tracked) > 1:
        head += f" [외 {len(tracked) - 1}캐릭]"
    lv_line = f"Lv.{lv} · {float(exp_pct):.4f}%" if (lv is not None and exp_pct is not None) else "레벨 정보 대기"
    if today_exp is not None:
        lv_line += f"  (오늘 {today_exp:+.4f}%)"

    loc_line = f"{online_str} · 현재 위치: {loc}"
    if total_ad is not None:
        ad_line = f"총 아데나 {int(total_ad):,} (인벤 {int(inv_ad or 0):,} · 창고 {int(wh_ad or 0):,})"
        if today_ad is not None:
            ad_line += f" · 오늘 {today_ad:+,}"
    else:
        ad_line = "아데나 정보 대기 (창고/인벤 스캔 후 표시)"
    return f"{head} | {lv_line}\n{loc_line}\n{ad_line}"
