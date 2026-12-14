import asyncio, os, sys, sqlite3, threading, webbrowser, json, hashlib, mimetypes, re, time
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w")
from retention import compact_db, retention_loop
from plaync_parser import (
    UI_NON_CHARACTER_LABELS,
    compute_is_online,
    parse_character_list_payload,
    parse_character_profile_payload,
    parse_structured_items,
    select_active_character,
)
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit, parse_qs
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
try:
    from playwright.async_api import async_playwright
except ImportError:
    async_playwright = None

BASE = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "GameLogLocal"
# 계정별 독립 실행 설정. 기본값은 기존 1번 계정 경로를 그대로 유지한다.
PROFILE = Path(os.environ.get("GAMELOG_PROFILE_DIR", str(BASE / "chrome-profile")))
DB = Path(os.environ.get("GAMELOG_DB_PATH", str(BASE / "gamelog.sqlite3")))
PORT = int(os.environ.get("GAMELOG_PORT", "8765"))
ACCOUNT_LABEL = os.environ.get("GAMELOG_ACCOUNT_LABEL", "계정1")
APP_VERSION = "Newlin V1"

def character_identity(info):
    """계정 DB 안에서 대표 캐릭터의 안정적인 분리 키를 만든다."""
    info = info or {}
    cid = str(info.get("character_id") or "").strip()
    server_id = str(info.get("server_id") or "").strip()
    server = str(info.get("server_name") or "").strip()
    name = str(info.get("character_name") or "").strip()
    if cid:
        return f"id:{cid}"
    if server_id and name:
        return f"serverid:{server_id}:{name}"
    if server and name:
        return f"server:{server}:{name}"
    return f"name:{name}" if name else ""
# 로그인 쿠키와 사이트 저장소가 재실행 후에도 남도록 고정된 사용자 데이터 폴더를 사용한다.
PROFILE.mkdir(parents=True, exist_ok=True)
def _resolve_frozen_exe_dir() -> Path:
    if os.name == "nt":
        try:
            import ctypes
            buf_size = 32768
            buf = ctypes.create_unicode_buffer(buf_size)
            length = ctypes.windll.kernel32.GetModuleFileNameW(None, buf, buf_size)
            if 0 < length < buf_size and buf.value:
                p = Path(buf.value)
                if p.is_file():
                    return p.resolve().parent
        except Exception:
            pass
    return Path(sys.executable).resolve().parent


_module_web = Path(__file__).resolve().parent / "web"
_exe_web = Path(sys.executable).resolve().parent / "web"
_frozen_web = _resolve_frozen_exe_dir() / "web"
WEB = (
    _module_web if _module_web.is_dir()
    else (_frozen_web if _frozen_web.is_dir() else (_exe_web if _exe_web.is_dir() else _module_web))
)
CHAR_URL = "https://lineageclassic.plaync.com/ko-kr/my/profile/character"
WAREHOUSE_URL = "https://lineageclassic.plaync.com/ko-kr/my/profile/warehouse"
stop_event = threading.Event()
status = {"state": "시작 준비", "last": "-", "next": "-", "error": "", "network_last": "-", "auto_scan": "대기"}
# /api/health와 /api/status는 화면에서 자주 호출되므로 전체 테이블 COUNT를 매 요청마다 수행하지 않는다.
health_stats = {"snapshots": 0, "network_json": 0, "progress_samples": 0, "item_scans": 0, "item_total_samples": 0}
health_stats_lock = threading.Lock()
analytics_cache = {"at": 0.0, "payload": None, "fingerprint": None, "building": False}
analytics_cache_lock = threading.Lock()
items_cache = {"at": 0.0, "payload": None, "fingerprint": None, "building": False}
items_cache_lock = threading.Lock()
# Cache builders are event-driven: DB writes wake only the affected materialized view.
analytics_refresh_event = threading.Event()
items_refresh_event = threading.Event()

def notify_dashboard_data_changed(*, analytics=False, items=False):
    if analytics:
        analytics_refresh_event.set()
    if items:
        items_refresh_event.set()
BASE.mkdir(parents=True, exist_ok=True)
DIAG_DIR = BASE / "logs"
DIAG_DIR.mkdir(parents=True, exist_ok=True)
DIAG_LOG = DIAG_DIR / f"dashboard-account-{ACCOUNT_LABEL[-1] if ACCOUNT_LABEL[-1:].isdigit() else '1'}.log"
_diag_lock = threading.Lock()

def diag_log(message):
    """Write dashboard diagnostics without cookies, tokens, or response bodies."""
    try:
        stamp = datetime.now().astimezone().isoformat(timespec="milliseconds")
        with _diag_lock:
            with DIAG_LOG.open("a", encoding="utf-8") as f:
                f.write(f"{stamp} | {message}\n")
    except Exception:
        pass


_diag_throttle_ts = {}


def diag_log_throttled(key, message, seconds=60):
    """같은 종류의 오류 로그는 seconds초에 한 번만 기록 (대시보드가 자주 조회해도 로그가 폭주하지 않게)."""
    now_ts = time.time()
    if now_ts - _diag_throttle_ts.get(key, 0.0) >= seconds:
        _diag_throttle_ts[key] = now_ts
        diag_log(message)


def db_connect(timeout=30):
    """All app DB access uses a consistent wait policy; WAL separates readers from writes."""
    c = sqlite3.connect(DB, timeout=timeout)
    c.execute(f"PRAGMA busy_timeout={int(timeout * 1000)}")
    c.execute("PRAGMA synchronous=NORMAL")
    c.execute("PRAGMA temp_store=MEMORY")
    return c


def db_init():
    with db_connect(timeout=30) as c:
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("""CREATE TABLE IF NOT EXISTS snapshots(
            id INTEGER PRIMARY KEY AUTOINCREMENT, captured_at TEXT NOT NULL,
            page_url TEXT, page_title TEXT, page_text TEXT, html TEXT)""")
        c.execute("""CREATE TABLE IF NOT EXISTS network_json(
            id INTEGER PRIMARY KEY AUTOINCREMENT, captured_at TEXT NOT NULL,
            host_path TEXT NOT NULL, status INTEGER, content_type TEXT,
            body TEXT NOT NULL, body_bytes INTEGER NOT NULL,
            route_context TEXT DEFAULT '', method TEXT DEFAULT '', body_hash TEXT DEFAULT '')""")
        cols = {r[1] for r in c.execute("PRAGMA table_info(network_json)")}
        for name, typ in (("route_context", "TEXT DEFAULT ''"), ("method", "TEXT DEFAULT ''"), ("body_hash", "TEXT DEFAULT ''")):
            if name not in cols:
                c.execute(f"ALTER TABLE network_json ADD COLUMN {name} {typ}")
        c.execute("CREATE INDEX IF NOT EXISTS idx_network_json_time ON network_json(id DESC)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_network_json_captured_at ON network_json(captured_at)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_network_json_hash ON network_json(body_hash)")
        c.execute("""CREATE TABLE IF NOT EXISTS item_scans(
            id INTEGER PRIMARY KEY AUTOINCREMENT, captured_at TEXT NOT NULL,
            item_type TEXT NOT NULL, items_json TEXT NOT NULL, adena INTEGER,
            source_text TEXT DEFAULT '')""")
        item_cols = {r[1] for r in c.execute("PRAGMA table_info(item_scans)")}
        for name, typ in (("character_key", "TEXT NOT NULL DEFAULT ''"), ("character_id", "TEXT DEFAULT ''"), ("character_name", "TEXT DEFAULT ''"), ("server_name", "TEXT DEFAULT ''")):
            if name not in item_cols:
                c.execute(f"ALTER TABLE item_scans ADD COLUMN {name} {typ}")
        c.execute("CREATE INDEX IF NOT EXISTS idx_item_scans_character_type ON item_scans(character_key, item_type, id DESC)")
        c.execute("""CREATE TABLE IF NOT EXISTS progress_samples(
            id INTEGER PRIMARY KEY AUTOINCREMENT, captured_at TEXT NOT NULL,
            character_name TEXT DEFAULT '', level INTEGER, exp_total INTEGER,
            exp_percent REAL, inventory_adena INTEGER, warehouse_adena INTEGER,
            total_adena INTEGER, server_name TEXT DEFAULT '', guild_name TEXT DEFAULT '',
            character_class TEXT DEFAULT '', location TEXT DEFAULT '',
            now_hp INTEGER, max_hp INTEGER, now_mp INTEGER, max_mp INTEGER,
            is_online INTEGER, login_time TEXT DEFAULT '', logout_time TEXT DEFAULT '')""")
        prog_cols = {r[1] for r in c.execute("PRAGMA table_info(progress_samples)")}
        for name, typ in (
            ("server_name", "TEXT DEFAULT ''"),
            ("guild_name", "TEXT DEFAULT ''"),
            ("character_class", "TEXT DEFAULT ''"),
            ("location", "TEXT DEFAULT ''"),
            ("now_hp", "INTEGER"),
            ("max_hp", "INTEGER"),
            ("now_mp", "INTEGER"),
            ("max_mp", "INTEGER"),
            ("is_online", "INTEGER"),
            ("login_time", "TEXT DEFAULT ''"),
            ("logout_time", "TEXT DEFAULT ''"),
        ):
            if name not in prog_cols:
                c.execute(f"ALTER TABLE progress_samples ADD COLUMN {name} {typ}")
        if "character_key" not in prog_cols:
            c.execute("ALTER TABLE progress_samples ADD COLUMN character_key TEXT NOT NULL DEFAULT ''")
        if "character_id" not in prog_cols:
            c.execute("ALTER TABLE progress_samples ADD COLUMN character_id TEXT DEFAULT ''")
        c.execute("UPDATE progress_samples SET character_key = CASE WHEN COALESCE(server_name,'') != '' THEN 'server:' || server_name || ':' || character_name ELSE 'name:' || character_name END WHERE character_key = ''")
        c.execute("CREATE INDEX IF NOT EXISTS idx_progress_character_time ON progress_samples(character_key, captured_at)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_progress_time ON progress_samples(captured_at)")
        # 기존 스냅샷은 수집 시각 직전의 대표 캐릭터 표본으로 소유자를 연결한다.
        c.execute("""UPDATE item_scans SET
            character_key=COALESCE((SELECT p.character_key FROM progress_samples p WHERE p.captured_at<=item_scans.captured_at AND p.character_key!='' ORDER BY p.id DESC LIMIT 1),''),
            character_id=COALESCE((SELECT p.character_id FROM progress_samples p WHERE p.captured_at<=item_scans.captured_at AND p.character_key!='' ORDER BY p.id DESC LIMIT 1),''),
            character_name=COALESCE((SELECT p.character_name FROM progress_samples p WHERE p.captured_at<=item_scans.captured_at AND p.character_key!='' ORDER BY p.id DESC LIMIT 1),''),
            server_name=COALESCE((SELECT p.server_name FROM progress_samples p WHERE p.captured_at<=item_scans.captured_at AND p.character_key!='' ORDER BY p.id DESC LIMIT 1),'')
            WHERE character_key=''""")
        c.execute("""CREATE TABLE IF NOT EXISTS character_extended(
            id INTEGER PRIMARY KEY AUTOINCREMENT, date_key TEXT NOT NULL,
            character_name TEXT DEFAULT '', character_class TEXT DEFAULT '',
            character_created_at TEXT DEFAULT '',
            stat_str INTEGER, stat_dex INTEGER, stat_int INTEGER,
            stat_con INTEGER, stat_wis INTEGER, stat_cha INTEGER,
            ac INTEGER, mr INTEGER, max_hp INTEGER, max_mp INTEGER,
            pk_count INTEGER, lawful INTEGER, weight INTEGER,
            server_name TEXT DEFAULT '', guild_name TEXT DEFAULT '',
            gender_name TEXT DEFAULT '', party_name TEXT DEFAULT '',
            align TEXT DEFAULT '', align_point INTEGER,
            now_hp INTEGER, now_mp INTEGER, last_login_time TEXT DEFAULT '',
            login_time TEXT DEFAULT '', logout_time TEXT DEFAULT '',
            is_online INTEGER, location TEXT DEFAULT '', character_id TEXT DEFAULT '')""")
        ext_cols = {r[1] for r in c.execute("PRAGMA table_info(character_extended)")}
        for name, typ in (
            ("character_name", "TEXT DEFAULT ''"),
            ("character_class", "TEXT DEFAULT ''"),
            ("character_created_at", "TEXT DEFAULT ''"),
            ("stat_str", "INTEGER"), ("stat_dex", "INTEGER"), ("stat_int", "INTEGER"),
            ("stat_con", "INTEGER"), ("stat_wis", "INTEGER"), ("stat_cha", "INTEGER"),
            ("ac", "INTEGER"), ("mr", "INTEGER"), ("max_hp", "INTEGER"), ("max_mp", "INTEGER"),
            ("pk_count", "INTEGER"), ("lawful", "INTEGER"), ("weight", "INTEGER"),
            ("server_name", "TEXT DEFAULT ''"), ("guild_name", "TEXT DEFAULT ''"),
            ("gender_name", "TEXT DEFAULT ''"), ("party_name", "TEXT DEFAULT ''"),
            ("align", "TEXT DEFAULT ''"), ("align_point", "INTEGER"),
            ("now_hp", "INTEGER"), ("now_mp", "INTEGER"),
            ("last_login_time", "TEXT DEFAULT ''"), ("login_time", "TEXT DEFAULT ''"),
            ("logout_time", "TEXT DEFAULT ''"), ("is_online", "INTEGER"),
            ("location", "TEXT DEFAULT ''"), ("character_id", "TEXT DEFAULT ''"),
        ):
            if name not in ext_cols:
                c.execute(f"ALTER TABLE character_extended ADD COLUMN {name} {typ}")
        ext_cols = {r[1] for r in c.execute("PRAGMA table_info(character_extended)")}
        if "id" not in ext_cols or "date_key" not in ext_cols:
            c.execute("DROP TABLE IF EXISTS character_extended_new")
            c.execute("""CREATE TABLE character_extended_new(
                id INTEGER PRIMARY KEY AUTOINCREMENT, date_key TEXT NOT NULL,
                character_name TEXT DEFAULT '', character_class TEXT DEFAULT '',
                character_created_at TEXT DEFAULT '',
                stat_str INTEGER, stat_dex INTEGER, stat_int INTEGER,
                stat_con INTEGER, stat_wis INTEGER, stat_cha INTEGER,
                ac INTEGER, mr INTEGER, max_hp INTEGER, max_mp INTEGER,
                pk_count INTEGER, lawful INTEGER, weight INTEGER,
                server_name TEXT DEFAULT '', guild_name TEXT DEFAULT '',
                gender_name TEXT DEFAULT '', party_name TEXT DEFAULT '',
                align TEXT DEFAULT '', align_point INTEGER,
                now_hp INTEGER, now_mp INTEGER, last_login_time TEXT DEFAULT '',
                login_time TEXT DEFAULT '', logout_time TEXT DEFAULT '',
                is_online INTEGER, location TEXT DEFAULT '', character_id TEXT DEFAULT '')""")
            date_expr = (
                "COALESCE(date_key, '')" if "date_key" in ext_cols
                else ("COALESCE(captured_at, '')" if "captured_at" in ext_cols else "''")
            )
            data_cols = (
                "character_name, character_class, character_created_at, "
                "stat_str, stat_dex, stat_int, stat_con, stat_wis, stat_cha, "
                "ac, mr, max_hp, max_mp, pk_count, lawful, weight, "
                "server_name, guild_name, gender_name, party_name, align, align_point, "
                "now_hp, now_mp, last_login_time, login_time, logout_time, is_online, location, character_id"
            )
            if "id" in ext_cols:
                c.execute(
                    f"INSERT INTO character_extended_new(id, date_key, {data_cols}) "
                    f"SELECT id, {date_expr}, {data_cols} FROM character_extended ORDER BY rowid ASC"
                )
            else:
                c.execute(
                    f"INSERT INTO character_extended_new(date_key, {data_cols}) "
                    f"SELECT {date_expr}, {data_cols} FROM character_extended ORDER BY rowid ASC"
                )
            c.execute("DROP TABLE character_extended")
            c.execute("ALTER TABLE character_extended_new RENAME TO character_extended")
        c.execute("""CREATE TABLE IF NOT EXISTS sub_characters(
            character_key TEXT PRIMARY KEY,
            character_id TEXT DEFAULT '',
            character_name TEXT NOT NULL DEFAULT '',
            server_name TEXT DEFAULT '',
            character_class TEXT DEFAULT '',
            gender_name TEXT DEFAULT '',
            guild_name TEXT DEFAULT '',
            level INTEGER,
            exp_total INTEGER,
            adena INTEGER,
            location TEXT DEFAULT '',
            login_time TEXT DEFAULT '',
            logout_time TEXT DEFAULT '',
            is_online INTEGER,
            is_active INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL)""")
        c.execute("""CREATE TABLE IF NOT EXISTS equip_snapshots_history(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            character_name TEXT NOT NULL DEFAULT '',
            account_label TEXT NOT NULL DEFAULT '',
            snapshot_json TEXT NOT NULL,
            enhance_sum INTEGER NOT NULL DEFAULT 0,
            captured_at TEXT NOT NULL,
            character_key TEXT NOT NULL DEFAULT '',
            character_id TEXT DEFAULT '',
            server_name TEXT DEFAULT '',
            UNIQUE(character_name, captured_at))""")
        c.execute("CREATE INDEX IF NOT EXISTS idx_equip_history_user ON equip_snapshots_history(character_name, captured_at DESC)")
        c.execute("""CREATE TABLE IF NOT EXISTS equipment_change_events(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            character_key TEXT NOT NULL DEFAULT '', character_id TEXT NOT NULL DEFAULT '',
            character_name TEXT NOT NULL DEFAULT '', server_name TEXT NOT NULL DEFAULT '',
            account_label TEXT NOT NULL DEFAULT '',
            event_type TEXT NOT NULL, item_name TEXT NOT NULL DEFAULT '',
            previous_enchant INTEGER, current_enchant INTEGER,
            captured_at TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '')""")
        event_cols = {r[1] for r in c.execute("PRAGMA table_info(equipment_change_events)")}
        if "account_label" not in event_cols:
            c.execute("ALTER TABLE equipment_change_events ADD COLUMN account_label TEXT NOT NULL DEFAULT ''")
        c.execute("CREATE INDEX IF NOT EXISTS idx_equipment_events_character ON equipment_change_events(character_key, captured_at DESC)")
        equip_cols = {r[1] for r in c.execute("PRAGMA table_info(equip_snapshots_history)")}
        for name, typ in (("character_key", "TEXT NOT NULL DEFAULT ''"), ("character_id", "TEXT DEFAULT ''"), ("server_name", "TEXT DEFAULT ''")):
            if name not in equip_cols:
                c.execute(f"ALTER TABLE equip_snapshots_history ADD COLUMN {name} {typ}")
        c.execute("CREATE INDEX IF NOT EXISTS idx_equip_history_character ON equip_snapshots_history(character_key, captured_at DESC)")
        c.execute("""UPDATE equip_snapshots_history SET character_key=COALESCE((
            SELECT CASE WHEN COUNT(DISTINCT p.character_key)=1 THEN MAX(p.character_key) ELSE '' END
            FROM progress_samples p WHERE p.character_name=equip_snapshots_history.character_name
            AND (COALESCE(equip_snapshots_history.server_name,'')='' OR p.server_name=equip_snapshots_history.server_name)
            AND (equip_snapshots_history.captured_at='' OR p.captured_at<=equip_snapshots_history.captured_at)
        ), '') WHERE character_key=''""")
        c.execute("""CREATE TABLE IF NOT EXISTS progress_heatmap(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            character_name TEXT NOT NULL DEFAULT '',
            account_label TEXT NOT NULL DEFAULT '',
            server_name TEXT NOT NULL DEFAULT '',
            hour_bucket TEXT NOT NULL,
            weekday INTEGER NOT NULL,
            hour INTEGER NOT NULL,
            exp_delta REAL NOT NULL DEFAULT 0,
            adena_delta INTEGER NOT NULL DEFAULT 0,
            sample_count INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            UNIQUE(character_name, server_name, hour_bucket))""")
        heat_cols = {r[1] for r in c.execute("PRAGMA table_info(progress_heatmap)")}
        if "server_name" not in heat_cols:
            c.execute("ALTER TABLE progress_heatmap ADD COLUMN server_name TEXT NOT NULL DEFAULT ''")
        # Old versions used UNIQUE(character_name, hour_bucket), which merges same-name
        # characters from different servers. Rebuild while preserving every existing row.
        unique_shapes = []
        for idx in c.execute("PRAGMA index_list(progress_heatmap)").fetchall():
            if int(idx[2] or 0):
                unique_shapes.append(tuple(r[2] for r in c.execute(f"PRAGMA index_info('{idx[1]}')").fetchall()))
        if ("character_name", "server_name", "hour_bucket") not in unique_shapes:
            c.execute("""CREATE TABLE progress_heatmap_new(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                character_name TEXT NOT NULL DEFAULT '',
                account_label TEXT NOT NULL DEFAULT '',
                server_name TEXT NOT NULL DEFAULT '',
                hour_bucket TEXT NOT NULL,
                weekday INTEGER NOT NULL,
                hour INTEGER NOT NULL,
                exp_delta REAL NOT NULL DEFAULT 0,
                adena_delta INTEGER NOT NULL DEFAULT 0,
                sample_count INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                UNIQUE(character_name, server_name, hour_bucket))""")
            c.execute("""INSERT OR REPLACE INTO progress_heatmap_new(
                id, character_name, account_label, server_name, hour_bucket, weekday, hour,
                exp_delta, adena_delta, sample_count, updated_at)
                SELECT id, character_name, COALESCE(account_label,''), COALESCE(server_name,''), hour_bucket,
                weekday, hour, exp_delta, adena_delta, sample_count, updated_at FROM progress_heatmap""")
            c.execute("DROP TABLE progress_heatmap")
            c.execute("ALTER TABLE progress_heatmap_new RENAME TO progress_heatmap")
        c.execute("CREATE INDEX IF NOT EXISTS idx_heatmap_bucket ON progress_heatmap(hour_bucket)")
        c.execute("""CREATE TABLE IF NOT EXISTS enchant_events(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            character_name TEXT NOT NULL DEFAULT '',
            account_label TEXT NOT NULL DEFAULT '',
            item_name TEXT NOT NULL,
            scroll_name TEXT NOT NULL DEFAULT '',
            before_level INTEGER,
            after_level INTEGER,
            result TEXT NOT NULL DEFAULT 'unknown',
            detected_at TEXT NOT NULL,
            UNIQUE(character_name, item_name, detected_at))""")
        c.execute("CREATE TABLE IF NOT EXISTS dashboard_cache(cache_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL)")
        enchant_cols = {r[1] for r in c.execute("PRAGMA table_info(enchant_events)")}
        for name, typ in (("character_key", "TEXT NOT NULL DEFAULT ''"), ("server_name", "TEXT DEFAULT ''")):
            if name not in enchant_cols:
                c.execute(f"ALTER TABLE enchant_events ADD COLUMN {name} {typ}")
        c.execute("CREATE INDEX IF NOT EXISTS idx_enchant_character_time ON enchant_events(character_key, detected_at DESC)")
        c.execute("""UPDATE enchant_events SET character_key=COALESCE((
            SELECT CASE WHEN COUNT(DISTINCT p.character_key)=1 THEN MAX(p.character_key) ELSE '' END
            FROM progress_samples p WHERE p.character_name=enchant_events.character_name
            AND (COALESCE(enchant_events.server_name,'')='' OR p.server_name=enchant_events.server_name)
            AND p.captured_at<=enchant_events.detected_at
        ), '') WHERE character_key=''""")
        c.execute("""CREATE TABLE IF NOT EXISTS item_images(
            item_name TEXT PRIMARY KEY, source_url TEXT NOT NULL, image_file TEXT NOT NULL, checked_at TEXT NOT NULL)""")
        c.execute("""CREATE TABLE IF NOT EXISTS item_total_samples(
            id INTEGER PRIMARY KEY AUTOINCREMENT, captured_at TEXT NOT NULL,
            items_json TEXT NOT NULL)""")
        total_cols = {r[1] for r in c.execute("PRAGMA table_info(item_total_samples)")}
        for name, typ in (("character_key", "TEXT NOT NULL DEFAULT ''"), ("character_name", "TEXT DEFAULT ''"), ("server_name", "TEXT DEFAULT ''")):
            if name not in total_cols:
                c.execute(f"ALTER TABLE item_total_samples ADD COLUMN {name} {typ}")
        c.execute("CREATE INDEX IF NOT EXISTS idx_item_totals_character_time ON item_total_samples(character_key, captured_at)")
        c.execute("""UPDATE item_total_samples SET
            character_key=COALESCE((SELECT p.character_key FROM progress_samples p WHERE p.captured_at<=item_total_samples.captured_at AND p.character_key!='' ORDER BY p.id DESC LIMIT 1),''),
            character_name=COALESCE((SELECT p.character_name FROM progress_samples p WHERE p.captured_at<=item_total_samples.captured_at AND p.character_key!='' ORDER BY p.id DESC LIMIT 1),''),
            server_name=COALESCE((SELECT p.server_name FROM progress_samples p WHERE p.captured_at<=item_total_samples.captured_at AND p.character_key!='' ORDER BY p.id DESC LIMIT 1),'')
            WHERE character_key=''""")
        c.execute("""CREATE TABLE IF NOT EXISTS hunt_sessions(
            id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL,
            last_gain_at TEXT NOT NULL, ended_at TEXT, start_level INTEGER,
            end_level INTEGER, start_exp INTEGER, end_exp INTEGER,
            exp_gained INTEGER, duration_minutes REAL, exp_per_hour REAL,
            status TEXT DEFAULT '사냥 중', location TEXT DEFAULT '')""")
        hunt_cols = {r[1] for r in c.execute("PRAGMA table_info(hunt_sessions)")}
        if "location" not in hunt_cols:
            c.execute("ALTER TABLE hunt_sessions ADD COLUMN location TEXT DEFAULT ''")
        for name, typ in (("start_percent", "REAL"), ("end_percent", "REAL"), ("percent_gained", "REAL"), ("percent_per_hour", "REAL")):
            if name not in hunt_cols:
                c.execute(f"ALTER TABLE hunt_sessions ADD COLUMN {name} {typ}")
        if "editor_hidden" not in hunt_cols:
            c.execute("ALTER TABLE hunt_sessions ADD COLUMN editor_hidden INTEGER NOT NULL DEFAULT 0")
        if "auto_location" not in hunt_cols:
            c.execute("ALTER TABLE hunt_sessions ADD COLUMN auto_location INTEGER NOT NULL DEFAULT 0")
        if "location_edited" not in hunt_cols:
            c.execute("ALTER TABLE hunt_sessions ADD COLUMN location_edited INTEGER NOT NULL DEFAULT 0")
        if "original_location" not in hunt_cols:
            c.execute("ALTER TABLE hunt_sessions ADD COLUMN original_location TEXT NOT NULL DEFAULT ''")
        if "character_key" not in hunt_cols:
            c.execute("ALTER TABLE hunt_sessions ADD COLUMN character_key TEXT NOT NULL DEFAULT ''")
        c.execute("CREATE INDEX IF NOT EXISTS idx_hunt_character_time ON hunt_sessions(character_key, started_at)")
        c.execute("""CREATE TABLE IF NOT EXISTS progress_daily_summaries(
            summary_date TEXT NOT NULL, character_key TEXT NOT NULL DEFAULT '', character_id TEXT NOT NULL DEFAULT '',
            character_name TEXT NOT NULL DEFAULT '', server_name TEXT NOT NULL DEFAULT '', identity_status TEXT NOT NULL DEFAULT 'known',
            start_level INTEGER, end_level INTEGER, start_exp INTEGER, end_exp INTEGER, start_percent REAL, end_percent REAL,
            exp_delta INTEGER, percent_delta REAL, start_adena INTEGER, end_adena INTEGER, adena_delta INTEGER,
            sample_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
            PRIMARY KEY(summary_date, server_name, character_key, character_id, character_name))""")
        c.execute("""CREATE TABLE IF NOT EXISTS item_daily_summaries(
            summary_date TEXT NOT NULL, item_type TEXT NOT NULL, items_json TEXT NOT NULL DEFAULT '[]',
            adena INTEGER, scan_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
            PRIMARY KEY(summary_date,item_type))""")
        c.execute("""CREATE TABLE IF NOT EXISTS item_total_daily_summaries(
            summary_date TEXT PRIMARY KEY, items_json TEXT NOT NULL DEFAULT '[]', sample_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)""")


