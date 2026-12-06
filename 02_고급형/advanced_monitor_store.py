# -*- coding: utf-8 -*-
"""LinMonitor 일일 감시 집계의 로컬 영구 저장소.

원시 화면/이미지는 저장하지 않고, 기능별 최소값·최대값·표본/알람/끊김
카운터만 날짜별로 보존한다. 기존 GameLog DB와 로그인 DB는 건드리지 않는다.
"""
from __future__ import annotations
import json
import os
import sqlite3
from datetime import datetime
from pathlib import Path


def default_stats():
    return {
        "hp1": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
        "mp1": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
        "hp2": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
        "mp": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
        "pet": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
        "monster": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "max_count": 0, "sample_count": 0},
        "redblood": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "max_count": 0, "sample_count": 0},
    }


def local_store_path(environ=None, home=None):
    env = os.environ if environ is None else environ
    base = env.get("LOCALAPPDATA") or str(home or Path.home())
    return Path(base) / "GameLogLocal" / "advanced_monitor.sqlite3"


def _connect(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=10)
    conn.execute("PRAGMA busy_timeout=10000")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("""CREATE TABLE IF NOT EXISTS monitor_daily_stats (
        summary_date TEXT PRIMARY KEY,
        stats_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""")
    return conn


def load_daily_stats(path, summary_date=None):
    day = summary_date or datetime.now().astimezone().date().isoformat()
    conn = _connect(path)
    try:
        row = conn.execute("SELECT stats_json FROM monitor_daily_stats WHERE summary_date=?", (day,)).fetchone()
        if not row:
            return default_stats()
        data = json.loads(row[0])
        defaults = default_stats()
        for key, base in defaults.items():
            incoming = data.get(key, {}) if isinstance(data, dict) else {}
            if isinstance(incoming, dict):
                base.update({k: incoming[k] for k in base if k in incoming})
        return defaults
    finally:
        conn.close()


def save_daily_stats(path, stats, summary_date=None):
    day = summary_date or datetime.now().astimezone().date().isoformat()
    # 저장할 키/값을 정규화해 예상치 못한 객체나 NaN이 DB에 들어가지 않게 한다.
    normalized = default_stats()
    for key, base in normalized.items():
        incoming = stats.get(key, {}) if isinstance(stats, dict) else {}
        if not isinstance(incoming, dict):
            continue
        for field in base:
            if field not in incoming:
                continue
            value = incoming[field]
            if field == "min_pct":
                base[field] = None if value is None else max(0.0, min(100.0, float(value)))
            else:
                base[field] = max(0, int(value or 0))
    stamp = datetime.now().astimezone().isoformat(timespec="seconds")
    conn = _connect(path)
    try:
        conn.execute("""INSERT INTO monitor_daily_stats(summary_date,stats_json,updated_at)
            VALUES(?,?,?) ON CONFLICT(summary_date) DO UPDATE SET
            stats_json=excluded.stats_json, updated_at=excluded.updated_at""",
            (day, json.dumps(normalized, ensure_ascii=False, separators=(",", ":")), stamp))
        conn.commit()
    finally:
        conn.close()
    return day


def load_account_daily_stats(path, account_label, summary_date=None):
    """계정별 감시 집계 로드. 기존 글로벌 통계는 임의 계정에 복사하지 않는다."""
    if account_label not in ("계정1", "계정2"):
        return default_stats()
    day = summary_date or datetime.now().astimezone().date().isoformat()
    conn = _connect(path)
    try:
        conn.execute("""CREATE TABLE IF NOT EXISTS monitor_account_daily_stats (
            summary_date TEXT NOT NULL, account_label TEXT NOT NULL,
            stats_json TEXT NOT NULL, updated_at TEXT NOT NULL,
            PRIMARY KEY(summary_date, account_label)
        )""")
        row = conn.execute("SELECT stats_json FROM monitor_account_daily_stats WHERE summary_date=? AND account_label=?",
                           (day, account_label)).fetchone()
        if not row:
            return default_stats()
        data = json.loads(row[0])
        defaults = default_stats()
        for key, base in defaults.items():
            incoming = data.get(key, {}) if isinstance(data, dict) else {}
            if isinstance(incoming, dict):
                base.update({k: incoming[k] for k in base if k in incoming})
        return defaults
    finally:
        conn.close()


