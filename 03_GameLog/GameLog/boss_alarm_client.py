"""Lightweight PC boss-timer alarm & Advanced direct Discord/Telegram alert client.

- Zero third-party dependencies (stdlib only).
- Synced from the homepage (/api/pc/boss-alarms) on the master remote sync interval.
- For Advanced (LinMonitor), optional direct Discord/Telegram real-time monitor alerts
  keep credentials strictly in RAM (never written to disk or logs) and enforce
  3-layer anti-spam / anti-ban safeguards:
    1) Edge-trigger (normal -> danger) + per-event minimum cooldown
    2) Global per-minute hard cap (max 6 messages/min)
    3) Automatic HTTP 429 retry_after backoff (no retry storm)
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))
DEFAULT_REFRESH_INTERVAL_SEC = 1800  # 기본 30분 (마스터 원격 전송 주기가 있으면 그 값을 따름)
TICK_INTERVAL_SEC = 15               # 15초마다 현재 KST 분 체크

# Strict outbound validators (official Discord & Telegram endpoints only)
_DISCORD_HOSTS = {"discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"}
_DISCORD_PATH_RE = re.compile(r"^/api/webhooks/\d{10,25}/[A-Za-z0-9_-]{20,120}$")
_TG_TOKEN_RE = re.compile(r"^\d{5,20}:[A-Za-z0-9_-]{20,80}$")
_TG_CHAT_RE = re.compile(r"^-?\d{1,20}$|^@[A-Za-z0-9_]{3,64}$")

MONITOR_MIN_COOLDOWNS = {
    "redblood": 20,
    "monster": 30,
    "hp": 60,
    "mp": 60,
    "pet": 60,
    "disconnect": 60,
}
MONITOR_DEFAULT_COOLDOWNS = {
    "redblood": 30,
    "monster": 60,
    "hp": 120,
    "mp": 120,
    "pet": 120,
    "disconnect": 180,
}
GLOBAL_MAX_ALERTS_PER_MIN = 6


def validate_discord_webhook(raw_url: str) -> str:
    s = str(raw_url or "").strip()
    if not s:
        return ""
    try:
        p = urllib.parse.urlsplit(s)
        host = (p.hostname or "").lower()
        if p.scheme != "https" or host not in _DISCORD_HOSTS or p.port is not None:
            return ""
        if not _DISCORD_PATH_RE.match(p.path or ""):
            return ""
        return f"https://{host}{p.path}"
    except Exception:
        return ""


def validate_telegram_target(raw_token: str, raw_chat_id: str) -> tuple[str, str]:
    tok = str(raw_token or "").strip()
    cid = str(raw_chat_id or "").strip()
    if not tok or not cid:
        return "", ""
    if not _TG_TOKEN_RE.match(tok) or not _TG_CHAT_RE.match(cid):
        return "", ""
    return tok, cid


def _play_windows_sound(kind: str):
    if os.name != "nt" or kind == "mute":
        return
    try:
        import winsound

        if kind == "chime":
            winsound.Beep(880, 180)
            winsound.Beep(1319, 260)
        elif kind == "digital":
            winsound.Beep(1046, 110)
            time.sleep(0.05)
            winsound.Beep(1046, 110)
            time.sleep(0.05)
            winsound.Beep(1396, 180)
        elif kind == "urgent":
            for _ in range(3):
                winsound.Beep(920, 110)
                winsound.Beep(680, 110)
        else:
            winsound.MessageBeep(winsound.MB_ICONASTERISK)
    except Exception:
        pass


def _kst_day_sun0(dt_kst: datetime) -> int:
    return (dt_kst.weekday() + 1) % 7


def _format_time_range(item: dict) -> str:
    h = int(item.get("hour", 0))
    m = int(item.get("minute", 0))
    start = f"{h:02d}:{m:02d}"
    if item.get("isRandomWindow") and item.get("endHour") is not None:
        eh = int(item.get("endHour", 24))
        em = int(item.get("endMinute") or 0)
        return f"{start}~{eh:02d}:{em:02d} 랜덤"
    return start


def find_due_timers(timers: list[dict], now_kst: datetime) -> list[dict]:
    now_total = now_kst.hour * 60 + now_kst.minute
    now_day = _kst_day_sun0(now_kst)
    due: list[dict] = []
    for it in timers:
        if not isinstance(it, dict) or not it.get("enabled", True):
            continue
        try:
            spawn_min = int(it["hour"]) * 60 + int(it.get("minute") or 0)
            lead = int(it.get("leadMin", 5))
        except Exception:
            continue
        trig = spawn_min - lead
        check_day = now_day
        if trig < 0:
            trig += 1440
            check_day = (now_day + 1) % 7
        if trig != now_total:
            continue
        days = it.get("days")
        if isinstance(days, list) and days:
            if check_day not in [int(d) for d in days if isinstance(d, (int, float))]:
                continue
        due.append(it)
    return due


class DirectMonitorAlertSender:
    """Advanced-only direct Discord/Telegram sender with 3-layer rate-limit safety.

    All webhook URLs and bot tokens live strictly in memory (RAM) and are never
    written to local config files or logged.
    """

    def __init__(self, on_log=None):
        self._lock = threading.Lock()
        self._on_log = on_log
        self._paused = False
        self._enabled = False
        self._prefix = "[서커스단]"
        self._events: dict[str, dict] = {}
        self._discord_url = ""
        self._tg_token = ""
        self._tg_chat_id = ""
        # Edge-trigger & cooldown state
        self._active_state: dict[str, bool] = {}
        self._last_sent: dict[str, float] = {}
        self._recent_global: deque[float] = deque()
        self._backoff_until: dict[str, float] = {"discord": 0.0, "telegram": 0.0}

    def set_paused(self, paused: bool):
        with self._lock:
            self._paused = bool(paused)

    def is_paused(self) -> bool:
        with self._lock:
            return self._paused

    def update_config(self, mon_payload: dict | None, prefix: str = "[서커스단]"):
        with self._lock:
            self._prefix = str(prefix or "").strip()[:40]
            if not isinstance(mon_payload, dict) or not mon_payload.get("enabled"):
                self._enabled = False
                self._events = {}
                self._discord_url = ""
                self._tg_token = ""
                self._tg_chat_id = ""
                return
            raw_events = mon_payload.get("events") if isinstance(mon_payload.get("events"), dict) else {}
            cleaned: dict[str, dict] = {}
            for k, min_cd in MONITOR_MIN_COOLDOWNS.items():
                item = raw_events.get(k) if isinstance(raw_events.get(k), dict) else {}
                try:
                    cd = int(item.get("cooldown_sec", MONITOR_DEFAULT_COOLDOWNS[k]))
                except Exception:
                    cd = MONITOR_DEFAULT_COOLDOWNS[k]
                cleaned[k] = {
                    "enabled": bool(item.get("enabled", False)),
                    "cooldown_sec": max(min_cd, min(3600, cd)),
                }
            targets = mon_payload.get("targets") if isinstance(mon_payload.get("targets"), dict) else {}
            ch = mon_payload.get("channels") if isinstance(mon_payload.get("channels"), dict) else {}
            d_url = validate_discord_webhook(targets.get("discordWebhook", "")) if ch.get("discord") else ""
            tg_tok, tg_cid = (
                validate_telegram_target(targets.get("telegramBotToken", ""), targets.get("telegramChatId", ""))
                if ch.get("telegram")
                else ("", "")
            )
            self._events = cleaned
            self._discord_url = d_url
            self._tg_token = tg_tok
            self._tg_chat_id = tg_cid
            self._enabled = bool((d_url or (tg_tok and tg_cid)) and any(v["enabled"] for v in cleaned.values()))

    def report_state(self, event_key: str, state_key: str, is_danger: bool, title: str, detail: str = "") -> bool:
        """Report current sampled state for an event.

        - Resets edge state when is_danger becomes False.
        - Triggers non-blocking send only when:
            1) enabled & not paused & event enabled
            2) cooldown elapsed (first normal->danger transition OR sustained danger past cooldown)
            3) global per-minute hard cap not exceeded
        """
        now = time.time()
        with self._lock:
            prev_danger = self._active_state.get(state_key, False)
            self._active_state[state_key] = bool(is_danger)
            if not is_danger:
                return False
            if self._paused or not self._enabled:
                return False
            ev_cfg = self._events.get(event_key)
            if not ev_cfg or not ev_cfg.get("enabled"):
                return False
            cd = int(ev_cfg.get("cooldown_sec", 60))
            last = self._last_sent.get(state_key, 0.0)
            # Edge trigger + cooldown enforcement (even on rapid flapping, cooldown blocks spam)
            if (now - last) < cd:
                return False
            # While remaining in danger continuously, also obey cooldown (prev_danger check kept for clarity)
            _ = prev_danger
            # Global per-minute hard cap
            cutoff = now - 60.0
            while self._recent_global and self._recent_global[0] < cutoff:
                self._recent_global.popleft()
            if len(self._recent_global) >= GLOBAL_MAX_ALERTS_PER_MIN:
                return False

            d_url = self._discord_url if now >= self._backoff_until["discord"] else ""
            tg_tok = self._tg_token if now >= self._backoff_until["telegram"] else ""
            tg_cid = self._tg_chat_id if tg_tok else ""
            if not d_url and not tg_tok:
                return False

            self._last_sent[state_key] = now
            self._recent_global.append(now)
            prefix = f"{self._prefix} " if self._prefix else ""

        now_str = datetime.now(KST).strftime("%H:%M:%S")
        lines = [f"🚨 {prefix}{title}"]
        if detail:
            lines.append(f"• {detail}")
        lines.append(f"⏰ 감지 시각: {now_str} (고급형 PC 직접 발송)")
        text = "\n".join(lines)

        threading.Thread(
            target=self._send_async,
            args=(event_key, text, d_url, tg_tok, tg_cid),
            daemon=True,
            name=f"pc-direct-alert-{event_key}",
        ).start()
        return True

    def _emit_log(self, msg: str):
        if self._on_log:
            try:
                self._on_log(msg)
            except Exception:
                pass

    def _send_async(self, event_key: str, text: str, d_url: str, tg_tok: str, tg_cid: str):
        sent_channels: list[str] = []
        if d_url:
            ok, retry_after = self._post_json(d_url, {"content": text[:1900]})
            if ok:
                sent_channels.append("Discord")
            elif retry_after > 0:
                with self._lock:
                    self._backoff_until["discord"] = time.time() + min(600.0, retry_after)
                self._emit_log(f"Discord 요청 제한(429) · {int(retry_after)}초 자동 대기")

        if tg_tok and tg_cid:
            tg_url = f"https://api.telegram.org/bot{tg_tok}/sendMessage"
            ok, retry_after = self._post_json(
                tg_url,
                {"chat_id": tg_cid, "text": text[:3900], "disable_web_page_preview": True},
            )
            if ok:
                sent_channels.append("Telegram")
            elif retry_after > 0:
                with self._lock:
                    self._backoff_until["telegram"] = time.time() + min(600.0, retry_after)
                self._emit_log(f"Telegram 요청 제한(429) · {int(retry_after)}초 자동 대기")

        if sent_channels:
            self._emit_log(f"외부 알림 발송({event_key}) → {', '.join(sent_channels)}")

    @staticmethod
    def _post_json(url: str, payload: dict) -> tuple[bool, float]:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json; charset=utf-8",
                "User-Agent": "CircusLinMonitor/1.0",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return (200 <= getattr(resp, "status", 200) < 300), 0.0
        except urllib.error.HTTPError as e:
            if e.code == 429:
                wait = 30.0
                try:
                    ra = e.headers.get("Retry-After")
                    if ra:
                        wait = max(5.0, float(ra))
                    else:
                        raw = e.read().decode("utf-8", errors="ignore")
                        parsed = json.loads(raw)
                        if isinstance(parsed, dict):
                            w = parsed.get("retry_after") or (parsed.get("parameters") or {}).get("retry_after")
                            if w:
                                wait = max(5.0, float(w))
                except Exception:
                    pass
                return False, wait
            return False, 0.0
        except Exception:
            return False, 0.0


class BossAlarmClient:
    def __init__(
        self,
        get_base_url,
        get_token,
        on_alarm=None,
        get_refresh_interval_sec=None,
        client_mode: str = "standard",
        on_monitor_alert_log=None,
        on_auth_revoked=None,
    ):
        self.get_base_url = get_base_url
        self.get_token = get_token
        self.on_alarm = on_alarm
        self.get_refresh_interval_sec = get_refresh_interval_sec
        self.client_mode = "advanced" if str(client_mode).lower() == "advanced" else "standard"
        self.on_auth_revoked = on_auth_revoked
        self.direct_alerts = (
            DirectMonitorAlertSender(on_log=on_monitor_alert_log)
            if self.client_mode == "advanced"
            else None
        )
        self._stop_evt = threading.Event()
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()
        self._enabled = False
        self._timers: list[dict] = []
        self._fmt: dict = {}
        self._last_fetch = 0.0
        self._fired_keys: set[str] = set()

    def start(self):
        if self._thread and self._thread.is_alive():
            return
        self._stop_evt.clear()
        self._thread = threading.Thread(target=self._loop, daemon=True, name="pc-boss-alarm")
        self._thread.start()

    def stop(self):
        self._stop_evt.set()
        if self._thread:
            try:
                self._thread.join(timeout=2.0)
            except Exception:
                pass

    def refresh_now(self) -> bool:
        token = str(self.get_token() or "").strip()
        base_url = str(self.get_base_url() or "").strip().rstrip("/")
        if len(token) < 16 or not base_url.startswith(("https://", "http://")):
            with self._lock:
                self._enabled = False
                self._timers = []
            if self.direct_alerts:
                self.direct_alerts.update_config(None)
            return False
        qs = "?client=advanced" if self.client_mode == "advanced" else ""
        url = f"{base_url}/api/pc/boss-alarms{qs}"
        headers = {
            "X-Upload-Token": token,
            "Accept": "application/json",
            "User-Agent": "CircusBossAlarmClient/1.0",
        }
        try:
            from update_client import get_device_headers
            headers.update(get_device_headers())
        except Exception:
            pass
        req = urllib.request.Request(
            url,
            method="GET",
            headers=headers,
        )
        try:
            with urllib.request.urlopen(req, timeout=8) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
            if not isinstance(data, dict) or not data.get("ok"):
                return False
            with self._lock:
                self._enabled = bool(data.get("enabled", False))
                raw_timers = data.get("timers")
                self._timers = raw_timers if isinstance(raw_timers, list) else []
                raw_fmt = data.get("format")
                self._fmt = raw_fmt if isinstance(raw_fmt, dict) else {}
                self._last_fetch = time.time()
            if self.direct_alerts is not None:
                prefix = str(self._fmt.get("prefix") or "[서커스단]")
                self.direct_alerts.update_config(data.get("monitor_alerts"), prefix=prefix)
            return True
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403) and callable(getattr(self, "on_auth_revoked", None)):
                raw = exc.read().decode("utf-8", errors="replace")
                err_msg = ""
                try:
                    err_msg = str((json.loads(raw) or {}).get("error") or "").strip()
                except Exception:
                    err_msg = raw[:120]
                try:
                    self.on_auth_revoked(int(exc.code), err_msg or "인증이 만료되었거나 차단되었습니다.")
                except Exception:
                    pass
            return False
        except Exception:
            return False

    def _check_tick(self):
        with self._lock:
            enabled = self._enabled
            timers = list(self._timers)
            fmt = dict(self._fmt)
        if not enabled or not timers:
            return
        now_kst = datetime.now(KST)
        due = find_due_timers(timers, now_kst)
        if not due:
            return

        buckets: dict[str, list[dict]] = {}
        for it in due:
            bkey = f"{int(it['hour']):02d}:{int(it.get('minute') or 0):02d}_{int(it.get('leadMin', 5))}"
            buckets.setdefault(bkey, []).append(it)

        date_key = now_kst.strftime("%Y-%m-%d_%H:%M")
        for bkey, items in buckets.items():
            fkey = f"{date_key}|{bkey}"
            if fkey in self._fired_keys:
                continue
            self._fired_keys.add(fkey)
            if len(self._fired_keys) > 200:
                self._fired_keys.clear()
                self._fired_keys.add(fkey)

            first = items[0]
            lead = int(first.get("leadMin", 5))
            lead_txt = f"{lead}분 전" if lead > 0 else "지금 출현"
            prefix = str(fmt.get("prefix") or "[서커스단]").strip()
            names = ", ".join(str(x.get("boss") or "") for x in items[:6])
            if len(items) > 6:
                names += f" 외 {len(items) - 6}종"
            t_range = _format_time_range(first)
            msg = f"🔔 {prefix + ' ' if prefix else ''}보스 알림 ({lead_txt}) · {t_range} · {names}"

            sound = str(fmt.get("sound") or "chime")
            threading.Thread(target=_play_windows_sound, args=(sound,), daemon=True).start()
            if self.on_alarm:
                try:
                    self.on_alarm(msg, items)
                except Exception:
                    pass

    def _current_refresh_interval_sec(self) -> int:
        if callable(self.get_refresh_interval_sec):
            try:
                val = int(self.get_refresh_interval_sec())
                return max(300, min(7200, val))
            except Exception:
                pass
        return DEFAULT_REFRESH_INTERVAL_SEC

    def _loop(self):
        if self._stop_evt.wait(8):
            return
        while not self._stop_evt.is_set():
            now_ts = time.time()
            interval = self._current_refresh_interval_sec()
            if self._last_fetch == 0.0 or (now_ts - self._last_fetch >= interval):
                self.refresh_now()
            self._check_tick()
            if self._stop_evt.wait(TICK_INTERVAL_SEC):
                break