def save_snapshot(url, title, text, html):
    with db_connect() as c:
        c.execute("INSERT INTO snapshots(captured_at,page_url,page_title,page_text,html) VALUES(?,?,?,?,?)",
                  (datetime.now().astimezone().isoformat(timespec="seconds"), url, title, text, html))




def hide_gamelog_chrome_window(profile_path):
    """Hide only top-level Chrome windows whose process command line uses this profile."""
    if os.name != "nt":
        return False
    try:
        import ctypes
        from ctypes import wintypes
        import psutil
        user32 = ctypes.windll.user32
        profile_norm = os.path.normcase(os.path.abspath(str(profile_path)))
        target_pids = set()
        for proc in psutil.process_iter(["pid", "name", "cmdline"]):
            try:
                name = (proc.info.get("name") or "").lower()
                cmdline = proc.info.get("cmdline") or []
                if "chrome" not in name:
                    continue
                command = " ".join(cmdline)
                for arg in cmdline:
                    if arg.startswith("--user-data-dir="):
                        arg_path = arg.split("=", 1)[1].strip('"')
                        if os.path.normcase(os.path.abspath(arg_path)) == profile_norm:
                            target_pids.add(proc.info["pid"])
                            break
                # Some Windows command-line representations place the switch in one combined string.
                if not target_pids and profile_norm in os.path.normcase(command):
                    target_pids.add(proc.info["pid"])
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
        if not target_pids:
            return False
        EnumWindows = user32.EnumWindows
        GetWindowTextW = user32.GetWindowTextW
        GetWindowTextLengthW = user32.GetWindowTextLengthW
        IsWindowVisible = user32.IsWindowVisible
        ShowWindow = user32.ShowWindow
        GetWindowThreadProcessId = user32.GetWindowThreadProcessId
        SW_HIDE = 0
        found = []
        CALLBACK = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
        def callback(hwnd, lparam):
            if IsWindowVisible(hwnd):
                pid = wintypes.DWORD()
                GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if pid.value in target_pids:
                    length = GetWindowTextLengthW(hwnd)
                    buff = ctypes.create_unicode_buffer(max(length + 1, 2))
                    GetWindowTextW(hwnd, buff, length + 1)
                    ShowWindow(hwnd, SW_HIDE)
                    found.append((pid.value, buff.value))
            return True
        EnumWindows(CALLBACK(callback), 0)
        return bool(found)
    except Exception as e:
        print("Chrome 창 숨김 실패:", e)
        return False


def safe_url(url):
    p = urlsplit(url)
    return urlunsplit((p.scheme, p.netloc, p.path, "", ""))


def save_network_json(url, status_code, content_type, body, route_context="", method=""):
    digest = hashlib.sha256(body.encode("utf-8", errors="replace")).hexdigest()
    with db_connect() as c:
        # 동일한 응답 본문은 반복 저장하지 않고 최근 수집 시각만 갱신
        path_lower = urlsplit(url).path.lower()
        is_warehouse = "/api/character/warehouse" in path_lower
        if is_warehouse:
            # Keep identical inventory and warehouse page responses distinct by
            # route. Move a repeated page's row ID to the current capture cursor
            # so a scan-local `id > scan_after_id` query still sees it.
            found = c.execute(
                "SELECT id FROM network_json WHERE body_hash=? AND host_path=? AND route_context=? ORDER BY id DESC LIMIT 1",
                (digest, safe_url(url), route_context),
            ).fetchone()
        else:
            found = c.execute("SELECT id FROM network_json WHERE body_hash=? AND host_path=? ORDER BY id DESC LIMIT 1", (digest, safe_url(url))).fetchone()
        now = datetime.now().astimezone().isoformat(timespec="seconds")
        if found:
            if is_warehouse:
                c.execute(
                    "UPDATE network_json SET id=(SELECT COALESCE(MAX(id),0)+1 FROM network_json), captured_at=?,status=?,content_type=?,body_bytes=?,route_context=?,method=? WHERE id=?",
                    (now, status_code, content_type, len(body.encode("utf-8", errors="replace")), route_context, method, found[0]),
                )
            else:
                c.execute("UPDATE network_json SET captured_at=?,status=?,content_type=?,body_bytes=?,route_context=?,method=? WHERE id=?",
                          (now, status_code, content_type, len(body.encode("utf-8", errors="replace")), route_context, method, found[0]))
        else:
            c.execute("INSERT INTO network_json(captured_at,host_path,status,content_type,body,body_bytes,route_context,method,body_hash) VALUES(?,?,?,?,?,?,?,?,?)",
                      (now, safe_url(url), status_code, content_type, body, len(body.encode("utf-8", errors="replace")), route_context, method, digest))
    path_lower = urlsplit(url).path.lower()
    if any(part in path_lower for part in ("/api/character/warehouse", "/api/character/equipment", "/api/character/profile")):
        notify_dashboard_data_changed(items=True)
    if any(part in path_lower for part in ("/api/character/list", "/api/character/profile")):
        notify_dashboard_data_changed(analytics=True)


async def observe_response(response, page, route_context):
    """브라우저가 실제 받은 PLAYNC JSON만 로컬 저장. 인증정보/헤더/요청본문은 저장하지 않음."""
    try:
        req = response.request
        if req.resource_type not in ("xhr", "fetch"):
            return
        parts = urlsplit(response.url)
        host = (parts.hostname or "").lower()
        if not (host == "plaync.com" or host.endswith(".plaync.com")):
            return
        path_lower = parts.path.lower()
        if any(word in path_lower for word in ("/auth", "/login", "/signin", "/token", "/session")):
            return
        content_type = response.headers.get("content-type", "")
        if "json" not in content_type.lower():
            return
        raw = await response.body()
        if not raw or len(raw) > 5 * 1024 * 1024:
            return
        parsed = json.loads(raw.decode("utf-8", errors="replace"))
        normalized = json.dumps(parsed, ensure_ascii=False, separators=(",", ":"))
        save_network_json(response.url, response.status, content_type, normalized, route_context, req.method)
        if "/api/character/list" in parts.path.lower():
            status["character_api_seen"] = True
            status["state"] = "로그인 확인 · 캐릭터 데이터 수신 중"
            status["error"] = ""
            try:
                try:
                    _q = parse_qs(parts.query)
                    _q_txt = ",".join(f"{k}={v[0]}" if v and len(v[0]) <= 12 and v[0].isdigit() else k for k, v in _q.items())
                    diag_log(f"character/list 요청 파라미터: {_q_txt or '(없음)'} / 페이지 {str(route_context)[:80]}")
                except Exception:
                    pass
                n_saved = sync_sub_characters_from_network_json()
                diag_log(f"character/list 수신 {len(raw):,}B → 부캐 저장 {n_saved}명")
                notify_dashboard_data_changed(analytics=True)
            except Exception as e:
                diag_log(f"character/list 후처리 실패: {e!r}")
        status["network_last"] = datetime.now().astimezone().isoformat(timespec="seconds")
        print(f"PLAYNC JSON 저장: {safe_url(response.url)} ({len(raw):,} bytes)")
    except Exception as e:
        # 예전에는 여기서 아무 기록 없이 return 해서 '수집 실패'가 보이지 않았음
        try:
            diag_log(f"observe_response 실패: {response.url[:120]} → {e!r}")
        except Exception:
            pass
        return


def attach_observer(page):
    request_context = {}
    def on_request(req):
        request_context.setdefault(req.url, []).append(page.url)
    page.on("request", on_request)
    def on_response(response):
        queue = request_context.get(response.request.url, [])
        ctx = queue.pop(0) if queue else page.url
        asyncio.create_task(observe_response(response, page, ctx))
    page.on("response", on_response)
    async def on_navigation(frame):
        if frame != page.main_frame or "/my/profile/character" not in frame.url or not status.get("character_api_seen"):
            return
        if getattr(page, "_gamelog_scan_busy", False):
            return
        page._gamelog_scan_busy = True
        try:
            await page.wait_for_timeout(1200)
            await automatic_inventory_scan(page)
            page._gamelog_inventory_scan_done = True
        except Exception:
            pass
        finally:
            page._gamelog_scan_busy = False
    page.on("framenavigated", lambda frame: asyncio.create_task(on_navigation(frame)))


def next_slot(now=None):
    """계정별 10분 주기. 계정 1은 00/10/20..., 계정 2는 05/15/25...초 05분에 실행."""
    now = now or datetime.now().astimezone()
    offset = 5 if ACCOUNT_LABEL in ("Account 2", "계정 2") else 0
    base_minute = (now.minute // 10) * 10 + offset
    slot = now.replace(minute=0, second=5, microsecond=0) + timedelta(minutes=base_minute)
    if slot <= now:
        slot += timedelta(minutes=10)
    return slot


def infer_items(obj, equipment=False):
    """PLAYNC 응답에서 아이템명/수량/강화/축복/분류를 구조화하여 추출."""
    return parse_structured_items(obj, equipment=equipment)


def extract_adena(obj):
    keys = {"adena", "adenaamount", "adena_count", "gold", "goldamount"}
    result = None
    def _parse_num(val):
        if isinstance(val, bool):
            return None
        if isinstance(val, (int, float)):
            return int(val)
        if isinstance(val, str):
            s = val.replace(",", "").strip()
            if s.isdigit():
                return int(s)
        return None
    def walk(node):
        nonlocal result
        if isinstance(node, dict):
            for k, v in node.items():
                nk = str(k).replace("_", "").lower()
                if nk in keys:
                    num = _parse_num(v)
                    if num is not None and (result is None or (result == 0 and num > 0)):
                        result = num
                else:
                    walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)
    walk(obj)
    return result


def _clean_page_lines(text):
    """PLAYNC 페이지 공통 헤더/푸터를 제거한 텍스트 줄 반환."""
    import re
    lines = [re.sub(r"\s+", " ", x).strip() for x in (text or "").splitlines()]
    lines = [x for x in lines if x]
    # 보유 아이템 페이지 상단의 글로벌 메뉴/계정 메뉴 영역 제거
    start_markers = ("리니지 클래식 GRAND OPEN!", "리니지 클래식 GRAND OPEN")
    start = next((i for i, x in enumerate(lines) if any(m in x for m in start_markers)), None)
    if start is not None:
        end = next((i for i in range(start, len(lines)) if "채팅열람 내역" in lines[i]), None)
        if end is not None:
            lines = lines[:start] + lines[end + 1:]
    # 하단 언어 선택/소셜 링크/회사 정책/저작권 푸터 제거
    footer = next((i for i, x in enumerate(lines) if x == "한국어" or x.startswith("한국어")), None)
    if footer is not None:
        lines = lines[:footer]
    else:
        off = next((i for i, x in enumerate(lines) if x == "OFF"), None)
        if off is not None:
            lines = lines[:off]
    return lines


def parse_dom_adena(text):
    """더보기 전 화면의 아데나 표기를 우선 파싱. 다른 아이템 숫자를 잘못 집지 않도록 라벨 주변만 확인."""
    import re
    lines = _clean_page_lines(text)
    for i, line in enumerate(lines):
        m = re.search(r"아데나\s*[:：]?\s*([0-9][0-9,]*)", line)
        if m:
            return int(m.group(1).replace(",", ""))
        m2 = re.search(r"([0-9][0-9,]*)\s*아데나", line)
        if m2:
            return int(m2.group(1).replace(",", ""))
        if "아데나" in line:
            # 사이트 텍스트는 숫자 다음 줄에 '아데나'가 놓이는 경우가 있어 직전 줄 우선
            candidates = ([lines[i-1]] if i > 0 else []) + ([lines[i+1]] if i + 1 < len(lines) else [])
            for candidate in candidates:
                if re.fullmatch(r"[0-9][0-9,]*", candidate):
                    return int(candidate.replace(",", ""))
    return None


def clean_item_entry(name, quantity=1):
    """게임 UI 추출 과정에서 아이템명에 붙은 비정상 대형 숫자/수량 오염을 제거."""
    name = re.sub(r"\s+", " ", str(name or "")).strip()
    # 아이템 이름 뒤에 붙은 7자리 이상 숫자는 UI 내부 식별값/오염으로 간주
    name = re.sub(r"\s+[+-]?\d[\d,]{6,}$", "", name).strip()
    try: quantity = int(quantity)
    except Exception: quantity = 1
    # UI가 아이템 수량 대신 내부 식별용 대형 숫자를 붙여 내보내는 경우
    # 아이템 자체는 보존하고 오염된 수량만 기본값 1로 되돌린다.
    if quantity < 0 or quantity > 100_000_000:
        quantity = 1
    if not name:
        return None
    return {"name": name, "quantity": quantity}


def parse_dom_items(text, equipment=False):
    """헤더/푸터를 제거한 보유 아이템 텍스트를 아이템명·수량으로 구성."""
    import re
    ignored = {"인벤토리", "일반창고", "창고", "보유아이템", "보유 아이템", "더보기", "아데나", "장비", "캐릭터", "전체", "검색"}
    lines = _clean_page_lines(text)
    lines = [x for x in lines if x not in ignored and len(x) < 100 and not re.fullmatch(r"[0-9,]+", x)]
    result = []
    i = 0
    while i < len(lines):
        line = lines[i]
        m = re.match(r"^(.*?)\s*\(([0-9,]+)\)$", line)
        if m:
            name, qty = m.group(1).strip(), int(m.group(2).replace(",", ""))
            if name:
                if result and result[-1]["name"] == name and result[-1].get("quantity", 1) == 1:
                    result[-1]["quantity"] = qty
                else:
                    result.append({"name": name, "quantity": qty})
            i += 1
            continue
        if i + 1 < len(lines):
            nxt = re.match(r"^(.*?)\s*\(([0-9,]+)\)$", lines[i+1])
            if nxt and nxt.group(1).strip() == line:
                result.append({"name": line, "quantity": int(nxt.group(2).replace(",", ""))})
                i += 2
                continue
        if not re.search(r"https?://|로그인|회원|고객센터|프로필|레벨|경험치|기란 마을|GRAND OPEN|회사소개|이용약관|개인정보처리방침|Youtube|kakaotalkchannel", line, re.I):
            result.append({"name": line, "quantity": 1})
        i += 1
    merged = {}
    for it in result:
        key = it["name"]
        merged[key] = merged.get(key, 0) + int(it.get("quantity", 1))
    cleaned = {}
    for k, v in merged.items():
        entry = clean_item_entry(k, v)
        if entry: cleaned[entry["name"]] = cleaned.get(entry["name"], 0) + entry["quantity"]
    return [{"name": k, "quantity": v} for k, v in cleaned.items()]


EQUIP_SLOT_ORDER = (
    "무기", "투구", "방패", "티셔츠", "갑옷", "망토",
    "부츠", "벨트", "장갑", "목걸이", "반지1", "반지2",
)
_EQUIP_SLOT_MARKERS = {
    "무기": "무기", "투구": "투구", "방패": "방패", "티셔츠": "티셔츠",
    "갑옷": "갑옷", "망토": "망토", "부츠": "부츠", "신발": "부츠",
    "벨트": "벨트", "허리띠": "벨트", "장갑": "장갑", "목걸이": "목걸이",
    "반지": "반지", "반지1": "반지1", "반지2": "반지2", "반지 1": "반지1", "반지 2": "반지2",
}


def classify_equip_slot(item):
    """장비 dict/문자열에서 표준 부위명(무기/투구/방패/티셔츠/갑옷/망토/부츠/벨트/장갑/목걸이/반지/반지1/반지2)을 판별."""
    if isinstance(item, dict):
        bp = str(item.get("body_part") or item.get("slot") or "").strip()
        cat = str(item.get("category") or "").strip()
        name = str(item.get("name") or item.get("base_name") or "").strip()
    else:
        bp, cat, name = "", "", str(item or "").strip()
    if bp in _EQUIP_SLOT_MARKERS:
        slot = _EQUIP_SLOT_MARKERS[bp]
        if slot == "갑옷" and re.search(r"티셔츠|셔츠|속옷|내의", name):
            return "티셔츠"
        return slot
    rules = (
        ("반지1", r"반지\s*1|ring\s*1|left.?ring"),
        ("반지2", r"반지\s*2|ring\s*2|right.?ring"),
        ("티셔츠", r"티셔츠|셔츠|속옷|내의|shirt"),
        ("방패", r"방패|가더|실드|shield|guarder"),
        ("투구", r"투구|모자|헬름|헬멧|써클릿|면갑|두건|helm|head"),
        ("갑옷", r"갑옷|상의|아머|로브|메일|플레이트|튜닉|흉갑|armor|body"),
        ("망토", r"망토|클록|클로크|cloak|mantle"),
        ("부츠", r"부츠|장화|신발|부트|boot|shoe"),
        ("벨트", r"벨트|허리띠|belt"),
        ("장갑", r"장갑|글러브|건틀렛|암가드|glove|gauntlet"),
        ("목걸이", r"목걸이|아뮬렛|necklace|amulet"),
        ("반지", r"반지|링|ring"),
        ("무기", r"무기|활|검|지팡이|단검|창|이도류|크로우|도끼|둔기|오브|보우|소드|스태프|weapon"),
    )
    for src_text in (bp, f"{cat} {name}"):
        if not src_text.strip():
            continue
        for slot, pat in rules:
            if re.search(pat, src_text, re.I):
                if slot == "갑옷" and re.search(r"티셔츠|셔츠|속옷|내의", name):
                    return "티셔츠"
                return slot
    return ""


def sort_equipment_by_slot(items):
    """표준 12슬롯 순서(무기→투구→방패→티셔츠→갑옷→망토→부츠→벨트→장갑→목걸이→반지1→반지2)로 정렬."""
    order_map = {s: i for i, s in enumerate(EQUIP_SLOT_ORDER)}
    ring_used = {1: False, 2: False}
    indexed = []
    for idx, it in enumerate(items or []):
        entry = dict(it) if isinstance(it, dict) else {"name": str(it or "")}
        slot = classify_equip_slot(entry)
        if slot == "반지1":
            ring_used[1] = True
        elif slot == "반지2":
            ring_used[2] = True
        indexed.append((idx, slot, entry))
    out = []
    for idx, slot, entry in indexed:
        if slot == "반지":
            if not ring_used[1]:
                slot = "반지1"
                ring_used[1] = True
            elif not ring_used[2]:
                slot = "반지2"
                ring_used[2] = True
        if slot and not str(entry.get("body_part") or "").strip():
            entry["body_part"] = slot
        rank = order_map.get(slot, len(EQUIP_SLOT_ORDER))
        out.append((rank, idx, entry))
    out.sort(key=lambda x: (x[0], x[1]))
    return [x[2] for x in out]


def parse_equipment_dom(text):
    """캐릭터 메인 화면의 '착용 장비' 섹션만 추출. 확인 전 이름에는 강화값을 임의로 붙이지 않음."""
    lines = _clean_page_lines(text)
    start = next((i for i, x in enumerate(lines) if x.strip() == "착용 장비"), None)
    if start is None:
        return []
    end_markers = {"스탯", "능력치", "보유 아이템", "인벤토리", "기본 정보", "상세 정보"}
    section = []
    pending_slot = ""
    ring_idx = 0
    for line in lines[start + 1:]:
        stripped = line.strip()
        if not stripped:
            continue
        if stripped in end_markers:
            break
        if stripped in _EQUIP_SLOT_MARKERS:
            # 슬롯명만 보이는 항목은 미착용 상태이므로 아이템으로 수집하지 않고 다음 아이템의 부위로 기억
            mapped = _EQUIP_SLOT_MARKERS[stripped]
            if mapped == "반지":
                ring_idx += 1
                pending_slot = f"반지{ring_idx}" if ring_idx <= 2 else "반지"
            else:
                pending_slot = mapped
            continue
        if stripped.startswith("+") and re.match(r"^\+[0-9]+\s+.+", stripped):
            section.append((stripped, pending_slot))
            pending_slot = ""
        elif not re.search(r"https?://|레벨|경험치|아데나|PK|Lawful|한국어|Youtube|kakaotalkchannel", stripped, re.I):
            if len(stripped) < 80:
                section.append((stripped, pending_slot))
                pending_slot = ""
    # 강화 표기가 있는 아이템은 그 표기를 우선하고, 같은 기본 이름은 제거
    enhanced = set()
    for x, _ in section:
        m = re.match(r"^\+\d+\s+(.+)$", x)
        if m:
            enhanced.add(m.group(1).strip())
    out, seen = [], set()
    for x, slot in section:
        base = re.sub(r"^\+\d+\s+", "", x).strip()
        if not x.startswith("+") and base in enhanced:
            continue
        # 반지1/반지2는 같은 이름 2개 착용 가능하므로 슬롯이 다르면 유지
        dedup_key = (x, slot) if slot in ("반지1", "반지2") else (x, "")
        if dedup_key not in seen:
            seen.add(dedup_key)
            row = {"name": x, "quantity": 1}
            if slot:
                row["body_part"] = slot
            out.append(row)
    return sort_equipment_by_slot(out)