def save_account_daily_stats(path, account_label, stats, summary_date=None):
    if account_label not in ("계정1", "계정2"):
        raise ValueError("account_label must be 계정1 or 계정2")
    day = summary_date or datetime.now().astimezone().date().isoformat()
    normalized = default_stats()
    for key, base in normalized.items():
        incoming = stats.get(key, {}) if isinstance(stats, dict) else {}
        if not isinstance(incoming, dict):
            continue
        for field in base:
            if field not in incoming:
                continue
            value = incoming[field]
            if field == "min_pct":
                base[field] = None if value is None else max(0.0, min(100.0, float(value)))
            else:
                base[field] = max(0, int(value or 0))
    stamp = datetime.now().astimezone().isoformat(timespec="seconds")
    conn = _connect(path)
    try:
        conn.execute("""CREATE TABLE IF NOT EXISTS monitor_account_daily_stats (
            summary_date TEXT NOT NULL, account_label TEXT NOT NULL,
            stats_json TEXT NOT NULL, updated_at TEXT NOT NULL,
            PRIMARY KEY(summary_date, account_label)
        )""")
        conn.execute("""INSERT INTO monitor_account_daily_stats(summary_date,account_label,stats_json,updated_at)
            VALUES(?,?,?,?) ON CONFLICT(summary_date,account_label) DO UPDATE SET
            stats_json=excluded.stats_json, updated_at=excluded.updated_at""",
            (day, account_label, json.dumps(normalized, ensure_ascii=False, separators=(",", ":")), stamp))
        conn.commit()
    finally:
        conn.close()
    return day


def load_character_daily_stats(path, account_label, server_name, character_id, character_name, character_uid, summary_date=None):
    """Load daily LinMonitor stats for one exact account/character identity."""
    day = summary_date or datetime.now().astimezone().date().isoformat()
    conn = _connect(path)
    try:
        conn.execute("""CREATE TABLE IF NOT EXISTS monitor_character_daily_stats (
            summary_date TEXT NOT NULL, account_label TEXT NOT NULL, server_name TEXT NOT NULL DEFAULT '',
            character_id TEXT NOT NULL DEFAULT '', character_name TEXT NOT NULL DEFAULT '',
            character_uid TEXT NOT NULL, stats_json TEXT NOT NULL, updated_at TEXT NOT NULL,
            PRIMARY KEY(summary_date, character_uid)
        )""")
        row = conn.execute("SELECT stats_json FROM monitor_character_daily_stats WHERE summary_date=? AND character_uid=?",
                           (day, character_uid)).fetchone()
        if not row:
            return default_stats()
        data = json.loads(row[0])
        defaults = default_stats()
        for key, base in defaults.items():
            incoming = data.get(key, {}) if isinstance(data, dict) else {}
            if isinstance(incoming, dict):
                base.update({k: incoming[k] for k in base if k in incoming})
        return defaults
    finally:
        conn.close()


def save_character_daily_stats(path, account_label, server_name, character_id, character_name, character_uid, stats, summary_date=None):
    """Persist one character's daily summary without mixing representative-character changes."""
    if account_label not in ("계정1", "계정2") or not character_uid:
        return False
    day = summary_date or datetime.now().astimezone().date().isoformat()
    normalized = default_stats()
    for key, base in normalized.items():
        incoming = stats.get(key, {}) if isinstance(stats, dict) else {}
        if not isinstance(incoming, dict):
            continue
        for field in base:
            if field not in incoming:
                continue
            value = incoming[field]
            if field == "min_pct":
                base[field] = None if value is None else max(0.0, min(100.0, float(value)))
            else:
                base[field] = max(0, int(value or 0))
    stamp = datetime.now().astimezone().isoformat(timespec="seconds")
    conn = _connect(path)
    try:
        conn.execute("""CREATE TABLE IF NOT EXISTS monitor_character_daily_stats (
            summary_date TEXT NOT NULL, account_label TEXT NOT NULL, server_name TEXT NOT NULL DEFAULT '',
            character_id TEXT NOT NULL DEFAULT '', character_name TEXT NOT NULL DEFAULT '',
            character_uid TEXT NOT NULL, stats_json TEXT NOT NULL, updated_at TEXT NOT NULL,
            PRIMARY KEY(summary_date, character_uid)
        )""")
        conn.execute("""INSERT INTO monitor_character_daily_stats(
            summary_date,account_label,server_name,character_id,character_name,character_uid,stats_json,updated_at
        ) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(summary_date,character_uid) DO UPDATE SET
            account_label=excluded.account_label, server_name=excluded.server_name,
            character_id=excluded.character_id, character_name=excluded.character_name,
            stats_json=excluded.stats_json, updated_at=excluded.updated_at""",
            (day, account_label, server_name or "", character_id or "", character_name or "", character_uid,
             json.dumps(normalized, ensure_ascii=False, separators=(",", ":")), stamp))
        conn.commit()
    finally:
        conn.close()
    return True