def parse_character_extended(text):
    """캐릭터 페이지에서 클래스/스탯/AC/MR/HP/MP/PK/성향 파싱 (하루 1회)."""
    import re
    result = {
        'character_class': '',
        'character_created_at': '',
        'stat_str': None, 'stat_dex': None, 'stat_int': None,
        'stat_con': None, 'stat_wis': None, 'stat_cha': None,
        'ac': None, 'mr': None,
        'max_hp': None, 'max_mp': None,
        'pk_count': None, 'lawful': None, 'weight': None,
    }
    lines = _clean_page_lines(text)
    joined = " ".join(lines)
    # 클래스: 보통 첫 10줄 안에 "기사/요정/마법사/용사/환술사/다크엘프" 등장
    class_keywords = ['기사', '요정', '마법사', '용사', '환술사', '다크엘프', '드래곤나이트', '일루전리스트']
    for kw in class_keywords:
        if kw in joined:
            result['character_class'] = kw
            break
    # AC / MR (대소문자 무관 + 한글 라벨 보조)
    m = re.search(r'(?:AC|방어력)\s*[:：]?\s*(-?\d+)', joined, re.I)
    if m: result['ac'] = int(m.group(1))
    m = re.search(r'(?:MR|마법\s*방어(?:력)?)\s*[:：]?\s*(-?\d+)\s*%?', joined, re.I)
    if m: result['mr'] = int(m.group(1))
    # HP / MP (최대치)
    m = re.search(r'(?:최대\s*)?HP\s*[:：]?\s*([\d,]+)\s*/\s*[\d,]+', joined, re.I)
    if m: result['max_hp'] = int(m.group(1).replace(',', ''))
    m = re.search(r'(?:최대\s*)?MP\s*[:：]?\s*([\d,]+)\s*/\s*[\d,]+', joined, re.I)
    if m: result['max_mp'] = int(m.group(1).replace(',', ''))
    # 스탯 (STR/DEX/INT/CON/WIS/CHA + 한글 라벨 보조)
    for stat, ko in (('STR', '힘'), ('DEX', '민첩'), ('INT', '지능'), ('CON', '체력'), ('WIS', '지혜'), ('CHA', '매력')):
        m = re.search(rf'(?:\b{stat}\b|{ko})\s*[:：]?\s*(\d+)', joined, re.I)
        if m: result[f'stat_{stat.lower()}'] = int(m.group(1))
    # PK / 성향
    m = re.search(r'PK\s*[:：]?\s*(\d+)', joined, re.I)
    if m: result['pk_count'] = int(m.group(1))
    m = re.search(r'(?:성향|Lawful)\s*[:：]?\s*(-?\d+)', joined, re.I)
    if m: result['lawful'] = int(m.group(1))
    # 무게
    m = re.search(r'(?:무게|Weight)\s*[:：]?\s*(\d+)', joined, re.I)
    if m: result['weight'] = int(m.group(1))
    # 생성일 (있다면)
    m = re.search(r'생성일?\s*[:：]?\s*(\d{4}[-./]\d{1,2}[-./]\d{1,2})', joined)
    if m: result['character_created_at'] = m.group(1).replace('/', '-').replace('.', '-')
    return result


def calc_equip_enhance_sum(equipment_items):
    """착용 장비 이름에서 +N 강화 수치를 모두 합산."""
    import re
    total = 0
    for item in equipment_items or []:
        name = item.get('name', '') if isinstance(item, dict) else str(item)
        m = re.match(r'^\s*\+(\d+)', name)
        if m:
            total += int(m.group(1))
    return total


def is_town_location(loc):
    s = str(loc or "").strip()
    if not s:
        return False
    return bool(re.search(r"마을|아지트|여관|광장", s))


def extract_enchant_level(item):
    if isinstance(item, dict):
        ench = item.get("enchant")
        if isinstance(ench, (int, float)) and not isinstance(ench, bool):
            return int(ench)
        name = str(item.get("name") or "")
    else:
        name = str(item or "")
    m = re.match(r"^\s*\+(\d+)", name)
    return int(m.group(1)) if m else None


def _strip_item_icons(item):
    if not isinstance(item, dict):
        return {"name": str(item or "")}
    return {k: v for k, v in item.items() if k not in ("image_url", "icon_url")}


def merge_swap_equipment(equip_items, inventory_items):
    """착용 장비 목록에 인벤토리 내 +4 이상 아이템을 스왑장비(swap=True)로 합산.

    - 착용 중인 장비는 항상 swap 플래그를 제거한다.
    - 인벤토리에서 사라져 착용 장비로 이동한 아이템은 스왑으로 남지 않는다.
    - 착용 장비와 스왑 장비는 표준 12슬롯 순서대로 정렬한다.
    """
    def _norm_name(it):
        raw = " ".join(str(it.get("name") or "").strip().split())
        return re.sub(r"^(\+\d+)\s*", r"\1 ", raw).strip()

    def _norm_bless(it):
        b = str(it.get("bless") or "").strip()
        return "" if b in ("", "일반") else b

    base_equip = []
    worn_keys = set()
    worn_names = set()
    for it in (equip_items or []):
        cleaned = _strip_item_icons(it)
        if cleaned.get("swap") or cleaned.get("is_swap"):
            continue
        cleaned.pop("swap", None)
        cleaned.pop("is_swap", None)
        base_equip.append(cleaned)
        nm = _norm_name(cleaned)
        if nm:
            worn_names.add(nm)
            worn_keys.add((nm, _norm_bless(cleaned)))

    swap_items = []
    seen_swap_keys = set()
    for it in (inventory_items or []):
        cleaned = _strip_item_icons(it)
        ench = extract_enchant_level(cleaned)
        if ench is not None and ench >= 4:
            nm = _norm_name(cleaned)
            bl = _norm_bless(cleaned)
            key = (nm, bl)
            if nm and (key in worn_keys or nm in worn_names or key in seen_swap_keys):
                continue
            if nm:
                seen_swap_keys.add(key)
            entry = dict(cleaned)
            entry["enchant"] = ench
            entry["swap"] = True
            swap_items.append(entry)
    return sort_equipment_by_slot(base_equip) + sort_equipment_by_slot(swap_items)


def save_sub_characters(sub_chars):
    """/api/character/list 의 계정 내 전체 캐릭터(본캐/부캐) 최신 상태를 저장."""
    if not sub_chars:
        return
    now = datetime.now().astimezone().isoformat(timespec="seconds")
    with db_connect() as c:
        for ch in sub_chars:
            name = (ch.get("character_name") or "").strip()
            if not name:
                continue
            cid = (ch.get("character_id") or "").strip()
            srv = (ch.get("server_name") or "").strip()
            key = cid or f"{srv}:{name}"
            is_on = ch.get("is_online")
            is_on_int = 1 if is_on is True else (0 if is_on is False else None)
            c.execute(
                """INSERT INTO sub_characters(
                    character_key, character_id, character_name, server_name, character_class,
                    gender_name, guild_name, level, exp_total, adena, location,
                    login_time, logout_time, is_online, is_active, updated_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(character_key) DO UPDATE SET
                    character_id=excluded.character_id,
                    character_name=excluded.character_name,
                    server_name=excluded.server_name,
                    character_class=excluded.character_class,
                    gender_name=excluded.gender_name,
                    guild_name=excluded.guild_name,
                    level=excluded.level,
                    exp_total=excluded.exp_total,
                    adena=excluded.adena,
                    location=excluded.location,
                    login_time=excluded.login_time,
                    logout_time=excluded.logout_time,
                    is_online=excluded.is_online,
                    is_active=excluded.is_active,
                    updated_at=excluded.updated_at""",
                (
                    key, cid, name, srv, ch.get("character_class") or "",
                    ch.get("gender_name") or "", ch.get("guild_name") or "",
                    ch.get("level"), ch.get("exp_total"), ch.get("adena"),
                    ch.get("location") or "", ch.get("login_time") or "",
                    ch.get("logout_time") or "", is_on_int,
                    1 if ch.get("is_active") else 0, now,
                ),
            )


def sync_sub_characters_from_network_json():
    """network_json의 최신 /api/character/list 응답에서 계정 캐릭터 목록을 즉시 복원·저장."""
    try:
        progress = extract_character_progress("")
        subs = progress.get("sub_characters") or []
        if subs:
            save_sub_characters(subs)
        else:
            diag_log_throttled("zero_subs", "network_json에서 캐릭터 목록을 0명으로 해석함 (character/list 없음 또는 필드명 불일치)", 300)
        return len(subs)
    except Exception as e:
        diag_log(f"sync_sub_characters_from_network_json 실패: {e!r}")
        return 0


def _read_sub_characters_with_backfill():
    with db_connect(timeout=3) as c:
        c.row_factory = sqlite3.Row
        rows = [
            dict(r) for r in c.execute(
                "SELECT * FROM sub_characters ORDER BY is_active DESC, COALESCE(is_online, 0) DESC, level DESC, character_name ASC"
            ).fetchall()
        ]
    if not rows:
        sync_sub_characters_from_network_json()
        with db_connect(timeout=3) as c:
            c.row_factory = sqlite3.Row
            rows = [
                dict(r) for r in c.execute(
                    "SELECT * FROM sub_characters ORDER BY is_active DESC, COALESCE(is_online, 0) DESC, level DESC, character_name ASC"
                ).fetchall()
            ]
    return rows


def save_extended_character_info(info):
    """character_extended 테이블에 저장 (오늘 KST 같은 캐릭터 행이 있으면 최신화, 새 날짜면 추가)."""
    now = datetime.now().astimezone().isoformat(timespec='seconds')
    today_prefix = now[:10]
    char_name = info.get('character_name', '') or ''
    char_key = character_identity(info)
    is_on = info.get('is_online')
    is_on_int = 1 if is_on is True else (0 if is_on is False else None)
    vals = (
        now, char_name, info.get('character_class', ''), info.get('character_created_at', ''),
        info.get('stat_str'), info.get('stat_dex'), info.get('stat_int'),
        info.get('stat_con'), info.get('stat_wis'), info.get('stat_cha'),
        info.get('ac'), info.get('mr'), info.get('max_hp'), info.get('max_mp'),
        info.get('pk_count'), info.get('lawful'), info.get('weight'),
        info.get('server_name', ''), info.get('guild_name', ''), info.get('gender_name', ''),
        info.get('party_name', ''), info.get('align', ''), info.get('align_point'),
        info.get('now_hp'), info.get('now_mp'), info.get('last_login_time', ''),
        info.get('login_time', ''), info.get('logout_time', ''), is_on_int,
        info.get('location', ''), info.get('character_id', ''),
    )
    with db_connect() as c:
        existing = c.execute(
            "SELECT id, ac, mr, weight FROM character_extended WHERE substr(date_key,1,10)=? AND character_name=? AND COALESCE(server_name,'')=? AND COALESCE(character_id,'')=? ORDER BY id DESC LIMIT 1",
            (today_prefix, char_name, info.get('server_name', '') or '', info.get('character_id', '') or ''),
        ).fetchone()
        if existing:
            ac_val = info.get('ac') if info.get('ac') is not None else existing[1]
            mr_val = info.get('mr') if info.get('mr') is not None else existing[2]
            wt_val = info.get('weight') if info.get('weight') is not None else existing[3]
            c.execute("""UPDATE character_extended SET
                date_key=?, character_class=COALESCE(NULLIF(?,''), character_class),
                character_created_at=COALESCE(NULLIF(?,''), character_created_at),
                stat_str=COALESCE(?, stat_str), stat_dex=COALESCE(?, stat_dex), stat_int=COALESCE(?, stat_int),
                stat_con=COALESCE(?, stat_con), stat_wis=COALESCE(?, stat_wis), stat_cha=COALESCE(?, stat_cha),
                ac=?, mr=?, max_hp=COALESCE(?, max_hp), max_mp=COALESCE(?, max_mp),
                pk_count=COALESCE(?, pk_count), lawful=COALESCE(?, lawful), weight=?,
                server_name=COALESCE(NULLIF(?,''), server_name),
                guild_name=COALESCE(NULLIF(?,''), guild_name),
                gender_name=COALESCE(NULLIF(?,''), gender_name),
                party_name=COALESCE(NULLIF(?,''), party_name),
                align=COALESCE(NULLIF(?,''), align),
                align_point=COALESCE(?, align_point),
                now_hp=COALESCE(?, now_hp), now_mp=COALESCE(?, now_mp),
                last_login_time=COALESCE(NULLIF(?,''), last_login_time),
                login_time=COALESCE(NULLIF(?,''), login_time),
                logout_time=COALESCE(NULLIF(?,''), logout_time),
                is_online=COALESCE(?, is_online),
                location=COALESCE(NULLIF(?,''), location),
                character_id=COALESCE(NULLIF(?,''), character_id)
                WHERE id=?""",
                (
                    now, info.get('character_class', ''), info.get('character_created_at', ''),
                    info.get('stat_str'), info.get('stat_dex'), info.get('stat_int'),
                    info.get('stat_con'), info.get('stat_wis'), info.get('stat_cha'),
                    ac_val, mr_val, info.get('max_hp'), info.get('max_mp'),
                    info.get('pk_count'), info.get('lawful'), wt_val,
                    info.get('server_name', ''), info.get('guild_name', ''), info.get('gender_name', ''),
                    info.get('party_name', ''), info.get('align', ''), info.get('align_point'),
                    info.get('now_hp'), info.get('now_mp'), info.get('last_login_time', ''),
                    info.get('login_time', ''), info.get('logout_time', ''), is_on_int,
                    info.get('location', ''), info.get('character_id', ''), existing[0],
                ),
            )
        else:
            prev_row = c.execute(
                "SELECT stat_str, stat_dex, stat_int, stat_con, stat_wis, stat_cha, ac, mr, weight "
                "FROM character_extended WHERE character_name=? AND COALESCE(server_name,'')=? "
                "ORDER BY rowid DESC LIMIT 1",
                (char_name, info.get('server_name', '') or ''),
            ).fetchone() if char_name else None
            if prev_row:
                vals_list = list(vals)
                for v_idx, p_idx in ((4, 0), (5, 1), (6, 2), (7, 3), (8, 4), (9, 5), (10, 6), (11, 7), (16, 8)):
                    if vals_list[v_idx] is None and prev_row[p_idx] is not None:
                        vals_list[v_idx] = prev_row[p_idx]
                vals = tuple(vals_list)
            c.execute("""INSERT INTO character_extended(
                date_key, character_name, character_class, character_created_at,
                stat_str, stat_dex, stat_int, stat_con, stat_wis, stat_cha,
                ac, mr, max_hp, max_mp, pk_count, lawful, weight,
                server_name, guild_name, gender_name, party_name, align, align_point,
                now_hp, now_mp, last_login_time, login_time, logout_time, is_online, location, character_id)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", vals)


def get_last_extended_date():
    """마지막 확장 수집 날짜 (KST 기준) 반환. 없으면 빈 문자열."""
    with db_connect() as c:
        try:
            row = c.execute("SELECT date_key FROM character_extended ORDER BY id DESC LIMIT 1").fetchone()
        except sqlite3.OperationalError:
            return ''
    if not row or not row[0]:
        return ''
    try:
        dt = datetime.fromisoformat(row[0].replace('Z', '+00:00'))
        kst = dt.astimezone().replace(tzinfo=None)
        return kst.strftime('%Y-%m-%d')
    except Exception:
        return ''


def should_collect_extended():
    """KST 기준 오늘 아직 확장 수집 안 했으면 True."""
    last = get_last_extended_date()
    today = datetime.now().astimezone().strftime('%Y-%m-%d')
    return last != today


def build_extended_from_progress_and_dom(progress, page_text=''):
    """PLAYNC API(/list, /profile) 우선으로 확장 정보를 구성하고 DOM 파싱으로 AC/MR 등 보완."""
    dom_info = parse_character_extended(page_text) if page_text else {}
    prof = progress.get('profile') or {}
    merged = {
        'character_id': progress.get('character_id', ''),
        'character_name': progress.get('character_name', ''),
        'server_name': progress.get('server_name', ''),
        'guild_name': progress.get('guild_name', ''),
        'gender_name': progress.get('gender_name', ''),
        'character_class': progress.get('character_class') or prof.get('character_class') or dom_info.get('character_class') or '',
        'character_created_at': prof.get('character_created_at') or dom_info.get('character_created_at') or '',
        'party_name': prof.get('party_name') or '',
        'stat_str': prof.get('stat_str') if prof.get('stat_str') is not None else dom_info.get('stat_str'),
        'stat_dex': prof.get('stat_dex') if prof.get('stat_dex') is not None else dom_info.get('stat_dex'),
        'stat_int': prof.get('stat_int') if prof.get('stat_int') is not None else dom_info.get('stat_int'),
        'stat_con': prof.get('stat_con') if prof.get('stat_con') is not None else dom_info.get('stat_con'),
        'stat_wis': prof.get('stat_wis') if prof.get('stat_wis') is not None else dom_info.get('stat_wis'),
        'stat_cha': prof.get('stat_cha') if prof.get('stat_cha') is not None else dom_info.get('stat_cha'),
        'ac': prof.get('ac') if prof.get('ac') is not None else dom_info.get('ac'),
        'mr': prof.get('mr') if prof.get('mr') is not None else dom_info.get('mr'),
        'max_hp': prof.get('max_hp') if prof.get('max_hp') is not None else dom_info.get('max_hp'),
        'max_mp': prof.get('max_mp') if prof.get('max_mp') is not None else dom_info.get('max_mp'),
        'now_hp': prof.get('now_hp'),
        'now_mp': prof.get('now_mp'),
        'pk_count': prof.get('pk_count') if prof.get('pk_count') is not None else dom_info.get('pk_count'),
        'lawful': prof.get('lawful') if prof.get('lawful') is not None else dom_info.get('lawful'),
        'align': prof.get('align') or '',
        'align_point': prof.get('align_point'),
        'weight': prof.get('weight') if prof.get('weight') is not None else dom_info.get('weight'),
        'last_login_time': prof.get('last_login_time') or '',
        'login_time': progress.get('login_time') or '',
        'logout_time': progress.get('logout_time') or '',
        'is_online': progress.get('is_online'),
        'location': progress.get('location') or '',
    }
    return merged


def collect_extended_if_needed(page, page_text):
    """PlayNC API(/list, /profile) + DOM 보완으로 캐릭터 확장 정보 및 부캐 목록 저장."""
    try:
        progress = extract_character_progress(page_text)
        if progress.get('sub_characters'):
            save_sub_characters(progress['sub_characters'])
        info = build_extended_from_progress_and_dom(progress, page_text)
        has_any = bool(
            info.get('character_name')
            or info.get('character_class')
            or info.get('stat_str') is not None
            or info.get('max_hp') is not None
        )
        if not has_any:
            return False
        save_extended_character_info(info)
        print(f"[확장 수집] {info.get('character_name') or '?'} ({info.get('character_class', '?')}) / 위치={info.get('location') or '-'} / AC={info.get('ac')} / MR={info.get('mr')}")
        return True
    except Exception as e:
        print(f"[확장 수집 실패] {type(e).__name__}: {e} (다음 사이클 재시도)")
        return False


def record_equip_snapshot(character_name, equipment_items, character_key="", character_id="", server_name=""):
    """대표 캐릭터 장비 스냅샷과 보수적인 변경 이벤트를 저장한다.

    장비 목록에서 사라진 아이템은 소실로 단정하지 않고 '착용 해제/교체(소지 여부 미확인)'로 기록한다.
    """
    import json as _json
    import re as _re
    if equipment_items is None:
        return False
    normalized=[]
    for it in equipment_items:
        n=str(it.get("name", "")) if isinstance(it, dict) else str(it)
        n=n.strip()
        if n: normalized.append(n)
    # 빈 배열은 명시적으로 장비 없음이 수집된 경우에만 호출자가 전달한다.
    snapshot_json=_json.dumps(sorted(normalized), ensure_ascii=False)
    enhance_sum=sum(int(m.group(1)) for n in normalized if (m:=_re.match(r"^\s*\+(\d+)",n)))
    now=datetime.now().astimezone().isoformat(timespec="microseconds")
    with db_connect() as c:
        cols={r[1] for r in c.execute("PRAGMA table_info(equip_snapshots_history)")}
        for name,typ in (("character_key","TEXT NOT NULL DEFAULT ''"),("character_id","TEXT DEFAULT ''"),("server_name","TEXT DEFAULT ''")):
            if name not in cols: c.execute(f"ALTER TABLE equip_snapshots_history ADD COLUMN {name} {typ}")
        if character_key:
            last=c.execute("SELECT snapshot_json FROM equip_snapshots_history WHERE character_key=? ORDER BY id DESC LIMIT 1",(character_key,)).fetchone()
        else:
            last=c.execute("SELECT snapshot_json FROM equip_snapshots_history WHERE character_name=? AND server_name=? AND character_key='' ORDER BY id DESC LIMIT 1",(character_name or "",server_name or "")).fetchone()
        if last and last[0]==snapshot_json: return False
        previous=[]
        if last:
            try: previous=_json.loads(last[0])
            except Exception: previous=[]
        else:
            # 최초 수집은 기준선 설정일 뿐 변경 이벤트로 세지 않는다.
            previous=list(normalized)
        c.execute("INSERT INTO equip_snapshots_history(character_name,account_label,snapshot_json,enhance_sum,captured_at,character_key,character_id,server_name) VALUES(?,?,?,?,?,?,?,?)",
            (character_name or "",ACCOUNT_LABEL,snapshot_json,enhance_sum,now,character_key,character_id or "",server_name or ""))
        # 이름 전체를 비교해 강화 단계 변화와 단순 장착 목록 변화를 구분한다.
        def parsed(items):
            out={}
            for name in items:
                m=_re.match(r"^\s*\+(\d+)\s+(.+)$",str(name))
                key=(m.group(2).strip(),int(m.group(1))) if m else (str(name),None)
                out[key]=out.get(key,0)+1
            return out
        old,new=parsed(previous),parsed(normalized)
        old_base={}
        new_base={}
        for (base,level),qty in old.items(): old_base.setdefault(base,[]).append((level,qty))
        for (base,level),qty in new.items(): new_base.setdefault(base,[]).append((level,qty))
        for base in sorted(set(old_base)|set(new_base)):
            before=old_base.get(base,[]); after=new_base.get(base,[])
            if before and after and sorted(before)!=sorted(after):
                old_levels=[x[0] for x in before if x[0] is not None]; new_levels=[x[0] for x in after if x[0] is not None]
                if old_levels and new_levels and len(old_levels)==len(new_levels):
                    ev="enchant_changed"; prev_lv=max(old_levels); cur_lv=max(new_levels)
                    detail="동일 이름 장비의 강화 단계 변화 감지"
                else:
                    ev="equipment_changed"; prev_lv=cur_lv=None; detail="동일 이름 장비 수량 또는 구성 변화"
                c.execute("INSERT INTO equipment_change_events(character_key,character_id,character_name,server_name,account_label,event_type,item_name,previous_enchant,current_enchant,captured_at,detail) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                    (character_key,character_id or "",character_name or "",server_name or "",ACCOUNT_LABEL,ev,base,prev_lv,cur_lv,now,detail))
            elif before and not after:
                c.execute("INSERT INTO equipment_change_events(character_key,character_id,character_name,server_name,account_label,event_type,item_name,captured_at,detail) VALUES(?,?,?,?,?,?,?,?,?)",
                    (character_key,character_id or "",character_name or "",server_name or "",ACCOUNT_LABEL,"unequipped_or_replaced",base,now,"착용 해제 또는 교체 가능성 · 인벤토리/창고 소지 여부는 별도 확인 필요"))
            elif after and not before:
                c.execute("INSERT INTO equipment_change_events(character_key,character_id,character_name,server_name,account_label,event_type,item_name,captured_at,detail) VALUES(?,?,?,?,?,?,?,?,?)",
                    (character_key,character_id or "",character_name or "",server_name or "",ACCOUNT_LABEL,"equipped_or_added",base,now,"착용 또는 스왑 장비 추가 감지"))
    notify_dashboard_data_changed(analytics=True,items=True)
    return True


def save_dom_scan(item_type, items, adena, source_text, character_info=None):
    info = character_info or {}
    char_key = character_identity(info)
    with db_connect() as c:
        c.execute("INSERT INTO item_scans(captured_at,item_type,items_json,adena,source_text,character_key,character_id,character_name,server_name) VALUES(?,?,?,?,?,?,?,?,?)",
                  (datetime.now().astimezone().isoformat(timespec="seconds"), item_type,
                   json.dumps(items, ensure_ascii=False), adena, (source_text or "")[:50000],
                   char_key, info.get("character_id") or "", info.get("character_name") or "", info.get("server_name") or ""))
    notify_dashboard_data_changed(analytics=True, items=True)
    return True


def _walk_dicts(node):
    if isinstance(node, dict):
        yield node
        for v in node.values(): yield from _walk_dicts(v)
    elif isinstance(node, list):
        for v in node: yield from _walk_dicts(v)


def extract_character_progress(text=''):
    """PLAYNC API(/character/list, /character/profile)를 우선 사용하고, 부족한 항목만 DOM에서 보완."""
    import re
    dom_level = None
    dom_percent = None
    m = re.search(r'(?m)^\s*(\d{1,3})\s*Lv\.?\s*([0-9]+(?:\.[0-9]+)?)\s*%', text or '', re.I)
    if m:
        dom_level, dom_percent = int(m.group(1)), float(m.group(2))

    list_rows = []
    profile_rows = []
    with db_connect() as c:
        list_rows = c.execute(
            "SELECT captured_at, body FROM network_json WHERE host_path LIKE '%/api/character/list%' ORDER BY captured_at DESC, id DESC LIMIT 10"
        ).fetchall()
        profile_rows = c.execute(
            "SELECT body FROM network_json WHERE host_path LIKE '%/api/character/profile%' ORDER BY captured_at DESC, id DESC LIMIT 5"
        ).fetchall()

    profile = {}
    primary_profile_id = None
    for (body,) in profile_rows:
        try:
            parsed = parse_character_profile_payload(json.loads(body))
            if not parsed:
                continue
            cand_id = parsed.get("character_id") or parsed.get("character_name") or None
            if not profile:
                profile = dict(parsed)
                primary_profile_id = cand_id
            else:
                if primary_profile_id and cand_id and str(cand_id) != str(primary_profile_id):
                    continue
                for pk, pv in parsed.items():
                    if pv is None or pv == "":
                        continue
                    cur_v = profile.get(pk)
                    if cur_v is None or cur_v == "":
                        profile[pk] = pv
        except Exception:
            continue

    merged_candidates = {}
    newest_list_dt = None
    for captured_at, body in list_rows:
        try:
            dt = datetime.fromisoformat(str(captured_at).replace("Z", "+00:00")) if captured_at else None
        except Exception:
            dt = None
        if newest_list_dt is None and dt is not None:
            newest_list_dt = dt
        elif newest_list_dt is not None and dt is not None:
            try:
                if abs((newest_list_dt - dt).total_seconds()) > 600:
                    continue
            except Exception:
                pass
        try:
            parsed_list = parse_character_list_payload(json.loads(body))
        except Exception:
            continue
        for cand in parsed_list:
            dedup_key = cand.get("character_id") or f"{cand.get('server_name') or ''}:{cand.get('character_name') or ''}"
            if dedup_key and dedup_key not in merged_candidates:
                merged_candidates[dedup_key] = cand
    candidates = list(merged_candidates.values())

    active, sub_characters = select_active_character(candidates, profile=profile, visible_text=text or '')

    name = (active or {}).get('character_name', '')
    if not name and not candidates and text:
        lines = _clean_page_lines(text)
        for x in lines[:30]:
            if (
                x
                and x not in UI_NON_CHARACTER_LABELS
                and x not in ("로그인", "PlayNC", "캐릭터 선택", "캐릭터선택", "기본 캐릭터")
                and not re.fullmatch(r'(?:계정)+\s*\d*', x)
                and len(x) < 30
                and not re.search(r'Lv|레벨|경험치|^[0-9,]+$', x)
            ):
                name = x
                break

    level = profile.get('level') if profile.get('level') is not None else ((active or {}).get('level') if active else dom_level)
    if level is None:
        level = dom_level
    exp_total = profile.get('exp_total') if profile.get('exp_total') is not None else ((active or {}).get('exp_total') if active else None)
    exp_percent = profile.get('exp_percent') if profile.get('exp_percent') is not None else dom_percent

    return {
        'character_id': (active or {}).get('character_id', ''),
        'character_name': name,
        'server_id': (active or {}).get('server_id'),
        'server_name': (active or {}).get('server_name', ''),
        'guild_name': (active or {}).get('guild_name') or profile.get('party_name') or '',
        'character_class': (active or {}).get('character_class') or profile.get('character_class') or '',
        'gender_name': (active or {}).get('gender_name', ''),
        'location': (active or {}).get('location', ''),
        'login_time': (active or {}).get('login_time', ''),
        'logout_time': (active or {}).get('logout_time', ''),
        'is_online': (active or {}).get('is_online'),
        'list_adena': (active or {}).get('adena'),
        'level': level,
        'exp_total': exp_total,
        'exp_percent': exp_percent,
        'now_hp': profile.get('now_hp'),
        'max_hp': profile.get('max_hp'),
        'now_mp': profile.get('now_mp'),
        'max_mp': profile.get('max_mp'),
        'profile': profile,
        'sub_characters': sub_characters,
    }


def _kst_weekday_hour(iso_str):
    """ISO 시각 → KST 요일(0=월~6=일), 시(0~23), 'YYYY-MM-DDTHH' 반환."""
    from datetime import timezone, timedelta
    try:
        dt = datetime.fromisoformat(str(iso_str).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.astimezone()
        kst = dt.astimezone(timezone(timedelta(hours=9)))
        return kst.weekday(), kst.hour, kst.strftime("%Y-%m-%dT%H")
    except Exception:
        return None, None, None


def rebuild_progress_heatmap(days=30):
    """progress_samples를 캐릭터·서버별로 분리해 KST 요일×시간대 버킷으로 집계한다."""
    from datetime import timezone, timedelta
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat(timespec="seconds")
    buckets = {}
    with db_connect() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS progress_heatmap(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            character_name TEXT NOT NULL DEFAULT '',
            account_label TEXT NOT NULL DEFAULT '',
            server_name TEXT NOT NULL DEFAULT '',
            hour_bucket TEXT NOT NULL,
            weekday INTEGER NOT NULL,
            hour INTEGER NOT NULL,
            exp_delta REAL NOT NULL DEFAULT 0,
            adena_delta INTEGER NOT NULL DEFAULT 0,
            sample_count INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            UNIQUE(character_name, server_name, hour_bucket))""")
        rows = c.execute(
            "SELECT captured_at, character_name, COALESCE(server_name,''), level, exp_percent, total_adena "
            "FROM progress_samples WHERE captured_at >= ? ORDER BY captured_at ASC, id ASC",
            (cutoff,)
        ).fetchall()
    previous_by_identity = {}
    for cap, ch, server, lv, pct, adena in rows:
        wd, hr, bucket = _kst_weekday_hour(cap)
        if wd is None:
            continue
        identity = (ch or "", server or "")
        prev = previous_by_identity.get(identity)
        if prev is not None:
            key = (identity[0], identity[1], prev["bucket"])
            entry = buckets.setdefault(key, {"wd": prev["wd"], "hr": prev["hr"], "exp": 0.0, "adena": 0, "cnt": 0})
            if lv is not None and prev["lv"] is not None and lv == prev["lv"] and pct is not None and prev["pct"] is not None:
                delta = float(pct) - float(prev["pct"])
                if 0 < delta < 50:
                    entry["exp"] += delta
                    entry["cnt"] += 1
            if adena is not None and prev["adena"] is not None:
                delta_adena = int(adena) - int(prev["adena"])
                if 0 < delta_adena < 100_000_000:
                    entry["adena"] += delta_adena
        previous_by_identity[identity] = {
            "bucket": bucket, "wd": wd, "hr": hr, "lv": lv, "pct": pct, "adena": adena,
        }
    now = datetime.now().astimezone().isoformat(timespec="seconds")
    with db_connect() as c:
        c.execute("DELETE FROM progress_heatmap WHERE hour_bucket >= ?", (cutoff[:13],))
        for (ch, server, bucket), b in buckets.items():
            c.execute(
                """INSERT INTO progress_heatmap(
                    character_name, account_label, server_name, hour_bucket, weekday, hour,
                    exp_delta, adena_delta, sample_count, updated_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(character_name, server_name, hour_bucket) DO UPDATE SET
                    exp_delta=excluded.exp_delta, adena_delta=excluded.adena_delta,
                    sample_count=excluded.sample_count, weekday=excluded.weekday,
                    hour=excluded.hour, updated_at=excluded.updated_at""",
                (ch, "", server, bucket, b["wd"], b["hr"], round(b["exp"], 4), b["adena"], b["cnt"], now)
            )
    return len(buckets)


def _parse_iso_dt(ts):
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.astimezone()
        return dt
    except Exception:
        return None


def _is_valid_hunt_name(loc):
    s = str(loc or "").strip()
    if not s or s in ("사냥터 미지정", "사냥터 미입력"):
        return False
    return not is_town_location(s)


def find_recent_hunt_location(c, ref_iso, now_iso=None, max_minutes=20, character_key=""):
    """현재 대표 캐릭터의 최근 사냥 위치만 탐색한다."""
    ref_dt = _parse_iso_dt(ref_iso) or _parse_iso_dt(now_iso)
    now_dt = _parse_iso_dt(now_iso) or ref_dt
    if ref_dt is None:
        return ""
    cutoff_sec = max_minutes * 60
    sample_rows = c.execute(
        "SELECT captured_at, location FROM progress_samples WHERE location != '' AND character_key=? ORDER BY id DESC LIMIT 30", (character_key,)
    ).fetchall()
    for cap, loc in sample_rows:
        loc_s = str(loc or "").strip()
        if not _is_valid_hunt_name(loc_s):
            continue
        dt = _parse_iso_dt(cap)
        if dt is None:
            continue
        if dt <= now_dt and abs((ref_dt - dt).total_seconds()) <= cutoff_sec:
            return loc_s
    sess_rows = c.execute(
        "SELECT started_at, last_gain_at, ended_at, location FROM hunt_sessions WHERE character_key=? AND COALESCE(editor_hidden, 0) = 0 AND location != '' ORDER BY id DESC LIMIT 10", (character_key,)
    ).fetchall()
    for st, lg, en, loc in sess_rows:
        loc_s = str(loc or "").strip()
        if not _is_valid_hunt_name(loc_s):
            continue
        dt = _parse_iso_dt(lg) or _parse_iso_dt(en) or _parse_iso_dt(st)
        if dt is None:
            continue
        if abs((ref_dt - dt).total_seconds()) <= cutoff_sec:
            return loc_s
    return ""


def annotate_hunt_sessions_editability(sessions, samples):
    """사냥 이력이 존재하는 마을 세션만 기록된 기존 사냥터로 수정 가능하도록 메타데이터 부여."""
    recorded_locations = []
    seen_locs = set()
    for h in sessions or []:
        loc = str(h.get("location") or "").strip()
        if _is_valid_hunt_name(loc) and loc not in seen_locs:
            seen_locs.add(loc)
            recorded_locations.append(loc)
    for s in reversed(samples or []):
        loc = str(s.get("location") or "").strip()
        if _is_valid_hunt_name(loc) and loc not in seen_locs:
            seen_locs.add(loc)
            recorded_locations.append(loc)

    non_town_points = []
    for h in sessions or []:
        loc = str(h.get("location") or "").strip()
        if _is_valid_hunt_name(loc):
            dt = _parse_iso_dt(h.get("ended_at") or h.get("last_gain_at") or h.get("started_at"))
            if dt is not None:
                non_town_points.append((f"s:{h.get('id')}", dt))
    for s in samples or []:
        loc = str(s.get("location") or "").strip()
        if _is_valid_hunt_name(loc):
            dt = _parse_iso_dt(s.get("captured_at"))
            if dt is not None:
                non_town_points.append((None, dt))

    for h in sessions or []:
        loc = str(h.get("location") or "").strip()
        orig = str(h.get("original_location") or "").strip()
        edited = bool(h.get("location_edited"))
        dur_min = float(h.get("duration_minutes") or 0)
        is_town_eligible = (is_town_location(loc) and dur_min <= 20) or (edited and is_town_location(orig))
        start_dt = _parse_iso_dt(h.get("started_at"))
        has_recent_hunt = False
        if start_dt is not None and non_town_points:
            sid = f"s:{h.get('id')}"
            for key, pt_dt in non_town_points:
                if key == sid:
                    continue
                diff_sec = (start_dt - pt_dt).total_seconds()
                if -7200 <= diff_sec <= 86400:
                    has_recent_hunt = True
                    break
        can_edit = bool(is_town_eligible and has_recent_hunt and recorded_locations)
        h["can_edit_location"] = can_edit
        h["editable_locations"] = list(recorded_locations) if can_edit else []


def record_progress(page_text=''):
    m = extract_character_progress(page_text)
    if m.get('sub_characters'):
        try:
            save_sub_characters(m['sub_characters'])
        except Exception:
            pass
    if (m['level'] is None and m['exp_total'] is None) or not (m.get('character_name') or '').strip():
        return
    try:
        ext_info = build_extended_from_progress_and_dom(m, page_text)
        if ext_info.get('character_name') or ext_info.get('stat_str') is not None:
            save_extended_character_info(ext_info)
    except Exception as e:
        print(f"[확장 수집 실패] {type(e).__name__}: {e}")
    with db_connect() as c:
        current_key = character_identity(m)
        rows = c.execute("SELECT item_type,adena FROM item_scans WHERE character_key=? AND id IN (SELECT MAX(id) FROM item_scans WHERE character_key=? AND item_type IN ('인벤토리','일반창고') GROUP BY item_type)", (current_key, current_key)).fetchall()
        balances = {k: v for k, v in rows}
        inv = balances.get('인벤토리')
        if inv is None and m.get('list_adena') is not None:
            inv = m.get('list_adena')
        wh = balances.get('일반창고')
        total = (inv or 0) + (wh or 0) if inv is not None or wh is not None else None
        now = datetime.now().astimezone().isoformat(timespec='seconds')
        is_on = m.get('is_online')
        is_on_int = 1 if is_on is True else (0 if is_on is False else None)
        api_loc = (m.get('location') or '').strip()[:80]
        c.execute(
            """INSERT INTO progress_samples(
                captured_at, character_name, level, exp_total, exp_percent,
                inventory_adena, warehouse_adena, total_adena,
                server_name, guild_name, character_class, location,
                now_hp, max_hp, now_mp, max_mp, is_online, login_time, logout_time, character_key, character_id
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                now, m['character_name'], m['level'], m['exp_total'], m['exp_percent'],
                inv, wh, total,
                m.get('server_name', ''), m.get('guild_name', ''), m.get('character_class', ''), api_loc,
                m.get('now_hp'), m.get('max_hp'), m.get('now_mp'), m.get('max_mp'),
                is_on_int, m.get('login_time', ''), m.get('logout_time', ''),
                character_identity(m), m.get('character_id', ''),
            ),
        )
        char_key = character_identity(m)
        # 기존 버전에서 저장된 server:name 키/빈 키 표본을 현재 목록의 고유 character_id로 승격한다.
        if char_key and m.get('character_name'):
            c.execute(
                "UPDATE progress_samples SET character_key=?, character_id=COALESCE(NULLIF(character_id,''), ?) "
                "WHERE character_name=? AND (COALESCE(server_name,'')='' OR COALESCE(server_name,'')=?) AND (character_key='' OR character_key=?)",
                (char_key, m.get('character_id') or '', m.get('character_name'), m.get('server_name') or '',
                 f"server:{m.get('server_name') or ''}:{m.get('character_name')}"),
            )
            # 기존 버전의 character_key 없는 사냥 기록은 시작 시점 직전의 표본으로 소유 캐릭터를 확인해 연결한다.
            c.execute(
                "UPDATE hunt_sessions SET character_key=? WHERE character_key='' AND id IN ("
                "SELECT h.id FROM hunt_sessions h WHERE ("
                "SELECT p.character_key FROM progress_samples p WHERE p.captured_at<=h.started_at "
                "ORDER BY p.id DESC LIMIT 1)=?)",
                (char_key, char_key),
            )
        # 다른 캐릭터로 전환된 경우, 직전 캐릭터의 미종료 사냥 세션을 마지막 경험치 상승 시각 기준으로 자동 마감한다.
        if char_key:
            dangling_rows = c.execute(
                "SELECT id,started_at,last_gain_at,start_level,start_exp,start_percent,end_level,end_exp,end_percent "
                "FROM hunt_sessions WHERE ended_at IS NULL AND character_key != '' AND character_key != ?",
                (char_key,),
            ).fetchall()
            for drow in dangling_rows:
                close_iso = drow[2] or drow[1] or now
                end_dt = _parse_iso_dt(close_iso) or datetime.fromisoformat(now)
                start_dt = _parse_iso_dt(drow[1]) or end_dt
                duration = max(1, (end_dt - start_dt).total_seconds() / 60)
                gained = max(0, (drow[7] if drow[7] is not None else drow[4] or 0) - (drow[4] or 0))
                pg = (drow[8] - drow[5]) if drow[8] is not None and drow[5] is not None and drow[6] == drow[3] else None
                pph = (pg / (duration / 60)) if pg is not None else None
                c.execute(
                    "UPDATE hunt_sessions SET ended_at=?,duration_minutes=?,exp_gained=?,exp_per_hour=?,status='종료',percent_gained=?,percent_per_hour=? WHERE id=?",
                    (close_iso, duration, gained, gained / (duration / 60), pg, pph, drow[0]),
                )
        prev = c.execute("SELECT captured_at,level,exp_total,exp_percent FROM progress_samples WHERE character_key=? AND id < (SELECT MAX(id) FROM progress_samples WHERE character_key=?) ORDER BY id DESC LIMIT 1", (char_key, char_key)).fetchone()
        if prev and m['exp_total'] is not None and prev[2] is not None:
            delta = m['exp_total'] - prev[2]
            active = c.execute("SELECT id,started_at,last_gain_at,start_level,start_exp,start_percent,end_level,end_exp,end_percent,location,auto_location FROM hunt_sessions WHERE ended_at IS NULL AND character_key=? ORDER BY id DESC LIMIT 1", (char_key,)).fetchone()
            if delta > 0:
                if not active:
                    effective_loc = api_loc
                    reopened = False
                    orig_town_loc = ""
                    now_dt = _parse_iso_dt(now)
                    prev_dt = _parse_iso_dt(prev[0])
                    gap_mins = (now_dt - prev_dt).total_seconds() / 60 if (now_dt and prev_dt) else 10
                    if not api_loc or is_town_location(api_loc):
                        recent_loc = find_recent_hunt_location(c, prev[0], now, max_minutes=20, character_key=char_key)
                        if recent_loc:
                            orig_town_loc = api_loc if (api_loc and is_town_location(api_loc)) else ""
                            effective_loc = recent_loc
                            # 바로 20분 이내 같은 사냥터 세션이 종료됐었다면 경계 10분 경험치를 직전 사냥터와 자동 결합
                            last_closed = c.execute(
                                "SELECT id,started_at,ended_at,start_level,start_exp,start_percent,location,original_location FROM hunt_sessions "
                                "WHERE ended_at IS NOT NULL AND character_key=? AND COALESCE(editor_hidden, 0) = 0 ORDER BY id DESC LIMIT 1", (char_key,)
                            ).fetchone()
                            if last_closed and (last_closed[6] or '').strip() == recent_loc:
                                lc_end_dt = _parse_iso_dt(last_closed[2])
                                if prev_dt and lc_end_dt and abs((prev_dt - lc_end_dt).total_seconds()) <= 1200 and gap_mins <= 20:
                                    lc_start_dt = _parse_iso_dt(last_closed[1])
                                    mins = max(1, (now_dt - lc_start_dt).total_seconds() / 60) if (now_dt and lc_start_dt) else 10
                                    gained = max(0, m['exp_total'] - (last_closed[4] or prev[2]))
                                    pg = (m['exp_percent'] - last_closed[5]) if m['exp_percent'] is not None and last_closed[5] is not None and m['level'] == last_closed[3] else None
                                    pph = (pg / (mins / 60)) if pg is not None else None
                                    kept_orig = (last_closed[7] or '').strip() or orig_town_loc
                                    c.execute(
                                        "UPDATE hunt_sessions SET ended_at=NULL,last_gain_at=?,end_level=?,end_exp=?,exp_gained=?,duration_minutes=?,exp_per_hour=?,status='사냥 중',end_percent=?,percent_gained=?,percent_per_hour=?,original_location=? WHERE id=?",
                                        (now, m['level'], m['exp_total'], gained, mins, gained / (mins / 60), m['exp_percent'], pg, pph, kept_orig, last_closed[0]),
                                    )
                                    reopened = True
                    elif api_loc and not is_town_location(api_loc) and gap_mins <= 20:
                        # 직전 종료된 세션이 20분 이내 짧은 마을 경계(<=20분)였다면 새 사냥터에 자동 결합
                        last_closed = c.execute(
                            "SELECT id,started_at,ended_at,start_level,start_exp,start_percent,location,duration_minutes FROM hunt_sessions "
                            "WHERE ended_at IS NOT NULL AND character_key=? AND COALESCE(editor_hidden, 0) = 0 ORDER BY id DESC LIMIT 1", (char_key,)
                        ).fetchone()
                        if last_closed and is_town_location(last_closed[6] or '') and float(last_closed[7] or 0) <= 20:
                            lc_end_dt = _parse_iso_dt(last_closed[2])
                            if prev_dt and lc_end_dt and abs((prev_dt - lc_end_dt).total_seconds()) <= 1200:
                                lc_start_dt = _parse_iso_dt(last_closed[1])
                                mins = max(1, (now_dt - lc_start_dt).total_seconds() / 60) if (now_dt and lc_start_dt) else 10
                                gained = max(0, m['exp_total'] - (last_closed[4] or prev[2]))
                                pg = (m['exp_percent'] - last_closed[5]) if m['exp_percent'] is not None and last_closed[5] is not None and m['level'] == last_closed[3] else None
                                pph = (pg / (mins / 60)) if pg is not None else None
                                c.execute(
                                    "UPDATE hunt_sessions SET ended_at=NULL,last_gain_at=?,end_level=?,end_exp=?,exp_gained=?,duration_minutes=?,exp_per_hour=?,status='사냥 중',location=?,auto_location=1,original_location=?,end_percent=?,percent_gained=?,percent_per_hour=? WHERE id=?",
                                    (now, m['level'], m['exp_total'], gained, mins, gained / (mins / 60), api_loc, (last_closed[6] or '').strip(), m['exp_percent'], pg, pph, last_closed[0]),
                                )
                                reopened = True
                    if not reopened:
                        # 샘플 공백이 20분을 초과한 경우 공백 전체를 사냥 시간으로 잡지 않고 10분으로 캡핑
                        if gap_mins > 20 and now_dt is not None:
                            effective_start_iso = (now_dt - timedelta(minutes=10)).isoformat(timespec="seconds")
                            initial_minutes = 10.0
                        else:
                            effective_start_iso = prev[0]
                            initial_minutes = max(1.0, gap_mins)
                        pg = (m['exp_percent'] - prev[3]) if m['exp_percent'] is not None and prev[3] is not None and m['level'] == prev[1] else None
                        pph = (pg / (initial_minutes / 60)) if pg is not None else None
                        auto_loc_flag = 1 if effective_loc else 0
                        c.execute(
                            "INSERT INTO hunt_sessions(started_at,last_gain_at,start_level,end_level,start_exp,end_exp,exp_gained,duration_minutes,exp_per_hour,status,location,auto_location,original_location,start_percent,end_percent,percent_gained,percent_per_hour,character_key) VALUES(?,?,?,?,?,?,?,?,?,'사냥 중',?,?,?,?,?,?,?,?)",
                            (effective_start_iso, now, prev[1], m['level'], prev[2], m['exp_total'], delta, initial_minutes, delta / (initial_minutes / 60), effective_loc, auto_loc_flag, orig_town_loc, prev[3], m['exp_percent'], pg, pph, char_key),
                        )
                else:
                    start_dt = datetime.fromisoformat(active[1])
                    gain_dt = datetime.fromisoformat(now)
                    mins = max(1, (gain_dt - start_dt).total_seconds() / 60)
                    gained = max(0, m['exp_total'] - (active[4] or prev[2]))
                    pg = (m['exp_percent'] - active[5]) if m['exp_percent'] is not None and active[5] is not None and m['level'] == active[3] else None
                    pph = (pg / (mins / 60)) if pg is not None else None
                    cur_loc = (active[9] or '').strip()
                    cur_auto = int(active[10] or 0)
                    merged_orig = None
                    if cur_loc and not is_town_location(cur_loc):
                        # 이미 사냥터가 기록된 상태에서 경험치가 올랐다면 마을 스냅샷(잠시 귀환)으로 덮어쓰지 않음
                        if api_loc and not is_town_location(api_loc) and cur_auto == 1:
                            next_loc, next_auto = api_loc, 1
                        else:
                            next_loc, next_auto = cur_loc, cur_auto
                    elif api_loc and not is_town_location(api_loc) and (not cur_loc or cur_auto == 1):
                        if cur_loc and is_town_location(cur_loc):
                            merged_orig = cur_loc
                        next_loc, next_auto = api_loc, 1
                    elif (not api_loc or is_town_location(api_loc)) and (not cur_loc or cur_auto == 1):
                        recent_loc = find_recent_hunt_location(c, active[1], now, max_minutes=20, character_key=char_key)
                        if recent_loc:
                            if api_loc and is_town_location(api_loc):
                                merged_orig = api_loc
                            next_loc, next_auto = recent_loc, 1
                        else:
                            next_loc, next_auto = (api_loc or cur_loc), (1 if (api_loc or cur_loc) else cur_auto)
                    else:
                        next_loc, next_auto = cur_loc, cur_auto
                    c.execute(
                        "UPDATE hunt_sessions SET last_gain_at=?,end_level=?,end_exp=?,exp_gained=?,duration_minutes=?,exp_per_hour=?,status='사냥 중',location=?,auto_location=?,original_location=COALESCE(NULLIF(original_location,''), ?),end_percent=?,percent_gained=?,percent_per_hour=? WHERE id=?",
                        (now, m['level'], m['exp_total'], gained, mins, gained / (mins / 60), next_loc, next_auto, merged_orig or '', m['exp_percent'], pg, pph, active[0]),
                    )
            else:
                if active:
                    # 다음 10분 확인에서 경험치가 늘지 않았으면 마지막 상승 시각(last_gain_at) 기준으로 종료 확정 (마을 휴식·공백 시간 미포함)
                    close_iso = active[2] or now
                    end_dt = _parse_iso_dt(close_iso) or datetime.fromisoformat(now)
                    start_dt = _parse_iso_dt(active[1]) or end_dt
                    duration = max(1, (end_dt - start_dt).total_seconds() / 60)
                    gained = max(0, (active[7] if active[7] is not None else active[6] if active[6] is not None else active[4] or 0) - (active[4] or 0))
                    pg = (active[8] - active[5]) if active[8] is not None and active[5] is not None and active[6] == active[3] else None
                    pph = (pg / (duration / 60)) if pg is not None else None
                    c.execute("UPDATE hunt_sessions SET ended_at=?,duration_minutes=?,exp_gained=?,exp_per_hour=?,status='종료',percent_gained=?,percent_per_hour=? WHERE id=?",
                              (close_iso, duration, gained, gained / (duration / 60), pg, pph, active[0]))
    notify_dashboard_data_changed(analytics=True)


def _find_consumed_enchant_scroll(prev_items, cur_items):
    """공백을 제거한 정규화 비교로 무기/갑옷/방어구 마법 주문서 소모를 감지한다."""
    import re
    scroll_patterns = (
        '축복받은무기마법주문서', '축복받은갑옷마법주문서', '축복받은방어구마법주문서',
        '축복무기마법주문서', '축복갑옷마법주문서', '축복방어구마법주문서',
        '저주받은무기마법주문서', '저주받은갑옷마법주문서', '저주받은방어구마법주문서',
        '무기마법주문서', '갑옷마법주문서', '방어구마법주문서',
    )
    def norm_name(s):
        return re.sub(r'\s+', '', str(s or ''))
    prev_by_norm = {}
    cur_by_norm = {}
    for k, v in (prev_items or {}).items():
        nk = norm_name(k)
        prev_by_norm[nk] = prev_by_norm.get(nk, 0) + int(v or 0)
    for k, v in (cur_items or {}).items():
        nk = norm_name(k)
        cur_by_norm[nk] = cur_by_norm.get(nk, 0) + int(v or 0)
    for nk, p_qty in prev_by_norm.items():
        if any(pat in nk for pat in scroll_patterns) or re.search(r'(무기|갑옷|방어구).*마법.*주문서', nk):
            c_qty = cur_by_norm.get(nk, 0)
            if c_qty < p_qty:
                # 원본 표기 우선 반환
                orig = next((str(k) for k in (prev_items or {}) if norm_name(k) == nk), nk)
                return orig
    return None


def detect_enchant_events(prev_items, cur_items, prev_equip=None, cur_equip=None):
    """주문서 소모 및 장비 +N 상승/소멸 변화 감지 → 이벤트 리스트 반환."""
    import re
    consumed_scroll = _find_consumed_enchant_scroll(prev_items, cur_items)

    def extract_eq(items_source):
        eq = {}
        if isinstance(items_source, dict):
            iterable = items_source.items()
        elif isinstance(items_source, list):
            iterable = [
                (
                    (it.get('name') if isinstance(it, dict) else str(it)),
                    (it.get('quantity', 1) if isinstance(it, dict) else 1),
                )
                for it in items_source
                if it
            ]
        else:
            iterable = []
        for raw_name, qty in iterable:
            name = re.sub(r'\s+', ' ', str(raw_name or '')).strip()
            m = re.match(r'^\+(\d+)\s+(.+)$', name)
            if m:
                key = (m.group(2).strip(), int(m.group(1)))
                eq[key] = eq.get(key, 0) + int(qty or 1)
        return eq

    # 인벤+창고 합산 및 착용 장비 목록을 함께 비교한다
    prev_eq = extract_eq(prev_items)
    cur_eq = extract_eq(cur_items)
    if prev_equip is not None and cur_equip is not None:
        for k, v in extract_eq(prev_equip).items():
            prev_eq[k] = prev_eq.get(k, 0) + v
        for k, v in extract_eq(cur_equip).items():
            cur_eq[k] = cur_eq.get(k, 0) + v

    events = []

    # 1) 성공: 동일 장비명에서 +N 감소 & +(N+k) 증가 (축복 주문서 +1~+3 상승 포함)
    for (base, lvl), cur_qty in cur_eq.items():
        prev_qty = prev_eq.get((base, lvl), 0)
        if cur_qty > prev_qty and lvl > 0:
            lower_levels = sorted(
                [l for (b, l), pq in prev_eq.items() if b == base and l < lvl and pq > cur_eq.get((b, l), 0)],
                reverse=True,
            )
            if lower_levels:
                prev_lvl = lower_levels[0]
                events.append({
                    'item_name': f'+{lvl} {base}',
                    'scroll_name': consumed_scroll or '장비 수치 상승 감지',
                    'before_level': prev_lvl,
                    'after_level': lvl,
                    'result': 'success',
                })
                return events

    # 2) 실패: 주문서가 소모되었고 +N 장비가 상위 등급 없이 사라짐
    if consumed_scroll:
        for (base, lvl), prev_qty in prev_eq.items():
            cur_qty = cur_eq.get((base, lvl), 0)
            if cur_qty < prev_qty:
                has_higher = any(
                    b == base and l > lvl and cur_eq.get((b, l), 0) > prev_eq.get((b, l), 0)
                    for (b, l) in cur_eq.keys()
                )
                if not has_higher:
                    events.append({
                        'item_name': f'+{lvl} {base}',
                        'scroll_name': consumed_scroll,
                        'before_level': lvl,
                        'after_level': None,
                        'result': 'fail',
                    })
                    return events

    return []


def record_item_totals(character_info=None):
    info = character_info or {}
    char_key = character_identity(info)
    if not char_key: return
    with db_connect() as c:
        rows = c.execute("SELECT item_type,items_json FROM item_scans WHERE character_key=? AND id IN (SELECT MAX(id) FROM item_scans WHERE character_key=? AND item_type IN ('인벤토리','일반창고') GROUP BY item_type)", (char_key, char_key)).fetchall()
        totals = {}
        for typ, raw in rows:
            try:
                for it in json.loads(raw):
                    clean = clean_item_entry(it.get('name'), it.get('quantity', 1))
                    if clean: totals[clean['name']] = totals.get(clean['name'], 0) + clean['quantity']
            except Exception: pass
        if not totals: return
        prev_row = c.execute("SELECT items_json FROM item_total_samples WHERE character_key=? ORDER BY id DESC LIMIT 1", (char_key,)).fetchone()
        prev_items = {}
        if prev_row:
            try: prev_items = json.loads(prev_row[0])
            except Exception: pass
        eq_rows = c.execute(
            "SELECT snapshot_json FROM equip_snapshots_history WHERE character_key=? ORDER BY id DESC LIMIT 2",
            (char_key,),
        ).fetchall()
        cur_equip = None
        prev_equip = None
        if len(eq_rows) >= 2:
            try:
                cur_equip = json.loads(eq_rows[0][0])
                prev_equip = json.loads(eq_rows[1][0])
            except Exception:
                cur_equip = prev_equip = None
        now = datetime.now().astimezone().isoformat(timespec='seconds')
        c.execute("INSERT INTO item_total_samples(captured_at,items_json,character_key,character_name,server_name) VALUES(?,?,?,?,?)",
                  (now, json.dumps(totals, ensure_ascii=False), char_key, info.get('character_name') or '', info.get('server_name') or ''))
        if prev_items:
            try:
                events = detect_enchant_events(prev_items, totals, prev_equip=prev_equip, cur_equip=cur_equip)
                if events:
                    for ev in events:
                        c.execute("INSERT OR IGNORE INTO enchant_events(character_name,account_label,item_name,scroll_name,before_level,after_level,result,detected_at,character_key,server_name) VALUES(?,?,?,?,?,?,?,?,?,?)",
                                  (info.get('character_name') or '', ACCOUNT_LABEL, ev['item_name'], ev['scroll_name'], ev['before_level'], ev['after_level'], ev['result'], now, char_key, info.get('server_name') or ''))
                        print(f"[인챈트 감지] {ev['result'].upper()}: {ev['item_name']} (주문서: {ev['scroll_name']})")
            except Exception as e: print(f"[인챈트 감지 오류] {type(e).__name__}: {e}")
    notify_dashboard_data_changed(analytics=True)


def _list_tracked_characters(c, latest_key=""):
    """이 계정 DB에 progress_samples가 실제로 누적된 모든 캐릭터 목록을 최신순으로 반환."""
    try:
        rows = c.execute(
            """SELECT p.character_key, p.character_id, p.character_name, p.server_name,
                      p.character_class, p.level, p.exp_percent, p.total_adena,
                      p.location, p.is_online, p.captured_at, g.sample_count
               FROM progress_samples p
               JOIN (
                   SELECT character_key, MAX(id) AS max_id, COUNT(*) AS sample_count
                   FROM progress_samples
                   WHERE COALESCE(character_key, '') != '' AND COALESCE(character_name, '') != ''
                   GROUP BY character_key
               ) g ON p.id = g.max_id
               ORDER BY p.id DESC"""
        ).fetchall()
    except Exception:
        return []
    out = []
    for r in rows:
        ck = r["character_key"] or ""
        out.append({
            "character_key": ck,
            "character_id": r["character_id"] or "",
            "character_name": r["character_name"] or "",
            "server_name": r["server_name"] or "",
            "character_class": r["character_class"] or "",
            "level": r["level"],
            "exp_percent": r["exp_percent"],
            "total_adena": r["total_adena"],
            "location": r["location"] or "",
            "is_online": r["is_online"],
            "last_captured_at": r["captured_at"] or "",
            "sample_count": int(r["sample_count"] or 0),
            "is_latest": bool(latest_key and ck == latest_key),
        })
    return out


def _lookup_extended_row(c, latest_row):
    """현재 선택된 캐릭터의 character_extended 행만 조회(타 캐릭터 스탯 혼입 방지)."""
    if not latest_row:
        return c.execute("SELECT * FROM character_extended ORDER BY rowid DESC LIMIT 1").fetchone()
    keys = latest_row.keys()
    cur_cid = (latest_row["character_id"] if "character_id" in keys else "") or ""
    cur_cname = (latest_row["character_name"] if "character_name" in keys else "") or ""
    erow = None
    if cur_cid:
        erow = c.execute(
            "SELECT * FROM character_extended WHERE character_id=? ORDER BY rowid DESC LIMIT 1",
            (cur_cid,),
        ).fetchone()
    if not erow and cur_cname:
        erow = c.execute(
            "SELECT * FROM character_extended WHERE character_name=? ORDER BY rowid DESC LIMIT 1",
            (cur_cname,),
        ).fetchone()
    # 캐릭터 이름이 확인됐는데 확장 정보가 아직 없으면(신규 생성/최초 전환) 다른 캐릭터 행을 빌려오지 않는다.
    if not erow and not cur_cname and not cur_cid:
        erow = c.execute("SELECT * FROM character_extended ORDER BY rowid DESC LIMIT 1").fetchone()
    return erow


def _resolve_target_latest(c, target_character_key=None):
    """(selected_latest_row, latest_overall_key) 반환."""
    newest = c.execute("SELECT * FROM progress_samples ORDER BY id DESC LIMIT 1").fetchone()
    newest_key = (newest["character_key"] if newest and "character_key" in newest.keys() else "") or ""
    req_key = str(target_character_key or "").strip()
    if req_key and req_key != newest_key:
        picked = c.execute(
            "SELECT * FROM progress_samples WHERE character_key=? ORDER BY id DESC LIMIT 1",
            (req_key,),
        ).fetchone()
        if picked is not None:
            return picked, newest_key
    return newest, newest_key


def analytics_payload(target_character_key=None):
    with db_connect(timeout=30) as c:
        c.row_factory=sqlite3.Row
        latest, latest_overall_key = _resolve_target_latest(c, target_character_key)
        tracked_characters = _list_tracked_characters(c, latest_overall_key)
        current_key = (latest["character_key"] if latest and "character_key" in latest.keys() else "") or ""
        if current_key:
            samples=[dict(x) for x in c.execute("SELECT * FROM progress_samples WHERE character_key=? ORDER BY id DESC LIMIT 12000", (current_key,)).fetchall()][::-1]
            sessions=[dict(x) for x in c.execute("SELECT * FROM hunt_sessions WHERE character_key=? ORDER BY id DESC LIMIT 100", (current_key,)).fetchall()]
            itemrows=c.execute("SELECT item_type,items_json FROM item_scans WHERE character_key=? AND id IN (SELECT MAX(id) FROM item_scans WHERE character_key=? GROUP BY item_type)", (current_key,current_key)).fetchall()
            itemhist=[dict(x) for x in c.execute("SELECT captured_at,items_json FROM item_total_samples WHERE character_key=? ORDER BY id DESC LIMIT 12000", (current_key,)).fetchall()][::-1]
        else:
            samples=[dict(x) for x in c.execute("SELECT * FROM progress_samples ORDER BY id DESC LIMIT 12000").fetchall()][::-1]
            sessions=[dict(x) for x in c.execute("SELECT * FROM hunt_sessions ORDER BY id DESC LIMIT 100").fetchall()]
            itemrows=c.execute("SELECT item_type,items_json FROM item_scans WHERE id IN (SELECT MAX(id) FROM item_scans GROUP BY item_type)").fetchall()
            itemhist=[dict(x) for x in c.execute("SELECT captured_at,items_json FROM item_total_samples ORDER BY id DESC LIMIT 12000").fetchall()][::-1]
    maps={}
    for typ,raw in itemrows:
        try:
            maps[typ]={}
            for x in json.loads(raw):
                clean=clean_item_entry(x.get('name'),x.get('quantity',1))
                if clean: maps[typ][clean['name']]=maps[typ].get(clean['name'],0)+clean['quantity']
        except Exception: pass
    combined={}
    for typ in ('인벤토리','일반창고'):
        for n,q in maps.get(typ,{}).items(): combined[n]=combined.get(n,0)+q
    # 최근 사냥 전후 인벤토리+창고 합산 비교
    deltas=[]; item_change_session=None
    if sessions and itemhist:
        h=sessions[0]
        try:
            start_dt=datetime.fromisoformat(h['started_at'])
            end_dt=datetime.fromisoformat(h['ended_at']) if h.get('ended_at') else datetime.now().astimezone()
            before=[x for x in itemhist if datetime.fromisoformat(x['captured_at']) <= start_dt]
            after=[x for x in itemhist if start_dt <= datetime.fromisoformat(x['captured_at']) <= end_dt]
            base=before[-1] if before else (itemhist[0] if itemhist else None)
            finish=after[-1] if after else None
            if base and finish and base['captured_at'] != finish['captured_at']:
                old=json.loads(base['items_json']); cur=json.loads(finish['items_json'])
                old={clean_item_entry(k,v)['name']:v for k,v in old.items() if clean_item_entry(k,v)}
                cur={clean_item_entry(k,v)['name']:v for k,v in cur.items() if clean_item_entry(k,v)}
                for n in sorted(set(cur)|set(old)):
                    if n == '말하는 두루마리':
                        continue  # 보유 목록에는 표시하되 사냥 증감 비교에서는 제외
                    d=int(cur.get(n,0))-int(old.get(n,0))
                    if d: deltas.append({'name':n,'delta':d,'quantity':cur.get(n,0)})
                item_change_session={'id':h['id'],'level':h.get('start_level'),'location':h.get('location') or '사냥터 미입력','start':h['started_at'],'end':h.get('ended_at'),'partial_baseline':not bool(before)}
        except Exception: pass
    # 각 사냥 세션의 아데나 획득량/시간당 페이스를 progress_samples에서 추정
    for h in sessions:
        try:
            hs=datetime.fromisoformat(h['started_at'])
            he=datetime.fromisoformat(h['ended_at']) if h.get('ended_at') else datetime.now().astimezone()
            span=[x for x in samples if x.get('total_adena') is not None and hs <= datetime.fromisoformat(x['captured_at']) <= he]
            if len(span) >= 2:
                gained=int(span[-1]['total_adena'])-int(span[0]['total_adena'])
                hours=max((he-hs).total_seconds()/3600, 1/3600)
                h['adena_gained']=gained; h['adena_per_hour']=gained/hours
            else:
                h['adena_gained']=None; h['adena_per_hour']=None
            h['duration_minutes']=h.get('duration_minutes') or max((he-hs).total_seconds()/60,0)
        except Exception:
            h['adena_gained']=None; h['adena_per_hour']=None
    groups={}
    for h in sessions:
        loc_clean = (h.get('location') or '').strip()
        if not loc_clean or h.get('start_level') is None or is_town_location(loc_clean): continue
        key=f"{h['start_level']}|{loc_clean}"
        g=groups.setdefault(key, {'level':h['start_level'],'location':h['location'].strip(),'sessions':0,'exp_gained':0,'exp_rates':[],'percent_rates':[],'records':[],'has_edited':False})
        g['sessions']+=1; g['exp_gained']+=int(h.get('exp_gained') or 0); g['records'].append({k:h.get(k) for k in ('id','started_at','ended_at','start_level','end_level','start_percent','end_percent','percent_gained','percent_per_hour','exp_gained','exp_per_hour','duration_minutes','adena_gained','adena_per_hour','status','location','location_edited','original_location')})
        if h.get('location_edited'): g['has_edited']=True
        if h.get('exp_per_hour') is not None: g['exp_rates'].append(float(h['exp_per_hour']))
        if h.get('percent_per_hour') is not None: g['percent_rates'].append(float(h['percent_per_hour']))
    for g in groups.values():
        vals=g.pop('exp_rates'); pvals=g.pop('percent_rates')
        g['avg_exp_per_hour']=sum(vals)/len(vals) if vals else None
        g['avg_percent_per_hour']=sum(pvals)/len(pvals) if pvals else None
    # Candle OHLC is built client-side from the five-minute source samples.
    # Ledger events: merge progress and inventory snapshots captured within 3 seconds.
    events=[]
    prev=None
    for x in samples:
        row={'time':x['captured_at'],'level':x.get('level'),'percent':x.get('exp_percent'),'exp_total':x.get('exp_total'),
             'exp_delta':None,'exp_percent_delta':None,'adena_total':x.get('total_adena'),'adena_delta':None,'items':[]}
        if prev:
            if x.get('exp_total') is not None and prev.get('exp_total') is not None: row['exp_delta']=int(x['exp_total'])-int(prev['exp_total'])
            if x.get('exp_percent') is not None and prev.get('exp_percent') is not None and x.get('level') == prev.get('level'): row['exp_percent_delta']=float(x['exp_percent'])-float(prev['exp_percent'])
            if x.get('total_adena') is not None and prev.get('total_adena') is not None: row['adena_delta']=int(x['total_adena'])-int(prev['total_adena'])
        events.append(row); prev=x
    iprev={}
    for x in itemhist:
        try:
            cur={}
            raw=json.loads(x['items_json'])
            for n,q in raw.items():
                clean=clean_item_entry(n,q)
                if clean and clean['name'] != '말하는 두루마리':
                    cur[clean['name']]=cur.get(clean['name'],0)+clean['quantity']
        except Exception: continue
        diff=[]
        if iprev:
            for n in sorted(set(cur)|set(iprev)):
                d=cur.get(n,0)-iprev.get(n,0)
                if d: diff.append({'name':n,'delta':d})
        if diff: events.append({'time':x['captured_at'],'items':diff,'level':None,'percent':None,'exp_total':None,'exp_delta':None,'exp_percent_delta':None,'adena_total':None,'adena_delta':None})
        iprev=cur
    events.sort(key=lambda x:x['time'])
    merged=[]
    for ev in events:
        try: dt=datetime.fromisoformat(ev['time'])
        except Exception: dt=None
        if merged and dt:
            try: lastdt=datetime.fromisoformat(merged[-1]['time_end'])
            except Exception: lastdt=None
        else: lastdt=None
        if merged and dt and lastdt and abs((dt-lastdt).total_seconds()) <= 15:
            m=merged[-1]; m['time_end']=ev['time']
            for k in ('level','percent','exp_total','adena_total'):
                if ev.get(k) is not None: m[k]=ev[k]
            for k in ('exp_delta','exp_percent_delta','adena_delta'):
                if ev.get(k) is not None: m[k]=(m.get(k) or 0)+ev[k]
            accum={z['name']:z['delta'] for z in m.get('items',[])}
            for z in ev.get('items',[]): accum[z['name']]=accum.get(z['name'],0)+z['delta']
            m['items']=[{'name':n,'delta':d} for n,d in sorted(accum.items()) if d]
        else:
            cp=dict(ev); cp['time_start']=ev['time']; cp['time_end']=ev['time']; merged.append(cp)
    ledger=list(reversed(merged))
    extended_row = None
    sub_chars = []
    enchant_events = []
    network_signals = {"unread_notifications": None, "captcha_required": False, "captcha_checked_at": ""}
    sub_chars_raw = []
    try:
        raw_subs = _read_sub_characters_with_backfill()
        sub_chars = _filter_sub_characters(raw_subs)
        sub_chars_raw = _annotate_raw_sub_characters(raw_subs, sub_chars)
    except Exception as e:
        diag_log_throttled("analytics_sub_only_full", f"analytics_payload 부캐 목록 조회 실패: {e!r}")
    try:
        with db_connect(timeout=5) as c:
            c.row_factory = sqlite3.Row
            cur_cname_full = (latest["character_name"] if latest and "character_name" in latest.keys() else "") or ""
            erow = _lookup_extended_row(c, latest)
            if erow:
                extended_row = dict(erow)
                stat_cols = (
                    "stat_str", "stat_dex", "stat_int", "stat_con", "stat_wis", "stat_cha",
                    "ac", "mr", "pk_count", "align", "align_point", "lawful", "weight",
                )
                if any(extended_row.get(k) is None or extended_row.get(k) == "" for k in stat_cols):
                    hist_rows = c.execute(
                        "SELECT stat_str, stat_dex, stat_int, stat_con, stat_wis, stat_cha, "
                        "ac, mr, pk_count, align, align_point, lawful, weight "
                        "FROM character_extended WHERE character_name=? ORDER BY rowid DESC LIMIT 10",
                        (extended_row.get("character_name") or cur_cname_full,),
                    ).fetchall()
                    for hr in hist_rows:
                        for k in stat_cols:
                            if (extended_row.get(k) is None or extended_row.get(k) == "") and hr[k] is not None and hr[k] != "":
                                extended_row[k] = hr[k]
            eq_sql = (
                "SELECT character_name, item_name, scroll_name, before_level, after_level, result, detected_at "
                "FROM enchant_events "
            )
            if current_key:
                enchant_events = [
                    dict(r) for r in c.execute(
                        eq_sql + "WHERE character_key=? ORDER BY id DESC LIMIT 30", (current_key,)
                    ).fetchall()
                ]
            else:
                enchant_events = [
                    dict(r) for r in c.execute(eq_sql + "ORDER BY id DESC LIMIT 30").fetchall()
                ]
            network_signals = latest_network_signals(c)
    except Exception as e:
        diag_log_throttled("analytics_sub_full", f"analytics_payload 확장정보/인챈트/신호 조회 실패: {e!r}")
    latest_dict = dict(latest) if latest else None
    char_summary = _build_character_summary(latest_dict, extended_row)
    annotate_hunt_sessions_editability(sessions, samples)
    return {'samples':samples,'sessions':sessions,'hunt_groups':list(groups.values()),'latest':latest_dict,
            'items':combined,'item_changes':deltas,'item_change_session':item_change_session,'ledger':ledger[:1200],
            'extended':extended_row,'sub_characters':sub_chars,'sub_characters_raw':sub_chars_raw,'character_summary':char_summary,
            'tracked_characters':tracked_characters,'active_character_key':current_key,'latest_character_key':latest_overall_key,
            'enchant_events':enchant_events,'network_signals':network_signals}




def merge_nearby_ledger_rows(rows, window_seconds=15):
    """Combine progress samples captured within one short collection burst, preserving summed deltas."""
    merged = []
    for row in rows:
        current = dict(row)
        stamp = current.get("time_end") or current.get("time")
        previous_stamp = (merged[-1].get("time_end") or merged[-1].get("time")) if merged else None
        close = False
        if previous_stamp and stamp:
            try:
                close = abs((datetime.fromisoformat(stamp) - datetime.fromisoformat(previous_stamp)).total_seconds()) <= window_seconds
            except Exception:
                close = False
        if close:
            target = merged[-1]
            target["time_end"] = stamp
            target["time"] = stamp
            for key in ("level", "percent", "exp_total", "adena_total"):
                if current.get(key) is not None:
                    target[key] = current[key]
            for key in ("exp_delta", "exp_percent_delta", "adena_delta"):
                if current.get(key) is not None:
                    target[key] = (target.get(key) or 0) + current[key]
        else:
            current.setdefault("time_start", current.get("time"))
            current.setdefault("time_end", current.get("time"))
            merged.append(current)
    return merged


def fast_hunt_groups(sessions):
    groups = {}
    for h in sessions:
        location = (h.get('location') or '').strip()
        if not location or h.get('start_level') is None or is_town_location(location):
            continue
        key = f"{h['start_level']}|{location}"
        g = groups.setdefault(key, {'level': h['start_level'], 'location': location, 'sessions': 0,
                                    'exp_gained': 0, 'exp_rates': [], 'percent_rates': [], 'has_edited': False})
        g['sessions'] += 1
        g['exp_gained'] += int(h.get('exp_gained') or 0)
        if h.get('location_edited'): g['has_edited'] = True
        if h.get('exp_per_hour') is not None: g['exp_rates'].append(float(h.get('exp_per_hour')))
        if h.get('percent_per_hour') is not None: g['percent_rates'].append(float(h.get('percent_per_hour')))
    out = []
    for g in groups.values():
        exp_rates = g.pop('exp_rates'); pct_rates = g.pop('percent_rates')
        g['avg_exp_per_hour'] = sum(exp_rates)/len(exp_rates) if exp_rates else None
        g['avg_percent_per_hour'] = sum(pct_rates)/len(pct_rates) if pct_rates else None
        out.append(g)
    return out


# 부캐 연동 기준: 레벨 10 이상 이거나 아데나 1,000 이상, 대표 포함 최대 10캐릭
SUB_MIN_LEVEL = 10
SUB_MIN_ADENA = 1000
SUB_MAX_CHARACTERS = 10


def _row_int(value):
    try:
        return int(value) if value is not None else None
    except Exception:
        return None


def _sub_meets_criteria(row, min_level=SUB_MIN_LEVEL, min_adena=SUB_MIN_ADENA):
    """레벨 >= min_level 이거나 아데나 >= min_adena 이면 연동 대상."""
    lv = _row_int(row.get("level"))
    adena = _row_int(row.get("adena"))
    return (lv is not None and lv >= min_level) or (adena is not None and adena >= min_adena)


def _filter_sub_characters(rows, min_level=SUB_MIN_LEVEL, limit=SUB_MAX_CHARACTERS, min_adena=SUB_MIN_ADENA):
    """로컬 SQLite 전체 보관은 유지하되, 대시보드/동기화 노출은 (Lv10+ 또는 아데나 1,000+) 최대 10캐릭으로 제한."""
    eligible = [r for r in (rows or []) if _sub_meets_criteria(r, min_level, min_adena)]
    eligible.sort(
        key=lambda r: (
            -(1 if r.get("is_active") else 0),
            -(int(r.get("level") or 0)),
            -(int(r.get("adena") or 0)),
            str(r.get("character_name") or ""),
        )
    )
    return eligible[:limit]


def _annotate_raw_sub_characters(raw_rows, filtered_rows, min_level=SUB_MIN_LEVEL, min_adena=SUB_MIN_ADENA, limit=SUB_MAX_CHARACTERS):
    """PC 대시보드 진단용: 수집된 전체 캐릭터와 필터링 사유를 함께 반환."""
    def _key(r):
        return r.get("character_key") or r.get("character_id") or f"{r.get('server_name') or ''}:{r.get('character_name') or ''}"

    included_keys = {_key(r) for r in (filtered_rows or [])}
    annotated = []
    for r in (raw_rows or []):
        item = dict(r)
        lv_num = _row_int(r.get("level"))
        if _key(r) in included_keys:
            item["sync_included"] = True
            if r.get("is_active"):
                item["filter_reason"] = "대표 (연동 포함)"
            elif lv_num is not None and lv_num >= min_level:
                item["filter_reason"] = "정상 연동"
            else:
                item["filter_reason"] = f"정상 연동 (아데나 {min_adena:,} 이상)"
        elif not _sub_meets_criteria(r, min_level, min_adena):
            item["sync_included"] = False
            item["filter_reason"] = f"Lv.{min_level} 미만 · 아데나 {min_adena:,} 미만 제외"
        else:
            item["sync_included"] = False
            item["filter_reason"] = f"{limit}캐릭 초과 제외"
        annotated.append(item)
    return annotated


def latest_network_signals(c):
    """network_json에서 최신 PLAYNC 알림 개수(/common/count.json)와 캡차 상태(/captcha/info)를 추출."""
    signals = {
        "unread_notifications": None,
        "notifications_checked_at": "",
        "captcha_required": False,
        "captcha_status": "",
        "captcha_checked_at": "",
    }
    try:
        noti_row = c.execute(
            "SELECT captured_at, body FROM network_json WHERE host_path LIKE '%/api/common/count.json%' ORDER BY id DESC LIMIT 1"
        ).fetchone()
        if noti_row:
            signals["notifications_checked_at"] = noti_row[0] or ""
            try:
                nb = json.loads(noti_row[1] or "{}")
                if isinstance(nb, dict):
                    for key in ("count", "unreadCount", "notiCount", "totalCount", "gnbNotiCount", "unread"):
                        val = nb.get(key)
                        if isinstance(val, (int, float)) and not isinstance(val, bool):
                            signals["unread_notifications"] = int(val)
                            break
                    if signals["unread_notifications"] is None:
                        data_node = nb.get("data") if isinstance(nb.get("data"), dict) else nb.get("result")
                        if isinstance(data_node, dict):
                            for key in ("count", "unreadCount", "notiCount", "totalCount", "unread"):
                                val = data_node.get(key)
                                if isinstance(val, (int, float)) and not isinstance(val, bool):
                                    signals["unread_notifications"] = int(val)
                                    break
            except Exception:
                pass
    except Exception:
        pass
    try:
        cap_row = c.execute(
            "SELECT captured_at, body FROM network_json WHERE host_path LIKE '%captcha%' ORDER BY id DESC LIMIT 1"
        ).fetchone()
        if cap_row:
            signals["captcha_checked_at"] = cap_row[0] or ""
            try:
                cb = json.loads(cap_row[1] or "{}")
                if isinstance(cb, dict):
                    need = False
                    for key in ("required", "isRequired", "needCaptcha", "captchaRequired", "enabled", "need"):
                        if key in cb and isinstance(cb[key], bool):
                            need = cb[key]
                            break
                    data_node = cb.get("data") if isinstance(cb.get("data"), dict) else {}
                    if not need and data_node:
                        for key in ("required", "isRequired", "needCaptcha", "captchaRequired"):
                            if isinstance(data_node.get(key), bool) and data_node.get(key):
                                need = True
                                break
                    st_val = str(cb.get("status") or cb.get("captchaType") or data_node.get("status") or "").strip()
                    if st_val.upper() in ("REQUIRED", "ACTIVE", "NEED_CAPTCHA", "CHALLENGE"):
                        need = True
                    signals["captcha_required"] = bool(need)
                    signals["captcha_status"] = st_val
            except Exception:
                pass
    except Exception:
        pass
    return signals


def _build_character_summary(latest_dict, extended_dict):
    if not latest_dict and not extended_dict:
        return None
    l_dict = latest_dict or {}
    e_dict = extended_dict or {}
    return {
        "character_id": e_dict.get("character_id") or "",
        "character_name": l_dict.get("character_name") or e_dict.get("character_name") or "",
        "server_name": l_dict.get("server_name") or e_dict.get("server_name") or "",
        "guild_name": l_dict.get("guild_name") or e_dict.get("guild_name") or "",
        "party_name": e_dict.get("party_name") or "",
        "character_class": l_dict.get("character_class") or e_dict.get("character_class") or "",
        "character_created_at": e_dict.get("character_created_at") or "",
        "gender_name": e_dict.get("gender_name") or "",
        "location": l_dict.get("location") or e_dict.get("location") or "",
        "level": l_dict.get("level"),
        "exp_total": l_dict.get("exp_total"),
        "exp_percent": l_dict.get("exp_percent"),
        "now_hp": l_dict.get("now_hp") if l_dict.get("now_hp") is not None else e_dict.get("now_hp"),
        "max_hp": l_dict.get("max_hp") if l_dict.get("max_hp") is not None else e_dict.get("max_hp"),
        "now_mp": l_dict.get("now_mp") if l_dict.get("now_mp") is not None else e_dict.get("now_mp"),
        "max_mp": l_dict.get("max_mp") if l_dict.get("max_mp") is not None else e_dict.get("max_mp"),
        "is_online": l_dict.get("is_online") if l_dict.get("is_online") is not None else e_dict.get("is_online"),
        "login_time": l_dict.get("login_time") or e_dict.get("login_time") or "",
        "logout_time": l_dict.get("logout_time") or e_dict.get("logout_time") or "",
        "align": e_dict.get("align") or "",
        "align_point": e_dict.get("align_point"),
        "lawful": e_dict.get("lawful"),
        "weight": e_dict.get("weight"),
        "pk_count": e_dict.get("pk_count"),
        "stat_str": e_dict.get("stat_str"),
        "stat_dex": e_dict.get("stat_dex"),
        "stat_int": e_dict.get("stat_int"),
        "stat_con": e_dict.get("stat_con"),
        "stat_wis": e_dict.get("stat_wis"),
        "stat_cha": e_dict.get("stat_cha"),
        "ac": e_dict.get("ac"),
        "mr": e_dict.get("mr"),
    }


def advanced_monitor_dashboard_summary():
    """Prefer the current representative character's UID-scoped stats; label legacy account-only data explicitly."""
    path = BASE / "advanced_monitor.sqlite3"
    day = datetime.now().astimezone().date().isoformat()
    empty = {
        "hp1": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
        "hp2": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
        "mp": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
        "pet": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
        "monster": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "max_count": 0, "sample_count": 0},
        "redblood": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "max_count": 0, "sample_count": 0},
    }
    character = None
    try:
        with db_connect(timeout=1) as game_db:
            game_db.row_factory = sqlite3.Row
            row = game_db.execute("SELECT character_id, character_name, server_name FROM progress_samples ORDER BY id DESC LIMIT 1").fetchone()
        if row and row["character_name"]:
            character = dict(row)
    except Exception:
        character = None
    try:
        if not path.exists():
            return {"available": False, "scope": "none", "account_label": ACCOUNT_LABEL, "summary_date": day, "stats": empty}
        def _has_nonzero_stats(st):
            if not isinstance(st, dict):
                return False
            for v in st.values():
                if not isinstance(v, dict):
                    continue
                if v.get("min_pct") is not None:
                    return True
                if int(v.get("sample_count") or 0) > 0 or int(v.get("alarm_count") or 0) > 0 or int(v.get("max_count") or 0) > 0:
                    return True
            return False

        def _slice_global_stats(global_st, acct_label):
            sliced = {k: dict(v) for k, v in empty.items()}
            if not isinstance(global_st, dict):
                return sliced
            allowed = ("hp2", "mp") if acct_label == "계정2" else ("hp1", "pet", "monster", "redblood")
            for k in allowed:
                incoming = global_st.get(k)
                if isinstance(incoming, dict) and k in sliced:
                    sliced[k].update({fk: incoming[fk] for fk in sliced[k] if fk in incoming})
            return sliced

        with sqlite3.connect(str(path), timeout=1) as conn:
            conn.row_factory = sqlite3.Row
            char_row = None
            if character:
                try:
                    from character_identity import character_uid
                    uid = character_uid(ACCOUNT_LABEL, character.get("server_name"), character.get("character_id"), character.get("character_name"))
                except Exception:
                    uid = ""
                if uid:
                    try:
                        char_row = conn.execute("SELECT stats_json, updated_at FROM monitor_character_daily_stats WHERE summary_date=? AND character_uid=?", (day, uid)).fetchone()
                    except sqlite3.Error:
                        char_row = None
                    if char_row:
                        char_stats = json.loads(char_row["stats_json"] or "{}") or empty
                        if _has_nonzero_stats(char_stats):
                            return {"available": True, "scope": "character", "account_label": ACCOUNT_LABEL,
                                    "character_name": character.get("character_name", ""), "server_name": character.get("server_name", ""),
                                    "summary_date": day, "updated_at": char_row["updated_at"], "stats": char_stats}
            try:
                acc_row = conn.execute("SELECT stats_json, updated_at FROM monitor_account_daily_stats WHERE summary_date=? AND account_label=?",
                                       (day, ACCOUNT_LABEL)).fetchone()
            except sqlite3.Error:
                acc_row = None
            if acc_row:
                acc_stats = json.loads(acc_row["stats_json"] or "{}") or empty
                if _has_nonzero_stats(acc_stats):
                    return {"available": True, "scope": "legacy_account", "account_label": ACCOUNT_LABEL,
                            "character_name": character.get("character_name", "") if character else "",
                            "summary_date": day, "updated_at": acc_row["updated_at"], "stats": acc_stats}
            try:
                global_row = conn.execute("SELECT stats_json, updated_at FROM monitor_daily_stats WHERE summary_date=?", (day,)).fetchone()
            except sqlite3.Error:
                global_row = None
            if global_row:
                global_stats = json.loads(global_row["stats_json"] or "{}") or empty
                sliced = _slice_global_stats(global_stats, ACCOUNT_LABEL)
                if _has_nonzero_stats(sliced):
                    return {"available": True, "scope": "global_sliced", "account_label": ACCOUNT_LABEL,
                            "character_name": character.get("character_name", "") if character else "",
                            "summary_date": day, "updated_at": global_row["updated_at"], "stats": sliced}
            if char_row:
                return {"available": True, "scope": "character", "account_label": ACCOUNT_LABEL,
                        "character_name": character.get("character_name", ""), "server_name": character.get("server_name", ""),
                        "summary_date": day, "updated_at": char_row["updated_at"], "stats": json.loads(char_row["stats_json"] or "{}") or empty}
            if acc_row:
                return {"available": True, "scope": "legacy_account", "account_label": ACCOUNT_LABEL,
                        "character_name": character.get("character_name", "") if character else "",
                        "summary_date": day, "updated_at": acc_row["updated_at"], "stats": json.loads(acc_row["stats_json"] or "{}") or empty}
        return {"available": False, "scope": "none", "account_label": ACCOUNT_LABEL, "summary_date": day, "stats": empty}
    except Exception as exc:
        return {"available": False, "scope": "error", "account_label": ACCOUNT_LABEL, "summary_date": day, "stats": empty, "error": type(exc).__name__}


def fast_analytics_payload(target_character_key=None):
    """Return dashboard essentials straight from indexed local tables; never wait for the heavy analytics worker."""
    with db_connect(timeout=3) as c:
        c.row_factory = sqlite3.Row
        latest_row, latest_overall_key = _resolve_target_latest(c, target_character_key)
        tracked_characters = _list_tracked_characters(c, latest_overall_key)
        current_character_key = (latest_row["character_key"] if latest_row and "character_key" in latest_row.keys() else "") or ""
        if current_character_key:
            samples = [dict(x) for x in c.execute(
                "SELECT * FROM progress_samples WHERE character_key=? ORDER BY id DESC LIMIT 12000",
                (current_character_key,),
            ).fetchall()][::-1]
            sessions = [dict(x) for x in c.execute(
                "SELECT * FROM hunt_sessions WHERE character_key=? ORDER BY id DESC LIMIT 100",
                (current_character_key,),
            ).fetchall()]
        else:
            samples = [dict(x) for x in c.execute(
                "SELECT * FROM progress_samples ORDER BY id DESC LIMIT 12000"
            ).fetchall()][::-1]
            sessions = [dict(x) for x in c.execute(
                "SELECT * FROM hunt_sessions ORDER BY id DESC LIMIT 100"
            ).fetchall()]
        compacted = []
        try:
            compacted = [dict(x) for x in c.execute(
                "SELECT summary_date AS captured_at, character_name, server_name, character_key, character_id, end_level AS level, end_exp AS exp_total, end_percent AS exp_percent, end_adena AS total_adena FROM progress_daily_summaries WHERE character_key=? AND server_name=? AND character_name=? ORDER BY summary_date",
                (current_character_key, (latest_row["server_name"] if latest_row else "") or "", (latest_row["character_name"] if latest_row else "") or ""),
            ).fetchall()]
        except sqlite3.OperationalError:
            compacted = []
        if compacted:
            samples = compacted + samples
            samples.sort(key=lambda x: str(x.get('captured_at') or ''))
    ledger = []
    prev = None
    for x in samples:
        row = {
            'time': x['captured_at'], 'time_start': x['captured_at'], 'time_end': x['captured_at'],
            'level': x.get('level'), 'percent': x.get('exp_percent'), 'exp_total': x.get('exp_total'),
            'exp_delta': None, 'exp_percent_delta': None, 'adena_total': x.get('total_adena'),
            'adena_delta': None, 'items': []
        }
        if prev is not None:
            if x.get('exp_total') is not None and prev.get('exp_total') is not None:
                row['exp_delta'] = int(x['exp_total']) - int(prev['exp_total'])
            if x.get('exp_percent') is not None and prev.get('exp_percent') is not None and x.get('level') == prev.get('level'):
                row['exp_percent_delta'] = float(x['exp_percent']) - float(prev['exp_percent'])
            if x.get('total_adena') is not None and prev.get('total_adena') is not None:
                row['adena_delta'] = int(x['total_adena']) - int(prev['total_adena'])
        ledger.append(row)
        prev = x
    # Enrich only with already-computed optional summaries; core charts and ledger never depend on them.
    with analytics_cache_lock:
        rich = analytics_cache.get('payload') or {}
    # v1: 최신 확장 정보 + 부캐 목록 (Lv10+ 또는 아데나 1,000+, 최대 10캐릭터) + 인챈트/신호
    extended = None
    sub_characters = []
    sub_characters_raw = []
    enchant_events = []
    network_signals = {"unread_notifications": None, "captcha_required": False, "captcha_checked_at": ""}
    # 부캐 목록은 확장정보/인챈트/신호 조회의 DB 오류와 무관하게 먼저, 독립적으로 읽는다.
    # (예전에는 character_extended 조회가 실패하면 같은 try 안의 부캐 조회까지 건너뛰어 부캐가 빈 목록이 됨)
    try:
        raw_subs = _read_sub_characters_with_backfill()
        sub_characters = _filter_sub_characters(raw_subs)
        sub_characters_raw = _annotate_raw_sub_characters(raw_subs, sub_characters)
    except Exception as e:
        diag_log_throttled("analytics_sub_only", f"fast_analytics_payload 부캐 목록 조회 실패: {e!r}")
    try:
        with db_connect(timeout=3) as c:
            c.row_factory = sqlite3.Row
            cur_cname = (latest_row["character_name"] if latest_row and "character_name" in latest_row.keys() else "") or ""
            row = _lookup_extended_row(c, latest_row)
            if row:
                extended = dict(row)
                stat_cols = (
                    "stat_str", "stat_dex", "stat_int", "stat_con", "stat_wis", "stat_cha",
                    "ac", "mr", "pk_count", "align", "align_point", "lawful", "weight",
                )
                if any(extended.get(k) is None or extended.get(k) == "" for k in stat_cols):
                    hist_rows = c.execute(
                        "SELECT stat_str, stat_dex, stat_int, stat_con, stat_wis, stat_cha, "
                        "ac, mr, pk_count, align, align_point, lawful, weight "
                        "FROM character_extended WHERE character_name=? ORDER BY rowid DESC LIMIT 10",
                        (extended.get("character_name") or cur_cname,),
                    ).fetchall()
                    for hr in hist_rows:
                        for k in stat_cols:
                            if (extended.get(k) is None or extended.get(k) == "") and hr[k] is not None and hr[k] != "":
                                extended[k] = hr[k]
            eq_sql = (
                "SELECT character_name, item_name, scroll_name, before_level, after_level, result, detected_at "
                "FROM enchant_events "
            )
            if current_character_key:
                enchant_events = [
                    dict(r) for r in c.execute(
                        eq_sql + "WHERE character_key=? ORDER BY id DESC LIMIT 30", (current_character_key,)
                    ).fetchall()
                ]
            else:
                enchant_events = [
                    dict(r) for r in c.execute(eq_sql + "ORDER BY id DESC LIMIT 30").fetchall()
                ]
            network_signals = latest_network_signals(c)
    except Exception as e:
        diag_log_throttled("analytics_sub_fast", f"fast_analytics_payload 확장정보/인챈트/신호 조회 실패: {e!r}")
    heatmap = []
    equip_history = []
    equipment_events = []
    try:
        with db_connect(timeout=3) as c:
            hm_cname = (latest_row["character_name"] if latest_row and "character_name" in latest_row.keys() else "") or ""
            hm_srv = (latest_row["server_name"] if latest_row and "server_name" in latest_row.keys() else "") or ""
            if hm_cname:
                rows = c.execute(
                    "SELECT weekday, hour, SUM(exp_delta) AS exp, "
                    "SUM(adena_delta) AS adena, SUM(sample_count) AS cnt "
                    "FROM progress_heatmap WHERE character_name=? AND COALESCE(server_name,'')=? "
                    "GROUP BY weekday, hour",
                    (hm_cname, hm_srv),
                ).fetchall()
            else:
                rows = c.execute(
                    "SELECT weekday, hour, SUM(exp_delta) AS exp, "
                    "SUM(adena_delta) AS adena, SUM(sample_count) AS cnt "
                    "FROM progress_heatmap GROUP BY weekday, hour"
                ).fetchall()
            heatmap = [
                {"weekday": int(r[0]), "hour": int(r[1]),
                 "exp": float(r[2] or 0), "adena": int(r[3] or 0), "count": int(r[4] or 0)}
                for r in rows
            ]
    except Exception:
        pass
    try:
        with db_connect(timeout=3) as c:
            rows = c.execute(
                "SELECT snapshot_json, enhance_sum, captured_at "
                "FROM equip_snapshots_history WHERE character_key=? ORDER BY id DESC LIMIT 50",
                ((latest_row["character_key"] if latest_row and "character_key" in latest_row.keys() else "") or "",)
            ).fetchall()
            equip_history = [
                {"snapshot_json": r[0], "enhance_sum": int(r[1] or 0), "captured_at": r[2]}
                for r in reversed(rows)
            ]
            event_rows = c.execute(
                "SELECT event_type,item_name,previous_enchant,current_enchant,captured_at,detail "
                "FROM equipment_change_events WHERE character_key=? ORDER BY id DESC LIMIT 100",
                ((latest_row["character_key"] if latest_row and "character_key" in latest_row.keys() else "") or "",)
            ).fetchall()
            equipment_events = [
                {"event_type": r[0], "item_name": r[1], "previous_enchant": r[2],
                 "current_enchant": r[3], "captured_at": r[4], "detail": r[5]}
                for r in reversed(event_rows)
            ]
    except Exception:
        pass
    latest_dict = dict(latest_row) if latest_row else None
    character_summary = _build_character_summary(latest_dict, extended)
    annotate_hunt_sessions_editability(sessions, samples)
    rich_key = str((rich.get('latest') or {}).get('character_key') or '') if isinstance(rich, dict) else ''
    rich_matches = bool(rich and (not current_character_key or rich_key == current_character_key))
    return {
        'samples': samples, 'sessions': sessions,
        'hunt_groups': fast_hunt_groups(sessions),
        'latest': latest_dict,
        'items': rich.get('items', {}) if rich_matches else {},
        'item_changes': rich.get('item_changes', []) if rich_matches else [],
        'item_change_session': rich.get('item_change_session') if rich_matches else None,
        'ledger': list(reversed(merge_nearby_ledger_rows(ledger, 15)))[:1200],
        'extended': extended,
        'sub_characters': sub_characters,
        'sub_characters_raw': sub_characters_raw,
        'tracked_characters': tracked_characters,
        'active_character_key': current_character_key,
        'latest_character_key': latest_overall_key,
        'character_summary': character_summary,
        'heatmap': heatmap,
        'equip_history': equip_history, 'equipment_events': equipment_events,
        'enchant_events': enchant_events,
        'network_signals': network_signals,
        'advanced_monitor': advanced_monitor_dashboard_summary(),
        'fast_path': True
    }


def fast_items_payload(target_character_key=None):
    """Use the latest already-normalized scans; do not parse historical PLAYNC response JSON."""
    groups = {'인벤토리': [], '일반창고': [], '장비': []}
    adena = {'인벤토리': None, '일반창고': None}
    with db_connect(timeout=3) as c:
        c.row_factory = sqlite3.Row
        req_key = str(target_character_key or "").strip()
        if req_key:
            current_key = req_key
        else:
            latest = c.execute("SELECT character_key FROM progress_samples ORDER BY id DESC LIMIT 1").fetchone()
            current_key = (latest[0] if latest else "") or ""
        rows = c.execute(
            "SELECT s.item_type,s.items_json,s.adena FROM item_scans s "
            "JOIN (SELECT item_type,MAX(id) AS mid FROM item_scans WHERE character_key=? GROUP BY item_type) x "
            "ON s.item_type=x.item_type AND s.id=x.mid WHERE s.character_key=?", (current_key,current_key)
        ).fetchall() if current_key else c.execute(
            "SELECT s.item_type,s.items_json,s.adena FROM item_scans s JOIN (SELECT item_type,MAX(id) AS mid FROM item_scans GROUP BY item_type) x ON s.item_type=x.item_type AND s.id=x.mid"
        ).fetchall()
    for r in rows:
        typ = r['item_type']
        if typ not in groups:
            continue
        try:
            data = json.loads(r['items_json'])
            groups[typ] = [_strip_item_icons(it) for it in data] if isinstance(data, list) else []
        except Exception:
            groups[typ] = []
        if typ in adena:
            adena[typ] = r['adena']
    groups['장비'] = merge_swap_equipment(groups.get('장비', []), groups.get('인벤토리', []))
    groups['아데나'] = adena
    groups['character_key'] = current_key
    groups['fast_path'] = True
    return groups

def refresh_health_stats_loop():
    """Refresh slow table counts away from HTTP request threads; cached values serve dashboards instantly."""
    while not stop_event.is_set():
        try:
            with db_connect(timeout=3) as c:
                values = {
                    "snapshots": c.execute("SELECT COUNT(*) FROM snapshots").fetchone()[0],
                    "network_json": c.execute("SELECT COUNT(*) FROM network_json").fetchone()[0],
                    "progress_samples": c.execute("SELECT COUNT(*) FROM progress_samples").fetchone()[0],
                    "item_scans": c.execute("SELECT COUNT(*) FROM item_scans").fetchone()[0],
                    "item_total_samples": c.execute("SELECT COUNT(*) FROM item_total_samples").fetchone()[0],
                }
            with health_stats_lock:
                health_stats.update(values)
        except Exception:
            # Keep the last known counts; status/health must remain available during a brief DB write.
            pass
        stop_event.wait(60)


def analytics_fingerprint():
    """Only source tables that affect experience, adena, ledger and hunt summaries."""
    with db_connect(timeout=5) as c:
        vals=[]
        for table in ("progress_samples", "item_total_samples", "item_scans", "hunt_sessions"):
            row=c.execute(f"SELECT COALESCE(MAX(id),0) FROM {table}").fetchone()
            vals.append(int(row[0] or 0))
        return tuple(vals)


def items_fingerprint():
    """Inventory parsing has its own revision; network responses never invalidate analytics."""
    with db_connect(timeout=5) as c:
        vals=[]
        row=c.execute("SELECT COALESCE(MAX(id),0) FROM network_json").fetchone(); vals.append(int(row[0] or 0))
        row=c.execute("SELECT COALESCE(MAX(captured_at),'') FROM network_json").fetchone(); vals.append(str(row[0] or ''))
        row=c.execute("SELECT COALESCE(MAX(id),0) FROM item_scans").fetchone(); vals.append(int(row[0] or 0))
        return tuple(vals)


def build_items_payload(target_character_key=None):
    """Return the latest complete local item snapshots.

    automatic_inventory_scan stores the fully paginated result in item_scans.
    Prefer that completed snapshot over rebuilding from a rolling API-response
    window, which could silently lose early pages after a slow scan.
    """
    groups = {"인벤토리": [], "일반창고": [], "장비": []}
    adena = {"인벤토리": None, "일반창고": None}
    has_any_scans = False
    with db_connect(timeout=10) as c:
        c.row_factory = sqlite3.Row
        req_key = str(target_character_key or "").strip()
        if req_key:
            current_key = req_key
        else:
            latest = c.execute("SELECT character_key FROM progress_samples ORDER BY id DESC LIMIT 1").fetchone()
            current_key = (latest[0] if latest else "") or ""
        try:
            has_any_scans = bool(c.execute("SELECT 1 FROM item_scans LIMIT 1").fetchone())
        except Exception:
            has_any_scans = False
        rows = c.execute(
            "SELECT item_type, items_json, adena FROM item_scans "
            "WHERE character_key=? AND id IN (SELECT MAX(id) FROM item_scans WHERE character_key=? GROUP BY item_type)",
            (current_key, current_key)
        ).fetchall() if current_key else c.execute(
            "SELECT item_type,items_json,adena FROM item_scans WHERE id IN (SELECT MAX(id) FROM item_scans GROUP BY item_type)"
        ).fetchall()
    snapshot_types = set()
    for row in rows:
        typ = row["item_type"]
        if typ not in groups:
            continue
        try:
            parsed = json.loads(row["items_json"] or "[]")
            if isinstance(parsed, list):
                snapshot_types.add(typ)
                groups[typ] = [_strip_item_icons(x) for x in parsed if isinstance(x, dict) and x.get("name")]
            if typ in adena and row["adena"] is not None:
                adena[typ] = int(row["adena"])
        except Exception:
            continue

    # Backward compatibility for installations that have raw API responses but
    # no completed item_scans snapshot yet. Skip if another character already has
    # item_scans, so a brand-new/switched character never borrows old raw items.
    missing = [k for k in groups if k not in snapshot_types]
    if missing and (not has_any_scans or not current_key):
        with db_connect(timeout=10) as c:
            c.row_factory = sqlite3.Row
            raw_rows = c.execute(
                "SELECT id, host_path, body, route_context, captured_at FROM network_json "
                "WHERE host_path LIKE '%/api/character/warehouse%' "
                "OR host_path LIKE '%/api/character/equipment%' "
                "ORDER BY id DESC LIMIT 1200"
            ).fetchall()
        by_group = {"인벤토리": {}, "일반창고": {}, "장비": {}}
        latest_by_group = {}
        for row in raw_rows:
            ctx, path = row["route_context"] or "", row["host_path"] or ""
            group = "인벤토리" if "warehouseType=0" in ctx else ("일반창고" if "warehouseType=1" in ctx else ("장비" if "equipment" in path else None))
            if group and (group not in latest_by_group or row["captured_at"] > latest_by_group[group]):
                latest_by_group[group] = row["captured_at"]
        for row in raw_rows:
            ctx, path = row["route_context"] or "", row["host_path"] or ""
            group = "인벤토리" if "warehouseType=0" in ctx else ("일반창고" if "warehouseType=1" in ctx else ("장비" if "equipment" in path else None))
            if group not in missing or not group:
                continue
            if group == "장비" and row["captured_at"] != latest_by_group.get(group):
                continue
            try:
                parsed = json.loads(row["body"])
            except Exception:
                continue
            if group in adena:
                value = extract_adena(parsed)
                if value is not None and (adena[group] is None or (adena[group] == 0 and value > 0)):
                    adena[group] = value
            for item in infer_items(parsed, equipment=(group == "장비")):
                clean = clean_item_entry(item.get("name"), item.get("quantity", 1))
                if not clean:
                    continue
                item = _strip_item_icons(dict(item))
                item["name"], item["quantity"] = clean["name"], clean["quantity"]
                instance_id = item.get("instance_id")
                key = ("instance", str(instance_id)) if instance_id else (
                    "item", item.get("item_id"), item["name"], item.get("enchant"),
                    item.get("bless") or item.get("bless_code") or "", item.get("category") or "",
                    item.get("body_part") if group == "장비" else "",
                )
                if key not in by_group[group]:
                    by_group[group][key] = item
                elif not instance_id:
                    by_group[group][key]["quantity"] = int(by_group[group][key].get("quantity", 1)) + int(item.get("quantity", 1))
        for group in missing:
            if not groups[group]:
                groups[group] = list(by_group[group].values())

    groups["장비"] = merge_swap_equipment(groups.get("장비", []), groups.get("인벤토리", []))
    scan_complete = {
        "인벤토리": "인벤토리" in snapshot_types,
        "일반창고": "일반창고" in snapshot_types,
    }
    return {
        **{k: [_strip_item_icons(it) for it in v] for k, v in groups.items()},
        "아데나": adena,
        "_scan_complete": scan_complete,
    }


def restore_dashboard_cache():
    """Restore last ready dashboard snapshots so app restarts do not trigger a cold full scan."""
    try:
        with db_connect(timeout=5) as c:
            rows=c.execute("SELECT cache_key,fingerprint,payload FROM dashboard_cache").fetchall()
        for key, fp_raw, raw in rows:
            try:
                fp=tuple(json.loads(fp_raw)); payload=json.loads(raw)
                target=analytics_cache if key=='analytics' else items_cache if key=='items' else None
                if target is not None:
                    target.update(payload=payload,fingerprint=fp,at=time.monotonic())
            except Exception: pass
    except Exception: pass


def persist_dashboard_cache(key, fingerprint, payload):
    try:
        with db_connect(timeout=5) as c:
            c.execute("INSERT INTO dashboard_cache(cache_key,fingerprint,payload,updated_at) VALUES(?,?,?,?) ON CONFLICT(cache_key) DO UPDATE SET fingerprint=excluded.fingerprint,payload=excluded.payload,updated_at=excluded.updated_at",
                      (key,json.dumps(list(fingerprint)),json.dumps(payload,ensure_ascii=False),datetime.now().astimezone().isoformat(timespec='seconds')))
    except Exception as e:
        status['error']=f"대시보드 캐시 저장 지연: {type(e).__name__}: {e}"


def _dashboard_cache_worker(kind):
    """Each materialized view has an independent fingerprint and background builder."""
    cache = analytics_cache if kind == 'analytics' else items_cache
    lock = analytics_cache_lock if kind == 'analytics' else items_cache_lock
    fingerprint_fn = analytics_fingerprint if kind == 'analytics' else items_fingerprint
    builder = analytics_payload if kind == 'analytics' else build_items_payload
    refresh_event = analytics_refresh_event if kind == 'analytics' else items_refresh_event
    while not stop_event.is_set():
        # First build is immediate. Later builds happen on relevant DB writes,
        # and never wakes on a timer.
        if cache.get('payload') is not None:
            refresh_event.wait()
            refresh_event.clear()
            if stop_event.is_set():
                break
        else:
            # The initial build includes all DB writes that happened before it began.
            refresh_event.clear()
        try:
            fp = fingerprint_fn()
            with lock:
                needs_build = cache['payload'] is None or cache['fingerprint'] != fp
                start_build = needs_build and not cache['building']
                if start_build:
                    cache['building'] = True
            if start_build:
                try:
                    payload = builder()
                    # Persist before publishing the new snapshot; readers continue seeing the old one.
                    persist_dashboard_cache(kind, fp, payload)
                    with lock:
                        cache.update(payload=payload, fingerprint=fp, at=time.monotonic())
                finally:
                    with lock:
                        cache['building'] = False
        except Exception as e:
            status['error'] = f"{kind} 요약 갱신 오류: {type(e).__name__}: {e}"
            # Do not spin on a persistent failure; retry on the next relevant DB change.
            refresh_event.wait()
            refresh_event.clear()


def dashboard_cache_loop():
    """Start separate builders so slow item parsing cannot delay analytics, or vice versa."""
    threading.Thread(target=_dashboard_cache_worker, args=('analytics',), daemon=True,
                     name='gamelog-analytics-builder').start()
    threading.Thread(target=_dashboard_cache_worker, args=('items',), daemon=True,
                     name='gamelog-items-builder').start()
    while not stop_event.wait(1):
        pass


def cached_analytics_payload():
    with analytics_cache_lock:
        return analytics_cache['payload']


def cached_items_payload():
    with items_cache_lock:
        return items_cache['payload']


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB), **kwargs)

    def send_json(self, payload, status_code=200):
        b = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        elapsed = round((time.perf_counter() - getattr(self, "_request_started", time.perf_counter())) * 1000, 1)
        try:
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.send_header("Cache-Control", "no-store")
            origin = self.headers.get("Origin", "")
            if origin == "https://lin.pierrot.workers.dev":
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            self.wfile.write(b)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, OSError) as exc:
            diag_log(f"CLIENT_DISCONNECT path={self.path.split('?')[0]} elapsed_ms={elapsed} type={type(exc).__name__}")
            return False
        diag_log(f"HTTP path={self.path.split('?')[0]} status={status_code} elapsed_ms={elapsed} bytes={len(b)}")
        return True

    def log_message(self, fmt, *args):
        # Avoid default console noise; keep compact request diagnostics in a local file.
        try:
            diag_log("HTTP_LOG " + (fmt % args))
        except Exception:
            pass

    def do_OPTIONS(self):
        self._request_started = time.perf_counter()
        origin = self.headers.get("Origin", "")
        if origin != "https://lin.pierrot.workers.dev":
            return self.send_json({"error": "origin_not_allowed"}, 403)
        try:
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Max-Age", "600")
            self.end_headers()
        except Exception:
            pass

    def do_GET(self):
        self._request_started = time.perf_counter()
        if self.path == "/api/provider/catalog":
            origin = self.headers.get("Origin", "")
            if origin and origin != "https://lin.pierrot.workers.dev":
                return self.send_json({"error": "origin_not_allowed"}, 403)
            try:
                with db_connect(timeout=3) as c:
                    counts = {}
                    for table in ("progress_samples", "progress_daily_summaries", "item_scans", "item_daily_summaries", "hunt_sessions", "network_json", "snapshots", "equip_snapshots_history", "progress_heatmap", "character_extended", "sub_characters", "enchant_events"):
                        try: counts[table] = int(c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])
                        except sqlite3.Error: counts[table] = 0
                return self.send_json({"provider": "GameLog Local", "version": APP_VERSION, "account": ACCOUNT_LABEL, "port": PORT, "datasets": {
                    "character_progress": {"available": counts.get("progress_samples", 0) > 0 or counts.get("progress_daily_summaries", 0) > 0, "detail_days": 90, "counts": {"detail": counts.get("progress_samples", 0), "daily": counts.get("progress_daily_summaries", 0)}},
                    "inventory_warehouse": {"available": counts.get("item_scans", 0) > 0 or counts.get("item_daily_summaries", 0) > 0, "counts": {"detail": counts.get("item_scans", 0), "daily": counts.get("item_daily_summaries", 0)}},
                    "hunt_sessions": {"available": counts.get("hunt_sessions", 0) > 0, "count": counts.get("hunt_sessions", 0)},
                    "raw_network": {"available": counts.get("network_json", 0) > 0, "count": counts.get("network_json", 0), "retention_days": 90},
                    "snapshots": {"available": counts.get("snapshots", 0) > 0, "count": counts.get("snapshots", 0), "retention_days": 90},
                    "equipment_history": {"available": counts.get("equip_snapshots_history", 0) > 0, "count": counts.get("equip_snapshots_history", 0)},
                    "heatmap": {"available": counts.get("progress_heatmap", 0) > 0, "count": counts.get("progress_heatmap", 0)},
                    "character_extended": {"available": counts.get("character_extended", 0) > 0, "count": counts.get("character_extended", 0)},
                    "sub_characters": {"available": counts.get("sub_characters", 0) > 0, "count": counts.get("sub_characters", 0)},
                    "enchant_events": {"available": counts.get("enchant_events", 0) > 0, "count": counts.get("enchant_events", 0)}}, "counts": counts, "local_only": True})
            except Exception as exc:
                return self.send_json({"error": f"catalog_error: {type(exc).__name__}"}, 500)
        if self.path == "/api/health":
            with health_stats_lock:
                counts = dict(health_stats)
            return self.send_json({"ok": True, "version": APP_VERSION, "account": ACCOUNT_LABEL,
                "port": PORT, "db_name": DB.name, "db_path": str(DB.resolve()),
                "profile_path": str(PROFILE.resolve()), "db_exists": DB.exists(),
                "db_size": DB.stat().st_size if DB.exists() else 0,
                "snapshots": counts["snapshots"], "network_json": counts["network_json"],
                "progress_samples": counts["progress_samples"], "item_scans": counts["item_scans"],
                "item_total_samples": counts["item_total_samples"], "pid": os.getpid()})
        if self.path == "/api/status":
            payload = dict(status)
            with health_stats_lock:
                counts = dict(health_stats)
            payload["count"] = counts["snapshots"]
            payload["json_count"] = counts["network_json"]
            try:
                with db_connect(timeout=2) as c:
                    payload["network_signals"] = latest_network_signals(c)
            except Exception:
                payload["network_signals"] = {"unread_notifications": None, "captcha_required": False}
            return self.send_json(payload)
        if self.path == "/api/responses":
            with db_connect() as c:
                c.row_factory = sqlite3.Row
                rows = c.execute("SELECT id,captured_at,host_path,status,content_type,body,body_bytes,route_context,method FROM network_json ORDER BY id DESC LIMIT 25").fetchall()
            data = []
            for r in rows:
                body = r["body"]
                # 대시보드 렌더링 지연 방지: 로컬 DB 원문은 그대로 두고 화면 전달만 120KB로 제한
                display_body = body[:120000]
                try:
                    parsed = json.loads(body)
                    is_equipment = "equipment" in r["host_path"]
                    candidates = infer_items(parsed, equipment=is_equipment)
                    adena = extract_adena(parsed)
                except Exception:
                    candidates, adena = [], None
                ctx = r["route_context"] or ""
                kind = "인벤토리" if "warehouseType=0" in ctx else ("일반창고" if "warehouseType=1" in ctx else ("장비" if "equipment" in r["host_path"] else ("캐릭터" if "character/list" in r["host_path"] or "character/profile" in r["host_path"] else "기타")))
                data.append({"id": r["id"], "at": r["captured_at"], "url": r["host_path"], "status": r["status"], "content_type": r["content_type"], "bytes": r["body_bytes"], "method": r["method"], "kind": kind, "context": ctx, "preview": display_body[:1600], "body": display_body, "truncated": len(body) > len(display_body), "items": candidates, "adena": adena})
            return self.send_json({"items": data})
        if self.path == "/api/advanced-monitor":
            return self.send_json(advanced_monitor_dashboard_summary())
        req_parts = urlsplit(self.path)
        req_path = req_parts.path
        req_qs = parse_qs(req_parts.query)
        req_char_key = (req_qs.get("character_key") or [""])[0].strip()[:120]
        if req_path == "/api/analytics":
            # Fast path: read stored progress samples immediately. Include timings so a
            # slow DB read can be distinguished from a browser-side render failure.
            started = time.perf_counter()
            try:
                payload = fast_analytics_payload(req_char_key or None)
                payload["_diagnostics"] = {
                    "server_ms": round((time.perf_counter() - started) * 1000, 1),
                    "sample_count": len(payload.get("samples", [])),
                    "ledger_count": len(payload.get("ledger", [])),
                }
                return self.send_json(payload)
            except Exception as e:
                diag_log(f"ANALYTICS_ERROR type={type(e).__name__} message={str(e)[:300]}")
                fallback = cached_analytics_payload() if not req_char_key else None
                if fallback is not None:
                    payload = dict(fallback)
                    payload["_stale_fallback"] = True
                    payload["_diagnostics"] = {"fallback": True, "reason": type(e).__name__}
                    return self.send_json(payload, 200)
                status['error'] = f"빠른 분석 조회 오류: {type(e).__name__}: {e}"
                return self.send_json({"error": status['error'], "server_ms": round((time.perf_counter() - started) * 1000, 1)}, 503)
        if req_path == "/api/items":
            # 응답 생성과 소켓 전송을 분리한다. 새로고침으로 전송만 중단된
            # 상황을 아이템 DB 조회 실패로 오인하지 않는다.
            started = time.perf_counter()
            try:
                payload = fast_items_payload(req_char_key or None)
            except Exception as e:
                diag_log(f"ITEMS_ERROR type={type(e).__name__} message={str(e)[:300]}")
                fallback = cached_items_payload() if not req_char_key else None
                if fallback is not None:
                    payload = dict(fallback)
                    payload["_stale_fallback"] = True
                    return self.send_json(payload, 200)
                message = f"빠른 아이템 조회 오류: {type(e).__name__}: {e}"
                status['error'] = message
                return self.send_json({"error": message, "server_ms": round((time.perf_counter()-started)*1000, 1)}, 503)
            return self.send_json(payload)
        if self.path == "/": self.path = "/index.html"
        return super().do_GET()

    def do_POST(self):
        if self.path == "/api/shutdown":
            stop_event.set()
            analytics_refresh_event.set(); items_refresh_event.set()
            return self.send_json({"ok": True, "message": "종료 요청을 받았습니다."})
        if self.path.startswith("/api/hunt/"):
            try:
                if self.path.endswith("/delete") or self.path.endswith("/archive"):
                    hunt_id=int(self.path.split("/")[-2])
                    with db_connect(timeout=20) as c:
                        cur=c.execute("UPDATE hunt_sessions SET editor_hidden=1 WHERE id=?",(hunt_id,))
                    if cur.rowcount > 0: notify_dashboard_data_changed(analytics=True)
                    return self.send_json({"ok":cur.rowcount>0,"archived":True})
                if self.path.endswith("/restore"):
                    hunt_id=int(self.path.split("/")[-2])
                    with db_connect(timeout=20) as c:
                        cur=c.execute("UPDATE hunt_sessions SET editor_hidden=0 WHERE id=?",(hunt_id,))
                    if cur.rowcount > 0: notify_dashboard_data_changed(analytics=True)
                    return self.send_json({"ok":cur.rowcount>0,"archived":False})
                hunt_id=int(self.path.rsplit("/",1)[1])
                length=int(self.headers.get("Content-Length", "0"))
                payload=json.loads(self.rfile.read(length).decode("utf-8"))
                location=str(payload.get("location", "")).strip()[:80]
                def parse_local(v):
                    if not v: return None
                    dt=datetime.fromisoformat(str(v))
                    if dt.tzinfo is None: dt=dt.astimezone()
                    return dt.isoformat(timespec="seconds")
                start_at=parse_local(payload.get("started_at")); end_at=parse_local(payload.get("ended_at"))
                with db_connect() as c:
                    c.row_factory=sqlite3.Row
                    row=c.execute("SELECT id,started_at,ended_at,exp_gained,percent_gained,location,location_edited,original_location FROM hunt_sessions WHERE id=?",(hunt_id,)).fetchone()
                    if not row: return self.send_json({"ok":False,"error":"기록을 찾을 수 없습니다."})
                    cur_loc=str(row["location"] or "").strip()
                    cur_orig=str(row["original_location"] or "").strip()
                    sets=[]; vals=[]
                    if "location" in payload and location != cur_loc:
                        sess_list=[dict(x) for x in c.execute("SELECT * FROM hunt_sessions ORDER BY id DESC LIMIT 100").fetchall()]
                        samp_list=[dict(x) for x in c.execute("SELECT captured_at, location FROM progress_samples ORDER BY id DESC LIMIT 1000").fetchall()][::-1]
                        annotate_hunt_sessions_editability(sess_list, samp_list)
                        target_meta=next((x for x in sess_list if x["id"]==hunt_id), None)
                        if not target_meta:
                            is_town_el = is_town_location(cur_loc) or (bool(row["location_edited"]) and is_town_location(cur_orig))
                            return self.send_json({"ok":False,"error":"마을 위치로 기록된 구간만 수정할 수 있습니다." if not is_town_el else "최근 사냥 기록이 없는 단독 마을 기록은 수정할 수 없습니다."})
                        if not target_meta.get("can_edit_location"):
                            is_town_el = is_town_location(cur_loc) or (bool(row["location_edited"]) and is_town_location(cur_orig))
                            msg = "마을(XX마을) 위치로 기록된 구간만 사냥터 이름을 변경할 수 있습니다." if not is_town_el else "최근 사냥 중이었던 기록이 없는 단독 마을 기록은 수정할 수 없습니다."
                            return self.send_json({"ok":False,"error":msg})
                        allowed_locs = set(target_meta.get("editable_locations") or [])
                        if not location or location not in allowed_locs:
                            return self.send_json({"ok":False,"error":"이전에 사냥했던 기록이 남아있는 사냥터 이름으로만 변경할 수 있습니다."})
                        sets.extend(["location=?", "auto_location=0", "location_edited=1", "original_location=?"])
                        vals.extend([location, cur_orig or cur_loc])
                    if start_at: sets.append("started_at=?"); vals.append(start_at)
                    if end_at is not None or "ended_at" in payload: sets.append("ended_at=?"); vals.append(end_at)
                    start_val=start_at or row["started_at"]
                    end_val=end_at if "ended_at" in payload else row["ended_at"]
                    if end_val:
                        elapsed=(datetime.fromisoformat(end_val)-datetime.fromisoformat(start_val)).total_seconds()/60
                        if elapsed < 0:
                            return self.send_json({"ok":False,"error":"종료 시간은 시작 시간보다 빠를 수 없습니다."})
                        mins=max(1,elapsed)
                        exp=float(row["exp_gained"] or 0); pct=row["percent_gained"]
                        sets.extend(["duration_minutes=?","exp_per_hour=?","percent_per_hour=?"]); vals.extend([mins,exp/(mins/60),(float(pct)/(mins/60)) if pct is not None else None])
                    if not sets:
                        return self.send_json({"ok":True,"location":cur_loc,"location_edited":bool(row["location_edited"])})
                    vals.append(hunt_id)
                    cur=c.execute("UPDATE hunt_sessions SET "+", ".join(sets)+" WHERE id=?", vals)
                    if cur.rowcount == 0:
                        return self.send_json({"ok":False,"error":"기록을 찾을 수 없습니다."})
                notify_dashboard_data_changed(analytics=True)
                return self.send_json({"ok":True,"location":location or cur_loc,"location_edited":True if "location_edited=1" in sets else bool(row["location_edited"])})
            except Exception as e:
                return self.send_json({"ok":False,"error":str(e)})
        self.send_error(404)

    def log_message(self, *args): pass


def web_server(server):
    server.serve_forever()




def latest_network_json_id():
    """Return the local capture cursor; this is a SQLite read, not a PLAYNC request."""
    try:
        with db_connect(timeout=5) as c:
            row = c.execute("SELECT COALESCE(MAX(id), 0) FROM network_json").fetchone()
            return int(row[0] or 0)
    except Exception:
        return 0

async def wait_for_api(page, path_part, since, timeout_ms=9000, after_id=None):
    """Wait for a response captured after this local scan began (no extra site request)."""
    start = asyncio.get_running_loop().time()
    while (asyncio.get_running_loop().time() - start) * 1000 < timeout_ms:
        with db_connect() as c:
            if after_id is not None:
                row = c.execute(
                    "SELECT 1 FROM network_json WHERE host_path LIKE ? AND id>? ORDER BY id DESC LIMIT 1",
                    ("%" + path_part + "%", int(after_id)),
                ).fetchone()
            else:
                row = c.execute(
                    "SELECT 1 FROM network_json WHERE host_path LIKE ? AND captured_at>=? ORDER BY id DESC LIMIT 1",
                    ("%" + path_part + "%", since),
                ).fetchone()
        if row:
            return True
        await page.wait_for_timeout(250)
    return False


async def auto_expand_more(page, max_clicks=100):
    """화면에 더보기 버튼이 있으면 프로그램이 자동으로 눌러 추가 아이템을 끝까지 로드."""
    clicked = 0
    for _ in range(max_clicks):
        try:
            more = page.get_by_text("더보기", exact=True)
            count = await more.count()
            if not count:
                break
            target = more.last
            if not await target.is_visible():
                break
            before = await page.locator("body").inner_text(timeout=5000)
            await target.click(timeout=4000)
            clicked += 1
            await page.wait_for_timeout(900)
            after = await page.locator("body").inner_text(timeout=5000)
            if after == before:
                break
        except Exception:
            break
    return clicked


async def cache_visible_item_images(page):
    """PLAYNC 아이콘 다운로드/캐시는 사용하지 않는다."""
    return


def extract_api_items_since(path_part, since=None, route_filter=None, equipment=False, window_seconds=120, after_id=None):
    """현재 자동 스캔에서 새로 캡처된 PLAYNC 응답만 로컬 DB에서 합친다.

    최대 100회 더보기 + 최초 응답을 고려해 200개 로컬 응답 조회 상한은 유지한다.
    이 제한은 PLAYNC에 추가 요청을 보내는 횟수가 아니다.
    """
    query = "SELECT id, host_path, body, route_context, captured_at FROM network_json WHERE host_path LIKE ?"
    params = ["%" + path_part + "%"]
    if after_id is not None:
        query += " AND id > ?"
        params.append(int(after_id))
    elif since:
        query += " AND captured_at >= ?"
        params.append(since)
    if route_filter:
        query += " AND route_context LIKE ?"
        params.append("%" + route_filter + "%")
    query += " ORDER BY captured_at DESC, id DESC LIMIT 200"
    with db_connect(timeout=5) as c:
        c.row_factory = sqlite3.Row
        rows = c.execute(query, params).fetchall()
    if not rows:
        return [], None
    newest_ts = rows[0]["captured_at"]
    merged = {}
    adena = None
    for r in rows:
        if equipment:
            if r["captured_at"] != newest_ts:
                continue
        # Warehouse pagination may take longer than 120 seconds. `after_id`
        # already isolates this scan, so do not discard its early pages by time.
        try:
            parsed = json.loads(r["body"])
        except Exception:
            continue
        if not equipment:
            # 더보기 이후 추가 페이지 응답에는 아데나가 0으로 내려오는 경우가 있어
            # 0이 아닌 정상 값을 우선 보존한다.
            a = extract_adena(parsed)
            if a is not None and (adena is None or (adena == 0 and a > 0)):
                adena = a
        for it in infer_items(parsed, equipment=equipment):
            clean = clean_item_entry(it.get("name"), it.get("quantity", 1))
            if not clean:
                continue
            item_row = _strip_item_icons(dict(it))
            item_row["name"] = clean["name"]
            item_row["quantity"] = clean["quantity"]
            instance_id = item_row.get("instance_id")
            key = ("instance", str(instance_id)) if instance_id else (
                "item", item_row.get("item_id"), item_row["name"], item_row.get("enchant"),
                item_row.get("bless") or item_row.get("bless_code") or "",
                item_row.get("category") or "", item_row.get("body_part") if equipment else "",
            )
            if key not in merged:
                merged[key] = item_row
            elif not instance_id:
                merged[key]["quantity"] = merged[key].get("quantity", 0) + item_row.get("quantity", 1)
    return list(merged.values()), adena


async def automatic_inventory_scan(page):
    """수동 클릭 없이 같은 로그인 페이지에서 인벤토리/창고 화면을 순서대로 로드한 뒤 원래 페이지로 복귀."""
    if page.is_closed(): return
    original = page.url if "lineageclassic.plaync.com" in page.url else CHAR_URL
    if any(x in original.lower() for x in ("login", "signin")):
        status["auto_scan"] = "로그인 대기"
        return
    status["auto_scan"] = "인벤토리·창고 자동 확인 중"
    scanned_equipment = []
    scanned_inventory = []
    scanned_char_name = ""
    scanned_character_info = {}
    try:
        # 캐릭터 메인 화면에서 API(/equipment) 우선으로 착용 장비 추출, 부족 시 DOM 보완
        if "/my/profile/character" in original:
            try:
                profile_text = await page.locator("body").inner_text(timeout=10000)
                scanned_character_info = extract_character_progress(profile_text)
                scanned_char_name = scanned_character_info.get("character_name", "")
                if not character_identity(scanned_character_info):
                    raise RuntimeError("현재 대표 캐릭터 식별 불가 — 아이템 스냅샷 저장 보류")
                api_equip, _ = extract_api_items_since("/api/character/equipment", equipment=True)
                equipment_items = api_equip if api_equip else parse_equipment_dom(profile_text)
                if equipment_items:
                    scanned_equipment = equipment_items
                    save_dom_scan("장비", equipment_items, None, profile_text, scanned_character_info)
                    src_kind = "API" if api_equip else "DOM"
                    print(f"착용 장비 {src_kind} {len(equipment_items)}종 저장")
                # ★ v1: API 우선 + DOM 보완 확장 정보 수집 (부캐 포함)
                collect_extended_if_needed(page, profile_text)
                # ★ Phase 2: 히트맵 + 장비 이력
                try:
                    rebuild_progress_heatmap(days=30)
                except Exception as he:
                    print("히트맵 갱신 실패:", he)
            except Exception as equipment_error:
                print("장비 화면 파싱 실패:", equipment_error)
        for typ, label in ((0, "인벤토리"), (1, "일반창고")):
            if typ != 0:
                await page.wait_for_timeout(1050)
            target = WAREHOUSE_URL + f"#warehouseType={typ}"
            since = datetime.now().astimezone().isoformat(timespec="seconds")
            scan_after_id = latest_network_json_id()
            await page.goto(target, wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(1800)
            await wait_for_api(page, "/api/character/warehouse", since, timeout_ms=7000, after_id=scan_after_id)
            await page.wait_for_timeout(500)
            # 더보기 누르기 전에 먼저 첫 화면(창고/인벤 진입 직후) 아데나를 API와 DOM 양쪽에서 읽어 고정한다.
            # PlayNC는 더보기 클릭 시 아데나가 0으로 내려오므로, 더보기 전 양수 아데나를 절대 0으로 덮어쓰지 않는다.
            try:
                before_more_text = await page.locator("body").inner_text(timeout=10000)
                dom_adena_value = parse_dom_adena(before_more_text)
            except Exception:
                before_more_text, dom_adena_value = "", None
            _, pre_api_adena = extract_api_items_since(
                "/api/character/warehouse",
                since=since,
                route_filter=f"warehouseType={typ}",
                equipment=False,
                after_id=scan_after_id,
            )
            if pre_api_adena is None:
                _, pre_api_adena = extract_api_items_since(
                    "/api/character/warehouse",
                    since=since,
                    equipment=False,
                    after_id=scan_after_id,
                )
            if pre_api_adena is not None and pre_api_adena > 0:
                pre_more_adena = pre_api_adena
            elif dom_adena_value is not None and dom_adena_value > 0:
                pre_more_adena = dom_adena_value
            elif pre_api_adena is not None:
                pre_more_adena = pre_api_adena
            else:
                pre_more_adena = dom_adena_value

            more_count = await auto_expand_more(page)
            try:
                visible_text = await page.locator("body").inner_text(timeout=10000)
                api_items, api_adena = extract_api_items_since(
                    "/api/character/warehouse",
                    since=since,
                    route_filter=f"warehouseType={typ}",
                    equipment=False,
                    after_id=scan_after_id,
                )
                if not api_items:
                    # route_context가 비어 있는 경우를 대비해 시간 범위만으로 1회 재시도
                    api_items, fallback_adena = extract_api_items_since(
                        "/api/character/warehouse",
                        since=since,
                        equipment=False,
                        after_id=scan_after_id,
                    )
                    if api_adena is None or (api_adena == 0 and fallback_adena is not None and fallback_adena > 0):
                        api_adena = fallback_adena
                final_items = api_items if api_items else parse_dom_items(visible_text)
                if typ == 0:
                    scanned_inventory = final_items or []
                if pre_more_adena is not None and pre_more_adena > 0:
                    final_adena = pre_more_adena
                elif api_adena is not None and api_adena > 0:
                    final_adena = api_adena
                elif pre_more_adena is not None:
                    final_adena = pre_more_adena
                elif api_adena is not None:
                    final_adena = api_adena
                else:
                    final_adena = dom_adena_value
                save_dom_scan(label, final_items, final_adena, visible_text, scanned_character_info)
                src_kind = "API" if api_items else "DOM"
                print(f"{label} {src_kind} 아이템 {len(final_items)}종 저장 (아데나={final_adena})")
            except Exception as scan_error:
                print(label + " 화면 파싱 실패:", scan_error)
            status["auto_scan"] = label + " 확인 완료" + (f" · 추가 {more_count}회 로드" if more_count else "")
            print(label + " 자동 조회 완료 (더보기 자동 " + str(more_count) + "회)")
        if scanned_equipment or scanned_inventory:
            try:
                merged_eq = merge_swap_equipment(scanned_equipment, scanned_inventory)
                if merged_eq:
                    record_equip_snapshot(
                        scanned_char_name, merged_eq, character_identity(scanned_character_info),
                        scanned_character_info.get("character_id") or "", scanned_character_info.get("server_name") or "",
                    )
            except Exception as ee:
                print("장비 이력 저장 실패:", ee)
        record_item_totals(scanned_character_info)
        if original and page.url != original:
            await page.goto(original, wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(700)
        status["auto_scan"] = "자동 확인 완료 · 원래 화면 복귀"
    except Exception as e:
        status["auto_scan"] = "자동 확인 일부 실패"
        status["error"] = f"자동 아이템 확인: {type(e).__name__}: {e}"
        try:
            if original and not page.is_closed(): await page.goto(original, wait_until="domcontentloaded", timeout=15000)
        except Exception: pass


async def collect_loop():
    if async_playwright is None:
        raise RuntimeError("playwright 패키지가 설치되어 있지 않습니다.")
    if not os.environ.get("PLAYWRIGHT_NODEJS_PATH"):
        _node_name = "node.exe" if os.name == "nt" else "node"
        for _cand_dir in (_resolve_frozen_exe_dir(), Path(sys.executable).resolve().parent, Path(__file__).resolve().parent):
            _node_cand = _cand_dir / "playwright" / "driver" / _node_name
            if _node_cand.is_file():
                os.environ["PLAYWRIGHT_NODEJS_PATH"] = str(_node_cand.resolve())
                break
    async with async_playwright() as p:
        profile_path = str(PROFILE.resolve())
        launch_args = ["--window-size=390,844", "--force-device-scale-factor=1",
                      "--disable-background-timer-throttling", "--disable-features=Translate",
                      "--no-first-run", "--no-default-browser-check", "--disable-session-crashed-bubble"]
        async def launch(headless):
            errors = []
            for label, channel_arg in (
                ("Chrome", "chrome"),
                ("Microsoft Edge", "msedge"),
                ("Playwright Chromium", None),
            ):
                kwargs = {
                    "user_data_dir": profile_path,
                    "headless": headless,
                    "viewport": {"width": 390, "height": 844},
                    "device_scale_factor": 1,
                    "is_mobile": True,
                    "has_touch": True,
                    "args": launch_args,
                }
                if channel_arg:
                    kwargs["channel"] = channel_arg
                try:
                    if channel_arg:
                        print(f"{label} 브라우저 실행 시도...")
                    return await p.chromium.launch_persistent_context(**kwargs)
                except Exception as err:
                    errors.append(f"{label}: {type(err).__name__}: {err}")
                    print(f"{label} 실행 실패({type(err).__name__}), 다음 브라우저 확인 중...")
            err_msg = "Google Chrome 또는 Microsoft Edge 브라우저를 실행할 수 없습니다. Chrome 설치 후 다시 시도해 주세요."
            status.update(state="브라우저 실행 실패", error=err_msg)
            diag_log("BROWSER_LAUNCH_FAILED " + " | ".join(errors))
            raise RuntimeError(err_msg)
        print(ACCOUNT_LABEL + " Chrome 영구 프로필 사용:", profile_path)
        print("유효한 로그인 세션은 숨김 모드로 시도하고, 로그인이 필요할 때만 창을 표시합니다.")
        account_label_js = json.dumps(ACCOUNT_LABEL, ensure_ascii=False)
        banner_script = """
        (() => {
          const account = ACCOUNT_LABEL_PLACEHOLDER;
          const displayAccount = account === 'Account 1' ? '계정1' : '계정2';
          const titleText = 'GameLog Local - ' + displayAccount;
          const applyTitle = () => { if (!document.title.startsWith(titleText)) document.title = titleText + ' | ' + (document.title || '리니지 클래식'); };
          applyTitle(); new MutationObserver(applyTitle).observe(document.documentElement, {subtree:true,childList:true,characterData:true});
          const addBanner = () => { if (!document.body || document.getElementById('gamelog-account-banner')) return;
            const banner=document.createElement('div'); banner.id='gamelog-account-banner'; banner.textContent='GameLog Local · '+displayAccount+' 로그인 창';
            Object.assign(banner.style,{position:'fixed',top:'0',left:'0',right:'0',zIndex:'2147483647',padding:'9px 12px',background:account==='Account 2'?'#7b3fb5':'#145da0',color:'#fff',font:'bold 15px/1.35 system-ui,sans-serif',textAlign:'center',boxShadow:'0 2px 8px #0008',pointerEvents:'none'});
            document.body.appendChild(banner); document.documentElement.style.scrollPaddingTop='42px'; document.body.style.paddingTop='42px'; };
          if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',addBanner,{once:true}); else addBanner();
          new MutationObserver(addBanner).observe(document.documentElement,{subtree:true,childList:true});
        })();
        """.replace('ACCOUNT_LABEL_PLACEHOLDER', account_label_js)
        status.pop("character_api_seen", None)
        # Keep Chrome in normal mode for reliable session continuity; hide its native window after login is confirmed.
        ctx = await launch(False); await ctx.add_init_script(banner_script)
        for pg in ctx.pages: attach_observer(pg)
        ctx.on("page", attach_observer)
        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        try: await page.goto(CHAR_URL, wait_until="domcontentloaded", timeout=30000)
        except Exception as naverr: print("Chrome 초기 접속 경고:", naverr)
        status.update(state="로그인 확인 중 · 창 표시", error="")
        for _ in range(120):
            if stop_event.is_set():
                try: await ctx.close()
                except Exception: pass
                return
            if status.get("character_api_seen"):
                # Wait briefly for the account-specific title/banner to appear, then hide the OS window.
                await asyncio.sleep(1.0)
                title_fragment = "GameLog Local - " + ("계정1" if ACCOUNT_LABEL in ("Account 1", "계정 1") else "계정2")
                hidden = False
                for _hide_try in range(20):
                    hidden = hide_gamelog_chrome_window(profile_path)
                    if hidden: break
                    await asyncio.sleep(0.25)
                if hidden:
                    status.update(state="로그인 확인 · Chrome 백그라운드 숨김", error="")
                    print("로그인 확인 완료 · 일반 Chrome 창을 OS 수준에서 숨겼습니다.")
                else:
                    status.update(state="로그인 확인 · 창 숨김 실패", error="로그인 확인은 되었지만 Chrome 창 숨김을 찾지 못했습니다.")
                    print("Chrome 창 숨김 대상 창을 찾지 못했습니다. 화면에 표시된 상태로 수집합니다.")
                break
            await asyncio.sleep(0.5)
        if not status.get("character_api_seen"):
            status.update(state="로그인 대기 · 인증 필요", error="로그인 또는 인증이 필요합니다. 로그인 완료 시 자동으로 창을 숨깁니다.")
            print("로그인/인증이 필요합니다. 완료되면 자동으로 창을 숨깁니다.")
            while not stop_event.is_set() and not status.get("character_api_seen"):
                await asyncio.sleep(0.5)
            if stop_event.is_set():
                try: await ctx.close()
                except Exception: pass
                return
            await asyncio.sleep(1.0)
            hidden = False
            for _hide_try in range(20):
                hidden = hide_gamelog_chrome_window(profile_path)
                if hidden: break
                await asyncio.sleep(0.25)
            if hidden:
                status.update(state="로그인 완료 · Chrome 백그라운드 숨김", error="")
            else:
                status.update(state="로그인 완료 · 숨김 실패", error="Chrome 창을 찾지 못해 표시 상태로 수집합니다.")

        initial_scan_done=False
        async def collect_first_login_snapshot():
            nonlocal initial_scan_done
            if initial_scan_done or not status.get("character_api_seen") or page.is_closed(): return
            if getattr(page,"_gamelog_scan_busy",False): return
            page._gamelog_scan_busy=True
            try:
                status.update(state="로그인 확인 · 첫 데이터 수집 중",error="")
                if not getattr(page,"_gamelog_inventory_scan_done",False): await automatic_inventory_scan(page); page._gamelog_inventory_scan_done=True
                if not page.is_closed() and "lineageclassic.plaync.com" in page.url and "login" not in page.url.lower():
                    body_text=await page.locator("body").inner_text(timeout=12000)
                    save_snapshot(page.url,await page.title(),body_text,await page.content()); record_progress(body_text)
                    status.update(state="로그인 확인 · 첫 데이터 저장 완료",last=datetime.now().astimezone().isoformat(timespec="seconds"),error="")
                initial_scan_done=True
            except Exception as err:
                status["error"]=f"첫 기록 저장 실패: {type(err).__name__}: {err}"; status["state"]="첫 데이터 저장 재시도 대기"
            finally: page._gamelog_scan_busy=False
        while not stop_event.is_set():
            if not initial_scan_done and status.get("character_api_seen"): await collect_first_login_snapshot()
            slot=next_slot(); status["next"]=slot.isoformat(timespec="seconds")
            while not stop_event.is_set():
                if not initial_scan_done and status.get("character_api_seen"):
                    await collect_first_login_snapshot()
                    if not initial_scan_done: await asyncio.sleep(0.5); continue
                remaining=(slot-datetime.now().astimezone()).total_seconds()
                if remaining<=0: break
                await asyncio.sleep(min(1,remaining))
            if stop_event.is_set(): break
            try:
                pages=[pg for pg in ctx.pages if not pg.is_closed() and "lineageclassic.plaync.com" in pg.url]
                if not pages: page=await ctx.new_page(); await page.goto(CHAR_URL,wait_until="domcontentloaded"); pages=[page]
                page=pages[0]
                if "login" in page.url.lower() or "signin" in page.url.lower(): status.update(state="로그인 필요 · 인증 확인",error="세션 만료 감지"); break
                if not getattr(page,"_gamelog_scan_busy",False):
                    page._gamelog_scan_busy=True
                    try: await automatic_inventory_scan(page)
                    finally: page._gamelog_scan_busy=False
                html=await page.content(); body_text=await page.locator("body").inner_text(timeout=15000)
                save_snapshot(page.url,await page.title(),body_text,html); record_progress(body_text)
                status.update(state="로그인 확인 · 수집 정상",last=datetime.now().astimezone().isoformat(timespec="seconds"),error="")
            except Exception as err: status.update(state="수집 오류",error=f"{type(err).__name__}: {err}")
        await ctx.close()
 

def tray():
    try:
        import pystray
        from PIL import Image, ImageDraw
        img = Image.new("RGB", (64, 64), (25, 42, 65)); d = ImageDraw.Draw(img)
        d.ellipse((12, 12, 52, 52), fill=(80, 180, 130)); d.text((22, 21), "G", fill="white")
        icon = pystray.Icon("GameLogLocal-" + str(PORT), img, "GameLog Local · " + ACCOUNT_LABEL, menu=pystray.Menu(
            pystray.MenuItem("대시보드 열기", lambda: webbrowser.open("http://127.0.0.1:" + str(PORT))),
            pystray.MenuItem("종료", lambda: (stop_event.set(), icon.stop()))))
        icon.run()
    except Exception as e:
        status["error"] = f"트레이 실행 실패: {type(e).__name__}: {e}"


def main():
    global PORT
    print(f"GameLog {APP_VERSION} 시작 · account={ACCOUNT_LABEL} · port={PORT} · pid={os.getpid()}")
    diag_log(f"START version={APP_VERSION} account={ACCOUNT_LABEL} port={PORT} pid={os.getpid()} db={DB.name}")
    print(f"DB 경로: {DB.resolve()}")
    print(f"Chrome 프로필: {PROFILE.resolve()}")
    db_init()
    try:
        retention_result = compact_db(DB)
        diag_log(f"RETENTION {retention_result}")
    except Exception as retention_exc:
        diag_log(f"RETENTION_ERROR {type(retention_exc).__name__}: {retention_exc}")
    restore_dashboard_cache()
    # Reconcile restored cache fingerprints once at startup without a timed polling loop.
    analytics_refresh_event.set()
    items_refresh_event.set()
    # 느린 전체 행 개수 조회는 HTTP 요청에서 분리해 백그라운드 캐시로 갱신한다.
    threading.Thread(target=refresh_health_stats_loop, daemon=True, name="gamelog-health-stats").start()
    threading.Thread(target=dashboard_cache_loop, daemon=True, name="gamelog-dashboard-cache").start()
    threading.Thread(target=retention_loop, args=(DB, stop_event), daemon=True, name="gamelog-retention").start()
    # 포트 점유 여부를 Chrome 실행 전에 동기적으로 확인한다.
    # 기본 포트(8765/8766)가 Windows 예약 포트나 다른 프로세스로 막혀 있으면 자동으로 대체 포트를 사용한다.
    http_server = None
    bind_errors = []
    candidate_ports = []
    for cand in (PORT, PORT + 10, PORT + 20, PORT + 100, PORT + 200, 0):
        if 0 <= cand <= 65535 and cand not in candidate_ports:
            candidate_ports.append(cand)
    for cand_port in candidate_ports:
        try:
            http_server = ThreadingHTTPServer(("127.0.0.1", cand_port), Handler)
            http_server.daemon_threads = True
            http_server.request_queue_size = 64
            http_server.block_on_close = False
            PORT = int(http_server.server_port)
            break
        except OSError as exc:
            bind_errors.append(f"{cand_port}: {type(exc).__name__}: {exc}")
            diag_log(f"SERVER_BIND_ERROR port={cand_port} type={type(exc).__name__} message={exc}")
    if http_server is None:
        print(f"대시보드 포트 바인딩 실패: {'; '.join(bind_errors)}")
        raise SystemExit(2)

    acc_key = "2" if ("2" in str(ACCOUNT_LABEL) or DB.name == "gamelog-account2.sqlite3") else "1"
    port_file_raw = str(os.environ.get("GAMELOG_PORT_FILE") or "").strip()
    port_file = Path(port_file_raw) if port_file_raw else (BASE / f"worker-account{acc_key}.port")
    try:
        port_file.parent.mkdir(parents=True, exist_ok=True)
        port_file.write_text(
            json.dumps({"port": PORT, "pid": os.getpid(), "account": ACCOUNT_LABEL}, ensure_ascii=False),
            encoding="utf-8",
        )
    except Exception:
        pass

    threading.Thread(target=web_server, args=(http_server,), daemon=True).start()
    # 통합 런처에서 시작한 수집기는 별도 트레이/터미널/대시보드를 만들지 않는다.
    if os.environ.get("GAMELOG_MANAGED_WORKER") != "1":
        threading.Thread(target=tray, daemon=True).start()
        webbrowser.open("http://127.0.0.1:" + str(PORT))
    try:
        asyncio.run(collect_loop())
    except KeyboardInterrupt:
        stop_event.set()
    finally:
        stop_event.set()
        analytics_refresh_event.set(); items_refresh_event.set()
        try:
            if port_file.is_file():
                port_file.unlink()
        except Exception:
            pass
        try: http_server.shutdown()
        except Exception: pass
        try: http_server.server_close()
        except Exception: pass


if __name__ == "__main__":
    main()
