# -*- coding: utf-8 -*-
"""
LinMonitor v9 - 다중 감시 창(OnTopReplica) + 펫 HP 자동 추적

- 기존 HP/MP/펫/선공몹/적혈 감시 기능과 설정을 유지합니다.
- 감시 창별 실시간 미리보기와 기능별 창 배정을 지원합니다.
- GameLog 수집기와 계정 실행·종료 관리는 ../03_GameLog/GameLog 공통 엔진을 사용합니다.
- EXE 빌드는 BUILD_EXE_v9.bat를 사용합니다.
"""
import sys
import os
import importlib
import importlib.util


APP_VERSION = "1.0.1"


def _is_compiled_binary():
    main_mod = sys.modules.get("__main__")
    return bool(
        getattr(sys, "frozen", False)
        or ("__compiled__" in globals())
        or getattr(sys, "__nuitka_binary_dir", "")
        or (main_mod is not None and getattr(main_mod, "__compiled__", None) is not None)
    )


def _resolve_self_executable(expected_names=("LinMonitor_v9.exe",)):
    candidates = []
    if os.name == "nt":
        try:
            import ctypes as _ctypes

            buf_size = 32768
            buf = _ctypes.create_unicode_buffer(buf_size)
            length = _ctypes.windll.kernel32.GetModuleFileNameW(None, buf, buf_size)
            if 0 < length < buf_size and buf.value:
                candidates.append(buf.value)
        except Exception:
            pass
    if sys.executable:
        candidates.append(sys.executable)
    if sys.argv and sys.argv[0]:
        candidates.append(sys.argv[0])
    nuitka_dir = getattr(sys, "__nuitka_binary_dir", "")
    if nuitka_dir:
        for name in expected_names:
            candidates.append(os.path.join(nuitka_dir, name))
    for cand in list(candidates):
        try:
            parent = os.path.dirname(os.path.abspath(cand))
            for name in expected_names:
                candidates.append(os.path.join(parent, name))
        except Exception:
            pass
    seen = set()
    for cand in candidates:
        try:
            resolved = os.path.abspath(cand)
        except Exception:
            resolved = cand
        key = resolved.lower()
        if key in seen:
            continue
        seen.add(key)
        if os.path.isfile(resolved):
            return resolved
    return os.path.abspath(sys.executable or sys.argv[0])


def _configure_bundled_playwright(exe_dir):
    node_name = "node.exe" if os.name == "nt" else "node"
    node_exe = os.path.join(exe_dir, "playwright", "driver", node_name)
    if os.path.isfile(node_exe) and not os.environ.get("PLAYWRIGHT_NODEJS_PATH"):
        os.environ["PLAYWRIGHT_NODEJS_PATH"] = os.path.abspath(node_exe)


def _app_base_dir():
    # EXE(Nuitka/PyInstaller)로 실행하면 EXE 위치, 아니면 이 파일 위치를 기준 폴더로 사용
    if _is_compiled_binary():
        return os.path.dirname(_resolve_self_executable())
    return os.path.dirname(os.path.abspath(__file__))


BASE_DIR = _app_base_dir()
CONFIG_FILE = os.path.join(BASE_DIR, "lineage_monitor_config.json")
LOG_FILE = os.path.join(BASE_DIR, "linmonitor_error.log")

# 콘솔 없는 실행(.pyw / --noconsole EXE)에서는 stdout/stderr가 None이라 출력 시 오류가 날 수 있음
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w")
if sys.stderr is None:
    try:
        sys.stderr = open(LOG_FILE, "a", encoding="utf-8")
    except Exception:
        sys.stderr = open(os.devnull, "w")


def _run_embedded_worker():
    """EXE에서 --worker 로 내장 GameLog 수집기를 실행한다."""
    import runpy

    if _is_compiled_binary():
        _configure_bundled_playwright(os.path.dirname(_resolve_self_executable()))

    try:
        worker_mod = importlib.import_module("gamelog_worker_mod")
    except ModuleNotFoundError:
        worker_mod = None
    if worker_mod is not None and callable(getattr(worker_mod, "main", None)):
        worker_mod.main()
        return

    candidates = [
        os.path.abspath(os.path.join(BASE_DIR, "..", "03_GameLog", "GameLog")),
        os.path.join(BASE_DIR, "GameLog"),
    ]
    for cand in candidates:
        app_py = os.path.join(cand, "app.py")
        if os.path.exists(app_py):
            if cand not in sys.path:
                sys.path.insert(0, cand)
            os.chdir(cand)
            sys.argv = [app_py]
            runpy.run_path(app_py, run_name="__main__")
            return
    raise FileNotFoundError(f"GameLog/app.py 또는 내장 수집기 모듈을 찾을 수 없습니다: {BASE_DIR}")


if __name__ == "__main__" and "--worker" in sys.argv:
    _run_embedded_worker()
    sys.exit(0)

import tkinter as tk
from tkinter import ttk, messagebox, filedialog
import time
import json
import re
import math
import wave
import struct
import io
import threading
import urllib.request
import urllib.error
import sqlite3
import queue
import traceback
import ctypes
import subprocess
import shutil

try:
    import pyautogui
except Exception:
    pyautogui = None
try:
    import winsound
except Exception:
    winsound = None
try:
    import win32gui, win32process
except Exception:
    win32gui = win32process = None
try:
    from PIL import Image, ImageTk
except Exception:
    Image = ImageTk = None
try:
    import numpy as np
except Exception:
    np = None
try:
    from windows_capture import WindowsCapture
except Exception:
    WindowsCapture = None
from datetime import datetime, date

def _log(msg):
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {msg}\n")
    except Exception:
        pass


try:
    from advanced_monitor_store import local_store_path, load_daily_stats, save_daily_stats, default_stats
except Exception as _monitor_store_import_error:
    local_store_path = load_daily_stats = save_daily_stats = default_stats = None
    _log("advanced monitor store import: " + repr(_monitor_store_import_error))


# ───────────────────────── 감시 기능 정의 ─────────────────────────
# key      : 내부 이름 (기존 hp1 / hp2 / mp / pet / monster / redblood 유지 + mp1 추가)
# rect     : 영역 설정 키 (config의 *_rect; mp는 하위 호환을 위해 계정2 MP로 유지)
FEATURES = [
    {"key": "hp1", "enable": "enable_hp1", "rect": "hp1_rect", "label": "계정1 HP", "short": "계정1 HP", "color": "#ff5555"},
    {"key": "mp1", "enable": "enable_mp1", "rect": "mp1_rect", "label": "계정1 MP", "short": "계정1 MP", "color": "#38d9a9"},
    {"key": "hp2", "enable": "enable_hp2", "rect": "hp2_rect", "label": "계정2 HP", "short": "계정2 HP", "color": "#ff9f43"},
    {"key": "mp", "enable": "enable_mp", "rect": "mp_rect", "label": "계정2 MP", "short": "계정2 MP", "color": "#4dabf7"},
    {"key": "pet", "enable": "enable_pet", "rect": "pet_area_rect", "label": "펫 감시구역", "short": "펫 HP", "color": "#ffd43b"},
    {"key": "monster", "enable": "enable_monster", "rect": "monster_rect", "label": "선공몹 감시구역", "short": "선공몹", "color": "#cc5de8"},
    {"key": "redblood", "enable": "enable_redblood", "rect": "redblood_rect", "label": "적혈 감시구역", "short": "적혈", "color": "#ff8787"},
]
FEATURE_BY_KEY = {f["key"]: f for f in FEATURES}
RECT_TO_FEATURE = {f["rect"]: f["key"] for f in FEATURES}
KEYS = [f["key"] for f in FEATURES]
DEFAULT_INTERVAL = {"hp1": 0.5, "mp1": 0.5, "hp2": 0.5, "mp": 0.5, "pet": 2.0, "monster": 2.0, "redblood": 2.0}
SCREEN_LABEL = "화면 좌표"

# 캡처 상태 코드 → (표시 색)
STATE_COLORS = {
    "ok": "#145a32",
    "waiting": "#b9770e",
    "minimized": "#b9770e",
    "closed": "#b02a37",
    "error": "#b02a37",
    "disconnected": "#6c757d",
}
DOWN_STATES = ("disconnected", "closed", "error", "minimized")


# ───────────────────────── 창 목록 도우미 ─────────────────────────
def _process_name_map():
    """{PID: 실행 파일 이름}. 시스템 프로세스 스냅샷을 1번 받아 만든다.

    v8.2: 게임을 포함한 어떤 프로세스에도 OpenProcess로 핸들을 열지 않는다.
    (CreateToolhelp32Snapshot은 프로세스 목록만 읽으며 대상 프로세스를 열지 않는다.)
    실패하면 빈 사전을 돌려주고, 이름 없이도 창 선택·캡처는 동일하게 동작한다.
    """
    names = {}
    if sys.platform != "win32":
        return names
    try:
        from ctypes import wintypes

        class PROCESSENTRY32W(ctypes.Structure):
            _fields_ = [
                ("dwSize", wintypes.DWORD),
                ("cntUsage", wintypes.DWORD),
                ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.c_size_t),
                ("th32ModuleID", wintypes.DWORD),
                ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD),
                ("pcPriClassBase", ctypes.c_long),
                ("dwFlags", wintypes.DWORD),
                ("szExeFile", ctypes.c_wchar * 260),
            ]

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
        k32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
        k32.Process32FirstW.restype = wintypes.BOOL
        k32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        k32.Process32NextW.restype = wintypes.BOOL
        k32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        k32.CloseHandle.argtypes = [wintypes.HANDLE]

        snap = k32.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS (프로세스 목록만)
        if not snap or snap == ctypes.c_void_p(-1).value:
            return names
        try:
            pe = PROCESSENTRY32W()
            pe.dwSize = ctypes.sizeof(PROCESSENTRY32W)
            ok = k32.Process32FirstW(snap, ctypes.byref(pe))
            while ok:
                names[int(pe.th32ProcessID)] = pe.szExeFile
                ok = k32.Process32NextW(snap, ctypes.byref(pe))
        finally:
            k32.CloseHandle(snap)
    except Exception:
        pass
    return names


def process_exe_name(pid, name_map=None):
    """PID의 실행 파일 이름 (가능한 경우만). 같은 이름의 창을 구분하는 보조 정보."""
    if not pid:
        return ""
    if name_map is None:
        name_map = _process_name_map()
    return name_map.get(int(pid), "")


def enum_windows(only_ontop=True):
    """보이는 최상위 창 목록. 이 프로그램 자신의 창은 제외."""
    items = []
    if win32gui is None or win32process is None:
        return items
    my_pid = os.getpid()
    name_map = _process_name_map()  # 프로세스 핸들을 열지 않고 PID→이름 목록 1회 조회

    def cb(hwnd, _):
        try:
            if not win32gui.IsWindowVisible(hwnd):
                return True
            title = win32gui.GetWindowText(hwnd).strip()
            cls = win32gui.GetClassName(hwnd)
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            if pid == my_pid:
                return True
            exe = process_exe_name(pid, name_map)
            if only_ontop:
                if "ontop" not in (title + " " + cls + " " + exe).lower():
                    return True
            elif not title and "ontop" not in cls.lower():
                return True
            try:
                l, t, r, b = win32gui.GetWindowRect(hwnd)
            except Exception:
                l = t = r = b = 0
            items.append({"hwnd": int(hwnd), "pid": int(pid), "title": title, "cls": cls, "exe": exe,
                          "pos": (l, t), "size": (r - l, b - t)})
        except Exception:
            pass
        return True

    win32gui.EnumWindows(cb, None)
    items.sort(key=lambda x: ("ontop" not in (x["title"] + x["exe"]).lower(), x["title"].lower(), x["hwnd"]))
    return items


# ───────────────────────── 펫 HP바 감지 도우미 (v8.2: 바 크기 자동 탐색) ─────────────────────────
PET_HOLD_SEC = 8.0          # 한두 번 못 찾아도 마지막 값을 유지하는 시간(초)
PET_DEBUG_MAX_FILES = 100   # pet_debug 폴더에 남길 PNG 최대 개수
PET_DEBUG_MIN_GAP = 3.0     # 덤프 최소 간격(초)


def _median(values):
    vals = sorted(values)
    n = len(vals)
    if n == 0:
        return 0.0
    return float(vals[n // 2]) if n % 2 else (vals[n // 2 - 1] + vals[n // 2]) / 2.0


def _pet_cumsum(mask):
    import numpy as np
    c = np.zeros((mask.shape[0] + 1, mask.shape[1] + 1), dtype=np.int32)
    c[1:, 1:] = mask.astype(np.int32).cumsum(0).cumsum(1)
    return c


def _pet_box(c, y0, x0, y1, x1):
    # 적분 이미지 박스 합 (스칼라/배열 모두 가능)
    return c[y1, x1] - c[y0, x1] - c[y1, x0] + c[y0, x0]


def _pet_dark_run_widths(dark, wmin, W):
    """가로로 긴 어두운 줄(바 테두리)의 길이에서 바 폭 후보를 뽑는다. 위·아래 테두리라 최소 2줄 이상 지지."""
    import numpy as np
    from collections import Counter
    lens = Counter()
    for y in np.flatnonzero(dark.sum(axis=1) >= wmin):
        xs = np.flatnonzero(dark[y])
        for grp in np.split(xs, np.where(np.diff(xs) > 2)[0] + 1):
            L = int(grp[-1] - grp[0] + 1)
            if L >= wmin:
                lens[L] += 1
    support = {L: sum(lens.get(L + d, 0) for d in (-1, 0, 1)) for L in lens}
    top = [L for L in sorted(support, key=lambda k: -support[k]) if support[L] >= 2][:12]
    keep = set()
    for L in top:
        for d in range(-2, 3):
            if wmin <= L + d <= W:
                keep.add(L + d)
    return sorted(keep)


def _pet_percent(red, white, x, y, w, h):
    """가운데 줄만 보고 '빨강→흰색' 경계 위치를 계단함수로 맞춰 퍼센트를 낸다 (분모는 고정 내부 폭)."""
    import numpy as np
    m = max(1, int(round(h * 0.25)))
    y0, y1 = y + m, y + h - m
    if y1 <= y0:
        return None
    rr = red[y0:y1, x + 1:x + w - 1].mean(axis=0)
    ww = white[y0:y1, x + 1:x + w - 1].mean(axis=0)
    is_r = rr >= 0.5
    is_w = (~is_r) & (ww >= 0.5)
    n = len(rr)
    if n < 8 or int(is_r.sum() + is_w.sum()) < 8:
        return None
    ones = np.concatenate(([0], np.cumsum(is_r)))
    zeros = np.concatenate(([0], np.cumsum(is_w)))
    k = np.arange(n + 1)
    cost = zeros[k] + (ones[n] - ones[k])      # 왼쪽에 흰색 + 오른쪽에 빨강이 섞인 개수
    ks = np.flatnonzero(cost == cost.min())
    if ks[-1] == n:
        kk = float(n)
    elif ks[0] == 0:
        kk = 0.0
    else:
        kk = (ks[0] + ks[-1]) / 2.0
    return int(round(100.0 * kk / n))


def pet_find_bars(arr, band=None, hband=None, wmin=40, aspect=(0.065, 0.115), thrs=(80, 140), max_pets=3):
    """펫 HP바 후보를 찾아 [{'x','y','w','h','pct','score'}] 로 돌려준다 (y 순).

    - 바 폭을 고정하지 않는다: 어두운 가로 테두리 길이에서 폭을 스스로 찾는다 (band가 있으면 그 폭 범위만).
    - 인정 조건은 모두 만족해야 한다: 좌우 세로 테두리 + 아래 테두리 + (위 테두리) + 가운데 줄이 빨강/흰색으로 채워짐 + 가로세로비.
    - 같은 화면의 펫 바는 폭이 같으므로 폭이 비슷한 후보끼리 묶어 가장 그럴듯한 묶음만 쓴다.
    - 캐릭터 본인 HP/MP 이중 바(바로 위/아래에 파란 MP바)와 파티 마커(노란 왕관/별)가 붙은 바는 제외.
    """
    import numpy as np
    H, W = arr.shape[:2]
    if H < 6 or W < wmin:
        return []
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    mx = arr.max(axis=2)
    mn = arr.min(axis=2)
    red = (r > 90) & (r > g * 1.8) & (b >= g * 0.9)            # 크림슨 계열 (주황/갈색 털 제외)
    white = (mn > 190) & ((mx - mn) < 45)
    blue = (b > 90) & (b > r * 1.3) & (b > g * 1.05)
    cr, cw, cb = _pet_cumsum(red), _pet_cumsum(white), _pet_cumsum(blue)

    cands = []
    darks = {thr: (mx < thr) for thr in thrs}
    if band is not None:
        widths = list(range(max(wmin, band[0]), min(W, band[1]) + 1))
    else:
        # 폭 후보는 모든 어두움 기준에서 모은다 (흰 부분 때문에 한 기준에서는 줄이 끊겨 짧게 보일 수 있음)
        wset = set()
        for d in darks.values():
            wset.update(_pet_dark_run_widths(d, wmin, W))
        widths = sorted(wset)
    for thr in thrs:
        dark = darks[thr]
        cd = _pet_cumsum(dark)
        by_h = {}
        for w in widths:
            hlo = max(4, int(math.ceil(aspect[0] * w)))
            hhi = min(H, int(math.floor(aspect[1] * w)))
            if hband is not None:
                hlo, hhi = max(hlo, hband[0] - 1), min(hhi, hband[1] + 1)
            for h in range(hlo, hhi + 1):
                by_h.setdefault(h, []).append(w)
        for h, ws in by_h.items():
            nh = H - h + 1
            if nh <= 0:
                continue
            # col[y, x] = (y..y+h-1) 세로줄 x 의 어두운 픽셀 수
            col = cd[h:H + 1, 1:W + 1] - cd[0:nh, 1:W + 1] - cd[h:H + 1, 0:W] + cd[0:nh, 0:W]
            m = max(1, int(round(h * 0.25)))
            for w in ws:
                nw = W - w + 1
                area = (h - 2 * m) * (w - 2)
                if nw <= 0 or area <= 0:
                    continue
                ok = (col[:, 0:nw] >= 0.8 * h) & (col[:, w - 1:w - 1 + nw] >= 0.8 * h)
                ys, xs = np.nonzero(ok)
                if ys.size == 0:
                    continue
                B = _pet_box(cd, ys + h - 1, xs, ys + h, xs + w)
                T = _pet_box(cd, ys, xs, ys + 1, xs + w)
                y0, y1 = ys + m, ys + h - m
                comp = (_pet_box(cr, y0, xs + 1, y1, xs + w - 1) + _pet_box(cw, y0, xs + 1, y1, xs + w - 1)) / float(area)
                sel = (B >= 0.8 * w) & (T >= 0.5 * w) & (comp >= 0.85)
                if not sel.any():
                    continue
                sc = (col[ys, xs] + col[ys, xs + w - 1]) / float(h) + B / float(w) + T / float(w) + 2.0 * comp
                for i in np.flatnonzero(sel):
                    cands.append((float(sc[i]), int(xs[i]), int(ys[i]), int(w), int(h)))
    if not cands:
        return []

    cands.sort(key=lambda t: -t[0])
    kept = []
    for c in cands[:6000]:       # 같은 바의 크기·위치 변형 후보가 많아서 넉넉히 (그 뒤 겹침 제거)
        if all(not (abs(c[1] - k[1]) < max(c[3], k[3]) * 0.8 and abs(c[2] - k[2]) < max(c[4], k[4])) for k in kept):
            kept.append(c)
        if len(kept) >= 12:
            break
    if band is None and kept:
        best = None
        for c in kept:
            grp = [k for k in kept if abs(k[3] - c[3]) <= 0.08 * c[3]]
            good = sum(1 for k in grp if 0.07 <= k[4] / float(k[3]) <= 0.11)
            key = (good, len(grp), sum(k[0] for k in grp))
            if best is None or key > best[0]:
                best = (key, grp)
        kept = best[1]

    out = []
    for score, x, y, w, h in kept:
        # 캐릭터 본인 HP/MP 이중 바: HP 바로 아래(또는 위)에 파란 MP바가 붙어 있으면 펫이 아님
        yb, ya = min(H, y + 2 * h), max(0, y - h)
        stack = _pet_box(cb, y + h - 1, x + 1, yb, x + w - 1) + _pet_box(cb, ya, x + 1, y + 1, x + w - 1)
        if stack >= 1.2 * w:
            continue
        # 파티 마커(노란 왕관/별) 덩어리가 바 위에 있으면 파티원 바 → 제외 (v8.1과 동일 규칙, 크기에 맞춰 보정)
        s = w / 83.0
        cx = x + w // 2
        yy0, yy1 = max(0, y - int(round(36 * s))), max(0, y - max(1, int(round(2 * s))))
        xx0, xx1 = max(0, cx - int(round(20 * s))), min(W, cx + int(round(20 * s)) + 1)
        if yy1 > yy0 and xx1 > xx0:
            reg = arr[yy0:yy1, xx0:xx1]
            yellow = (reg[:, :, 0] > 150) & (reg[:, :, 1] > 125) & (reg[:, :, 2] < 110) & \
                     ((reg[:, :, 0] - reg[:, :, 2]) > 65) & ((reg[:, :, 1] - reg[:, :, 2]) > 45)
            if int(yellow.sum()) >= max(3, int(round(4 * min(1.0, s * s)))):
                continue
        pct = _pet_percent(red, white, x, y, w, h)
        if pct is None:
            continue
        out.append({"x": x, "y": y, "w": w, "h": h, "pct": int(pct), "score": float(score)})
        if len(out) >= max_pets:
            break
    out.sort(key=lambda d: (d["y"], d["x"]))
    return out


# ───────────────────────── 영역 선택 도구 ─────────────────────────
class AreaSelector:
    """화면 전체를 반투명하게 덮고 마우스 드래그로 사각형 영역을 선택하는 도구 (화면 좌표 모드)"""
    def __init__(self, parent, callback, on_cancel=None):
        self.callback = callback
        self.on_cancel = on_cancel
        self.top = tk.Toplevel(parent)
        self.top.attributes("-fullscreen", True)
        self.top.attributes("-alpha", 0.3)
        self.top.attributes("-topmost", True)
        self.top.config(bg="black", cursor="cross")

        self.canvas = tk.Canvas(self.top, bg="black", highlightthickness=0)
        self.canvas.pack(fill=tk.BOTH, expand=True)

        self.start_x = None
        self.start_y = None
        self.rect = None

        self.canvas.bind("<ButtonPress-1>", self.on_press)
        self.canvas.bind("<B1-Motion>", self.on_drag)
        self.canvas.bind("<ButtonRelease-1>", self.on_release)
        self.top.bind("<Escape>", self.cancel)

    def cancel(self, event=None):
        self.top.destroy()
        if self.on_cancel:
            self.on_cancel()

    def on_press(self, event):
        self.start_x = event.x
        self.start_y = event.y
        self.rect = self.canvas.create_rectangle(
            self.start_x, self.start_y, self.start_x, self.start_y,
            outline="red", width=2, fill="white"
        )

    def on_drag(self, event):
        self.canvas.coords(self.rect, self.start_x, self.start_y, event.x, event.y)

    def on_release(self, event):
        end_x, end_y = event.x, event.y
        self.top.destroy()
        x1, x2 = min(self.start_x, end_x), max(self.start_x, end_x)
        y1, y2 = min(self.start_y, end_y), max(self.start_y, end_y)
        if (x2 - x1) > 5 and (y2 - y1) > 2:
            self.callback((x1, y1, x2 - x1, y2 - y1))
        elif self.on_cancel:
            self.on_cancel()


def zoom_canvas_to_image_rect(x1, y1, x2, y2, zoom, img_w, img_h, min_w=4, min_h=2):
    """확대된 캔버스 좌표를 원본 이미지 픽셀 사각형 (x, y, w, h)로 변환한다."""
    if zoom <= 0 or img_w <= 0 or img_h <= 0:
        return None
    lx1, lx2 = sorted((x1, x2))
    ly1, ly2 = sorted((y1, y2))
    ox1 = int(lx1 / zoom)
    oy1 = int(ly1 / zoom)
    ox2 = int(lx2 / zoom)
    oy2 = int(ly2 / zoom)
    ow = max(0, ox2 - ox1)
    oh = max(0, oy2 - oy1)
    if ow < min_w or oh < min_h:
        return None
    ox1 = max(0, min(img_w - 1, ox1))
    oy1 = max(0, min(img_h - 1, oy1))
    ow = max(1, min(img_w - ox1, ow))
    oh = max(1, min(img_h - oy1, oh))
    return (ox1, oy1, ow, oh)


class ZoomAreaSelector:
    """HP/MP바·감시구역·펫 HP 표본 등 모든 영역 지정을 위한 확대/축소·이동 지원 선택기.

    - 마우스 휠: 커서 기준 확대/축소
    - 버튼: 맞춤 / 1x / 2x / 4x / + / -
    - 가운데 버튼 또는 Shift+드래그: 화면 이동(팬)
    - 좌클릭 드래그: 영역 선택 (원본 픽셀 좌표로 콜백)
    """
    ZOOM_STEPS = (0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0, 8.0)

    def __init__(self, parent, pil_image, callback, title, existing=None,
                 hint_text=None, prompt_text="드래그로 영역 선택", min_size=(4, 2), on_cancel=None):
        self.callback = callback
        self.on_cancel = on_cancel
        self.min_size = (max(1, int(min_size[0])), max(1, int(min_size[1])))
        self._closed = False
        self.pil = pil_image.convert("RGB")
        self.ow, self.oh = self.pil.size
        self.top = tk.Toplevel(parent)
        self.top.title(f"영역 지정 - {title}")
        self.top.attributes("-topmost", True)
        self.top.geometry("1000x720")
        self.top.minsize(640, 480)

        # ── 툴바 ──
        bar = tk.Frame(self.top)
        bar.pack(fill="x", padx=4, pady=3)
        tk.Label(bar, text="확대:", font=("맑은 고딕", 9)).pack(side="left")
        for label, cmd in [
            ("맞춤", self.zoom_fit),
            ("1x", lambda: self.set_zoom(1.0)),
            ("2x", lambda: self.set_zoom(2.0)),
            ("4x", lambda: self.set_zoom(4.0)),
            ("−", self.zoom_out),
            ("+", self.zoom_in),
        ]:
            tk.Button(bar, text=label, width=4, font=("맑은 고딕", 9), command=cmd).pack(side="left", padx=1)
        self.zoom_label = tk.Label(bar, text="100%", width=6, font=("맑은 고딕", 9, "bold"), fg="#1c7ed6")
        self.zoom_label.pack(side="left", padx=6)
        self.size_label = tk.Label(bar, text=prompt_text, font=("맑은 고딕", 9), fg="#555")
        self.size_label.pack(side="left", padx=8)
        tk.Button(bar, text="취소 (ESC)", font=("맑은 고딕", 9), command=self.cancel).pack(side="right", padx=4)

        if hint_text is None:
            hint_text = "휠=확대/축소  ·  Shift+드래그 또는 가운데버튼=이동  ·  좌클릭 드래그=영역 선택"
            if existing:
                hint_text += "  ·  초록 점선=현재 저장된 영역"
        hint = tk.Label(
            self.top,
            text=hint_text,
            font=("맑은 고딕", 8), fg="#666", anchor="w",
        )
        hint.pack(fill="x", padx=6)

        # ── 스크롤 캔버스 ──
        wrap = tk.Frame(self.top)
        wrap.pack(fill="both", expand=True)
        self.vbar = tk.Scrollbar(wrap, orient="vertical")
        self.hbar = tk.Scrollbar(wrap, orient="horizontal")
        self.canvas = tk.Canvas(
            wrap, bg="#1a1a1a", cursor="cross", highlightthickness=0,
            xscrollcommand=self.hbar.set, yscrollcommand=self.vbar.set,
        )
        self.vbar.config(command=self.canvas.yview)
        self.hbar.config(command=self.canvas.xview)
        self.vbar.pack(side="right", fill="y")
        self.hbar.pack(side="bottom", fill="x")
        self.canvas.pack(side="left", fill="both", expand=True)

        self.zoom = 1.0
        self.photo = None
        self.img_id = None
        self.existing = existing
        self.exist_id = None
        self.start = None
        self.rect_id = None
        self._panning = False
        self._pan_origin = None
        self._scroll_origin = None

        self.canvas.bind("<ButtonPress-1>", self.press)
        self.canvas.bind("<B1-Motion>", self.drag)
        self.canvas.bind("<ButtonRelease-1>", self.release)
        self.canvas.bind("<MouseWheel>", self.on_wheel)          # Windows
        self.canvas.bind("<Button-4>", lambda e: self.on_wheel_linux(e, 1))
        self.canvas.bind("<Button-5>", lambda e: self.on_wheel_linux(e, -1))
        self.canvas.bind("<Shift-ButtonPress-1>", self.pan_start)
        self.canvas.bind("<Shift-B1-Motion>", self.pan_move)
        self.canvas.bind("<Shift-ButtonRelease-1>", self.pan_end)
        self.canvas.bind("<ButtonPress-2>", self.pan_start)
        self.canvas.bind("<B2-Motion>", self.pan_move)
        self.canvas.bind("<ButtonRelease-2>", self.pan_end)
        self.top.bind("<Escape>", self.cancel)
        self.top.protocol("WM_DELETE_WINDOW", self.cancel)
        self.top.bind("<plus>", lambda e: self.zoom_in())
        self.top.bind("<minus>", lambda e: self.zoom_out())
        self.top.bind("<KP_Add>", lambda e: self.zoom_in())
        self.top.bind("<KP_Subtract>", lambda e: self.zoom_out())
        self.top.bind("<Control-MouseWheel>", self.on_wheel)

        self.top.update_idletasks()
        self.zoom_fit()

    def cancel(self, event=None):
        if self._closed:
            return
        self._closed = True
        try:
            self.top.destroy()
        except Exception:
            pass
        if self.on_cancel:
            self.on_cancel()

    def _nearest_step(self, z):
        return min(self.ZOOM_STEPS, key=lambda s: abs(s - z))

    def zoom_fit(self):
        self.top.update_idletasks()
        cw = max(100, self.canvas.winfo_width())
        ch = max(100, self.canvas.winfo_height())
        if cw < 50 or ch < 50:
            cw, ch = 960, 600
        z = min(cw / max(1, self.ow), ch / max(1, self.oh), 4.0)
        self.set_zoom(max(0.5, z), center=False)

    def zoom_in(self):
        steps = [s for s in self.ZOOM_STEPS if s > self.zoom + 1e-6]
        self.set_zoom(steps[0] if steps else self.ZOOM_STEPS[-1])

    def zoom_out(self):
        steps = [s for s in self.ZOOM_STEPS if s < self.zoom - 1e-6]
        self.set_zoom(steps[-1] if steps else self.ZOOM_STEPS[0])

    def set_zoom(self, z, center=True, pivot=None):
        z = max(self.ZOOM_STEPS[0], min(self.ZOOM_STEPS[-1], float(z)))
        # 현재 뷰 중심(또는 피벗)을 원본 좌표로 기억
        if center and self.photo is not None:
            if pivot is None:
                cx = self.canvas.canvasx(self.canvas.winfo_width() / 2)
                cy = self.canvas.canvasy(self.canvas.winfo_height() / 2)
            else:
                cx, cy = pivot
            ox, oy = cx / self.zoom, cy / self.zoom
        else:
            ox = oy = None

        self.zoom = z
        dw = max(1, int(round(self.ow * z)))
        dh = max(1, int(round(self.oh * z)))
        # 큰 확대 시 NEAREST가 픽셀 경계를 보기 쉬움
        resample = Image.Resampling.NEAREST if z >= 2.0 else Image.Resampling.LANCZOS
        disp = self.pil.resize((dw, dh), resample)
        self.photo = ImageTk.PhotoImage(disp)
        self.canvas.delete("all")
        self.img_id = self.canvas.create_image(0, 0, image=self.photo, anchor="nw")
        self.canvas.config(scrollregion=(0, 0, dw, dh))
        self.zoom_label.config(text=f"{int(round(z * 100))}%")

        if self.existing:
            try:
                ex, ey, ew, eh = self.existing
                self.exist_id = self.canvas.create_rectangle(
                    ex * z, ey * z, (ex + ew) * z, (ey + eh) * z,
                    outline="#00ff66", width=2, dash=(4, 2),
                )
            except Exception:
                pass

        if ox is not None:
            # 피벗이 같은 화면 위치에 오도록 스크롤
            if pivot is not None:
                mx = pivot[0] - self.canvas.canvasx(0)
                my = pivot[1] - self.canvas.canvasy(0)
                nx, ny = ox * z, oy * z
                self.canvas.xview_moveto(max(0.0, (nx - mx) / max(1, dw)))
                self.canvas.yview_moveto(max(0.0, (ny - my) / max(1, dh)))
            else:
                self.canvas.xview_moveto(max(0.0, (ox * z - self.canvas.winfo_width() / 2) / max(1, dw)))
                self.canvas.yview_moveto(max(0.0, (oy * z - self.canvas.winfo_height() / 2) / max(1, dh)))

        self.rect_id = None
        self.start = None

    def on_wheel(self, e):
        # Windows: e.delta = 120 / -120
        direction = 1 if e.delta > 0 else -1
        self._wheel_at(e.x, e.y, direction)

    def on_wheel_linux(self, e, direction):
        self._wheel_at(e.x, e.y, direction)

    def _wheel_at(self, mx, my, direction):
        # 커서 아래 원본 좌표 유지
        cx = self.canvas.canvasx(mx)
        cy = self.canvas.canvasy(my)
        idx = min(range(len(self.ZOOM_STEPS)), key=lambda i: abs(self.ZOOM_STEPS[i] - self.zoom))
        nidx = max(0, min(len(self.ZOOM_STEPS) - 1, idx + direction))
        if self.ZOOM_STEPS[nidx] == self.zoom:
            return
        self.set_zoom(self.ZOOM_STEPS[nidx], center=True, pivot=(cx, cy))

    def pan_start(self, e):
        self._panning = True
        self._pan_origin = (e.x, e.y)
        self._scroll_origin = (self.canvas.xview()[0], self.canvas.yview()[0])
        self.canvas.config(cursor="fleur")
        return "break"

    def pan_move(self, e):
        if not self._panning:
            return
        dx = e.x - self._pan_origin[0]
        dy = e.y - self._pan_origin[1]
        dw = max(1, int(round(self.ow * self.zoom)))
        dh = max(1, int(round(self.oh * self.zoom)))
        nx = self._scroll_origin[0] - dx / max(1, dw)
        ny = self._scroll_origin[1] - dy / max(1, dh)
        self.canvas.xview_moveto(max(0.0, min(1.0, nx)))
        self.canvas.yview_moveto(max(0.0, min(1.0, ny)))
        return "break"

    def pan_end(self, e):
        self._panning = False
        self.canvas.config(cursor="cross")
        return "break"

    def press(self, e):
        if self._panning:
            return
        self.start = (self.canvas.canvasx(e.x), self.canvas.canvasy(e.y))
        if self.rect_id is not None:
            self.canvas.delete(self.rect_id)
        self.rect_id = self.canvas.create_rectangle(
            self.start[0], self.start[1], self.start[0], self.start[1],
            outline="#ff4444", width=2,
        )

    def drag(self, e):
        if self.start is None or self.rect_id is None:
            return
        x = self.canvas.canvasx(e.x)
        y = self.canvas.canvasy(e.y)
        self.canvas.coords(self.rect_id, self.start[0], self.start[1], x, y)
        z = self.zoom
        w = abs(x - self.start[0]) / z
        h = abs(y - self.start[1]) / z
        self.size_label.config(text=f"선택 중: {int(w)} × {int(h)} px  (원본 기준)")

    def release(self, e):
        if self.start is None:
            return
        x2 = self.canvas.canvasx(e.x)
        y2 = self.canvas.canvasy(e.y)
        x1, y1 = self.start
        self.start = None
        rect = zoom_canvas_to_image_rect(
            x1, y1, x2, y2, self.zoom, self.ow, self.oh,
            min_w=self.min_size[0], min_h=self.min_size[1],
        )
        if rect is None:
            self.size_label.config(text="너무 작음 — 영역을 조금 더 크게 드래그하세요")
            if self.rect_id is not None:
                self.canvas.delete(self.rect_id)
                self.rect_id = None
            return
        self._closed = True
        self.top.destroy()
        self.callback(rect)


# 기존 WindowAreaSelector 참조 호환: 확대/축소 + Shift 이동 기능 기본 적용
WindowAreaSelector = ZoomAreaSelector


# ───────────────────────── 감시 창 1개 = WindowSource 1개 ─────────────────────────
class WindowSource:
    """감시 창 하나의 캡처 연결 + 최신 프레임 + 창별 감시 영역.

    v3의 target_hwnd / latest_window_frame / window_capture 가 창마다 하나씩 따로 존재한다고 보면 된다.
    한 창의 캡처가 끊겨도 다른 WindowSource에는 영향이 없다.
    """
    def __init__(self, sid, name, hwnd=None, title="", cls="", pid=None, exe=""):
        self.id = sid
        self.name = name
        self.hwnd = int(hwnd) if hwnd else None
        self.title = title or ""
        self.cls = cls or ""
        self.pid = pid
        self.exe = exe or ""
        self.account_label = "미지정"
        self.rects = {}        # {"hp1_rect": [x, y, w, h], ...}  창 내부 좌표
        self.rect_sizes = {}   # {"hp1_rect": [W, H]}  영역을 지정할 당시의 창 캡처 크기
        self.start_error = ""
        self._lock = threading.Lock()
        self._frame = None     # numpy BGRA (H, W, 4)
        self.frame_count = 0
        self.last_frame_ts = 0.0
        self.started_at = 0.0
        self.capture = None
        self.control = None
        self.error = ""
        self.closed = False

    # ── 저장 / 복원 ──
    def to_dict(self):
        return {"id": self.id, "name": self.name, "hwnd": self.hwnd, "title": self.title, "cls": self.cls,
                "pid": self.pid, "exe": self.exe, "account_label": self.account_label,
                "rects": {k: list(v) for k, v in self.rects.items() if v},
                "rect_sizes": {k: list(v) for k, v in self.rect_sizes.items() if v}}

    @classmethod
    def from_dict(cls_, d):
        s = cls_(str(d["id"]), str(d.get("name") or "감시 창"), d.get("hwnd"), d.get("title", ""),
                 d.get("cls", ""), d.get("pid"), d.get("exe", ""))
        account_label = str(d.get("account_label") or "미지정")
        s.account_label = account_label if account_label in ("계정1", "계정2", "미지정") else "미지정"
        for k, v in (d.get("rects") or {}).items():
            if k in RECT_TO_FEATURE and v and len(v) == 4:
                s.rects[k] = [int(x) for x in v]
        for k, v in (d.get("rect_sizes") or {}).items():
            if k in RECT_TO_FEATURE and v and len(v) == 2:
                s.rect_sizes[k] = [int(x) for x in v]
        return s

    # ── 캡처 시작 / 중지 ──
    def start(self):
        self.stop()
        self.start_error = ""
        if WindowsCapture is None:
            self.start_error = "windows-capture 모듈 없음"
            raise RuntimeError("windows-capture 모듈이 필요합니다. 설치 BAT를 실행하세요.")
        if not self.hwnd:
            self.start_error = "HWND 없음"
            raise RuntimeError("연결할 창 핸들(HWND)이 없습니다.")
        if win32gui is not None and not win32gui.IsWindow(self.hwnd):
            self.start_error = "창이 존재하지 않음"
            raise RuntimeError("창이 존재하지 않습니다. 창을 다시 선택하세요.")
        with self._lock:
            self._frame = None
            self.frame_count = 0
            self.last_frame_ts = 0.0
        self.error = ""
        self.closed = False
        try:
            cap = WindowsCapture(cursor_capture=False, draw_border=False, minimum_update_interval=100,
                                 window_hwnd=int(self.hwnd))
        except TypeError as exc:
            self.start_error = "windows-capture 버전이 낮음"
            raise RuntimeError("설치된 windows-capture 가 window_hwnd 를 지원하지 않습니다.\n"
                               "설치 BAT를 다시 실행(pip install -U windows-capture)해 주세요.") from exc
        owner = self

        @cap.event
        def on_frame_arrived(frame, capture_control):
            owner._on_frame(frame)

        @cap.event
        def on_closed():
            owner._on_closed()

        self.capture = cap
        self.started_at = time.time()
        try:
            self.control = cap.start_free_threaded()
        except Exception as exc:
            self.capture = None
            self.control = None
            self.start_error = str(exc)[:60]
            raise

    def stop(self):
        ctl = self.control
        self.control = None
        self.capture = None
        if ctl is not None:
            try:
                ctl.stop()
            except Exception:
                pass
        with self._lock:
            self._frame = None
            self.frame_count = 0

    def _on_frame(self, frame):
        try:
            arr = frame.frame_buffer.copy()   # BGRA, 이 버퍼는 재사용되므로 복사
            with self._lock:
                self._frame = arr
                self.frame_count += 1
                self.last_frame_ts = time.time()
            self.error = ""
        except Exception as exc:
            self.error = str(exc)

    def _on_closed(self):
        self.closed = True

    # ── 상태 ──
    def state(self):
        """(상태코드, 표시 문구)"""
        if self.capture is None:
            return ("disconnected", "연결 안 됨" + (f" · {self.start_error}" if self.start_error else ""))
        if self.error:
            return ("error", "캡처 오류: " + self.error[:60])
        if self.closed:
            return ("closed", "창이 닫혔거나 캡처가 중단됨")
        if win32gui is not None and self.hwnd:
            try:
                if not win32gui.IsWindow(self.hwnd):
                    return ("closed", "창이 닫힘")
                if win32gui.IsIconic(self.hwnd):
                    return ("minimized", "창이 최소화되어 캡처 중단")
            except Exception:
                pass
        with self._lock:
            n = self.frame_count
        if n == 0:
            return ("waiting", "첫 프레임 대기 중")
        return ("ok", "연결됨")

    def frame_size(self):
        with self._lock:
            arr = self._frame
        if arr is None:
            return None
        return (int(arr.shape[1]), int(arr.shape[0]))

    def frame_age(self):
        return (time.time() - self.last_frame_ts) if self.last_frame_ts else None

    # ── 프레임 읽기 ──
    def get_full_image(self):
        with self._lock:
            arr = self._frame
        if arr is None or Image is None or np is None:
            return None
        return Image.fromarray(np.ascontiguousarray(arr[:, :, 2::-1]), "RGB")

    def get_preview(self, max_w, max_h):
        """미리보기용 축소 이미지와 원본 크기 → (PIL, (W, H)) 또는 None"""
        with self._lock:
            arr = self._frame
        if arr is None or Image is None or np is None:
            return None
        H, W = arr.shape[:2]
        sc = min(max_w / W, max_h / H)
        img = Image.fromarray(np.ascontiguousarray(arr[:, :, 2::-1]), "RGB")
        img = img.resize((max(1, int(W * sc)), max(1, int(H * sc))), Image.Resampling.BILINEAR)
        return img, (int(W), int(H))

    def crop(self, x, y, w, h):
        """창 내부 좌표 (x, y, w, h) 영역을 RGB PIL 이미지로. 연결이 끊긴 창은 오래된 프레임을 쓰지 않고 오류를 낸다."""
        code, text = self.state()
        if code in DOWN_STATES:
            raise RuntimeError(f"[{self.name}] {text}")
        with self._lock:
            arr = self._frame
        if arr is None:
            raise RuntimeError(f"[{self.name}] 캡처 프레임을 아직 받지 못했습니다.")
        H, W = arr.shape[:2]
        if x < 0 or y < 0 or w <= 0 or h <= 0 or x + w > W or y + h > H:
            raise RuntimeError(f"[{self.name}] 감시 영역이 창 크기({W}×{H})를 벗어났습니다. 영역을 다시 지정하세요.")
        sub = np.ascontiguousarray(arr[y:y + h, x:x + w, 2::-1])
        return Image.fromarray(sub, "RGB")


# ───────────────────────── 감시 창 선택 대화상자 (미리보기 포함) ─────────────────────────
class WindowPickerDialog:
    """창 목록 + 선택한 창의 실제 영상 미리보기 + 표시 이름 입력.

    OnTopReplica 창이 여러 개면 제목이 모두 같아서 구분이 안 되므로,
    목록에서 고를 때마다 그 창의 실제 화면을 오른쪽에 보여준다.
    """
    PW, PH = 420, 250

    def __init__(self, app, existing=None):
        self.app = app
        self.existing = existing
        self.items = []
        self.gen = 0
        self._result = None
        self._photo = None
        self._sel_job = None
        self._poll_job = None

        top = self.top = tk.Toplevel(app.root)
        top.title("감시 창 다시 선택" if existing else "감시 창 추가")
        top.geometry("920x620")
        top.attributes("-topmost", True)
        top.protocol("WM_DELETE_WINDOW", self.close)

        msg = ("목록에서 창을 고르면 오른쪽에 그 창의 실제 화면이 표시됩니다. 같은 이름의 OnTopReplica 창은 화면으로 구분하세요.")
        tk.Label(top, text=msg, anchor="w", justify="left", wraplength=880).pack(fill="x", padx=8, pady=(8, 2))

        opt = tk.Frame(top)
        opt.pack(fill="x", padx=8)
        self.only_var = tk.BooleanVar(value=True)
        tk.Checkbutton(opt, text="OnTopReplica 창만 보기", variable=self.only_var, command=self.refresh).pack(side="left")
        tk.Button(opt, text="목록 새로고침", command=self.refresh).pack(side="left", padx=8)

        body = tk.Frame(top)
        body.pack(fill="both", expand=True, padx=8, pady=6)
        left = tk.Frame(body)
        left.pack(side="left", fill="both", expand=True)
        self.lb = tk.Listbox(left, font=("맑은 고딕", 9), exportselection=False)
        sb = tk.Scrollbar(left, command=self.lb.yview)
        self.lb.config(yscrollcommand=sb.set)
        self.lb.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")
        self.lb.bind("<<ListboxSelect>>", self._on_select)
        self.lb.bind("<Double-Button-1>", lambda e: self.accept())

        right = tk.Frame(body)
        right.pack(side="right", padx=(8, 0), anchor="n")
        self.canvas = tk.Canvas(right, width=self.PW, height=self.PH, bg="#1e1e1e", highlightthickness=1, highlightbackground="#555")
        self.canvas.pack()
        self.info_var = tk.StringVar(value="")
        tk.Label(right, textvariable=self.info_var, wraplength=self.PW, justify="left", anchor="w",
                 font=("맑은 고딕", 8), fg="#444").pack(fill="x", pady=4)

        # 이름 + 담당 기능
        bottom = tk.Frame(top)
        bottom.pack(fill="x", padx=8, pady=4)
        row = tk.Frame(bottom)
        row.pack(fill="x")
        tk.Label(row, text="표시 이름:", font=("맑은 고딕", 9, "bold")).pack(side="left")
        self.name_var = tk.StringVar(value=existing.name if existing else app.default_source_name())
        tk.Entry(row, textvariable=self.name_var, width=24, font=("맑은 고딕", 10)).pack(side="left", padx=6)
        tk.Label(row, text="예) 계정1 화면, 계정2 화면", font=("맑은 고딕", 8), fg="gray").pack(side="left")

        self.feat_vars = {}
        if existing is None:
            tk.Label(bottom, text="이 창에서 읽을 감시 기능 (체크한 기능은 이 창으로 배정됩니다. 다른 창에 배정돼 있던 기능은 이 창으로 옮겨집니다):",
                     anchor="w", font=("맑은 고딕", 8)).pack(fill="x", pady=(6, 0))
            grid = tk.Frame(bottom)
            grid.pack(fill="x")
            for i, f in enumerate(FEATURES):
                cur = app.get_feature_source(f["key"])
                var = tk.BooleanVar(value=(cur is None))
                self.feat_vars[f["key"]] = var
                hint = f" (현재: {cur.name})" if cur is not None else ""
                tk.Checkbutton(grid, text=f["short"] + hint, variable=var, font=("맑은 고딕", 8), anchor="w").grid(
                    row=i // 3, column=i % 3, sticky="w", padx=6)

        btns = tk.Frame(top)
        btns.pack(fill="x", padx=8, pady=8)
        tk.Button(btns, text="취소", width=10, command=self.close).pack(side="right", padx=4)
        tk.Button(btns, text="이 창으로 연결", width=16, font=("맑은 고딕", 9, "bold"), bg="#d1e7dd", command=self.accept).pack(side="right", padx=4)

        self.refresh()
        self._poll()

    # ── 목록 ──
    def refresh(self):
        self.items = enum_windows(self.only_var.get())
        self.lb.delete(0, "end")
        for it in self.items:
            reg = self.app.find_source_by_hwnd(it["hwnd"])
            w, h = it["size"]
            size_txt = "최소화" if w <= 0 or it["pos"][0] <= -30000 else f"{w}×{h}"
            txt = f"{it['title'] or '(제목 없음)'} | {it['exe'] or it['cls']} | HWND={it['hwnd']} | {size_txt}"
            if reg is not None:
                txt += f"   ★등록됨: {reg.name}"
            self.lb.insert("end", txt)
        if not self.items:
            self.info_var.set("표시할 창이 없습니다. 'OnTopReplica 창만 보기'를 해제하면 모든 창이 보입니다." if self.only_var.get()
                              else "표시할 창이 없습니다.")
        if self.existing is not None and self.existing.hwnd:
            for i, it in enumerate(self.items):
                if it["hwnd"] == self.existing.hwnd:
                    self.lb.selection_set(i)
                    self._on_select()
                    break

    # ── 미리보기 ──
    def _on_select(self, event=None):
        if self._sel_job is not None:
            try:
                self.top.after_cancel(self._sel_job)
            except Exception:
                pass
        self._sel_job = self.top.after(300, self._begin_preview)

    def _selected_item(self):
        sel = self.lb.curselection()
        if not sel or sel[0] >= len(self.items):
            return None
        return self.items[sel[0]]

    def _draw_text(self, text):
        self.canvas.delete("all")
        self._photo = None
        self.canvas.create_text(self.PW // 2, self.PH // 2, text=text, fill="#aaaaaa", width=self.PW - 30, justify="center")

    def _show(self, img, size, note):
        self.canvas.delete("all")
        self._photo = ImageTk.PhotoImage(img)
        self.canvas.create_image((self.PW - img.width) // 2, (self.PH - img.height) // 2, image=self._photo, anchor="nw")
        self.info_var.set(f"{note} · 캡처 크기 {size[0]}×{size[1]}")

    def _begin_preview(self):
        self._sel_job = None
        item = self._selected_item()
        if item is None:
            return
        self.gen += 1
        gen = self.gen
        reg = self.app.find_source_by_hwnd(item["hwnd"])
        if reg is not None and reg.state()[0] == "ok":
            res = reg.get_preview(self.PW, self.PH)
            if res:
                self._show(res[0], res[1], f"이미 등록된 창: {reg.name}")
                return
        self.info_var.set(f"{item['title'] or '(제목 없음)'} · HWND {item['hwnd']} · PID {item['pid']}")
        self._draw_text("미리보기 불러오는 중...")
        threading.Thread(target=self._grab, args=(gen, item), daemon=True).start()

    def _grab(self, gen, item):
        tmp = WindowSource("_preview", "미리보기", item["hwnd"], item["title"], item["cls"], item["pid"])
        img = None
        size = (0, 0)
        err = ""
        try:
            tmp.start()
            t0 = time.time()
            while gen == self.gen and time.time() - t0 < 4.0 and tmp.frame_count == 0:
                time.sleep(0.1)
            if tmp.frame_count:
                res = tmp.get_preview(self.PW, self.PH)
                if res:
                    img, size = res
            if img is None and not err:
                err = "프레임을 받지 못했습니다 (최소화됐거나 캡처할 수 없는 창일 수 있어요)"
        except Exception as exc:
            err = str(exc)
        finally:
            tmp.stop()
        if gen == self.gen:
            self._result = (gen, img, size, err)

    def _poll(self):
        try:
            res = self._result
            if res is not None and res[0] == self.gen:
                self._result = None
                _, img, size, err = res
                if img is not None:
                    self._show(img, size, "미리보기")
                else:
                    self._draw_text(err or "미리보기 실패")
            self._poll_job = self.top.after(150, self._poll)
        except Exception:
            pass

    # ── 확정 / 닫기 ──
    def accept(self):
        item = self._selected_item()
        if item is None:
            messagebox.showinfo("창 선택", "목록에서 감시할 창을 선택하세요.", parent=self.top)
            return
        name = self.name_var.get().strip() or self.app.default_source_name()
        other = self.app.find_source_by_hwnd(item["hwnd"])
        if other is not None and other is not self.existing:
            messagebox.showwarning("이미 등록된 창", f"이 창은 이미 '{other.name}'(으)로 등록되어 있습니다.", parent=self.top)
            return
        feats = [k for k, v in self.feat_vars.items() if v.get()]
        self.close()
        if self.existing is not None:
            self.app.rebind_source(self.existing, item, name)
        else:
            self.app.add_source(item, name, feats)

    def close(self):
        self.gen += 1  # 진행 중인 미리보기 캡처 중단
        for job in (self._sel_job, self._poll_job):
            if job is not None:
                try:
                    self.top.after_cancel(job)
                except Exception:
                    pass
        try:
            self.top.destroy()
        except Exception:
            pass
        if self.app.picker is self:
            self.app.picker = None


# ───────────────────────── 감시 창 관리 화면 (창마다 카드 + 실시간 미리보기) ─────────────────────────
class WindowManagerWindow:
    PW, PH = 340, 200

    def __init__(self, app):
        self.app = app
        top = self.top = tk.Toplevel(app.root)
        top.title("감시 창 관리")
        top.geometry("880x620")
        top.attributes("-topmost", True)
        top.protocol("WM_DELETE_WINDOW", self.hide)

        hdr = tk.Frame(top)
        hdr.pack(fill="x", padx=8, pady=6)
        tk.Button(hdr, text="＋ 감시 창 추가", font=("맑은 고딕", 9, "bold"), bg="#d1e7dd", command=app.open_window_picker).pack(side="left")
        tk.Checkbutton(hdr, text="미리보기에 감시 영역 표시", variable=app.show_regions_var, command=self._force_redraw,
                       font=("맑은 고딕", 8)).pack(side="left", padx=12)
        tk.Checkbutton(hdr, text="감시 중 창 연결이 끊기면 경고음", variable=app.disc_alarm_var, command=app.save_config,
                       font=("맑은 고딕", 8)).pack(side="left")

        wrap = tk.Frame(top)
        wrap.pack(fill="both", expand=True)
        self.canvas = tk.Canvas(wrap, highlightthickness=0)
        vsb = tk.Scrollbar(wrap, orient="vertical", command=self.canvas.yview)
        self.inner = tk.Frame(self.canvas)
        self.inner_id = self.canvas.create_window((0, 0), window=self.inner, anchor="nw")
        self.inner.bind("<Configure>", lambda e: self.canvas.configure(scrollregion=self.canvas.bbox("all")))
        self.canvas.bind("<Configure>", lambda e: self.canvas.itemconfig(self.inner_id, width=e.width))
        self.canvas.configure(yscrollcommand=vsb.set)
        self.canvas.pack(side="left", fill="both", expand=True)
        vsb.pack(side="right", fill="y")
        self.canvas.bind("<MouseWheel>", lambda e: self.canvas.yview_scroll(int(-e.delta / 120), "units"))

        self.cards = {}
        self._job = None
        self.rebuild()
        self._tick()

    def show(self):
        self.top.deiconify()
        self.top.lift()
        self.top.attributes("-topmost", True)
        self._force_redraw()

    def hide(self):
        self.top.withdraw()

    def destroy(self):
        if self._job is not None:
            try:
                self.top.after_cancel(self._job)
            except Exception:
                pass
        try:
            self.top.destroy()
        except Exception:
            pass

    # ── 카드 구성 ──
    def rebuild(self):
        for w in self.inner.winfo_children():
            w.destroy()
        self.cards = {}
        if not self.app.source_order:
            tk.Label(self.inner, text="등록된 감시 창이 없습니다.\n\n'＋ 감시 창 추가'로 OnTopReplica 창을 등록하세요.\n"
                                      "창을 등록하지 않은 기능은 기존처럼 화면 좌표로 감시합니다.",
                     font=("맑은 고딕", 10), fg="gray", justify="center").pack(pady=60)
            return
        for sid in self.app.source_order:
            self._make_card(self.app.sources[sid])
        self._force_redraw()

    def _make_card(self, src):
        card = tk.Frame(self.inner, bd=2, relief="groove", padx=8, pady=6)
        card.pack(fill="x", padx=8, pady=5)
        cv = tk.Canvas(card, width=self.PW, height=self.PH, bg="#1e1e1e", highlightthickness=1, highlightbackground="#555")
        cv.grid(row=0, column=0, sticky="n")
        info = tk.Frame(card)
        info.grid(row=0, column=1, sticky="nsew", padx=(10, 0))
        card.grid_columnconfigure(1, weight=1)

        r1 = tk.Frame(info)
        r1.pack(fill="x")
        tk.Label(r1, text="표시 이름", font=("맑은 고딕", 8)).pack(side="left")
        name_var = tk.StringVar(value=src.name)
        ent = tk.Entry(r1, textvariable=name_var, font=("맑은 고딕", 10, "bold"), width=18)
        ent.pack(side="left", padx=5)
        tk.Button(r1, text="이름 적용", font=("맑은 고딕", 8), command=lambda s=src, v=name_var: self._rename(s, v)).pack(side="left")
        ent.bind("<Return>", lambda e, s=src, v=name_var: self._rename(s, v))
        account_var = tk.StringVar(value=src.account_label)
        tk.Label(r1, text="귀속", font=("맑은 고딕", 8)).pack(side="left", padx=(8, 2))
        account_combo = ttk.Combobox(r1, textvariable=account_var, values=("미지정", "계정1", "계정2"),
                                     state="readonly", width=7, font=("맑은 고딕", 8))
        account_combo.pack(side="left")
        account_combo.bind("<<ComboboxSelected>>", lambda e, s=src, v=account_var: self.app.set_source_account(s, v.get()))

        title_lbl = tk.Label(info, anchor="w", justify="left", wraplength=430, font=("맑은 고딕", 8), fg="#444")
        title_lbl.pack(fill="x", pady=(4, 0))
        status_lbl = tk.Label(info, anchor="w", justify="left", wraplength=430, font=("맑은 고딕", 9, "bold"))
        status_lbl.pack(fill="x", pady=(2, 0))
        warn_lbl = tk.Label(info, anchor="w", justify="left", wraplength=430, font=("맑은 고딕", 8), fg="#b9770e")
        warn_lbl.pack(fill="x")
        assign_lbl = tk.Label(info, anchor="w", justify="left", wraplength=430, font=("맑은 고딕", 8))
        assign_lbl.pack(fill="x", pady=(2, 4))

        btns = tk.Frame(info)
        btns.pack(fill="x", pady=(2, 0))
        tk.Button(btns, text="창 다시 선택", font=("맑은 고딕", 8), command=lambda s=src: self.app.open_window_picker(existing=s)).pack(side="left", padx=(0, 4))
        conn_btn = tk.Button(btns, text="연결 해제", font=("맑은 고딕", 8), command=lambda s=src: self.app.toggle_connection(s))
        conn_btn.pack(side="left", padx=4)
        tk.Button(btns, text="제거", font=("맑은 고딕", 8), fg="#842029", command=lambda s=src: self.app.remove_source(s)).pack(side="left", padx=4)

        self.cards[src.id] = {"canvas": cv, "name_var": name_var, "account_var": account_var, "title": title_lbl, "status": status_lbl,
                              "warn": warn_lbl, "assign": assign_lbl, "conn_btn": conn_btn, "sig": None, "photo": None}
        self._update_card(src)

    def _rename(self, src, var):
        self.app.rename_source(src, var.get())
        c = self.cards.get(src.id)
        if c:
            c["name_var"].set(src.name)
            c["sig"] = None
        self._update_card(src)

    def _force_redraw(self):
        for c in self.cards.values():
            c["sig"] = None

    # ── 주기 갱신 ──
    def _tick(self):
        try:
            if self.top.state() != "withdrawn":
                for sid, c in list(self.cards.items()):
                    src = self.app.sources.get(sid)
                    if src is not None:
                        self._update_card(src)
        except Exception as exc:
            _log("manager tick: " + repr(exc))
        try:
            self._job = self.top.after(500, self._tick)
        except Exception:
            pass

    def _update_card(self, src):
        c = self.cards.get(src.id)
        if c is None:
            return
        app = self.app
        code, text = src.state()
        size = src.frame_size()
        c["title"].config(text=f"실제 창 제목: {src.title or '(제목 없음)'} · HWND {src.hwnd} · {src.exe or src.cls}")
        st = f"● {text}"
        if code == "ok" and size:
            age = src.frame_age()
            st += f" · {size[0]}×{size[1]}" + (f" · 마지막 프레임 {age:.1f}초 전" if age is not None else "")
        c["status"].config(text=st, fg=STATE_COLORS.get(code, "black"))
        mism = app.size_mismatches(src)
        c["warn"].config(text=("⚠ 영역을 지정할 때와 창 크기가 다릅니다 → " + ", ".join(mism) + " 영역을 다시 지정하세요.") if mism else "")
        c["assign"].config(text=app.describe_assignments(src) + f" · 귀속: {src.account_label}")
        c["account_var"].set(src.account_label)
        c["conn_btn"].config(text="연결 해제" if src.capture is not None else "재연결")

        sig = (src.frame_count, code, bool(app.show_regions_var.get()), src.name, app.assigned_rect_sig(src))
        if sig == c["sig"]:
            return
        c["sig"] = sig
        self._draw(src, c, code, text)

    def _draw(self, src, c, code, text):
        cv = c["canvas"]
        cv.delete("all")
        res = src.get_preview(self.PW, self.PH) if code == "ok" else None
        if res and ImageTk is not None:
            img, (W, H) = res
            photo = ImageTk.PhotoImage(img)
            c["photo"] = photo
            ox = (self.PW - img.width) // 2
            oy = (self.PH - img.height) // 2
            cv.create_image(ox, oy, image=photo, anchor="nw")
            if self.app.show_regions_var.get():
                sc = img.width / float(W)
                for f in FEATURES:
                    if self.app.feature_source.get(f["key"]) != src.id:
                        continue
                    rect = src.rects.get(f["rect"])
                    if not rect:
                        continue
                    x, y, w, h = rect
                    cv.create_rectangle(ox + x * sc, oy + y * sc, ox + (x + w) * sc, oy + (y + h) * sc, outline=f["color"], width=2)
                    cv.create_text(ox + x * sc + 2, oy + y * sc + 1, text=f["short"], anchor="nw", fill=f["color"], font=("맑은 고딕", 8, "bold"))
        else:
            c["photo"] = None
            cv.create_text(self.PW // 2, self.PH // 2, text=text, fill="#aaaaaa", width=self.PW - 30, justify="center")
        # 이름 표시줄: 같은 OnTopReplica 창끼리 헷갈리지 않도록 미리보기 위에 항상 이름을 얹는다
        cv.create_rectangle(0, 0, self.PW, 22, fill="#101010", outline="")
        cv.create_text(6, 11, text=src.name, anchor="w", fill="#ffffff", font=("맑은 고딕", 10, "bold"))


# ───────────────────────── GameLog 통합 관리 (v9 신규) ─────────────────────────
class GameLogManager:
    """UI adapter for the shared GameLog account process manager."""

    def __init__(self, app, gamelog_dir):
        self.app = app
        self.dir = gamelog_dir
        if self.dir not in sys.path:
            sys.path.insert(0, self.dir)
        process_manager_module = importlib.import_module('process_manager')
        ACCOUNT_SPECS = process_manager_module.ACCOUNT_SPECS
        SharedGameLogProcessManager = process_manager_module.SharedGameLogProcessManager
        self.ACCOUNTS = {
            key: {**spec, "label": f"계정 {key}"}
            for key, spec in ACCOUNT_SPECS.items()
        }
        self.process_manager = SharedGameLogProcessManager(self.dir)
        self.workers = {}
        self.lock = threading.Lock()
        self.status = {k: None for k in self.ACCOUNTS}
        self.status_lock = threading.Lock()
        self.starting = set()
        # 사용자가 시작 버튼으로 기존 서버에 연결한 계정도 상태 감시 대상에 포함
        self.attached_accounts = set()
        self.stop_evt = threading.Event()
        # 시작/종료 요청이 오면 유휴 대기 중인 상태 확인 스레드를 즉시 깨운다.
        self.poll_wake_evt = threading.Event()
        threading.Thread(target=self._poll_loop, daemon=True,
                         name='gamelog-status-poll').start()

    def _pythonw(self):
        # 1) config 우선
        cfg = self.app.config.get('pythonw_path', '')
        if cfg and os.path.exists(cfg):
            return cfg
        # 2) EXE 모드: PATH/표준경로/레지스트리에서 pythonw.exe 탐색
        if _is_compiled_binary():
            import shutil as _sh
            self_exe = _resolve_self_executable()
            for name in ("pythonw.exe", "pyw.exe"):
                p = _sh.which(name)
                if p and os.path.abspath(p) != os.path.abspath(self_exe):
                    return p
            bases = [
                os.path.join(os.environ.get('LOCALAPPDATA', ''),
                             'Programs', 'Python'),
                r'C:\Python313', r'C:\Python312',
                r'C:\Python311', r'C:\Python310',
                r'C:\Program Files\Python313', r'C:\Program Files\Python312',
                r'C:\Program Files\Python311', r'C:\Program Files\Python310',
            ]
            for base in bases:
                if base and os.path.isdir(base):
                    try:
                        for sub in os.listdir(base):
                            cand = os.path.join(base, sub, 'pythonw.exe')
                            if os.path.exists(cand):
                                return cand
                    except Exception:
                        pass
            try:
                import winreg
                for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
                    for ver in ('3.13', '3.12', '3.11', '3.10', '3.9'):
                        try:
                            k = winreg.OpenKey(root,
                                r'SOFTWARE\Python\PythonCore\%s\InstallPath' % ver)
                            path, _ = winreg.QueryValueEx(k, 'ExecutablePath')
                            if path:
                                cand = os.path.join(path, 'pythonw.exe')
                                if os.path.exists(cand):
                                    return cand
                        except Exception:
                            pass
            except Exception:
                pass
            return ''
        # 3) 일반(.pyw) 모드
        exe = sys.executable
        cand = os.path.join(os.path.dirname(exe), 'pythonw.exe')
        return cand if os.path.exists(cand) else exe

    def _local_dir(self):
        return os.path.join(os.environ.get('LOCALAPPDATA', os.path.expanduser('~')),
                            'GameLogLocal')

    def probe(self, key, timeout=1.5):
        return self.process_manager.probe(key, timeout=timeout)

    def _poll_loop(self):
        """Observe the shared service even when another product started its workers."""
        while not self.stop_evt.is_set():
            any_running = False
            for k in self.ACCOUNTS:
                if self.stop_evt.is_set():
                    break
                result = self.probe(k, timeout=1.0)
                with self.status_lock:
                    self.status[k] = result
                if self._probe_valid(result, k):
                    any_running = True
            try:
                self.app.root.after(0, self.app.refresh_gamelog_status)
            except Exception:
                pass
            interval = 5.0 if any_running else 12.0
            self.poll_wake_evt.wait(interval)
            self.poll_wake_evt.clear()

    def _probe_valid(self, health, key):
        return self.process_manager.is_valid_health(key, health)

    def is_running(self, key):
        with self.lock:
            p = self.workers.get(key)
        return bool(p and p.poll() is None)

    def start_account(self, key):
        if key in self.starting:
            return
        self.starting.add(key)
        self.poll_wake_evt.set()
        threading.Thread(target=self._start_bg, args=(key,), daemon=True,
                         name='gamelog-start-'+key).start()

    def _build_worker_command(self):
        app_py = os.path.join(self.dir, 'app.py') if self.dir else ''
        has_embedded = importlib.util.find_spec('gamelog_worker_mod') is not None
        if _is_compiled_binary() or (not (app_py and os.path.exists(app_py)) and has_embedded):
            self_exe = _resolve_self_executable()
            cwd = self.dir if (self.dir and os.path.isdir(self.dir)) else os.path.dirname(self_exe)
            return [self_exe, '--worker'], cwd
        if not (app_py and os.path.exists(app_py)):
            raise FileNotFoundError(f'GameLog/app.py를 찾을 수 없습니다: {self.dir or BASE_DIR}')
        pyw = self._pythonw()
        if not pyw:
            raise FileNotFoundError('GameLog 실행용 pythonw.exe를 찾지 못했습니다.')
        return [pyw, app_py], self.dir

    def _start_bg(self, key):
        try:
            cmd, cwd = self._build_worker_command()
            result = self.process_manager.start_worker(
                key, cmd, cwd=cwd, startup_timeout=30.0)
            if not result.get('ok'):
                msg = result.get('error') or 'GameLog 수집기를 시작하지 못했습니다.'
                self.app.root.after(0, lambda m=msg: messagebox.showerror('GameLog 실행 실패', m))
                return
            proc = result.get('process')
            if proc is not None:
                with self.lock:
                    self.workers[key] = proc
            # 기존 서버에 연결한 경우도 이 UI의 상태 감시 대상에 포함한다.
            self.attached_accounts.add(key)
            self.poll_wake_evt.set()
        except Exception as exc:
            msg = '%s: %s' % (type(exc).__name__, exc)
            self.app.root.after(0, lambda m=msg: messagebox.showerror('GameLog 실행 오류', m))
        finally:
            self.starting.discard(key)
            self.poll_wake_evt.set()
            try:
                self.app.root.after(0, self.app.refresh_gamelog_status)
            except Exception:
                pass

    def shutdown_account(self, key):
        if not messagebox.askyesno('GameLog 정지',
                                   self.ACCOUNTS[key]['label'] + ' 워커를 정지할까요?\n(진행 중인 수집은 다음 로그인 시 재개됩니다)'):
            return
        def _do():
            with self.lock:
                p = self.workers.pop(key, None)
            result = self.process_manager.shutdown_worker(key, process=p, timeout_sec=10.0)
            self.attached_accounts.discard(key)
            if not result.get('closed'):
                msg = result.get('error') or 'GameLog 종료를 확인하지 못했습니다.'
                self.app.root.after(0, lambda m=msg: messagebox.showwarning('GameLog 종료 확인', m))
            self.poll_wake_evt.set()
            self.app.root.after(0, self.app.refresh_gamelog_status)
        threading.Thread(target=_do, daemon=True).start()

    def open_dashboard(self, key):
        eff_port = self.process_manager.get_effective_port(key)
        try:
            import webbrowser
            webbrowser.open('http://127.0.0.1:%d' % eff_port)
        except Exception:
            messagebox.showinfo('대시보드',
                '브라우저를 열지 못했습니다.\n직접 접속: http://127.0.0.1:%d' % eff_port)

    def has_running_workers(self):
        running = []
        for key in tuple(self.ACCOUNTS.keys()):
            with self.lock:
                p = self.workers.get(key)
            if (p is not None and p.poll() is None) or key in self.starting:
                running.append(key)
                continue
            try:
                if self.process_manager.probe(key, timeout=0.5) is not None:
                    running.append(key)
            except Exception:
                pass
        return running

    def shutdown_all(self, stop_workers=False, timeout_sec=8.0):
        """Stop polling and optionally terminate running GameLog account workers."""
        self.stop_evt.set()
        self.poll_wake_evt.set()
        if stop_workers:
            threads = []
            for key in tuple(self.ACCOUNTS.keys()):
                with self.lock:
                    proc = self.workers.pop(key, None)
                if proc is None and key not in self.starting:
                    try:
                        if self.process_manager.probe(key, timeout=0.5) is None:
                            continue
                    except Exception:
                        continue
                def _stop_one(k=key, p=proc):
                    try:
                        self.process_manager.shutdown_worker(k, process=p, timeout_sec=timeout_sec, force_pid=True)
                    except Exception:
                        pass
                t = threading.Thread(target=_stop_one, daemon=True)
                t.start()
                threads.append(t)
            for t in threads:
                t.join(timeout=timeout_sec + 2.5)
        self.attached_accounts.clear()
        self.workers.clear()


# ───────────────────────── 메인 앱 ─────────────────────────


# ───────────────────────── Homepage Sync (Phase 4 STEP 1) ─────────────────────────
class LineageMonitorApp:
    def __init__(self, root, verified_token: str = ""):
        self.root = root
        self.root.title("서커스단장의 뇌")
        self.root.geometry("390x840")
        self.root.minsize(365, 480)
        self.root.resizable(True, True)
        self.root.attributes('-topmost', True)

        self._verified_token = str(verified_token or "").strip()
        self._auth_lock_active = False
        self.is_running = False
        self.deckup_end_time = 0
        self._buff_job = None
        self.last_alarm_time = 0
        self.last_disc_alarm = 0
        self.gamelog_last_refresh = 0
        self.redblood_templates = []
        self.monster_templates = []
        # Pet gauge shape/size tracking: soft preference only (never hard-rejects).
        self.pet_gauge_tracks = []
        self.pet_track_misses = 0
        # v8.2 pet bar state: auto-size lock, per-pet tracks (value hold), debug dump throttle
        self.pet_tracks = []
        self.pet_lock = None
        self.pet_lock_cand = None
        self.pet_prev_ndet = None
        self.pet_dbg_last = 0.0
        self._pet_mutex = threading.Lock()
        # User-selected gauge sample: colors + size (runtime-only, not persisted).
        # Keys: w, h, border (r,g,b), fill (r,g,b), empty (r,g,b)
        self.pet_sample = None
        self.pet_template_size = None  # legacy alias
        self.pet_template_image = None
        self.mini_mode = False
        self.collapsible_frames = []
        self.consecutive_hits = {k: 0 for k in KEYS}
        self.last_scan = {k: 0 for k in KEYS}
        self.scan_busy = {}                 # 감시 창(또는 'screen') 단위로 따로 스캔 → 한 창이 느려도 다른 창은 영향 없음
        self.result_queue = queue.Queue()
        self._ui_event_queue = queue.Queue()
        self._status_job = None
        self._seen_errors = set()
        self.manager = None
        self.picker = None
        self.gamelog = None
        # gamelog_dir 탐색은 config 기본값 생성 및 load_config() 이후에 수행해야 한다.
        # (이전 통합본은 self.config 생성 전 호출하여 AttributeError가 발생했음)
        self.gamelog_dir = ''
        # Phase 4 STEP 1: 홈페이지 자동 sync
        self.homepage_sync = None
        # Phase 4 STEP 2: 감시 통계 (sync용)
        try:
            self.feature_stats = (load_daily_stats(local_store_path())
                                  if load_daily_stats and local_store_path else default_stats())
        except Exception as exc:
            _log("monitor stats restore: " + repr(exc))
            self.feature_stats = default_stats() if default_stats else {
                "hp1": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
                "mp1": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
                "hp2": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
                "mp": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
                "pet": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0},
                "monster": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "max_count": 0, "sample_count": 0},
                "redblood": {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "max_count": 0, "sample_count": 0},
            }
        self._stats_reset_date = datetime.now().astimezone().date().isoformat()
        self._stats_lock = threading.Lock()
        self._stats_last_persist_ts = 0.0
        self._stats_store_path = local_store_path() if local_store_path else None
        # 감시 창에 지정한 계정별 통계를 별도 보존한다. 미지정 창은 계정 업로드에서 제외한다.
        self.account_feature_stats = {label: default_stats() for label in ("계정1", "계정2")}
        self.character_feature_stats = {}
        self._character_context_cache = {}
        self._character_context_by_uid = {}
        self._character_context_loaded = set()
        self._character_context_refreshing = set()
        self._character_context_lock = threading.Lock()
        if self._stats_store_path:
            try:
                from advanced_monitor_store import load_account_daily_stats
                for label in ("계정1", "계정2"):
                    self.account_feature_stats[label] = load_account_daily_stats(self._stats_store_path, label)
            except Exception as exc:
                _log("account monitor stats restore: " + repr(exc))

        # 감시 창 등록 정보
        self.sources = {}                   # {id: WindowSource}
        self.source_order = []
        self.feature_source = {k: None for k in KEYS}   # 기능 → 감시 창 id (None = 화면 좌표)

        # 기본 설정값 (기존 mp 키는 계정2 MP 하위 호환 유지 + mp1은 계정1 MP)
        self.config = {
            "hp1_rect": None,
            "mp1_rect": None,
            "hp2_rect": None,
            "mp_rect": None,
            "pet_area_rect": None,
            "hp1_thresh": 50,
            "mp1_thresh": 90,
            "hp2_thresh": 40,
            "mp_thresh": 90,
            "pet_thresh": 85,
            "monster_rect": None,
            "monster_dir": "",
            "redblood_rect": None, "redblood_dir": "",
            "redblood_threshold": 68, "redblood_count_threshold": 1,
            "monster_threshold": 68,
            "monster_count_threshold": 3,
            "volume": 50,
            "enable_hp1": True, "enable_mp1": False, "enable_hp2": True, "enable_mp": True,
            "enable_pet": True, "enable_monster": True, "enable_redblood": False,
            "interval_hp1": 0.5, "interval_mp1": 0.5, "interval_hp2": 0.5, "interval_mp": 0.5,
            "interval_pet": 2.0, "interval_monster": 2.0, "interval_redblood": 2.0,
            "consecutive_hp1": 1, "consecutive_mp1": 1, "consecutive_hp2": 1, "consecutive_mp": 1,
            "consecutive_pet": 1, "consecutive_monster": 1, "consecutive_redblood": 1,
            "alarm_hp1": True, "alarm_mp1": False, "alarm_hp2": True, "alarm_mp": False,
            "alarm_pet": True, "alarm_monster": True, "alarm_redblood": True,
            "alarm_on_disconnect": True, "preview_show_regions": True,
            "gamelog_dir": "", "homepage_upload_token": "", "homepage_auto_sync": True
        }
        self.load_config()
        saved_tok_before_gate = str(self.config.get("homepage_upload_token") or "").strip()
        if self._verified_token:
            self.config["homepage_upload_token"] = self._verified_token
            if not os.path.exists(CONFIG_FILE) or saved_tok_before_gate != self._verified_token:
                self.save_config()
        # 설정 파일의 gamelog_dir 우선순위까지 반영해 공통 GameLog 위치를 찾는다.
        self.gamelog_dir = self._find_gamelog_dir()
        self.disc_alarm_var = tk.BooleanVar(value=bool(self.config.get("alarm_on_disconnect", True)))
        self.show_regions_var = tk.BooleanVar(value=bool(self.config.get("preview_show_regions", True)))
        self._restore_sources()

        self.setup_ui()
        if self.config.get("monster_dir"):
            self.load_monster_templates(self.config["monster_dir"])
        if self.config.get("redblood_dir"):
            self.load_redblood_templates(self.config["redblood_dir"])

        self.root.after(100, self._poll_results)
        self.root.after(300, self._auto_reconnect_all)
        self.root.after(1000, self._source_status_tick)
        self.root.after(500, self._init_gamelog_manager)
        self.root.after(1500, self._init_homepage_sync)
        if os.name == "nt":
            self.root.after(800, self._maybe_prompt_desktop_shortcut)

    # ───────── 설정 저장 / 불러오기 ─────────
    def load_config(self):
        if os.path.exists(CONFIG_FILE):
            try:
                with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                    if "hp_thresh" in saved:
                        saved.setdefault("hp1_thresh", saved["hp_thresh"])
                        saved.setdefault("hp2_thresh", saved["hp_thresh"])
                    self.config.update(saved)
            except Exception as exc:
                _log("load_config: " + repr(exc))

    def _maybe_prompt_desktop_shortcut(self):
        if os.name != "nt":
            return
        try:
            is_frozen = _is_compiled_binary()
            if is_frozen:
                target = _resolve_self_executable()
                workdir = os.path.dirname(target)
            else:
                workdir = BASE_DIR
                bat = os.path.join(BASE_DIR, "RUN_LinMonitor_v9.bat")
                target = bat if os.path.exists(bat) else _resolve_self_executable()
            low = target.lower().replace("/", "\\")
            if any(tok in low for tok in ("\\appdata\\local\\temp\\temp", "\\temp\\rar$", "\\temp\\7z", "\\temp\\wz")):
                messagebox.showwarning(
                    "압축 해제 필요",
                    "ZIP 압축 창 안에서 바로 실행된 것으로 보입니다.\n"
                    "반드시 폴더에 압축을 완전히 푼 뒤 실행해 주세요.",
                )
                return
            if self.config.get("shortcut_prompted"):
                return
            shortcut_name = "린클 서커스단 고급형"
            desktop = None
            try:
                import win32com.client  # type: ignore
                desktop = str(win32com.client.Dispatch("WScript.Shell").SpecialFolders("Desktop") or "").strip()
            except Exception:
                pass
            if not desktop:
                try:
                    desktop = subprocess.check_output(
                        ["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command",
                         "[Environment]::GetFolderPath('Desktop')"],
                        stderr=subprocess.DEVNULL,
                        timeout=4.0,
                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                    ).decode("utf-8", errors="ignore").strip()
                except Exception:
                    desktop = os.path.join(os.path.expanduser("~"), "Desktop")
            if not desktop or not os.path.isdir(desktop):
                return
            lnk_path = os.path.join(desktop, f"{shortcut_name}.lnk")
            if os.path.exists(lnk_path):
                self.config["shortcut_prompted"] = True
                self.save_config()
                return
            ans = messagebox.askyesno(
                "바탕화면 바로가기",
                "바탕화면에 바로가기를 만들까요?\n\n"
                "(실행 파일만 따로 빼면 오류가 나므로 바로가기를 권장합니다.\n"
                "이 안내는 처음 한 번만 표시됩니다.)",
            )
            self.config["shortcut_prompted"] = True
            self.save_config()
            if not ans:
                return
            created = False
            try:
                import win32com.client  # type: ignore
                sc = win32com.client.Dispatch("WScript.Shell").CreateShortcut(lnk_path)
                sc.TargetPath = target
                sc.WorkingDirectory = workdir
                sc.Description = "린클 서커스단 고급형 (LinMonitor)"
                if target.lower().endswith(".exe"):
                    sc.IconLocation = f"{target},0"
                sc.save()
                created = os.path.exists(lnk_path)
            except Exception:
                pass
            if not created:
                env = dict(os.environ)
                env["LNK_PATH"] = lnk_path
                env["LNK_TARGET"] = target
                env["LNK_WORKDIR"] = workdir
                env["LNK_DESC"] = "린클 서커스단 고급형 (LinMonitor)"
                ps_script = (
                    "$ws = New-Object -ComObject WScript.Shell; "
                    "$sc = $ws.CreateShortcut($env:LNK_PATH); "
                    "$sc.TargetPath = $env:LNK_TARGET; "
                    "$sc.WorkingDirectory = $env:LNK_WORKDIR; "
                    "$sc.Description = $env:LNK_DESC; "
                    "if ($env:LNK_TARGET.ToLower().EndsWith('.exe')) { $sc.IconLocation = $env:LNK_TARGET + ',0' }; "
                    "$sc.Save()"
                )
                subprocess.run(
                    ["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps_script],
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=8.0,
                    check=False,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
        except Exception as exc:
            _log("desktop shortcut prompt: " + repr(exc))

    def _cfg_set(self, key, getter):
        # 입력칸 하나가 잘못돼도 나머지 설정은 저장되도록 항목별로 처리
        try:
            self.config[key] = getter()
        except Exception:
            pass

    def save_config(self):
        try:
            if hasattr(self, "hp1_thresh_var"):
                self._cfg_set("hp1_thresh", lambda: int(self.hp1_thresh_var.get()))
                if hasattr(self, "mp1_thresh_var"):
                    self._cfg_set("mp1_thresh", lambda: int(self.mp1_thresh_var.get()))
                self._cfg_set("hp2_thresh", lambda: int(self.hp2_thresh_var.get()))
                self._cfg_set("mp_thresh", lambda: int(self.mp_thresh_var.get()))
                self._cfg_set("pet_thresh", lambda: int(self.pet_thresh_var.get()))
                self._cfg_set("volume", lambda: int(self.vol_var.get()))
                for key, var in getattr(self, "interval_vars", {}).items():
                    self._cfg_set(key, lambda v=var: max(0.1, min(30.0, float(v.get()))))
                for key, var in getattr(self, "enable_vars", {}).items():
                    self._cfg_set(key, lambda v=var: bool(v.get()))
                for key, var in getattr(self, "consecutive_vars", {}).items():
                    self._cfg_set("consecutive_" + key, lambda v=var: max(1, min(20, int(v.get()))))
                for key, var in getattr(self, "alarm_vars", {}).items():
                    self._cfg_set("alarm_" + key, lambda v=var: bool(v.get()))
                self._cfg_set("monster_threshold", lambda: max(1, min(99, int(self.monster_match_var.get()))))
                self._cfg_set("monster_count_threshold", lambda: max(1, int(self.monster_count_var.get())))
                self._cfg_set("redblood_threshold", lambda: max(1, min(99, int(self.red_match_var.get()))))
                self._cfg_set("redblood_count_threshold", lambda: max(1, int(self.red_count_var.get())))
            if hasattr(self, "buff_minutes_var"):
                self._cfg_set("buff_minutes", lambda: max(1, min(60, int(self.buff_minutes_var.get()))))
            self._cfg_set("alarm_on_disconnect", lambda: bool(self.disc_alarm_var.get()))
            self._cfg_set("preview_show_regions", lambda: bool(self.show_regions_var.get()))
            self.config["config_version"] = 4
            self.config["sources"] = [self.sources[sid].to_dict() for sid in self.source_order if sid in self.sources]
            self.config["feature_sources"] = {k: self.feature_source.get(k) for k in KEYS}
            tmp = CONFIG_FILE + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(self.config, f, ensure_ascii=False, indent=1)
            os.replace(tmp, CONFIG_FILE)   # 저장 도중 꺼져도 설정 파일이 깨지지 않도록
        except Exception as exc:
            _log("save_config: " + repr(exc))

    # ───────── 감시 창 등록 / 관리 ─────────
    def _restore_sources(self):
        for d in (self.config.get("sources") or []):
            try:
                src = WindowSource.from_dict(d)
            except Exception:
                continue
            if src.id in self.sources:
                continue
            self.sources[src.id] = src
            self.source_order.append(src.id)
        fs = self.config.get("feature_sources") or {}
        for k in KEYS:
            sid = fs.get(k)
            self.feature_source[k] = sid if sid in self.sources else None

    def _auto_reconnect_all(self):
        """프로그램을 다시 켰을 때, 저장된 HWND가 여전히 같은 창이면 자동으로 다시 연결."""
        for src in list(self.sources.values()):
            self.try_reconnect(src)
        self.refresh_all_views()

    def try_reconnect(self, src):
        if not src.hwnd or win32gui is None or win32process is None:
            return False
        try:
            if not win32gui.IsWindow(src.hwnd):
                return False
            cls = win32gui.GetClassName(src.hwnd)
            _, pid = win32process.GetWindowThreadProcessId(src.hwnd)
            if (src.cls and cls != src.cls) or (src.pid and pid != src.pid):
                return False   # 같은 HWND 번호를 다른 창이 재사용했을 가능성 → 자동 연결 안 함
            src.title = win32gui.GetWindowText(src.hwnd).strip() or src.title
            src.start()
            return True
        except Exception as exc:
            _log(f"reconnect {src.name}: {exc!r}")
            return False

    def _alive(self, win):
        try:
            return bool(win.winfo_exists())
        except Exception:
            return False

    def _dlg_parent(self):
        if self.manager is not None and self._alive(self.manager.top):
            try:
                if self.manager.top.state() != "withdrawn":
                    return self.manager.top
            except Exception:
                pass
        return self.root

    def open_window_manager(self):
        if self.manager is None or not self._alive(self.manager.top):
            self.manager = WindowManagerWindow(self)
        else:
            self.manager.show()

    def open_window_picker(self, existing=None):
        if win32gui is None or win32process is None:
            messagebox.showerror("필수 모듈", "pywin32가 필요합니다. 설치 BAT를 실행해 주세요.")
            return
        if self.picker is not None and self._alive(self.picker.top):
            self.picker.top.lift()
            return
        self.picker = WindowPickerDialog(self, existing)

    def find_source_by_hwnd(self, hwnd):
        for s in self.sources.values():
            if s.hwnd == int(hwnd):
                return s
        return None

    def unique_name(self, base, ignore=None):
        base = (base or "").strip() or "감시 창"
        names = {s.name for s in self.sources.values() if s is not ignore}
        names.add(SCREEN_LABEL)
        if base not in names:
            return base
        i = 2
        while f"{base} ({i})" in names:
            i += 1
        return f"{base} ({i})"

    def default_source_name(self):
        return self.unique_name(f"감시 창 {len(self.sources) + 1}")

    def _new_source_id(self):
        n = 1
        while f"w{n}" in self.sources:
            n += 1
        return f"w{n}"

    def add_source(self, item, name, features):
        sid = self._new_source_id()
        src = WindowSource(sid, self.unique_name(name), item["hwnd"], item["title"], item["cls"], item["pid"], item.get("exe", ""))
        self.sources[sid] = src
        self.source_order.append(sid)
        for k in features:
            if k in self.feature_source:
                self.feature_source[k] = sid
                self.consecutive_hits[k] = 0
        try:
            src.start()
        except Exception as exc:
            messagebox.showerror("창 연결 실패", str(exc), parent=self._dlg_parent())
        self._offer_legacy_import(src)
        self.save_config()
        self.refresh_all_views()

    def _offer_legacy_import(self, src):
        """v3에서 지정해 둔 창 내부 영역(*_window)을 첫 번째 등록 창으로 가져올지 한 번만 묻는다."""
        if self.config.get("legacy_window_rects_handled"):
            return
        legacy = {f["rect"]: self.config.get(f["rect"] + "_window") for f in FEATURES if self.config.get(f["rect"] + "_window")}
        if not legacy:
            return
        self.config["legacy_window_rects_handled"] = True
        names = ", ".join(FEATURE_BY_KEY[RECT_TO_FEATURE[k]]["short"] for k in legacy)
        if messagebox.askyesno("v3 영역 가져오기",
                               f"v3에서 지정한 창 내부 영역이 있습니다 ({names}).\n'{src.name}' 창으로 가져올까요?\n\n"
                               "(창 크기가 그대로라면 다시 지정하지 않아도 됩니다)", parent=self._dlg_parent()):
            for k, v in legacy.items():
                if len(v) == 4:
                    src.rects[k] = [int(x) for x in v]

    def rebind_source(self, src, item, name):
        src.stop()
        src.hwnd = int(item["hwnd"])
        src.title = item["title"]
        src.cls = item["cls"]
        src.pid = item["pid"]
        src.exe = item.get("exe", "")
        src.name = self.unique_name(name, ignore=src)
        try:
            src.start()
        except Exception as exc:
            messagebox.showerror("창 연결 실패", str(exc), parent=self._dlg_parent())
        self.save_config()
        self.refresh_all_views()

    def rename_source(self, src, new_name):
        new_name = self.unique_name(new_name, ignore=src)
        if new_name != src.name:
            src.name = new_name
            self.save_config()
            self.refresh_all_views(rebuild_manager=False)

    def set_source_account(self, src, account_label):
        account_label = account_label if account_label in ("계정1", "계정2", "미지정") else "미지정"
        if src.account_label == account_label:
            return
        src.account_label = account_label
        self.save_config()
        self.refresh_all_views(rebuild_manager=False)

    def toggle_connection(self, src):
        if src.capture is not None:
            src.stop()
            src.start_error = ""
        elif not self.try_reconnect(src):
            messagebox.showinfo("재연결", "저장된 창을 찾을 수 없습니다. 목록에서 창을 다시 선택해 주세요.", parent=self._dlg_parent())
            self.open_window_picker(existing=src)
        self.refresh_all_views(rebuild_manager=False)

    def remove_source(self, src):
        used = [FEATURE_BY_KEY[k]["short"] for k, sid in self.feature_source.items() if sid == src.id]
        msg = f"'{src.name}' 창을 목록에서 제거할까요?\n이 창에 저장된 감시 영역도 함께 삭제됩니다."
        if used:
            msg += f"\n\n배정돼 있던 기능({', '.join(used)})은 '{SCREEN_LABEL}' 방식으로 돌아갑니다."
        if not messagebox.askyesno("감시 창 제거", msg, parent=self._dlg_parent()):
            return
        src.stop()
        for k, sid in list(self.feature_source.items()):
            if sid == src.id:
                self.feature_source[k] = None
                self.consecutive_hits[k] = 0
        self.sources.pop(src.id, None)
        if src.id in self.source_order:
            self.source_order.remove(src.id)
        self.save_config()
        self.refresh_all_views()

    def get_feature_source(self, key):
        sid = self.feature_source.get(key)
        return self.sources.get(sid) if sid else None

    def on_assign_selected(self, key):
        name = self.assign_vars[key].get()
        sid = None
        for s in self.sources.values():
            if s.name == name:
                sid = s.id
                break
        self.set_feature_source(key, sid)

    def set_feature_source(self, key, sid):
        if self.feature_source.get(key) == sid:
            return
        self.feature_source[key] = sid
        self.consecutive_hits[key] = 0
        self.save_config()
        self.refresh_assignment_ui()
        self.refresh_area_buttons()
        self.update_source_status()
        if self.manager is not None and self._alive(self.manager.top):
            self.manager._force_redraw()

    # ───────── 화면 갱신 도우미 ─────────
    def refresh_all_views(self, rebuild_manager=True):
        self.refresh_assignment_ui()
        self.refresh_area_buttons()
        self.rebuild_source_status()
        if rebuild_manager and self.manager is not None and self._alive(self.manager.top):
            self.manager.rebuild()

    def refresh_assignment_ui(self):
        names = [SCREEN_LABEL] + [self.sources[s].name for s in self.source_order if s in self.sources]
        for k, combo in self.assign_combos.items():
            combo.config(values=names)
            src = self.get_feature_source(k)
            self.assign_vars[k].set(src.name if src else SCREEN_LABEL)

    def refresh_area_buttons(self):
        for f in FEATURES:
            btn = self.area_buttons.get(f["key"])
            if btn is not None:
                btn.config(text=self.get_btn_text(f["label"], f["rect"]))

    def fit_monitor_window(self):
        """가로는 고정하고, 세로는 내용 높이에 맞춰 늘리거나 줄인다.
        geometry("") 는 가로 요동을 일으키므로 쓰지 않는다."""
        try:
            win = self.monitor_win
            win.update_idletasks()
            # 기본/최소 가로폭 (15% 축소 반영)
            base_w = 365
            cur_w = int(win.winfo_width())
            if cur_w < 100:
                cur_w = base_w
            else:
                # 사용자가 늘려 둔 가로는 유지, 너무 좁으면 기본폭
                cur_w = max(base_w, cur_w)
            req_h = max(200, int(win.winfo_reqheight()))
            win.geometry("%dx%d" % (cur_w, req_h))
        except Exception:
            pass

    def rebuild_source_status(self):
        for w in self.src_status_frame.winfo_children():
            w.destroy()
        self.src_status_labels = {}
        if not self.source_order:
            tk.Label(self.src_status_frame, text="등록된 감시 창 없음 · 화면 좌표 모드", font=("맑은 고딕", 8), fg="gray",
                     anchor="w", justify="left", wraplength=340).pack(fill="x")
        for sid in self.source_order:
            lbl = tk.Label(self.src_status_frame, text="", font=("맑은 고딕", 8, "bold"), anchor="w",
                           justify="left", wraplength=340)
            lbl.pack(fill="x")
            self.src_status_labels[sid] = lbl
        self.update_source_status()
        # fit_monitor_window() 호출하지 않음 — 상태 문구 길이 변화로 가로폭이 흔들리지 않게

    def update_source_status(self):
        for sid, lbl in self.src_status_labels.items():
            src = self.sources.get(sid)
            if src is None:
                continue
            code, text = src.state()
            t = f"● {src.name}: {text}"
            size = src.frame_size()
            if code == "ok" and size:
                t += f" · {size[0]}×{size[1]}"
            mism = self.size_mismatches(src)
            if mism:
                t += " · ⚠ 창 크기 변경"
            lbl.config(text=t, fg=("#b9770e" if (code == "ok" and mism) else STATE_COLORS.get(code, "black")))
        n = len(self.source_order)
        ok = sum(1 for s in self.sources.values() if s.state()[0] == "ok")
        self.window_status_var.set(f"등록 창 {n}개 · 연결됨 {ok}개" if n else "등록된 감시 창 없음 · 화면 좌표 모드")

    def _source_status_tick(self):
        try:
            self.update_source_status()
        except Exception as exc:
            _log("status tick: " + repr(exc))
        try:
            self.root.after(1000, self._source_status_tick)
        except Exception:
            pass

    def size_mismatches(self, src):
        """영역을 지정할 때의 창 캡처 크기와 지금 크기가 다른 기능 목록 (영역이 엉뚱한 곳을 읽을 위험)"""
        size = src.frame_size()
        if not size:
            return []
        out = []
        for f in FEATURES:
            if self.feature_source.get(f["key"]) != src.id:
                continue
            rs = src.rect_sizes.get(f["rect"])
            if rs and tuple(rs) != tuple(size):
                out.append(f["short"])
        return out

    def describe_assignments(self, src):
        parts = []
        for f in FEATURES:
            if self.feature_source.get(f["key"]) == src.id:
                parts.append(f"{f['short']} " + ("✓" if src.rects.get(f["rect"]) else "(영역 미지정)"))
        if not parts:
            return "담당 기능: 없음 — 설정창의 '기능별 감시 창 배정'에서 지정하세요"
        return "담당 기능: " + " · ".join(parts)

    def assigned_rect_sig(self, src):
        sig = []
        for f in FEATURES:
            if self.feature_source.get(f["key"]) == src.id:
                r = src.rects.get(f["rect"])
                sig.append((f["key"], tuple(r) if r else None))
        return tuple(sig)

    # ───────── 종료 / 오류 처리 ─────────
    def _on_settings_close(self):
        # 설정 창 X 버튼은 항상 설정 창만 닫기(숨김) 처리
        self.hide_settings_window()

    def _on_monitor_close(self):
        # 모니터 창 X 버튼이 프로그램 전체 종료를 담당
        if self.gamelog and self.gamelog.has_running_workers():
            self.quit_app()
        elif messagebox.askyesno("종료", "프로그램을 종료할까요?"):
            self.quit_app(stop_workers=False)


    # ───────── GameLog 통합 (v9) ─────────
    def _find_gamelog_dir(self):
        # 통합 폴더 구조에서는 03_GameLog/GameLog를 공통 엔진으로 사용한다.
        candidates = [
            os.path.abspath(os.path.join(BASE_DIR, '..', '03_GameLog', 'GameLog')),
            os.path.join(BASE_DIR, 'GameLog'),  # 구버전 폴더 구조 호환
        ]
        cfg = self.config.get('gamelog_dir', '')
        if cfg:
            candidates.append(cfg)
        for cand in candidates:
            if os.path.exists(os.path.join(cand, 'app.py')):
                return cand
        if _is_compiled_binary() or importlib.util.find_spec('gamelog_worker_mod') is not None:
            return BASE_DIR
        return ''

    def _init_gamelog_manager(self):
        if not self.gamelog_dir:
            _log('GameLog 폴더를 찾지 못했습니다. exe 옆 GameLog/ 또는 config의 gamelog_dir 확인')
            return
        try:
            self.gamelog = GameLogManager(self, self.gamelog_dir)
            self.refresh_gamelog_status()
        except Exception as exc:
            _log('GameLogManager init: ' + repr(exc))

    def _set_gamelog_run_buttons(self, key, running):
        """계정별 로그인/정지 토글. running=True 이면 정지 버튼만 표시."""
        login_btn = getattr(self, 'gamelog%s_login_btn' % key, None)
        stop_btn = getattr(self, 'gamelog%s_stop_btn' % key, None)
        if login_btn is None or stop_btn is None:
            return
        parent = login_btn.master
        view_btn = None
        try:
            for child in parent.winfo_children():
                if isinstance(child, tk.Button) and child not in (login_btn, stop_btn):
                    view_btn = child
                    break
        except Exception:
            view_btn = None
        try:
            login_btn.pack_forget()
            stop_btn.pack_forget()
            if running:
                if view_btn is not None:
                    stop_btn.pack(side="left", padx=2, before=view_btn)
                else:
                    stop_btn.pack(side="left", padx=2)
            else:
                if view_btn is not None:
                    login_btn.pack(side="left", padx=2, before=view_btn)
                else:
                    login_btn.pack(side="left", padx=2)
        except Exception:
            try:
                if running:
                    stop_btn.pack(side="left", padx=2)
                else:
                    login_btn.pack(side="left", padx=2)
            except Exception:
                pass

    def _gamelog_login(self, key):
        if self.gamelog is None:
            messagebox.showwarning("GameLog", "GameLog 폴더를 찾지 못했습니다.")
            return
        self.gamelog.start_account(key)
        self._set_gamelog_run_buttons(key, True)
        self.refresh_gamelog_status()

    def _gamelog_stop(self, key):
        if self.gamelog is None:
            return
        self.gamelog.shutdown_account(key)
        def _sync():
            try:
                running = False
                if self.gamelog is not None:
                    with self.gamelog.status_lock:
                        h = self.gamelog.status.get(key)
                    running = self.gamelog._probe_valid(h, key) or key in self.gamelog.starting
                self._set_gamelog_run_buttons(key, running)
                self.refresh_gamelog_status()
            except Exception:
                pass
        try:
            self.root.after(800, _sync)
        except Exception:
            pass

    def refresh_gamelog_status(self):
        if self.gamelog is None:
            return
        for key in ('1', '2'):
            frame = getattr(self, 'gamelog_frame' if key == '1' else 'gamelog2_frame', None)
            if frame is None:
                continue
            attr = 'gamelog1_status' if key == '1' else 'gamelog2_status'
            lbl = getattr(self, attr, None)
            if lbl is None:
                lbl = tk.Label(frame, text='', font=('맑은 고딕', 8), fg='gray', anchor='w')
                lbl.pack(fill='x')
                setattr(self, attr, lbl)
            with self.gamelog.status_lock:
                h = self.gamelog.status.get(key)
            if self.gamelog._probe_valid(h, key):
                txt = '● 실행 중 · v%s · 경험치 %s건 · 아이템 %s건' % (
                    h.get('version'), h.get('progress_samples', 0), h.get('item_scans', 0))
                color = '#198754'
                self._set_gamelog_run_buttons(key, True)
                if int(h.get('progress_samples', 0) or 0) > 0 and self.homepage_sync is not None:
                    if not getattr(self.homepage_sync, '_session_char_synced', False) and hasattr(self.homepage_sync, 'request_initial_sync'):
                        self.homepage_sync.request_initial_sync()
            elif key in self.gamelog.starting:
                txt = '◐ 로그인 중…'
                color = '#b07820'
                self._set_gamelog_run_buttons(key, True)
            elif h:
                txt = '○ 구버전 응답 · %s' % h.get('version', '?')
                color = '#b07820'
                self._set_gamelog_run_buttons(key, False)
            else:
                txt = '○ 대기 중 (로그인 버튼을 누르세요)'
                color = '#6c757d'
                self._set_gamelog_run_buttons(key, False)
            lbl.config(text=txt, fg=color)

    # ───────── Homepage Sync (Phase 4 STEP 1) ─────────
    def _save_homepage_token(self):
        token = self.homepage_token_var.get().strip()
        if len(token) < 24:
            if self._verified_token:
                self.homepage_token_var.set(self._verified_token)
            messagebox.showwarning("토큰 필수", "토큰은 24자 이상이어야 합니다. 기존 인증 토큰을 유지합니다.")
            return
        uc = self._import_update_client()
        if uc is None:
            messagebox.showerror("오류", "인증 모듈을 불러올 수 없습니다.")
            return
        base_url = uc.DEFAULT_HOMEPAGE_URL
        if self.homepage_sync is not None and hasattr(self.homepage_sync, "get_homepage_url"):
            base_url = self.homepage_sync.get_homepage_url() or base_url
        self.homepage_status_label.config(text="◐ 토큰 서버 인증 확인 중...", fg="#b07820")
        self.root.update_idletasks()
        ok, code, msg, _body = uc.verify_upload_token(base_url, token)
        if ok:
            self._verified_token = token
            self.config["homepage_upload_token"] = token
            self.save_config()
            self.homepage_status_label.config(text=f"● {msg}", fg="#198754")
            messagebox.showinfo("토큰 저장", f"인증 완료 후 저장되었습니다.\n({msg})")
            return
        if code == 403:
            self._handle_auth_revoked(msg)
            return
        if self._verified_token:
            self.homepage_token_var.set(self._verified_token)
        self.homepage_status_label.config(text=f"● 인증 실패: {msg}", fg="#b02a37")
        messagebox.showwarning("토큰 인증 실패", f"{msg}\n기존 인증 토큰을 유지합니다.")

    def _toggle_homepage_auto(self):
        enabled = bool(self.homepage_auto_var.get())
        self.config["homepage_auto_sync"] = enabled
        self.save_config()
        if not enabled:
            self.homepage_status_label.config(text="○ 자동 sync 비활성화", fg="#6c757d")
        else:
            self.homepage_status_label.config(text="○ 자동 sync 활성화", fg="#198754")

    def _on_homepage_slot_changed(self, which: int):
        opts = ("계정1", "계정2", "계정3", "계정4", "계정5", "계정6")
        v1 = self.homepage_slot1_var.get().strip()
        v2 = self.homepage_slot2_var.get().strip()
        if v1 not in opts:
            v1 = "계정1"
        if v2 not in opts:
            v2 = "계정2"
        if v1 == v2:
            if which == 1:
                prev = getattr(self, "_prev_hp_slot1", "계정1")
                v2 = prev if prev != v1 and prev in opts else next(x for x in opts if x != v1)
                self.homepage_slot2_var.set(v2)
            else:
                prev = getattr(self, "_prev_hp_slot2", "계정2")
                v1 = prev if prev != v2 and prev in opts else next(x for x in opts if x != v2)
                self.homepage_slot1_var.set(v1)
        self._prev_hp_slot1 = v1
        self._prev_hp_slot2 = v2
        self.config["homepage_slot1_label"] = v1
        self.config["homepage_slot2_label"] = v2
        self.save_config()
        self.homepage_status_label.config(text=f"○ 전송 계정 저장: 슬롯1→{v1}, 슬롯2→{v2}", fg="#198754")

    def _manual_sync_homepage(self):
        if self.homepage_sync is None:
            messagebox.showwarning("Sync 불가", "매니저가 초기화되지 않았습니다.")
            return
        if not self.homepage_sync.get_token():
            messagebox.showwarning("토큰 필요", "먼저 토큰을 입력하고 저장하세요.")
            return
        if self.homepage_sync._sync_lock.locked():
            self.homepage_status_label.config(text="◐ 이미 sync 실행 중입니다...", fg="#b07820")
            return
        self.homepage_status_label.config(text="◐ 수동 sync 시작...", fg="#b07820")
        threading.Thread(target=self._manual_sync_worker, daemon=True).start()

    def _manual_sync_worker(self):
        try:
            try:
                self.homepage_sync.sync_once(force_sub=True)
            except TypeError:
                self.homepage_sync.sync_once()
        except Exception as e:
            _log(f"manual sync: {e!r}")
        finally:
            try:
                self.root.after(0, self.refresh_homepage_status)
            except Exception:
                pass

    def _homepage_extra_payload(self, payload):
        """공통 GameLog payload에 LinMonitor의 일일 감시 집계를 보강한다."""
        try:
            from character_identity import ALLOWED_ACCOUNT_LABELS, character_uid, normalize_account_label
        except Exception:
            ALLOWED_ACCOUNT_LABELS = ("계정1", "계정2", "계정3", "계정4", "계정5", "계정6")
            character_uid = lambda account, server, cid=None, name=None: ""
            normalize_account_label = lambda value, default="계정1": value if value in ALLOWED_ACCOUNT_LABELS else default
        advanced = []
        stats_by_account = {}
        for char in payload.get("characters", []):
            if self._is_placeholder_character_name(char.get("character_name")):
                continue
            account_label = normalize_account_label(char.get("account_label"), default="")
            if account_label not in ALLOWED_ACCOUNT_LABELS:
                continue
            local_label = str(char.get("_local_account_label") or account_label).strip()
            if local_label not in ("계정1", "계정2"):
                local_label = "계정1" if account_label == self.config.get("homepage_slot1_label", "계정1") else ("계정2" if account_label == self.config.get("homepage_slot2_label", "계정2") else "계정1")
            lookup_char = dict(char, account_label=local_label)
            character_stats = self._get_character_stats_for_payload(lookup_char)
            if not character_stats:
                char.update({"advanced_monitor_present": False})
                continue
            hp_parts = [character_stats.get("hp1", {}), character_stats.get("hp2", {})]
            hp_values = [x.get("min_pct") for x in hp_parts if x.get("min_pct") is not None]
            mp_parts = [character_stats.get("mp1", {}), character_stats.get("mp", {})]
            mp_values = [x.get("min_pct") for x in mp_parts if x.get("min_pct") is not None]
            alarm_count = sum(int(x.get("alarm_count", 0) or 0) for x in character_stats.values())
            disconnect_count = sum(int(x.get("disconnect_count", 0) or 0) for x in character_stats.values())
            stats = {
                "monitor_state": self._compute_monitor_state(local_label),
                "min_hp_pct": min(hp_values) if hp_values else None,
                "min_mp_pct": min(mp_values) if mp_values else None,
                "pet_min_hp_pct": character_stats.get("pet", {}).get("min_pct"),
                "alarm_count": alarm_count, "disconnect_count": disconnect_count,
                "hp_alarm_count": sum(int(x.get("alarm_count", 0) or 0) for x in hp_parts),
                "mp_alarm_count": sum(int(x.get("alarm_count", 0) or 0) for x in mp_parts),
                "pet_alarm_count": int(character_stats.get("pet", {}).get("alarm_count", 0) or 0),
                "monster_alarm_count": int(character_stats.get("monster", {}).get("alarm_count", 0) or 0),
                "redblood_alarm_count": int(character_stats.get("redblood", {}).get("alarm_count", 0) or 0),
                "max_monster_count": int(character_stats.get("monster", {}).get("max_count", 0) or 0),
                "max_redblood_count": int(character_stats.get("redblood", {}).get("max_count", 0) or 0),
                "hp_sample_count": sum(int(x.get("sample_count", 0) or 0) for x in hp_parts),
                "mp_sample_count": sum(int(x.get("sample_count", 0) or 0) for x in mp_parts),
                "pet_sample_count": int(character_stats.get("pet", {}).get("sample_count", 0) or 0),
            }
            has_data = any([
                stats.get("min_hp_pct") is not None,
                stats.get("min_mp_pct") is not None,
                stats.get("pet_min_hp_pct") is not None,
                int(stats.get("hp_sample_count", 0) or 0) > 0,
                int(stats.get("mp_sample_count", 0) or 0) > 0,
                int(stats.get("pet_sample_count", 0) or 0) > 0,
                int(stats.get("alarm_count", 0) or 0) > 0,
                int(stats.get("disconnect_count", 0) or 0) > 0,
                int(stats.get("max_monster_count", 0) or 0) > 0,
                int(stats.get("max_redblood_count", 0) or 0) > 0,
            ])
            stats["advanced_monitor_present"] = has_data
            char.update({
                "monitor_state": stats.get("monitor_state") or "normal",
                "advanced_monitor_present": has_data,
                "min_hp_pct": stats.get("min_hp_pct"),
                "pet_min_hp_pct": stats.get("pet_min_hp_pct"),
                "alarm_count": int(stats.get("alarm_count", 0) or 0),
                "disconnect_count": int(stats.get("disconnect_count", 0) or 0),
            })
            stats_by_account[account_label] = stats
            if has_data:
                advanced.append({
                    "character_name": char.get("character_name", ""),
                    "character_id": char.get("character_id", ""),
                    "character_uid": char.get("character_uid") or character_uid(account_label, char.get("server_name"), char.get("character_id"), char.get("character_name")),
                    "server_name": char.get("server_name", ""),
                    "account_label": account_label,
                    "summary_date": datetime.now().date().isoformat(),
                    **stats,
                })

        today_iso = datetime.now().date().isoformat()
        for daily in payload.get("daily_summaries", []):
            stats = stats_by_account.get(str(daily.get("account_label") or ""), {})
            daily["alarm_count"] = int(stats.get("alarm_count", 0) or 0)
            daily["disconnect_count"] = int(stats.get("disconnect_count", 0) or 0)
        for sess in payload.get("hunt_sessions", []):
            if not str(sess.get("started_at") or "").startswith(today_iso):
                continue
            stats = stats_by_account.get(str(sess.get("account_label") or ""), {})
            if not stats:
                continue
            if sess.get("min_hp_pct") is None and stats.get("min_hp_pct") is not None:
                sess["min_hp_pct"] = stats.get("min_hp_pct")
            if sess.get("pet_min_hp_pct") is None and stats.get("pet_min_hp_pct") is not None:
                sess["pet_min_hp_pct"] = stats.get("pet_min_hp_pct")
            sess["alarm_count"] = max(int(sess.get("alarm_count") or 0), int(stats.get("alarm_count") or 0))
            sess["had_disconnect"] = bool(sess.get("had_disconnect")) or int(stats.get("disconnect_count") or 0) > 0
            hp_v = sess.get("min_hp_pct")
            if sess["had_disconnect"] or (hp_v is not None and float(hp_v) <= 35) or sess["alarm_count"] >= 3:
                sess["risk_level"] = "danger"
            elif (hp_v is not None and float(hp_v) <= 60) or sess["alarm_count"] >= 1:
                sess["risk_level"] = "caution"
            else:
                sess["risk_level"] = sess.get("risk_level") or "safe"
        return {"advanced_monitor": advanced}

    def _init_homepage_sync(self):
        try:
            if self.gamelog_dir and self.gamelog_dir not in sys.path:
                sys.path.insert(0, self.gamelog_dir)
            sibling_gl = os.path.abspath(os.path.join(BASE_DIR, '..', '03_GameLog', 'GameLog'))
            if os.path.isdir(sibling_gl) and sibling_gl not in sys.path:
                sys.path.insert(0, sibling_gl)
            try:
                from homepage_sync import HomepageSyncService
            except ImportError as exc:
                raise FileNotFoundError(f"공통 HomepageSyncService 모듈을 찾지 못했습니다: {exc}") from exc

            def _status(text, fg, running=False):
                try:
                    self.root.after(0, lambda t=text, c=fg: self.homepage_status_label.config(text=t, fg=c))
                except Exception:
                    pass

            def _boss_alarm(msg, _items=None):
                try:
                    self.root.after(0, lambda m=msg: self._show_boss_alarm_status(m))
                except Exception:
                    pass

            def _mon_alert_log(msg):
                _log(f"[EXT ALERT] {msg}")
                try:
                    self.root.after(0, lambda m=msg: self._update_ext_alert_label(m))
                except Exception:
                    pass

            self.homepage_sync = HomepageSyncService(
                self.config,
                on_status=_status,
                extra_payload_provider=self._homepage_extra_payload,
                on_boss_alarm=_boss_alarm,
                client_mode="advanced",
                on_monitor_alert_log=_mon_alert_log,
                on_auth_revoked=lambda _code, msg: self._ui_event_queue.put(("auth_revoked", str(msg or ""))),
            )
            self.homepage_sync.start()
            enabled_var = getattr(self, "ext_alert_enabled_var", None)
            ext_enabled = bool(enabled_var.get()) if enabled_var is not None else bool(self.config.get("enable_ext_alert", False))
            self.homepage_sync.set_external_alerts_paused(not ext_enabled)
            _log("공통 HomepageSyncService 시작 (고급 감시 통계 + PC 직접 외부 알림 연결)")
        except Exception as exc:
            _log(f"HomepageSyncService init: {exc!r}")
        finally:
            self.root.after(400, self._start_update_check)

    def _handle_auth_revoked(self, reason: str):
        if self._auth_lock_active:
            return
        self._auth_lock_active = True
        try:
            self.is_running = False
            if self.homepage_sync is not None:
                try:
                    self.homepage_sync.stop()
                except Exception:
                    pass
            if self.gamelog is not None:
                try:
                    self.gamelog.shutdown_all(stop_workers=True)
                except Exception:
                    pass
            try:
                self.root.withdraw()
            except Exception:
                pass
            try:
                if hasattr(self, "monitor_win") and self.monitor_win is not None:
                    self.monitor_win.withdraw()
            except Exception:
                pass

            uc = self._import_update_client()
            if uc is None:
                messagebox.showerror("인증 오류", "인증 모듈을 불러올 수 없어 프로그램을 종료합니다.")
                try:
                    self.root.destroy()
                except Exception:
                    os._exit(1)
                return

            base_url = uc.DEFAULT_HOMEPAGE_URL
            try:
                if self.homepage_sync is not None and hasattr(self.homepage_sync, "get_homepage_url"):
                    base_url = self.homepage_sync.get_homepage_url() or base_url
            except Exception:
                pass

            new_tok = uc.ensure_tk_token_gate(
                self.root,
                base_url=base_url,
                initial_token=str(self.config.get("homepage_upload_token") or "").strip(),
                app_name="LinMonitor 고급형",
                reason_message=reason or "회원 인증이 만료되었거나 차단되었습니다. 다시 인증해 주세요.",
            )
            if not new_tok:
                try:
                    self.root.destroy()
                except Exception:
                    os._exit(0)
                return

            self._verified_token = new_tok
            self.config["homepage_upload_token"] = new_tok
            if hasattr(self, "homepage_token_var"):
                self.homepage_token_var.set(new_tok)
            self.save_config()
            if self.homepage_sync is not None:
                try:
                    self.homepage_sync.start()
                except Exception:
                    pass
            try:
                self.root.deiconify()
            except Exception:
                pass
            try:
                if hasattr(self, "monitor_win") and self.monitor_win is not None:
                    self.monitor_win.deiconify()
            except Exception:
                pass
            self.homepage_status_label.config(text="● 토큰 재인증 완료", fg="#198754")
        finally:
            self._auth_lock_active = False

    def _import_update_client(self):
        try:
            import update_client
            return update_client
        except Exception:
            if getattr(self, "gamelog_dir", "") and self.gamelog_dir not in sys.path:
                sys.path.insert(0, self.gamelog_dir)
            sibling = os.path.abspath(os.path.join(BASE_DIR, "..", "03_GameLog", "GameLog"))
            if os.path.isdir(sibling) and sibling not in sys.path:
                sys.path.insert(0, sibling)
            try:
                import update_client
                return update_client
            except Exception:
                return None

    def _start_update_check(self):
        uc = self._import_update_client()
        if uc is None:
            return
        from pathlib import Path as _Path
        uc.apply_pending_updater_swap(_Path(BASE_DIR))
        token = str(self.config.get("homepage_upload_token") or "").strip()
        if not token:
            return
        base_url = uc.DEFAULT_HOMEPAGE_URL
        try:
            if self.homepage_sync is not None and hasattr(self.homepage_sync, "get_homepage_url"):
                base_url = self.homepage_sync.get_homepage_url() or base_url
        except Exception:
            pass

        def _bg():
            rel = uc.fetch_latest_release(base_url, token, "advanced", APP_VERSION)
            if rel:
                self._ui_event_queue.put(("update_release", rel))

        threading.Thread(target=_bg, daemon=True).start()

    def _handle_update_release(self, release):
        uc = self._import_update_client()
        if uc is None or not isinstance(release, dict):
            return
        from pathlib import Path as _Path
        action = uc.show_tk_update_dialog(
            self.root,
            product="advanced",
            app_name="LinMonitor",
            current_version=APP_VERSION,
            release=release,
        )
        if action == "update":
            install_dir = _Path(BASE_DIR)
            target_exe = _Path(_resolve_self_executable()) if _is_compiled_binary() else _Path(__file__).resolve()
            token = str(self.config.get("homepage_upload_token") or "").strip()
            ok, err = uc.launch_updater(
                product="advanced",
                app_name="LinMonitor",
                install_dir=install_dir,
                target_exe=target_exe,
                release=release,
                token=token,
            )
            if not ok:
                messagebox.showwarning("업데이트 실행 실패", err)
                return
            try:
                if self.homepage_sync is not None:
                    self.homepage_sync.stop()
            except Exception:
                pass
            try:
                self.root.destroy()
            except Exception:
                os._exit(0)
        elif action == "exit":
            try:
                if self.homepage_sync is not None:
                    self.homepage_sync.stop()
            except Exception:
                pass
            try:
                self.root.destroy()
            except Exception:
                os._exit(0)

    def _toggle_ext_alert_enabled(self):
        enabled = bool(self.ext_alert_enabled_var.get()) if getattr(self, "ext_alert_enabled_var", None) else False
        self.config["enable_ext_alert"] = enabled
        try:
            self.save_config()
        except Exception:
            pass
        if self.homepage_sync:
            self.homepage_sync.set_external_alerts_paused(not enabled)
        self._update_ext_alert_label("외부 알림(디코/텔레) 보내기 ON" if enabled else "외부 알림 꺼짐 (PC 알림만 동작)")

    def _update_ext_alert_label(self, text: str):
        lbl = getattr(self, "ext_alert_log_label", None)
        if not lbl:
            return
        try:
            now_hms = time.strftime("%H:%M:%S")
            lbl.config(text=f"외부알림({now_hms}): {text}", fg="#b45309" if "429" in text else "#4b5563")
        except Exception:
            pass

    def _dispatch_direct_monitor_alerts(self, sampled, candidates, values, errors, thresholds):
        """고급형 실시간 감시 결과를 PC 직접 발송기(3중 도배 방지 내장)로 전달한다."""
        svc = self.homepage_sync
        if not svc:
            return
        def _is_ready(key):
            if not sampled.get(key):
                return None
            if not candidates.get(key):
                return False
            req = max(1, min(20, self._int_var(self.consecutive_vars[key], 1)))
            return self.consecutive_hits.get(key, 0) >= req

        r_red = _is_ready("redblood")
        if r_red is not None:
            cnt = values.get("redblood")
            svc.report_monitor_alert("redblood", "redblood", r_red, "적혈 감지!", f"감지: {cnt}개 (기준 {thresholds['red']})")

        r_mon = _is_ready("monster")
        if r_mon is not None:
            cnt = values.get("monster")
            svc.report_monitor_alert("monster", "monster", r_mon, "선공몹 감지!", f"감지: {cnt}마리 (기준 {thresholds['monster']})")

        r_hp1 = _is_ready("hp1")
        if r_hp1 is not None:
            pct = values.get("hp1")
            lbl = svc.get_slot_account_label("1")
            svc.report_monitor_alert("hp", "hp1", r_hp1, f"{lbl} HP 위험!", f"현재 HP: {pct}% (기준 {thresholds['hp1']}% 이하)")

        r_hp2 = _is_ready("hp2")
        if r_hp2 is not None:
            pct = values.get("hp2")
            lbl = svc.get_slot_account_label("2")
            svc.report_monitor_alert("hp", "hp2", r_hp2, f"{lbl} HP 위험!", f"현재 HP: {pct}% (기준 {thresholds['hp2']}% 이하)")

        r_mp1 = _is_ready("mp1")
        if r_mp1 is not None:
            pct = values.get("mp1")
            lbl = svc.get_slot_account_label("1")
            svc.report_monitor_alert("mp", "mp1", r_mp1, f"{lbl} MP 가득 참", f"현재 MP: {pct}% (기준 {thresholds['mp1']}% 이상)")

        r_mp2 = _is_ready("mp")
        if r_mp2 is not None:
            pct = values.get("mp")
            lbl = svc.get_slot_account_label("2")
            svc.report_monitor_alert("mp", "mp2", r_mp2, f"{lbl} MP 가득 참", f"현재 MP: {pct}% (기준 {thresholds['mp']}% 이상)")

        r_pet = _is_ready("pet")
        if r_pet is not None:
            pet_pcts = values.get("pet") or []
            pet_str = " / ".join(f"{p}%" for p in pet_pcts) if pet_pcts else "-"
            svc.report_monitor_alert("pet", "pet", r_pet, "펫 HP 위험!", f"펫 HP: {pet_str} (기준 {thresholds['pet']}% 이하)")

        has_err = bool(errors)
        err_keys = ", ".join(str(k) for k in list((errors or {}).keys())[:4])
        svc.report_monitor_alert("disconnect", "disconnect", has_err, "감시 연결 끊김", f"감시 불가 항목: {err_keys}" if err_keys else "화면 캡처 불가")

    def _show_boss_alarm_status(self, msg: str, hold_ms: int = 300_000):
        """실시간 감시 상태 박스에 보스타임 알람을 강조 표시하고 일정 시간 후 복귀한다."""
        lbl = getattr(self, "boss_alarm_label", None)
        if not lbl:
            return
        try:
            prev_after = getattr(self, "_boss_alarm_reset_id", None)
            if prev_after:
                try:
                    self.root.after_cancel(prev_after)
                except Exception:
                    pass
            lbl.config(text=f"보스타임: {msg}", fg="#b45309", bg="#fef3c7")
            _log(f"[BOSS ALARM] {msg}")

            def _reset():
                try:
                    lbl.config(text="보스타임: 대기 중", fg="gray", bg=self.monitor_win.cget("bg"))
                except Exception:
                    pass
                self._boss_alarm_reset_id = None

            self._boss_alarm_reset_id = self.root.after(hold_ms, _reset)
        except Exception:
            pass

    def _persist_monitor_stats(self, force=False):
        """현재 날짜의 요약만 로컬 SQLite에 주기적으로 영구 저장한다."""
        if not save_daily_stats or not self._stats_store_path:
            return False
        now_ts = time.monotonic()
        if not force and now_ts - self._stats_last_persist_ts < 5.0:
            return False
        with self._stats_lock:
            snapshot = {key: dict(value) for key, value in self.feature_stats.items()}
            day = self._stats_reset_date
        try:
            save_daily_stats(self._stats_store_path, snapshot, day)
            try:
                from advanced_monitor_store import save_account_daily_stats
                with self._stats_lock:
                    account_snapshot = {label: {key: dict(value) for key, value in stats.items()}
                                        for label, stats in self.account_feature_stats.items()}
                for label, account_stats in account_snapshot.items():
                    save_account_daily_stats(self._stats_store_path, label, account_stats, day)
                try:
                    from advanced_monitor_store import save_character_daily_stats
                    with self._stats_lock:
                        character_snapshot = {uid: {key: dict(value) for key, value in stats.items()}
                                              for uid, stats in self.character_feature_stats.items()}
                        character_contexts = dict(self._character_context_by_uid)
                    for uid, character_stats in character_snapshot.items():
                        context = character_contexts.get(uid)
                        if context:
                            save_character_daily_stats(self._stats_store_path, context["account_label"],
                                context["server_name"], context["character_id"], context["character_name"],
                                uid, character_stats, day)
                except Exception as character_exc:
                    _log("character monitor stats persist: " + repr(character_exc))
            except Exception as account_exc:
                _log("account monitor stats persist: " + repr(account_exc))
            self._stats_last_persist_ts = now_ts
            return True
        except Exception as exc:
            _log("monitor stats persist: " + repr(exc))
            return False

    def _maybe_reset_stats(self):
        """자정(KST) 넘어가면 통계 리셋."""
        today = datetime.now().date().isoformat()
        if self._stats_reset_date != today:
            with self._stats_lock:
                for fs in self.feature_stats.values():
                    fs["min_pct"] = None
                    fs["alarm_count"] = 0
                    fs["disconnect_count"] = 0
                    fs["sample_count"] = 0
                    if "max_count" in fs:
                        fs["max_count"] = 0
                for account_stats in self.account_feature_stats.values():
                    for fs in account_stats.values():
                        fs["min_pct"] = None
                        fs["alarm_count"] = 0
                        fs["disconnect_count"] = 0
                        fs["sample_count"] = 0
                        if "max_count" in fs:
                            fs["max_count"] = 0
                self._stats_reset_date = today
                self.character_feature_stats.clear()
                self._character_context_loaded.clear()
            _log("feature_stats 자정 리셋")

    def _compute_monitor_state(self, account_label=None):
        """현재 감시 상태. 계정이 지정되면 해당 계정에 배정된 창만 평가한다."""
        for f in FEATURES:
            if not bool(self.config.get(f["enable"], True)):
                continue
            src = self.get_feature_source(f["key"])
            if account_label in ("계정1", "계정2") and (src is None or src.account_label != account_label):
                continue
            if src is not None and src.state()[0] in DOWN_STATES:
                return "disconnected"
        with self._stats_lock:
            stats = (self.account_feature_stats.get(account_label, {}) if account_label in ("계정1", "계정2")
                     else self.feature_stats)
            total_alarms = sum(fs.get("alarm_count", 0) for fs in stats.values())
        if total_alarms > 0:
            return "warning"
        return "normal"

    def _get_account_stats(self, account_label):
        """감시 창에 명시적으로 지정된 계정의 일일 집계만 반환한다."""
        if account_label not in ("계정1", "계정2"):
            return {}
        monitor_state = self._compute_monitor_state(account_label)
        with self._stats_lock:
            account = self.account_feature_stats.get(account_label, default_stats())
            hp_parts = [account.get("hp1", {}), account.get("hp2", {})]
            hp_values = [x.get("min_pct") for x in hp_parts if x.get("min_pct") is not None]
            hp_min = min(hp_values) if hp_values else None
            mp_parts = [account.get("mp1", {}), account.get("mp", {})]
            mp_values = [x.get("min_pct") for x in mp_parts if x.get("min_pct") is not None]
            mp_min = min(mp_values) if mp_values else None
            pet_stat = account.get("pet", {})
            monster_stat = account.get("monster", {})
            redblood_stat = account.get("redblood", {})
            alarm_count = sum(int(x.get("alarm_count", 0) or 0) for x in account.values())
            disconnect_count = sum(int(x.get("disconnect_count", 0) or 0) for x in account.values())
            return {
                "min_hp_pct": hp_min,
                "min_mp_pct": mp_min,
                "pet_min_hp_pct": pet_stat.get("min_pct"),
                "alarm_count": alarm_count,
                "hp_alarm_count": sum(int(x.get("alarm_count", 0) or 0) for x in hp_parts),
                "mp_alarm_count": sum(int(x.get("alarm_count", 0) or 0) for x in mp_parts),
                "pet_alarm_count": int(pet_stat.get("alarm_count", 0) or 0),
                "monster_alarm_count": int(monster_stat.get("alarm_count", 0) or 0),
                "redblood_alarm_count": int(redblood_stat.get("alarm_count", 0) or 0),
                "disconnect_count": disconnect_count,
                "max_monster_count": int(monster_stat.get("max_count", 0) or 0),
                "max_redblood_count": int(redblood_stat.get("max_count", 0) or 0),
                "hp_sample_count": sum(int(x.get("sample_count", 0) or 0) for x in hp_parts),
                "mp_sample_count": sum(int(x.get("sample_count", 0) or 0) for x in mp_parts),
                "pet_sample_count": int(pet_stat.get("sample_count", 0) or 0),
                "monitor_state": monitor_state,
            }

    def _resolve_gamelog_port(self, key, default_port):
        try:
            base = os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "GameLogLocal")
            pf = os.path.join(base, f"worker-account{key}.port")
            if os.path.isfile(pf):
                with open(pf, "r", encoding="utf-8") as fh:
                    p = int((json.load(fh) or {}).get("port") or 0)
                if 1 <= p <= 65535:
                    return p
        except Exception:
            pass
        return int(default_port)

    @staticmethod
    def _is_placeholder_character_name(name):
        raw = str(name or "").strip()
        if not raw:
            return True
        compact = re.sub(r"\s+", " ", raw).strip().lower()
        nospace = re.sub(r"\s+", "", raw).strip().lower()
        if compact in {
            "기본 캐릭터",
            "캐릭터",
            "로그인",
            "미확인",
            "알수없음",
            "계정1",
            "계정2",
            "계정3",
            "계정4",
            "계정5",
            "계정6",
            "account 1",
            "account 2",
            "account 3",
            "account 4",
            "account 5",
            "account 6",
        }:
            return True
        if re.fullmatch(r"(?:계정)+[1-6]?", nospace):
            return True
        if re.fullmatch(r"account[1-6]?", nospace):
            return True
        if re.fullmatch(r"(?:character|캐릭터)[1-6]?", nospace):
            return True
        return False

    @staticmethod
    def _build_character_uid(account_label, server_name, character_id=None, character_name=None):
        try:
            from character_identity import character_uid
            return character_uid(account_label, server_name, character_id, character_name)
        except Exception:
            import hashlib
            acc = str(account_label or "계정1").strip() or "계정1"
            srv = str(server_name or "").strip()
            cid = str(character_id or "").strip()
            name = str(character_name or "").strip()
            if cid:
                kind, val = "id", cid
            elif srv and name:
                kind, val = "server-name", name
            elif name:
                kind, val = "name", name
            else:
                kind, val = "unassigned", ""
            raw = json.dumps([acc, srv, kind, val], ensure_ascii=False, separators=(",", ":"))
            return "ltc1_" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]

    def _fetch_gamelog_analytics(self, key, default_port, timeout=0.45):
        port = self._resolve_gamelog_port(key, default_port)
        ports = [port] if port == default_port else [port, int(default_port)]
        last_exc = None
        for p in ports:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{p}/api/analytics", timeout=timeout) as response:
                    return json.loads(response.read().decode("utf-8"))
            except Exception as exc:
                last_exc = exc
        raise last_exc or RuntimeError("gamelog analytics unreachable")

    def _refresh_account_character_context(self, account_label):
        """Refresh the representative-character identity off the Tk/UI thread."""
        key = "1" if account_label == "계정1" else "2"
        default_port = 8765 if key == "1" else 8766
        context = None
        try:
            data = self._fetch_gamelog_analytics(key, default_port, timeout=0.45)
            latest = data.get("latest") or {}
            summary = data.get("character_summary") or {}
            extended = data.get("extended") or {}
            name = str(latest.get("character_name") or summary.get("character_name") or extended.get("character_name") or "").strip()
            server = str(latest.get("server_name") or summary.get("server_name") or extended.get("server_name") or "").strip()
            cid = str(summary.get("character_id") or extended.get("character_id") or latest.get("character_id") or "").strip()
            if name and not self._is_placeholder_character_name(name):
                uid = self._build_character_uid(account_label, server, cid, name)
                context = {"account_label": account_label, "server_name": server, "character_id": cid,
                           "character_name": name, "character_uid": uid}
        except Exception:
            cached = self._character_context_cache.get(account_label)
            context = cached.get("context") if cached else None
        self._character_context_cache[account_label] = {"checked_at": time.monotonic(), "context": context}
        if context:
            self._character_context_by_uid[context["character_uid"]] = dict(context)
        if context and context["character_uid"] not in self._character_context_loaded:
            try:
                from advanced_monitor_store import load_character_daily_stats
                restored = load_character_daily_stats(self._stats_store_path, account_label, context["server_name"],
                    context["character_id"], context["character_name"], context["character_uid"], self._stats_reset_date)
                with self._stats_lock:
                    self.character_feature_stats[context["character_uid"]] = restored
                self._character_context_loaded.add(context["character_uid"])
            except Exception as exc:
                _log("character monitor stats restore: " + repr(exc))
                self._character_context_loaded.add(context["character_uid"])

    def _resolve_account_character(self, account_label, force=False):
        """Return cached identity immediately; refresh asynchronously during live monitoring."""
        if account_label not in ("계정1", "계정2"):
            return None
        now = time.monotonic()
        cached = self._character_context_cache.get(account_label)
        if force:
            self._refresh_account_character_context(account_label)
            cached = self._character_context_cache.get(account_label)
            return cached.get("context") if cached else None
        stale = not cached or now - cached.get("checked_at", 0) >= 3.0
        if stale:
            with self._character_context_lock:
                if account_label not in self._character_context_refreshing:
                    self._character_context_refreshing.add(account_label)
                    def refresh_worker():
                        try:
                            self._refresh_account_character_context(account_label)
                        finally:
                            with self._character_context_lock:
                                self._character_context_refreshing.discard(account_label)
                    threading.Thread(target=refresh_worker, daemon=True, name=f"lin-char-context-{account_label}").start()
        return cached.get("context") if cached else None

    @staticmethod
    def _resolve_feature_account(feature_key, source_account_label=None):
        """기능 키별 계정 귀속. hp1/mp1은 계정1, hp2/mp는 계정2로 귀속하고 나머지는 창 지정 우선 후 기본값 사용."""
        if feature_key in ("hp1", "mp1"):
            return "계정1"
        if feature_key in ("hp2", "mp"):
            return "계정2"
        if source_account_label in ("계정1", "계정2"):
            return source_account_label
        return "계정1"

    def _record_character_sample(self, account_label, hp1_pct, hp2_pct, mp_pct, pet_pcts, monster_count, red_count, mp1_pct=None):
        context = self._resolve_account_character(account_label)
        if not context:
            return
        uid = context["character_uid"]
        with self._stats_lock:
            stats = self.character_feature_stats.setdefault(uid, default_stats())
            for key, value in (("hp1", hp1_pct), ("mp1", mp1_pct), ("hp2", hp2_pct), ("mp", mp_pct)):
                if value is not None:
                    row = stats.setdefault(key, {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0})
                    row["min_pct"] = value if row["min_pct"] is None else min(float(row["min_pct"]), float(value))
                    row["sample_count"] = int(row.get("sample_count", 0)) + 1
            if pet_pcts:
                value = min(pet_pcts); row = stats["pet"]
                row["min_pct"] = value if row["min_pct"] is None else min(float(row["min_pct"]), float(value))
                row["sample_count"] = int(row.get("sample_count", 0)) + 1
            for key, value in (("monster", monster_count), ("redblood", red_count)):
                if value is not None:
                    row = stats[key]
                    row["max_count"] = max(int(row.get("max_count", 0)), int(value))
                    row["sample_count"] = int(row.get("sample_count", 0)) + 1

    def _record_character_alarm(self, account_label, sampled, candidates):
        context = self._resolve_account_character(account_label)
        if not context:
            return
        with self._stats_lock:
            stats = self.character_feature_stats.setdefault(context["character_uid"], default_stats())
            for key, sampled_now in sampled.items():
                if not sampled_now or not candidates.get(key):
                    continue
                required = max(1, min(20, self._int_var(self.consecutive_vars[key], 1)))
                if self.consecutive_hits.get(key, 0) >= required:
                    stats[key]["alarm_count"] = int(stats[key].get("alarm_count", 0)) + 1

    def _record_character_disconnect(self, account_label, key):
        context = self._resolve_account_character(account_label)
        if not context:
            return
        with self._stats_lock:
            stats = self.character_feature_stats.setdefault(context["character_uid"], default_stats())
            if key in stats:
                stats[key]["disconnect_count"] = int(stats[key].get("disconnect_count", 0)) + 1

    def _get_character_stats_for_payload(self, character):
        if self._is_placeholder_character_name(character.get("character_name")):
            return None
        account_label = str(character.get("account_label") or "")
        context = self._resolve_account_character(account_label, force=True)
        if not context:
            return None
        expected = str(character.get("character_uid") or "")
        expected_uids = set()
        if expected:
            expected_uids.add(expected)
        # 슬롯 매핑(계정3~계정6 등) 사용 시 payload의 character_uid는 매핑된 계정 기준으로 해시되므로
        # 로컬 슬롯(계정1/계정2) 기준 UID도 함께 비교해 실제 동일 캐릭터의 감시 통계를 정상 연동한다.
        local_expected = self._build_character_uid(
            account_label,
            character.get("server_name"),
            character.get("character_id"),
            character.get("character_name"),
        )
        if local_expected:
            expected_uids.add(local_expected)
        if expected_uids and context.get("character_uid") not in expected_uids:
            return None
        with self._stats_lock:
            stats = self.character_feature_stats.get(context["character_uid"])
            return {key: dict(value) for key, value in stats.items()} if stats else None

    def refresh_homepage_status(self):
        if self.homepage_sync is None:
            return
        with self.homepage_sync._state_lock:
            ts = self.homepage_sync.last_run_ts
            res = self.homepage_sync.last_result
        lbl = getattr(self, "homepage_status_label", None)
        if lbl is None:
            return
        try:
            if ts or res:
                t = datetime.fromtimestamp(ts).strftime("%H:%M:%S") if ts else ""
                suffix = f" ({t})" if t else ""
                if res.startswith("성공"):
                    lbl.config(text=f"● {res}{suffix}", fg="#198754")
                elif "PlayNC 로그인" in res or "대기 중" in res:
                    lbl.config(text=f"◐ {res}{suffix}", fg="#b07820")
                elif res.startswith(("실패", "오류")) or "없음" in res:
                    lbl.config(text=f"● {res}{suffix}", fg="#b02a37")
                else:
                    lbl.config(text=f"○ {res}{suffix}", fg="#6c757d")
            else:
                if hasattr(self, "homepage_auto_var") and self.homepage_auto_var.get():
                    lbl.config(text="○ 자동 sync 활성화 · 대기 중", fg="#198754")
                else:
                    lbl.config(text="○ 아직 sync 안 함", fg="#6c757d")
        except Exception:
            pass

    def quit_app(self, stop_workers=None):
        if stop_workers is None and self.gamelog:
            try:
                running = self.gamelog.has_running_workers()
            except Exception:
                running = []
            if running:
                choice = messagebox.askyesnocancel(
                    "종료",
                    "실행 중인 GameLog 수집기가 있습니다.\n수집기도 함께 종료할까요?\n\n"
                    "· 예: 수집기까지 모두 종료\n"
                    "· 아니오: 감시 UI만 종료 (수집 유지)\n"
                    "· 취소: 종료 취소",
                )
                if choice is None:
                    return False
                stop_workers = bool(choice)
            else:
                stop_workers = False
        # 종료 직전 마지막 집계를 강제 저장해 주기 저장 간격의 유실을 방지한다.
        try:
            self._persist_monitor_stats(force=True)
        except Exception as exc:
            _log("monitor stats final persist: " + repr(exc))
        self.is_running = False
        if self.gamelog:
            try:
                self.gamelog.shutdown_all(stop_workers=bool(stop_workers))
            except Exception:
                pass
        if self.homepage_sync:
            try:
                self.homepage_sync.stop()
            except Exception:
                pass
        self.save_config()
        threads = []
        for s in list(self.sources.values()):
            t = threading.Thread(target=s.stop, daemon=True)
            t.start()
            threads.append(t)
        for t in threads:
            t.join(1.5)
        try:
            self.root.destroy()
        except Exception:
            pass

    def report_callback_exception(self, exc, val, tb):
        _log("".join(traceback.format_exception(exc, val, tb)))
        key = repr(val)
        if key not in self._seen_errors:
            self._seen_errors.add(key)
            try:
                messagebox.showerror("오류", f"예기치 않은 오류가 발생했습니다.\n{val}\n\n자세한 내용: {LOG_FILE}")
            except Exception:
                pass

    # ───────── UI (v3 구성 + 감시 창 배정/상태 영역) ─────────
    def setup_ui(self):
        # 별도 실시간 모니터 창. 설정창과 독립적으로 크기/위치 조절 가능.
        self.monitor_win = tk.Toplevel(self.root)
        self.monitor_win.title("삐오르의 눈")
        self.monitor_win.geometry("365x520")
        self.monitor_win.minsize(365, 200)
        self.monitor_win.resizable(True, True)
        self.monitor_win.attributes('-topmost', True)
        status_frame = tk.LabelFrame(self.monitor_win, text="실시간 감시 상태", font=("맑은 고딕", 9, "bold"), padx=8, pady=4)
        status_frame.pack(fill="x", padx=6, pady=4)
        self.status_frame = status_frame
        self.monitor_compact = False
        self.monitor_button_row = tk.Frame(status_frame)
        self.monitor_button_row.pack(fill="x", pady=(2,0))
        self.settings_toggle_btn = tk.Button(self.monitor_button_row, text="설정 숨기기", font=("맑은 고딕", 8), command=self.toggle_settings_window)
        self.settings_toggle_btn.pack(side="left")
        self.monitor_compact_btn = tk.Button(self.monitor_button_row, text="간단 표시", font=("맑은 고딕", 8), command=self.toggle_monitor_compact)
        self.monitor_compact_btn.pack(side="right")

        self.hp1_label = tk.Label(status_frame, text="계정1 HP: 대기 중", font=("맑은 고딕", 9, "bold"), fg="gray",
                                   anchor="w", justify="left", wraplength=340)
        self.hp1_label.pack(fill="x")

        self.mp1_label = tk.Label(status_frame, text="계정1 MP: 대기 중", font=("맑은 고딕", 9, "bold"), fg="gray",
                                   anchor="w", justify="left", wraplength=340)
        self.mp1_label.pack(fill="x")

        self.hp2_label = tk.Label(status_frame, text="계정2 HP: 대기 중", font=("맑은 고딕", 9, "bold"), fg="gray",
                                   anchor="w", justify="left", wraplength=340)
        self.hp2_label.pack(fill="x")

        self.mp_label = tk.Label(status_frame, text="계정2 MP: 대기 중", font=("맑은 고딕", 9, "bold"), fg="gray",
                                  anchor="w", justify="left", wraplength=340)
        self.mp_label.pack(fill="x")

        self.pet_label = tk.Label(status_frame, text="펫 HP (최대3): 대기 중", font=("맑은 고딕", 9, "bold"), fg="gray",
                                   anchor="w", justify="left", wraplength=340)
        self.pet_label.pack(fill="x")

        self.deckup_label = tk.Label(status_frame, text="버프: 미적용", font=("맑은 고딕", 9, "bold"), fg="gray",
                                      anchor="w", justify="left", wraplength=340)
        self.deckup_label.pack(fill="x")
        self.mon_status_label = tk.Label(status_frame, text="선공몹 감지: 대기 중", font=("맑은 고딕", 9, "bold"), fg="gray",
                                          anchor="w", justify="left", wraplength=340)
        self.mon_status_label.pack(fill="x")
        self.red_status_label = tk.Label(status_frame, text="적혈 감지: 대기 중", font=("맑은 고딕", 9, "bold"), fg="gray",
                                          anchor="w", justify="left", wraplength=340)
        self.red_status_label.pack(fill="x")
        self.boss_alarm_label = tk.Label(status_frame, text="보스타임: 대기 중", font=("맑은 고딕", 9, "bold"), fg="gray",
                                         anchor="w", justify="left", wraplength=340)
        self.boss_alarm_label.pack(fill="x", pady=(2, 0))
        self.ext_alert_log_label = tk.Label(status_frame, text="", font=("맑은 고딕", 8), fg="#4b5563",
                                            anchor="w", justify="left", wraplength=340)
        self.ext_alert_log_label.pack(fill="x")

        # 감시 창 연결 상태: 등록한 창마다 한 줄씩, 서로 독립적으로 표시
        self.src_status_frame = tk.LabelFrame(self.monitor_win, text="감시 창 연결 상태", font=("맑은 고딕", 9, "bold"), padx=8, pady=4)
        self.src_status_frame.pack(fill="x", padx=6, pady=4)
        self.src_status_labels = {}

        # GameLog Local 두 계정의 최근 경험치/아데나 정보
        self.gamelog_frame = tk.LabelFrame(self.monitor_win, text="GameLog Local · 계정1", font=("맑은 고딕", 9, "bold"), padx=8, pady=4)
        self.gamelog_frame.pack(fill="x", padx=6, pady=4)
        self.gamelog_label = tk.Label(self.gamelog_frame, text="연결 확인 중...", font=("맑은 고딕", 9), fg="gray",
                                       anchor="w", justify="left", wraplength=340)
        self.gamelog_label.pack(fill="x")

        _gl_btn1 = tk.Frame(self.gamelog_frame)
        _gl_btn1.pack(fill="x", pady=(3, 0))
        self.gamelog1_login_btn = tk.Button(
            _gl_btn1, text="▶ 로그인", width=8, font=("맑은 고딕", 8, "bold"),
            bg="#d1e7dd", command=lambda: self._gamelog_login('1'))
        self.gamelog1_stop_btn = tk.Button(
            _gl_btn1, text="⏹ 정지", width=8, font=("맑은 고딕", 8, "bold"),
            bg="#f8d7da", fg="#842029", command=lambda: self._gamelog_stop('1'))
        self.gamelog1_login_btn.pack(side="left", padx=2)
        tk.Button(_gl_btn1, text="기록열람", width=9, font=("맑은 고딕", 8),
                  command=lambda: self.gamelog and self.gamelog.open_dashboard('1')).pack(side="left", padx=2)
        self.gamelog1_status = tk.Label(self.gamelog_frame, text="○ 대기 중",
                                        font=("맑은 고딕", 8), fg="gray", anchor="w",
                                        justify="left", wraplength=340)
        self.gamelog1_status.pack(fill="x")
        self.gamelog2_frame = tk.LabelFrame(self.monitor_win, text="GameLog Local · 계정2", font=("맑은 고딕", 9, "bold"), padx=8, pady=4)
        self.gamelog2_frame.pack(fill="x", padx=6, pady=4)
        self.gamelog2_label = tk.Label(self.gamelog2_frame, text="연결 확인 중...", font=("맑은 고딕", 9), fg="gray",
                                        anchor="w", justify="left", wraplength=340)
        self.gamelog2_label.pack(fill="x")

        _gl_btn2 = tk.Frame(self.gamelog2_frame)
        _gl_btn2.pack(fill="x", pady=(3, 0))
        self.gamelog2_login_btn = tk.Button(
            _gl_btn2, text="▶ 로그인", width=8, font=("맑은 고딕", 8, "bold"),
            bg="#d1e7dd", command=lambda: self._gamelog_login('2'))
        self.gamelog2_stop_btn = tk.Button(
            _gl_btn2, text="⏹ 정지", width=8, font=("맑은 고딕", 8, "bold"),
            bg="#f8d7da", fg="#842029", command=lambda: self._gamelog_stop('2'))
        self.gamelog2_login_btn.pack(side="left", padx=2)
        tk.Button(_gl_btn2, text="기록열람", width=9, font=("맑은 고딕", 8),
                  command=lambda: self.gamelog and self.gamelog.open_dashboard('2')).pack(side="left", padx=2)
        self.gamelog2_status = tk.Label(self.gamelog2_frame, text="○ 대기 중",
                                        font=("맑은 고딕", 8), fg="gray", anchor="w",
                                        justify="left", wraplength=340)
        self.gamelog2_status.pack(fill="x")
        self.monitor_win.protocol("WM_DELETE_WINDOW", self._on_monitor_close)
        # 설정창 닫기는 프로그램 종료가 아니라 숨기기. 모니터 창은 계속 유지.
        self.root.protocol("WM_DELETE_WINDOW", self._on_settings_close)
        self.refresh_gamelog_async()
        self.schedule_gamelog_refresh()

        # 설정창 스크롤 컨테이너 (화면 해상도/배율에 상관없이 하단 버튼·홈페이지 연동이 잘리지 않도록)
        scroll_wrap = tk.Frame(self.root)
        scroll_wrap.pack(fill="both", expand=True)
        self._settings_canvas = tk.Canvas(scroll_wrap, highlightthickness=0, borderwidth=0)
        settings_vsb = ttk.Scrollbar(scroll_wrap, orient="vertical", command=self._settings_canvas.yview)
        self._settings_canvas.configure(yscrollcommand=settings_vsb.set)
        settings_vsb.pack(side="right", fill="y")
        self._settings_canvas.pack(side="left", fill="both", expand=True)
        self.settings_body = tk.Frame(self._settings_canvas)
        self._settings_win_id = self._settings_canvas.create_window((0, 0), window=self.settings_body, anchor="nw")
        self.settings_body.bind(
            "<Configure>",
            lambda e: self._settings_canvas.configure(scrollregion=self._settings_canvas.bbox("all")),
        )
        self._settings_canvas.bind(
            "<Configure>",
            lambda e: self._settings_canvas.itemconfigure(self._settings_win_id, width=e.width),
        )
        def _on_settings_wheel(ev):
            try:
                if ev.delta:
                    self._settings_canvas.yview_scroll(int(-ev.delta / 120), "units")
            except Exception:
                pass
        self.root.bind("<MouseWheel>", _on_settings_wheel)

        # ── 최상단 실행 / 버프 타이머 바 ──
        ctrl_frame = tk.Frame(self.settings_body)
        ctrl_frame.pack(fill="x", padx=10, pady=(8, 4))
        self.collapsible_frames.append(ctrl_frame)

        try:
            _init_buff_min = max(1, min(60, int(self.config.get("buff_minutes", 20) or 20)))
        except Exception:
            _init_buff_min = 20
        self.buff_minutes_var = tk.StringVar(value=str(_init_buff_min))
        self.deckup_btn = tk.Button(ctrl_frame, text="🛡️ 버프", font=("맑은 고딕", 9, "bold"),
                                    bg="#cfe2ff", fg="#084298", width=8, command=self.start_deckup_timer)
        self.deckup_btn.pack(side="left", padx=(0, 2))
        tk.Entry(ctrl_frame, textvariable=self.buff_minutes_var, width=3, justify="center",
                 font=("맑은 고딕", 9)).pack(side="left", padx=1)
        tk.Label(ctrl_frame, text="분", font=("맑은 고딕", 8)).pack(side="left", padx=(0, 4))

        # 우측: 시작/정지 토글 (종료 버튼은 착각 방지를 위해 제거)
        self.start_btn = tk.Button(ctrl_frame, text="▶ 시작", font=("맑은 고딕", 9, "bold"),
                                   bg="#d1e7dd", fg="#0f5132", width=8, command=self.start_monitoring)
        self.pause_btn = tk.Button(ctrl_frame, text="⏸ 정지", font=("맑은 고딕", 9, "bold"),
                                   bg="#f8d7da", fg="#842029", width=8, command=self.pause_monitoring)
        self.start_btn.pack(side="right", padx=1)
        # pause_btn 은 시작 후에만 표시

        # ── Phase 4: 홈페이지 자동 연동 설정 (실행 버튼 바로 아래 상단 고정) ──
        homepage_frame = tk.LabelFrame(self.settings_body, text="🌐 홈페이지 자동 연동", font=("맑은 고딕", 9, "bold"), padx=8, pady=4)
        homepage_frame.pack(fill="x", padx=10, pady=(2, 4))
        self.collapsible_frames.append(homepage_frame)

        token_row = tk.Frame(homepage_frame)
        token_row.pack(fill="x", pady=1)
        tk.Label(token_row, text="토큰:", font=("맑은 고딕", 8), width=5, anchor="w").pack(side="left")
        self.homepage_token_var = tk.StringVar(value=self.config.get("homepage_upload_token", ""))
        tk.Entry(token_row, textvariable=self.homepage_token_var, show="*", width=36, font=("맑은 고딕", 8)).pack(side="left", padx=3, fill="x", expand=True)
        tk.Button(token_row, text="저장", width=6, font=("맑은 고딕", 8), command=self._save_homepage_token).pack(side="left", padx=1)

        slot_opts = ("계정1", "계정2", "계정3", "계정4", "계정5", "계정6")
        s1_init = str(self.config.get("homepage_slot1_label") or "계정1").strip()
        if s1_init not in slot_opts:
            s1_init = "계정1"
        s2_init = str(self.config.get("homepage_slot2_label") or "계정2").strip()
        if s2_init not in slot_opts or s2_init == s1_init:
            s2_init = next(x for x in slot_opts if x != s1_init)
        self._prev_hp_slot1 = s1_init
        self._prev_hp_slot2 = s2_init
        slot_row = tk.Frame(homepage_frame)
        slot_row.pack(fill="x", pady=1)
        tk.Label(slot_row, text="전송:", font=("맑은 고딕", 8), width=5, anchor="w").pack(side="left")
        tk.Label(slot_row, text="슬롯1", font=("맑은 고딕", 8), fg="gray").pack(side="left", padx=(3, 2))
        self.homepage_slot1_var = tk.StringVar(value=s1_init)
        cb1 = ttk.Combobox(slot_row, textvariable=self.homepage_slot1_var, values=slot_opts, width=6, state="readonly", font=("맑은 고딕", 8))
        cb1.pack(side="left", padx=(0, 8))
        cb1.bind("<<ComboboxSelected>>", lambda _e: self._on_homepage_slot_changed(1))
        tk.Label(slot_row, text="슬롯2", font=("맑은 고딕", 8), fg="gray").pack(side="left", padx=(0, 2))
        self.homepage_slot2_var = tk.StringVar(value=s2_init)
        cb2 = ttk.Combobox(slot_row, textvariable=self.homepage_slot2_var, values=slot_opts, width=6, state="readonly", font=("맑은 고딕", 8))
        cb2.pack(side="left")
        cb2.bind("<<ComboboxSelected>>", lambda _e: self._on_homepage_slot_changed(2))

        auto_row = tk.Frame(homepage_frame)
        auto_row.pack(fill="x", pady=1)
        self.homepage_auto_var = tk.BooleanVar(value=bool(self.config.get("homepage_auto_sync", True)))
        tk.Checkbutton(auto_row, text="자동 sync (원격 주기 적용)", variable=self.homepage_auto_var,
                       font=("맑은 고딕", 8), command=self._toggle_homepage_auto).pack(side="left")
        tk.Button(auto_row, text="지금 sync", width=10, font=("맑은 고딕", 8, "bold"),
                  bg="#d1e7dd", command=self._manual_sync_homepage).pack(side="left", padx=6)

        self.homepage_status_label = tk.Label(homepage_frame, text="○ 아직 sync 안 함",
                                             font=("맑은 고딕", 8), fg="gray", anchor="w",
                                             wraplength=330, justify="left")
        self.homepage_status_label.pack(fill="x", pady=(2, 0))

        # 2. 바 영역 지정 버튼들
        area_frame = tk.LabelFrame(self.settings_body, text="감시 창 · 바 영역 지정 (창 배정 시 창 내부 좌표 / 미배정 시 화면 좌표)", font=("맑은 고딕", 9, "bold"), padx=8, pady=4)
        area_frame.pack(fill="x", padx=10, pady=2)
        self.collapsible_frames.append(area_frame)

        win_row = tk.Frame(area_frame); win_row.pack(fill="x", pady=(1,3))
        tk.Button(win_row, text="감시 창 관리…", width=13, font=("맑은 고딕",8,"bold"), bg="#d1e7dd", command=self.open_window_manager).pack(side="left", padx=2)
        self.window_status_var = tk.StringVar(value="")
        tk.Label(win_row, textvariable=self.window_status_var, font=("맑은 고딕",8), fg="#145a32", anchor="w").pack(side="left", padx=4, fill="x", expand=True)

        assign_box = tk.LabelFrame(area_frame, text="기능별 감시 창 배정 (미배정 = 화면 좌표)", font=("맑은 고딕",8), padx=4, pady=2)
        assign_box.pack(fill="x", pady=(0,3))
        self.assign_vars = {}; self.assign_combos = {}
        for i, f in enumerate(FEATURES):
            cell = tk.Frame(assign_box); cell.grid(row=i//2, column=i%2, sticky="w", padx=3, pady=1)
            tk.Label(cell, text=f["short"], width=7, anchor="w", font=("맑은 고딕",8)).pack(side="left")
            var = tk.StringVar(value=SCREEN_LABEL)
            cb = ttk.Combobox(cell, textvariable=var, values=[SCREEN_LABEL], state="readonly", width=13, font=("맑은 고딕",8))
            cb.pack(side="left")
            cb.bind("<<ComboboxSelected>>", lambda e, k=f["key"]: self.on_assign_selected(k))
            self.assign_vars[f["key"]] = var; self.assign_combos[f["key"]] = cb

        btn_row1a = tk.Frame(area_frame)
        btn_row1a.pack(fill="x", pady=1)

        self.btn_hp1 = tk.Button(btn_row1a, text=self.get_btn_text("계정1 HP", "hp1_rect"), width=18, font=("맑은 고딕", 8),
                                 command=lambda: self.select_area("hp1_rect", self.btn_hp1, "계정1 HP"))
        self.btn_hp1.pack(side="left", fill="x", expand=True, padx=2)

        self.btn_mp1 = tk.Button(btn_row1a, text=self.get_btn_text("계정1 MP", "mp1_rect"), width=18, font=("맑은 고딕", 8),
                                 command=lambda: self.select_area("mp1_rect", self.btn_mp1, "계정1 MP"))
        self.btn_mp1.pack(side="left", fill="x", expand=True, padx=2)

        btn_row1b = tk.Frame(area_frame)
        btn_row1b.pack(fill="x", pady=(2, 1))

        self.btn_hp2 = tk.Button(btn_row1b, text=self.get_btn_text("계정2 HP", "hp2_rect"), width=18, font=("맑은 고딕", 8),
                                 command=lambda: self.select_area("hp2_rect", self.btn_hp2, "계정2 HP"))
        self.btn_hp2.pack(side="left", fill="x", expand=True, padx=2)

        self.btn_mp = tk.Button(btn_row1b, text=self.get_btn_text("계정2 MP", "mp_rect"), width=18, font=("맑은 고딕", 8),
                                command=lambda: self.select_area("mp_rect", self.btn_mp, "계정2 MP"))
        self.btn_mp.pack(side="left", fill="x", expand=True, padx=2)

        btn_row2 = tk.Frame(area_frame)
        btn_row2.pack(fill="x", pady=(3, 1))

        self.btn_pet = tk.Button(btn_row2, text=self.get_btn_text("펫 감시구역", "pet_area_rect"), width=20, font=("맑은 고딕", 8, "bold"),
                                 bg="#fff3cd", command=lambda: self.select_area("pet_area_rect", self.btn_pet, "펫 감시구역"))
        self.btn_pet.pack(side="left", padx=2)
        self.btn_pet_sample = tk.Button(btn_row2, text="펫 HP 표본 지정", width=14, font=("맑은 고딕", 8, "bold"),
                                        bg="#ffe066", command=self.select_pet_sample)
        self.btn_pet_sample.pack(side="left", padx=2)
        self.pet_sample_label = tk.Label(btn_row2, text="표본 없음", font=("맑은 고딕", 8), fg="#888")
        self.pet_sample_label.pack(side="left", padx=4)

        # 3. 개별 퍼센트 기준 & 소리 크기 조절
        opt_frame = tk.LabelFrame(self.settings_body, text="개별 감지 기준(%) 및 알람 볼륨", font=("맑은 고딕", 9, "bold"), padx=8, pady=4)
        opt_frame.pack(fill="x", padx=10, pady=2)
        self.collapsible_frames.append(opt_frame)

        pct_row1 = tk.Frame(opt_frame)
        pct_row1.pack(fill="x", pady=1)

        tk.Label(pct_row1, text="계정1 HP(≤):", font=("맑은 고딕", 8)).pack(side="left")
        self.hp1_thresh_var = tk.StringVar(value=str(self.config["hp1_thresh"]))
        tk.Entry(pct_row1, textvariable=self.hp1_thresh_var, width=3, justify="center").pack(side="left", padx=(1, 8))

        tk.Label(pct_row1, text="계정1 MP(≥):", font=("맑은 고딕", 8)).pack(side="left")
        self.mp1_thresh_var = tk.StringVar(value=str(self.config.get("mp1_thresh", 90)))
        tk.Entry(pct_row1, textvariable=self.mp1_thresh_var, width=3, justify="center").pack(side="left", padx=(1, 8))

        pct_row2 = tk.Frame(opt_frame)
        pct_row2.pack(fill="x", pady=1)

        tk.Label(pct_row2, text="계정2 HP(≤):", font=("맑은 고딕", 8)).pack(side="left")
        self.hp2_thresh_var = tk.StringVar(value=str(self.config["hp2_thresh"]))
        tk.Entry(pct_row2, textvariable=self.hp2_thresh_var, width=3, justify="center").pack(side="left", padx=(1, 8))

        tk.Label(pct_row2, text="계정2 MP(≥):", font=("맑은 고딕", 8)).pack(side="left")
        self.mp_thresh_var = tk.StringVar(value=str(self.config["mp_thresh"]))
        tk.Entry(pct_row2, textvariable=self.mp_thresh_var, width=3, justify="center").pack(side="left", padx=(1, 8))

        tk.Label(pct_row2, text="펫(≤):", font=("맑은 고딕", 8, "bold"), fg="#b02a37").pack(side="left")
        self.pet_thresh_var = tk.StringVar(value=str(self.config["pet_thresh"]))
        tk.Entry(pct_row2, textvariable=self.pet_thresh_var, width=3, justify="center").pack(side="left", padx=1)

        vol_row = tk.Frame(opt_frame)
        vol_row.pack(fill="x", pady=1)

        tk.Label(vol_row, text="알람 볼륨:", font=("맑은 고딕", 8)).pack(side="left")
        self.vol_var = tk.IntVar(value=self.config["volume"])
        vol_scale = tk.Scale(vol_row, from_=0, to=100, orient="horizontal", variable=self.vol_var, length=160, showvalue=True)
        vol_scale.pack(side="left", padx=5)

        tk.Button(vol_row, text="테스트", font=("맑은 고딕", 8), command=lambda: self.play_tone(1200, 0.25)).pack(side="left")

        # 4. 몬스터 개체 탐지 (OpenCV template matching)
        monster_frame = tk.LabelFrame(self.settings_body, text="선공몹 이미지 감지", font=("맑은 고딕", 9, "bold"), padx=8, pady=4)
        monster_frame.pack(fill="x", padx=10, pady=3)
        self.collapsible_frames.append(monster_frame)
        mrow = tk.Frame(monster_frame); mrow.pack(fill="x", pady=1)
        self.btn_monster_area = tk.Button(mrow, text=self.get_btn_text("선공몹 감시구역", "monster_rect"), width=15, font=("맑은 고딕", 8),
            command=lambda: self.select_area("monster_rect", self.btn_monster_area, "선공몹 감시구역"))
        self.btn_monster_area.pack(side="left", padx=2)
        self.btn_monster_dir = tk.Button(mrow, text="이미지 폴더 선택", width=15, font=("맑은 고딕", 8), command=self.select_monster_dir)
        self.btn_monster_dir.pack(side="left", padx=2)
        mrow2 = tk.Frame(monster_frame); mrow2.pack(fill="x", pady=1)
        tk.Label(mrow2, text="매칭(%)", font=("맑은 고딕", 8)).pack(side="left")
        self.monster_match_var = tk.StringVar(value=str(self.config.get("monster_threshold",68)))
        tk.Entry(mrow2, textvariable=self.monster_match_var, width=4, justify="center").pack(side="left", padx=3)
        tk.Label(mrow2, text="경보 개체수 ≥", font=("맑은 고딕", 8)).pack(side="left")
        self.monster_count_var = tk.StringVar(value=str(self.config.get("monster_count_threshold",3)))
        tk.Entry(mrow2, textvariable=self.monster_count_var, width=3, justify="center").pack(side="left", padx=3)
        self.monster_label = tk.Label(monster_frame, text="몬스터: 설정 전", font=("맑은 고딕", 8, "bold"), fg="gray", anchor="w")
        self.monster_label.pack(fill="x")

        red_frame=tk.LabelFrame(self.settings_body, text="적혈 이미지 감지", font=("맑은 고딕",9,"bold"), padx=8,pady=4)
        red_frame.pack(fill="x", padx=10,pady=3); self.collapsible_frames.append(red_frame)
        redrow=tk.Frame(red_frame);redrow.pack(fill="x",pady=1)
        self.btn_red_area=tk.Button(redrow,text=self.get_btn_text("적혈 감시구역","redblood_rect"),width=15,font=("맑은 고딕",8),command=lambda:self.select_area("redblood_rect",self.btn_red_area,"적혈 감시구역"));self.btn_red_area.pack(side="left",padx=2)
        self.btn_red_dir=tk.Button(redrow,text="적혈 이미지 폴더",width=15,font=("맑은 고딕",8),command=self.select_redblood_dir);self.btn_red_dir.pack(side="left",padx=2)
        redrow2=tk.Frame(red_frame);redrow2.pack(fill="x",pady=1)
        tk.Label(redrow2,text="매칭(%)",font=("맑은 고딕",8)).pack(side="left")
        self.red_match_var=tk.StringVar(value=str(self.config.get("redblood_threshold",68)));tk.Entry(redrow2,textvariable=self.red_match_var,width=4,justify="center").pack(side="left",padx=3)
        tk.Label(redrow2,text="경보 개체수 ≥",font=("맑은 고딕",8)).pack(side="left")
        self.red_count_var=tk.StringVar(value=str(self.config.get("redblood_count_threshold",1)));tk.Entry(redrow2,textvariable=self.red_count_var,width=3,justify="center").pack(side="left",padx=3)
        self.redblood_label=tk.Label(red_frame,text="적혈: 설정 전",font=("맑은 고딕",8,"bold"),fg="gray",anchor="w");self.redblood_label.pack(fill="x")

        # 기능별 선택 실행
        feature_frame = tk.LabelFrame(self.settings_body, text="실행할 감시 기능 선택", font=("맑은 고딕", 9, "bold"), padx=6, pady=3)
        feature_frame.pack(fill="x", padx=10, pady=3)
        self.collapsible_frames.append(feature_frame)
        self.enable_vars = {}
        feature_items = [("enable_hp1", "계정1 HP"), ("enable_mp1", "계정1 MP"),
                         ("enable_hp2", "계정2 HP"), ("enable_mp", "계정2 MP"),
                         ("enable_pet", "펫 HP"), ("enable_monster", "선공몹"), ("enable_redblood", "적혈")]
        # 2-column checkbox layout prevents items from being clipped in the narrow window.
        for i, (key, label) in enumerate(feature_items):
            var = tk.BooleanVar(value=bool(self.config.get(key, key != "enable_mp1")))
            self.enable_vars[key] = var
            cb = tk.Checkbutton(feature_frame, text=label, variable=var,
                               font=("맑은 고딕", 8), anchor="w")
            row, col = divmod(i, 2)
            cb.grid(row=row, column=col, sticky="w", padx=5, pady=1)
        self.ext_alert_enabled_var = tk.BooleanVar(value=bool(self.config.get("enable_ext_alert", False)))
        tk.Checkbutton(
            feature_frame,
            text="외부 알림 (디코/텔레) 보내기",
            variable=self.ext_alert_enabled_var,
            command=self._toggle_ext_alert_enabled,
            font=("맑은 고딕", 8),
            anchor="w",
        ).grid(row=(len(feature_items) + 1) // 2, column=0, columnspan=2, sticky="w", padx=5, pady=(3, 1))
        feature_frame.grid_columnconfigure(0, weight=1)
        feature_frame.grid_columnconfigure(1, weight=1)

        # 기능별 감시주기 설정 (초 단위)
        interval_frame = tk.LabelFrame(self.settings_body, text="기능별 감시주기 (초)", font=("맑은 고딕", 9, "bold"), padx=6, pady=3)
        interval_frame.pack(fill="x", padx=10, pady=3)
        self.collapsible_frames.append(interval_frame)
        self.interval_vars = {}
        interval_items = [("interval_hp1", "계정1 HP", 0.5), ("interval_mp1", "계정1 MP", 0.5),
                          ("interval_hp2", "계정2 HP", 0.5), ("interval_mp", "계정2 MP", 0.5),
                          ("interval_pet", "펫 HP", 2.0), ("interval_monster", "선공몹", 2.0),
                          ("interval_redblood", "적혈", 2.0)]
        for i, (key, label, default) in enumerate(interval_items):
            row, col = divmod(i, 2)
            cell = tk.Frame(interval_frame)
            cell.grid(row=row, column=col, sticky="w", padx=4, pady=1)
            tk.Label(cell, text=label, font=("맑은 고딕", 8), width=8, anchor="w").pack(side="left")
            var = tk.StringVar(value=str(self.config.get(key, default)))
            self.interval_vars[key] = var
            tk.Entry(cell, textvariable=var, width=5, justify="center").pack(side="left")
        tk.Label(interval_frame, text="최소 0.1초 · 최대 30초", font=("맑은 고딕", 7), fg="gray").grid(
            row=(len(interval_items) + 1) // 2, column=0, columnspan=2, sticky="w", padx=4)

        # 연속 감지 횟수 및 기능별 알람 선택
        alarm_frame = tk.LabelFrame(self.settings_body, text="연속 감지 횟수 및 알람 선택", font=("맑은 고딕", 9, "bold"), padx=6, pady=3)
        alarm_frame.pack(fill="x", padx=10, pady=3)
        self.collapsible_frames.append(alarm_frame)
        self.consecutive_vars = {}
        self.alarm_vars = {}
        alarm_items = [("hp1", "계정1 HP"), ("mp1", "계정1 MP"), ("hp2", "계정2 HP"), ("mp", "계정2 MP"),
                       ("pet", "펫 HP"), ("monster", "선공몹"), ("redblood", "적혈")]
        for i, (key, label) in enumerate(alarm_items):
            row, col = divmod(i, 2)
            cell = tk.Frame(alarm_frame); cell.grid(row=row, column=col, sticky="w", padx=4, pady=1)
            tk.Label(cell, text=label, width=8, anchor="w", font=("맑은 고딕", 8)).pack(side="left")
            cv = tk.StringVar(value=str(self.config.get("consecutive_"+key, 1)))
            self.consecutive_vars[key] = cv
            tk.Entry(cell, textvariable=cv, width=3, justify="center").pack(side="left")
            tk.Label(cell, text="회", font=("맑은 고딕", 8)).pack(side="left", padx=(0,3))
            av = tk.BooleanVar(value=bool(self.config.get("alarm_"+key, key not in ("mp", "mp1"))))
            self.alarm_vars[key] = av
            tk.Checkbutton(cell, text="알람", variable=av, font=("맑은 고딕", 8)).pack(side="left")

        # 하단 여백 (최상단으로 이동된 실행/버프/홈페이지 연동 외 나머지 영역 마감)

        self.area_buttons = {"hp1": self.btn_hp1, "mp1": self.btn_mp1, "hp2": self.btn_hp2, "mp": self.btn_mp,
                             "pet": self.btn_pet, "monster": self.btn_monster_area, "redblood": self.btn_red_area}

        self.refresh_assignment_ui()
        self.rebuild_source_status()

    def hide_settings_window(self):
        self.root.withdraw()
        try: self.settings_toggle_btn.config(text="설정")
        except Exception: pass

    def toggle_settings_window(self):
        try:
            if self.root.winfo_viewable():
                self.hide_settings_window()
            else:
                self.root.deiconify()
                self.root.lift()
                self.root.attributes('-topmost', True)
                self.settings_toggle_btn.config(text="설정 숨기기")
        except Exception: pass

    def toggle_monitor_compact(self):
        # status display compact toggle only; settings window remains separate
        if not self.monitor_compact:
            self.gamelog_frame.pack_forget(); self.gamelog2_frame.pack_forget()
            self.monitor_compact_btn.config(text="정보 표시")
            self.monitor_compact = True
            self.fit_monitor_window()
        else:
            self.gamelog_frame.pack(fill="x", padx=6, pady=4)
            self.gamelog2_frame.pack(fill="x", padx=6, pady=4)
            self.monitor_compact_btn.config(text="간단 표시")
            self.monitor_compact = False
            self.fit_monitor_window()

    def schedule_gamelog_refresh(self):
        try: self.monitor_win.after(60000, self.refresh_gamelog_async)
        except Exception: return
        try: self.monitor_win.after(60000, self.schedule_gamelog_refresh)
        except Exception: pass

    def refresh_gamelog_async(self):
        if time.time()-self.gamelog_last_refresh < 10: return
        self.gamelog_last_refresh=time.time()
        threading.Thread(target=self._refresh_gamelog_worker, daemon=True).start()

    def _refresh_gamelog_worker(self):
        local = os.environ.get("LOCALAPPDATA", os.path.expanduser("~"))
        base=os.path.join(local,"GameLogLocal")
        configs=[
            ("1", 8765, os.path.join(base, "gamelog.sqlite3")),
            ("2", 8766, os.path.join(base, "gamelog-account2.sqlite3")),
        ]
        out=[]
        for key, default_port, dbpath in configs:
            try:
                data = self._fetch_gamelog_analytics(key, default_port, timeout=2)
                samples=data.get("samples") or []
                latest=data.get("latest") or (samples[-1] if samples else {})
                cs=data.get("character_summary") or {}
                char_name=(latest.get("character_name") or cs.get("character_name") or "").strip()
                if self._is_placeholder_character_name(char_name):
                    char_name = ""
                server_name=(latest.get("server_name") or cs.get("server_name") or "").strip()
                char_key=(latest.get("character_key") or "").strip()
                tracked_list=data.get("tracked_characters") or []
                level=latest.get("level"); percent=latest.get("exp_percent",latest.get("percent")); total=latest.get("total_adena",latest.get("adena_total"))
                # Daily exp change is calculated from same-day samples (supports level-ups up to +5).
                today=datetime.now().date(); day_samples=[]
                for x in samples:
                    if char_key and x.get("character_key") and x.get("character_key") != char_key:
                        continue
                    stamp=x.get("captured_at") or x.get("time")
                    if stamp:
                        try:
                            dt=datetime.fromisoformat(stamp.replace("Z","+00:00"))
                            if dt.date()==today: day_samples.append(x)
                        except Exception: pass
                today_delta=None; today_adena_delta=None
                pct_rows=[s for s in day_samples if s.get("level") is not None and s.get("exp_percent") is not None]
                if len(pct_rows)>=2:
                    total_pct=0.0; valid_segs=0
                    for p_s, c_s in zip(pct_rows, pct_rows[1:]):
                        try:
                            lv0, lv1 = int(p_s["level"]), int(c_s["level"])
                            p0, p1 = float(p_s["exp_percent"]), float(c_s["exp_percent"])
                            if lv1 == lv0:
                                total_pct += (p1 - p0); valid_segs += 1
                            elif lv1 > lv0 and (lv1 - lv0) <= 5:
                                total_pct += (100.0 - p0) + ((lv1 - lv0 - 1) * 100.0) + p1; valid_segs += 1
                        except Exception: pass
                    if valid_segs > 0:
                        today_delta = total_pct
                if len(day_samples)>=2:
                    ad_rows=[s for s in day_samples if s.get("total_adena") is not None]
                    if len(ad_rows)>=2:
                        today_adena_delta=int(ad_rows[-1]["total_adena"])-int(ad_rows[0]["total_adena"])
                inv=latest.get("inventory_adena")
                wh=latest.get("warehouse_adena")
                if inv is None and wh is None:
                    c = None
                    try:
                        if os.path.exists(dbpath):
                            c=sqlite3.connect(dbpath,timeout=1)
                            if char_key:
                                rows=c.execute("SELECT item_type,adena FROM item_scans WHERE character_key=? AND id IN (SELECT MAX(id) FROM item_scans WHERE character_key=? AND item_type IN ('인벤토리','일반창고') GROUP BY item_type)", (char_key, char_key)).fetchall()
                            else:
                                rows=c.execute("SELECT item_type,adena FROM item_scans WHERE id IN (SELECT MAX(id) FROM item_scans WHERE item_type IN ('인벤토리','일반창고') GROUP BY item_type)").fetchall()
                            for typ,val in rows:
                                if typ=="인벤토리":inv=val
                                elif typ=="일반창고":wh=val
                    except Exception: pass
                    finally:
                        if c is not None:
                            try: c.close()
                            except Exception: pass
                total=int(total) if total is not None else ((int(inv or 0)+int(wh or 0)) if inv is not None or wh is not None else None)
                head=""
                if char_name:
                    extra_cnt = max(0, len(tracked_list) - 1)
                    srv_part = f" ({server_name})" if server_name else ""
                    multi_part = f" · 외 {extra_cnt}캐릭" if extra_cnt > 0 else ""
                    head = f"{char_name}{srv_part}{multi_part}\n"
                text=head + (f"{level} Lv · {float(percent):.4f}%" if level is not None and percent is not None else "레벨 정보 없음")
                text+=f"\n오늘 {today_delta:+.4f}% 증가" if today_delta is not None else "\n오늘 경험치 변동: 데이터 부족"
                text+=f"\n총 아데나 {total:,}" if total is not None else "\n아데나 정보 없음"
                if inv is not None or wh is not None:text+=f"\n인벤토리 {int(inv or 0):,} · 창고 {int(wh or 0):,}"
                if today_adena_delta is not None:text+=f" · 오늘 {today_adena_delta:+,}"
                out.append(text)
            except Exception as e: out.append("GameLog 연결 실패 (수집기 실행/DB 확인 필요)")
        try:self.monitor_win.after(0,lambda:self.gamelog_label.config(text=out[0],fg="black" if "연결 실패" not in out[0] else "gray"))
        except Exception:pass
        try:self.monitor_win.after(0,lambda:self.gamelog2_label.config(text=out[1],fg="black" if "연결 실패" not in out[1] else "gray"))
        except Exception:pass

    # ───────── 영역 / 캡처 ─────────
    def get_btn_text(self, label, key):
        return f"{label} (완료)" if self.get_area_rect(key) else f"{label} 지정"

    def get_area_rect(self, key):
        """key = '*_rect'. 기능이 창에 배정돼 있으면 그 창의 영역, 아니면 기존 화면 좌표 영역."""
        fkey = RECT_TO_FEATURE.get(key)
        src = self.get_feature_source(fkey) if fkey else None
        if src is not None:
            return src.rects.get(key)
        return self.config.get(key)

    def capture_region(self, rect, source=None):
        if not rect:
            return None
        x, y, w, h = map(int, rect)
        if source is not None:
            return source.crop(x, y, w, h)
        if pyautogui is None:
            raise RuntimeError("pyautogui 모듈이 없어 화면 좌표 감시를 할 수 없습니다.")
        return pyautogui.screenshot(region=(x, y, w, h))

    def select_area(self, key, btn, label):
        fkey = RECT_TO_FEATURE[key]
        src = self.get_feature_source(fkey)
        if src is not None:
            code, text = src.state()
            frame = src.get_full_image() if code == "ok" else None
            if frame is None:
                messagebox.showwarning("창 캡처 대기", f"'{src.name}' 창의 영상을 받지 못했습니다.\n상태: {text}\n창 상태를 확인한 뒤 다시 시도하세요.")
                return

            def on_selected(rect):
                src.rects[key] = [int(v) for v in rect]
                src.rect_sizes[key] = [frame.width, frame.height]
                self.consecutive_hits[fkey] = 0
                self.save_config()
                self.refresh_area_buttons()
                if self.manager is not None and self._alive(self.manager.top):
                    self.manager._force_redraw()
            ZoomAreaSelector(
                self.root, frame, on_selected,
                f"{src.name} · {label}",
                existing=src.rects.get(key),
                prompt_text=f"드래그로 {label} 선택",
                min_size=(4, 2),
            )
            return

        # 화면 좌표 모드에서도 확대/축소 + Shift 이동 선택기를 우선 사용
        self.root.withdraw()
        time.sleep(0.15)

        def on_screen_selected(rect):
            self.config[key] = [int(v) for v in rect]
            self.consecutive_hits[fkey] = 0
            btn.config(text=f"{label} (완료)")
            self.save_config()
            self.refresh_area_buttons()
            self.root.deiconify()

        def on_screen_cancel():
            if self.root.state() == "withdrawn":
                self.root.deiconify()

        if pyautogui is not None and Image is not None and ImageTk is not None:
            try:
                shot = pyautogui.screenshot()
                ZoomAreaSelector(
                    self.root, shot, on_screen_selected,
                    f"화면 좌표 · {label}",
                    existing=self.config.get(key),
                    prompt_text=f"드래그로 {label} 선택",
                    min_size=(4, 2),
                    on_cancel=on_screen_cancel,
                )
                return
            except Exception as exc:
                _log("select_area fullscreen zoom fallback: " + repr(exc))

        AreaSelector(self.root, on_screen_selected, on_cancel=on_screen_cancel)

    def select_pet_sample(self):
        """캡처 화면에서 펫 HP바 1개를 드래그해 색/크기 표본을 저장 (메모리 전용)."""
        pet_hint = "휠=확대/축소  ·  Shift+드래그 또는 가운데버튼=이동  ·  좌클릭 드래그=선택  ·  펫 HP바 테두리를 꽉 채우듯 그려주세요"
        src = self.get_feature_source("pet")
        if src is not None:
            code, text = src.state()
            frame = src.get_full_image() if code == "ok" else None
            if frame is None:
                messagebox.showwarning("창 캡처 대기", f"'{src.name}' 창의 영상을 받지 못했습니다.\n상태: {text}")
                return

            def on_selected(rect):
                self._extract_pet_sample(frame, rect)
            ZoomAreaSelector(
                self.root, frame, on_selected,
                f"{src.name} · 펫 HP 표본 (바 1개만 드래그)",
                hint_text=pet_hint,
                prompt_text="드래그로 HP바 선택",
                min_size=(8, 2),
            )
            return

        # 화면 좌표 모드: 1차로 대략 영역 → 2차로 확대 정밀 지정
        self.root.withdraw()
        time.sleep(0.15)

        def on_close():
            if self.root.state() == "withdrawn":
                self.root.deiconify()

        def on_rough(rect):
            try:
                img = self.capture_region(rect, None)
                if img is None:
                    on_close()
                    return

                def on_precise(local_rect):
                    try:
                        self._extract_pet_sample(img, local_rect)
                    finally:
                        on_close()

                ZoomAreaSelector(
                    self.root, img, on_precise,
                    "펫 HP 표본 정밀 지정 (확대 후 바 1개 드래그)",
                    hint_text=pet_hint,
                    prompt_text="드래그로 HP바 선택",
                    min_size=(8, 2),
                    on_cancel=on_close,
                )
            except Exception as e:
                messagebox.showerror("표본 추출 실패", str(e))
                on_close()

        AreaSelector(self.root, on_rough, on_cancel=on_close)

    def _extract_pet_sample(self, pil_image, rect):
        """드래그한 사각형에서 테두리/충전/빈칸 색과 크기를 추출한다."""
        try:
            x, y, w, h = [int(v) for v in rect]
            if w < 12 or h < 3:
                messagebox.showwarning("표본 너무 작음", "펫 HP바 전체를 조금 더 크게 드래그하세요.")
                return
            crop = pil_image.crop((x, y, x + w, y + h)).convert("RGB")

            # 테두리색: 가장자리 픽셀 중 어두운 쪽 평균
            border_pixels = []
            fill_pixels = []
            empty_pixels = []
            px = crop.load()
            for yy in range(h):
                for xx in range(w):
                    r, g, b = px[xx, yy]
                    edge = (xx <= 1 or xx >= w - 2 or yy <= 0 or yy >= h - 1)
                    if edge and max(r, g, b) < 120:
                        border_pixels.append((r, g, b))
                    # 내부: 왼쪽 40% 충전, 오른쪽 40% 빈칸 후보
                    if not edge and 1 < yy < h - 1:
                        if xx < w * 0.4:
                            if r > 70 and r >= g and r >= b:
                                fill_pixels.append((r, g, b))
                        elif xx > w * 0.55:
                            empty_pixels.append((r, g, b))

            def avg(pts, fallback):
                if not pts:
                    return fallback
                n = len(pts)
                return (sum(p[0] for p in pts) // n,
                        sum(p[1] for p in pts) // n,
                        sum(p[2] for p in pts) // n)

            border = avg(border_pixels, (40, 40, 40))
            fill = avg(fill_pixels, (180, 40, 40))
            empty = avg(empty_pixels, (220, 220, 220))

            # 높이/너비가 약간 여유 있게 잡혔을 수 있으므로 내부 실제 바 높이 보정
            sample_h = max(3, min(h, 18))
            sample_w = max(20, w)

            self.pet_sample = {
                "w": sample_w,
                "h": sample_h,
                "border": border,
                "fill": fill,
                "empty": empty,
            }
            self.pet_template_size = (sample_w, sample_h)
            self.pet_gauge_tracks = []  # 새 표본이면 추적 초기화
            self.pet_track_misses = 0
            self.pet_tracks = []
            self.pet_lock = None
            self.pet_lock_cand = None
            if hasattr(self, "pet_sample_label"):
                self.pet_sample_label.config(
                    text=f"표본 {sample_w}x{sample_h} 저장됨",
                    fg="#2b8a3e"
                )
            messagebox.showinfo(
                "펫 HP 표본 저장",
                f"크기 {sample_w}×{sample_h}\n"
                f"테두리 RGB{border}\n충전 RGB{fill}\n빈칸 RGB{empty}\n\n"
                "v8.2: 표본은 선택 사항이며 크기 힌트로만 쓰입니다 (색은 자동 판정).\n"
                "표본은 메모리에만 저장되며 프로그램 종료 시 사라집니다."
            )
        except Exception as e:
            messagebox.showerror("표본 추출 실패", str(e))

    def play_tone(self, freq=1500, duration=0.35):
        vol = self.vol_var.get()
        if vol <= 0:
            return
        def _play():
            try:
                sample_rate = 44100
                n_samples = int(sample_rate * duration)
                amplitude = int(32767 * (vol / 100.0) * 0.8)
                buf = io.BytesIO()
                with wave.open(buf, 'wb') as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(sample_rate)
                    frames = bytearray()
                    for i in range(n_samples):
                        val = int(amplitude * math.sin(2 * math.pi * freq * i / sample_rate))
                        frames.extend(struct.pack('<h', val))
                    wf.writeframes(frames)
                winsound.PlaySound(buf.getvalue(), winsound.SND_MEMORY)
            except Exception:
                pass
        threading.Thread(target=_play, daemon=True).start()

    def calc_bar_percent(self, rect, mode="hp", source=None):
        if not rect:
            return None
        x, y, w, h = rect
        img = self.capture_region((x, y, w, h), source)
        filled_cols = 0
        for col in range(w):
            match_pixels = 0
            for row in range(h):
                r, g, b = img.getpixel((col, row))
                if mode == "hp":
                    if r > 80 and r > g * 1.3 and r > b * 1.3:
                        match_pixels += 1
                elif mode == "mp":
                    if b > 70 and b > r * 1.1 and b > g * 1.1:
                        match_pixels += 1
            if match_pixels >= max(1, int(h * 0.3)):
                filled_cols += 1
        return int((filled_cols / w) * 100)

    @staticmethod
    def _is_red_hp_pixel(r, g, b):
        return r > 90 and r > g * 1.45 and r > b * 1.35

    @staticmethod
    def _is_blue_mp_pixel(r, g, b):
        return b > 85 and b > r * 1.25 and b > g * 1.15

    @staticmethod
    def _is_yellow_marker_pixel(r, g, b):
        # 파티장(왕관) / 파티원(별) 노란색 계열 픽셀
        return r > 150 and g > 125 and b < 110 and (r - b) > 65 and (g - b) > 45

    def detect_pet_hps(self, rect, source=None):
        """펫 HP바 최대 3개 감지 (v8.2).

        - 바 크기(픽셀)를 고정하지 않고 화면에서 자동으로 찾는다 → 게임창 직접 선택 / OnTopReplica 창 / 배율 변화에 대응.
        - 한 번 찾은 크기는 잠가서 이후엔 그 근처만 빠르게 탐색, 계속 못 찾으면 자동으로 다시 탐색.
        - 펫별 추적: 한두 번 못 찾거나 겹쳐 가려져도 마지막 값을 PET_HOLD_SEC 동안 유지.
        - 큰 값 변화(20%p 이상)는 연속 2회 확인되어야 반영 (1프레임 오독 방지).
        - '펫 HP 표본 지정'은 선택 사항: 지정하면 첫 탐색의 크기 힌트로만 사용 (색은 쓰지 않음).
        반환: [pct, ...] 최대 3개 (y 순). 없으면 [].
        """
        if not rect:
            return None
        rx, ry, rw, rh = rect
        if rw < 30 or rh < 10:
            return []
        try:
            img = self.capture_region((rx, ry, rw, rh), source).convert("RGB")
        except Exception:
            return []
        try:
            import numpy as np
        except Exception:
            return []
        arr = np.asarray(img, dtype=np.int16)  # H, W, 3
        with self._pet_mutex:
            return self._pet_update(arr, img, time.time())

    def _pet_update(self, arr, img, now):
        sample = self.pet_sample if isinstance(self.pet_sample, dict) else None
        sample_w = sample.get("w") if sample else None
        lock = self.pet_lock
        dets = []

        # 1) 탐색: 잠긴 크기 → (없으면) 표본 크기 힌트 → (없으면) 전체 자동 탐색
        if lock is not None:
            lw = float(lock["w"])
            dets = pet_find_bars(arr, band=(int(lw * 0.97) - 1, int(lw * 1.03) + 1), hband=lock.get("h"))
            if dets:
                lock["miss"] = 0
                lock["w"] = 0.7 * lw + 0.3 * _median([d["w"] for d in dets])
                lock["h"] = (min(d["h"] for d in dets), max(d["h"] for d in dets))
            else:
                lock["miss"] = lock.get("miss", 0) + 1
                if lock["miss"] >= 3:       # 크기가 바뀐 것으로 보고 잠금 해제 → 아래에서 다시 탐색
                    self.pet_lock = None
                    lock = None
        if lock is None:
            if sample_w:
                dets = pet_find_bars(arr, band=(int(sample_w * 0.8), int(sample_w * 1.25)))
            if not dets:
                dets = pet_find_bars(arr)
            if dets:                        # 같은 폭이 2번 연속 확인되면 그 크기로 잠금
                mw = _median([d["w"] for d in dets])
                cand = self.pet_lock_cand
                if cand and abs(cand["w"] - mw) <= 0.04 * mw + 1:
                    cand["n"] += 1
                    cand["w"] = mw
                else:
                    self.pet_lock_cand = cand = {"w": mw, "n": 1}
                if cand["n"] >= 2:
                    self.pet_lock = {"w": mw, "miss": 0, "h": (min(d["h"] for d in dets), max(d["h"] for d in dets))}
                    self.pet_lock_cand = None

        # 2) 추적: 가까운 것끼리 매칭 → 못 찾은 트랙은 남은 새 감지와 가까운 순으로 재연결(펫이 크게 움직인 경우)
        tracks = self.pet_tracks
        pairs = []
        for ti, t in enumerate(tracks):
            for di, d in enumerate(dets):
                pairs.append((math.hypot(t["x"] - d["x"], (t["y"] - d["y"]) * 2.0), ti, di))
        pairs.sort()
        radius = max(40.0, 0.8 * (_median([d["w"] for d in dets]) if dets else 83.0))
        mt, md, matches = set(), set(), []
        for dist, ti, di in pairs:
            if ti in mt or di in md or dist > radius:
                continue
            mt.add(ti); md.add(di); matches.append((ti, di))
        for dist, ti, di in pairs:
            if ti in mt or di in md:
                continue
            mt.add(ti); md.add(di); matches.append((ti, di))

        jump = False
        for ti, di in matches:
            t, d = tracks[ti], dets[di]
            prev, v = t.get("val"), d["pct"]
            if prev is not None and abs(v - prev) >= 8:
                jump = True
            t["x"], t["y"], t["w"], t["seen"] = d["x"], d["y"], d["w"], now
            t["hist"] = (t.get("hist", []) + [v])[-3:]
            if prev is None or abs(v - prev) < 20:
                t["val"] = v
            elif len(t["hist"]) >= 2 and abs(t["hist"][-2] - v) <= 6:
                t["val"] = v                # 큰 변화는 연속 2회 비슷하게 읽혀야 인정
        for di, d in enumerate(dets):
            if di not in md:
                tracks.append({"x": d["x"], "y": d["y"], "w": d["w"], "seen": now, "hist": [d["pct"]], "val": d["pct"]})
        tracks[:] = [t for t in tracks if now - t["seen"] <= PET_HOLD_SEC]
        if len(tracks) > 3:
            tracks.sort(key=lambda t: -t["seen"])
            del tracks[3:]

        vals = [int(t["val"]) for t in sorted(tracks, key=lambda t: (t["y"], t["x"]))]

        # 3) 이상 상황(마릿수 변화 / 값 튐)이면 영역 원본을 pet_debug 폴더에 저장
        n_det, prev_n = len(dets), self.pet_prev_ndet
        self.pet_prev_ndet = n_det
        reason = None
        if prev_n is not None and n_det != prev_n:
            reason = f"count{prev_n}to{n_det}"
        elif jump:
            reason = "jump"
        if reason:
            self._pet_debug_dump(img, dets, vals, reason, now)
        return vals

    def _pet_debug_dump(self, img, dets, vals, reason, now):
        """이상 상황의 펫 감시구역 원본(raw)과 감지 박스(boxes) PNG 저장. config 'pet_debug_dump': false 로 끌 수 있음."""
        try:
            if not self.config.get("pet_debug_dump", True):
                return
            if now - self.pet_dbg_last < PET_DEBUG_MIN_GAP:
                return
            self.pet_dbg_last = now
            folder = os.path.join(BASE_DIR, "pet_debug")
            os.makedirs(folder, exist_ok=True)
            stamp = datetime.fromtimestamp(now).strftime("%Y%m%d_%H%M%S")
            tag = "-".join(str(v) for v in vals) or "none"
            base = os.path.join(folder, f"pet_{stamp}_{reason}_{tag}")
            img.save(base + "_raw.png")
            from PIL import ImageDraw
            ann = img.copy()
            dr = ImageDraw.Draw(ann)
            for d in dets:
                dr.rectangle([d["x"], d["y"], d["x"] + d["w"], d["y"] + d["h"]], outline=(0, 255, 0))
                dr.text((d["x"], max(0, d["y"] - 11)), str(d["pct"]), fill=(255, 255, 0))
            ann.save(base + "_boxes.png")
            pngs = sorted(n for n in os.listdir(folder) if n.lower().endswith(".png"))
            for n in pngs[:-PET_DEBUG_MAX_FILES]:
                try:
                    os.remove(os.path.join(folder, n))
                except Exception:
                    pass
        except Exception:
            pass

    def select_monster_dir(self):
        folder = filedialog.askdirectory(title="몬스터 이미지 파일이 들어있는 폴더 선택")
        if folder:
            self.config["monster_dir"] = folder
            self.load_monster_templates(folder)
            self.save_config()

    def load_monster_templates(self, folder):
        # Folder selection diagnostics: search selected folder and subfolders,
        # report exactly how many usable image templates were loaded.
        self.monster_templates = []
        supported = (".png", ".jpg", ".jpeg", ".bmp")
        found_files = 0
        skipped = 0
        try:
            import cv2
            if not folder or not os.path.isdir(folder):
                self.monster_label.config(text="선택 폴더를 찾을 수 없습니다", fg="red")
                return
            for root_dir, _, files in os.walk(folder):
                for fn in files:
                    if fn.lower().endswith(supported):
                        found_files += 1
                        path = os.path.join(root_dir, fn)
                        # imread can fail on some Windows paths; use byte loading fallback.
                        img = cv2.imread(path, cv2.IMREAD_COLOR)
                        if img is None:
                            try:
                                import numpy as np
                                img = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)
                            except Exception:
                                img = None
                        if img is not None and img.shape[0] >= 8 and img.shape[1] >= 8:
                            display_name = os.path.relpath(path, folder)
                            self.monster_templates.append((display_name, img))
                        else:
                            skipped += 1
            if self.monster_templates:
                self.monster_label.config(text=f"이미지 폴더 확인: {len(self.monster_templates)}개 로드 완료", fg="blue")
            elif found_files:
                self.monster_label.config(text=f"이미지 {found_files}개 발견 · 읽기 실패/크기 부족 {skipped}개", fg="orange")
            else:
                self.monster_label.config(text="폴더 안에 PNG/JPG/BMP 이미지가 없습니다 (하위폴더 포함)", fg="orange")
        except ImportError:
            self.monster_label.config(text="OpenCV 미설치: pip install opencv-python", fg="red")
        except Exception as e:
            self.monster_label.config(text="이미지 로드 오류: " + str(e)[:70], fg="orange")

    def select_redblood_dir(self):
        folder=filedialog.askdirectory(title="적혈 이미지 폴더 선택")
        if folder:
            self.config["redblood_dir"]=folder
            self.load_redblood_templates(folder)
            self.save_config()

    def load_redblood_templates(self, folder):
        # 기존 몬스터 이미지 loader를 잠시 호출해 별도 템플릿 세트로 복제
        original_templates=self.monster_templates
        original_label=self.monster_label
        try:
            self.monster_templates=[]
            self.monster_label=self.redblood_label
            self.load_monster_templates(folder)
            self.redblood_templates=list(self.monster_templates)
        finally:
            self.monster_templates=original_templates
            self.monster_label=original_label

    def detect_redblood_count(self, rect, source=None, threshold_pct=None):
        return self.detect_monster_count(rect, templates=self.redblood_templates, threshold_pct=threshold_pct, source=source)

    def detect_monster_count(self, rect, templates=None, threshold_pct=None, source=None):
        templates = self.monster_templates if templates is None else templates
        if not rect or not templates:
            return 0
        import cv2, numpy as np
        x,y,w,h = rect
        screen = np.asarray(self.capture_region((x,y,w,h), source).convert("RGB"))
        screen = cv2.cvtColor(screen, cv2.COLOR_RGB2BGR)
        threshold = max(0.40, min(0.99, int(self.monster_match_var.get() if threshold_pct is None else threshold_pct)/100.0))
        candidates=[]
        # 이미지별 최대점들을 추출하고, 같은 위치의 여러 샘플 중복은 마지막에 통합
        for name, template in templates:
            th,tw=template.shape[:2]
            if th>h or tw>w: continue
            result=cv2.matchTemplate(screen, template, cv2.TM_CCOEFF_NORMED)
            result=np.nan_to_num(result, nan=-1.0)
            # 반복 최대값 추출 + 주변 억제: 같은 개체를 여러 번 세지 않도록
            for _ in range(12):
                _, score, _, loc=cv2.minMaxLoc(result)
                if score<threshold: break
                candidates.append((loc[0]+tw/2,loc[1]+th/2,tw,th,float(score)))
                x0=max(0,loc[0]-tw//2); y0=max(0,loc[1]-th//2)
                x1=min(result.shape[1],loc[0]+tw//2+1); y1=min(result.shape[0],loc[1]+th//2+1)
                result[y0:y1,x0:x1]=-1
        # 샘플 이미지간 중복 위치 병합 (크기 기준 거리)
        unique=[]
        for c in sorted(candidates,key=lambda z:z[4],reverse=True):
            if all(math.hypot(c[0]-u[0],c[1]-u[1]) > max(18, min(c[2],c[3],u[2],u[3])*0.55) for u in unique):
                unique.append(c)
        return len(unique)

    def start_deckup_timer(self):
        try:
            mins = int(str(self.buff_minutes_var.get()).strip())
        except Exception:
            mins = 20
        mins = max(1, min(60, mins))
        try:
            self.buff_minutes_var.set(str(mins))
        except Exception:
            pass
        self.config["buff_minutes"] = mins
        self.save_config()
        self.deckup_end_time = time.time() + mins * 60
        self.deckup_label.config(text=f"버프: 잔여 {mins:02d}:00", fg="blue")
        if self._buff_job is not None:
            try:
                self.root.after_cancel(self._buff_job)
            except Exception:
                pass
            self._buff_job = None
        self._tick_buff_timer()

    def _tick_buff_timer(self):
        self._buff_job = None
        if self.deckup_end_time <= 0:
            return
        left_time = int(self.deckup_end_time - time.time())
        if left_time > 0:
            m, s = divmod(left_time, 60)
            try:
                self.deckup_label.config(text=f"버프: 잔여 {m:02d}:{s:02d}", fg="blue")
            except Exception:
                return
            try:
                self._buff_job = self.root.after(1000, self._tick_buff_timer)
            except Exception:
                pass
        else:
            try:
                self.deckup_label.config(text="버프: ⚠️ 버프 필요!", fg="red")
                self.play_tone(1200, 0.5)
            except Exception:
                pass
            self.deckup_end_time = 0

    # ───────── 감시 시작 / 정지 ─────────
    def _int_var(self, var, default):
        try:
            return int(var.get())
        except Exception:
            return default

    def _feature_enabled(self, f):
        return bool(self.enable_vars[f["enable"]].get())

    def _set_monitor_run_buttons(self, running):
        """설정창 우측: 실행 중이면 정지, 아니면 시작만 표시."""
        try:
            if running:
                self.start_btn.pack_forget()
                self.pause_btn.pack(side="right", padx=1)
            else:
                self.pause_btn.pack_forget()
                self.start_btn.pack(side="right", padx=1)
        except Exception:
            pass

    def start_monitoring(self):
        self.save_config()
        enabled = {f["key"]: self._feature_enabled(f) for f in FEATURES}
        if not any(enabled.values()):
            messagebox.showwarning("기능 선택", "실행할 감시 기능을 하나 이상 선택해 주세요.")
            return
        missing = []
        for f in FEATURES:
            if enabled[f["key"]] and not self.get_area_rect(f["rect"]):
                src = self.get_feature_source(f["key"])
                missing.append(f"{f['short']}({src.name if src else SCREEN_LABEL})")
        if missing:
            messagebox.showwarning("영역 미지정", "선택한 기능의 감시영역을 지정해 주세요: " + ", ".join(missing))
            return
        down = []
        for f in FEATURES:
            src = self.get_feature_source(f["key"])
            if enabled[f["key"]] and src is not None and src.state()[0] in DOWN_STATES and src.name not in down:
                down.append(src.name)
        if down and not messagebox.askyesno("감시 창 연결 확인",
                                            "연결되지 않은 감시 창이 있습니다: " + ", ".join(down) +
                                            "\n그 창에 배정된 기능은 감시되지 않습니다. 그래도 시작할까요?\n(연결된 다른 창은 정상 감시됩니다)"):
            return
        if not self.is_running:
            self.is_running = True
            self._set_monitor_run_buttons(True)
            if self.config.get("monster_dir"):
                self.load_monster_templates(self.config["monster_dir"])
            if self.config.get("redblood_dir"):
                self.load_redblood_templates(self.config["redblood_dir"])
            if self._status_job is not None:
                try:
                    self.root.after_cancel(self._status_job)
                except Exception:
                    pass
                self._status_job = None
            self.check_status()

    def pause_monitoring(self):
        self.is_running = False
        self._set_monitor_run_buttons(False)
        self.hp1_label.config(text="계정1 HP: ⏸ 일시정지됨", fg="orange")
        self.mp1_label.config(text="계정1 MP: ⏸ 일시정지됨", fg="orange")
        self.hp2_label.config(text="계정2 HP: ⏸ 일시정지됨", fg="orange")
        self.mp_label.config(text="계정2 MP: ⏸ 일시정지됨", fg="orange")
        self.pet_label.config(text="펫 HP (최대3): ⏸ 일시정지됨", fg="orange")
        self.monster_label.config(text="선공몹 감지: ⏸ 일시정지됨", fg="orange")
        self.mon_status_label.config(text="선공몹 감지: 일시정지", fg="gray")
        self.redblood_label.config(text="적혈 감지: ⏸ 일시정지됨", fg="orange")
        self.red_status_label.config(text="적혈 감지: 일시정지", fg="gray")

    def _snapshot(self):
        # 입력칸 값은 GUI 스레드에서 읽어 두고, 스캔 스레드는 이 값만 사용 (tkinter 변수를 다른 스레드에서 읽지 않기 위해)
        snap = {"enabled": {}, "interval": {}}
        for f in FEATURES:
            k = f["key"]
            snap["enabled"][k] = self._feature_enabled(f)
            try:
                iv = max(0.1, min(30.0, float(self.interval_vars["interval_" + k].get())))
            except (ValueError, KeyError):
                iv = DEFAULT_INTERVAL[k]
            snap["interval"][k] = iv
        snap["monster_thr"] = self._int_var(self.monster_match_var, 68)
        snap["red_thr"] = self._int_var(self.red_match_var, 68)
        return snap

    def check_status(self):
        # GUI 스레드는 화면 갱신/타이머만 담당. 픽셀 스캔은 백그라운드에서 수행.
        self._status_job = None
        if not self.is_running:
            return
        now = time.time()
        snap = self._snapshot()
        groups = {}
        for f in FEATURES:
            k = f["key"]
            if not snap["enabled"][k] or now - self.last_scan[k] < snap["interval"][k]:
                continue
            src = self.get_feature_source(k)
            groups.setdefault(src.id if src else "screen", []).append(k)
        # 감시 창마다 별도 스레드: 창 A의 무거운 스캔(몹 이미지 매칭 등)이 창 B의 HP 감시를 늦추지 않음
        for gk, feats in groups.items():
            if self.scan_busy.get(gk):
                continue
            self.scan_busy[gk] = True
            for k in feats:
                self.last_scan[k] = now
            threading.Thread(target=self._scan_worker, args=(gk, feats, snap), daemon=True).start()

        self._check_disconnect_alarm(now)
        if self.is_running:
            self._status_job = self.root.after(500, self.check_status)

    def _check_disconnect_alarm(self, now):
        """감시 중인 기능의 창이 끊기면 '안전해 보이는 착각'이 생기므로 경고음으로 알린다."""
        if not self.disc_alarm_var.get():
            return
        for f in FEATURES:
            if not self._feature_enabled(f):
                continue
            src = self.get_feature_source(f["key"])
            if src is not None and src.state()[0] in DOWN_STATES:
                if now - self.last_disc_alarm > 10:
                    self.play_tone(700, 0.5)
                    self.last_disc_alarm = now
                    # ★ Phase 4 STEP 2: 끊김 카운트
                    with self._stats_lock:
                        k = f["key"]
                        if k in self.feature_stats:
                            self.feature_stats[k]["disconnect_count"] += 1
                        if src.account_label in self.account_feature_stats and k in self.account_feature_stats[src.account_label]:
                            self.account_feature_stats[src.account_label][k]["disconnect_count"] += 1
                    if src.account_label in ("계정1", "계정2"):
                        self._record_character_disconnect(src.account_label, k)
                    self._persist_monitor_stats(force=True)
                return

    def _scan_worker(self, gk, feats, snap):
        result = {"group": gk, "values": {}, "errors": {}}
        try:
            src = self.sources.get(gk) if gk != "screen" else None
            for k in feats:
                try:
                    rect = self.get_area_rect(FEATURE_BY_KEY[k]["rect"])
                    if k in ("hp1", "hp2"):
                        val = self.calc_bar_percent(rect, "hp", src)
                    elif k in ("mp1", "mp"):
                        val = self.calc_bar_percent(rect, "mp", src)
                    elif k == "pet":
                        val = self.detect_pet_hps(rect, src)
                    elif k == "monster":
                        val = self.detect_monster_count(rect, source=src, threshold_pct=snap["monster_thr"]) if rect and self.monster_templates else None
                    else:
                        val = self.detect_redblood_count(rect, source=src, threshold_pct=snap["red_thr"]) if rect and self.redblood_templates else None
                    result["values"][k] = val
                except Exception as exc:
                    result["errors"][k] = str(exc)   # 이 기능만 오류 처리, 같은 창/다른 창의 나머지 기능은 계속
        except Exception as exc:
            for k in feats:
                result["errors"].setdefault(k, str(exc))
        finally:
            self.result_queue.put(result)

    def _poll_results(self):
        while True:
            try:
                ev_kind, ev_payload = self._ui_event_queue.get_nowait()
            except queue.Empty:
                break
            try:
                if ev_kind == "auth_revoked":
                    self._handle_auth_revoked(str(ev_payload or ""))
                elif ev_kind == "update_release":
                    self._handle_update_release(ev_payload)
            except Exception:
                _log(f"ui_event({ev_kind}): " + traceback.format_exc())
        while True:
            try:
                res = self.result_queue.get_nowait()
            except queue.Empty:
                break
            try:
                self.apply_scan_result(res)
            except Exception:
                _log("apply_scan_result: " + traceback.format_exc())
        try:
            self.root.after(100, self._poll_results)
        except Exception:
            pass

    def _show_feature_error(self, k, msg):
        txt = "⚠ " + (msg or "").replace("\n", " ")[:58]
        if k == "hp1":
            self.hp1_label.config(text=f"계정1 HP: {txt}", fg="orange")
        elif k == "mp1":
            self.mp1_label.config(text=f"계정1 MP: {txt}", fg="orange")
        elif k == "hp2":
            self.hp2_label.config(text=f"계정2 HP: {txt}", fg="orange")
        elif k == "mp":
            self.mp_label.config(text=f"계정2 MP: {txt}", fg="orange")
        elif k == "pet":
            self.pet_label.config(text=f"펫 HP (최대3): {txt}", fg="orange")
        elif k == "monster":
            self.monster_label.config(text=f"선공몹 감지: {txt}", fg="orange")
            self.mon_status_label.config(text="선공몹 감지: ⚠ 감시 불가", fg="orange")
        elif k == "redblood":
            self.redblood_label.config(text=f"적혈 감지: {txt}", fg="orange")
            self.red_status_label.config(text="적혈 감지: ⚠ 감시 불가", fg="orange")

    def apply_scan_result(self, result):
        self.scan_busy[result.get("group")] = False
        if not self.is_running:
            return
        values = result.get("values", {})
        errors = result.get("errors", {})
        hp1_thresh = self._int_var(self.hp1_thresh_var, 50)
        mp1_thresh = self._int_var(self.mp1_thresh_var, 90)
        hp2_thresh = self._int_var(self.hp2_thresh_var, 40)
        mp_thresh = self._int_var(self.mp_thresh_var, 90)
        pet_thresh = self._int_var(self.pet_thresh_var, 85)
        candidates = {"hp1": False, "mp1": False, "hp2": False, "mp": False, "pet": False, "monster": False, "redblood": False}
        sampled = {"hp1": values.get("hp1") is not None, "mp1": values.get("mp1") is not None,
                   "hp2": values.get("hp2") is not None, "mp": values.get("mp") is not None,
                   "pet": values.get("pet") is not None,
                   "monster": values.get("monster") is not None, "redblood": values.get("redblood") is not None}
        hp1_pct, mp1_pct = values.get("hp1"), values.get("mp1")
        hp2_pct, mp_pct, pet_pcts = values.get("hp2"), values.get("mp"), values.get("pet")
        if self.enable_vars["enable_hp1"].get() and hp1_pct is not None:
            candidates["hp1"] = hp1_pct <= hp1_thresh
            self.hp1_label.config(text=f"계정1 HP: {'⚠️' if candidates['hp1'] else '🟢'} {hp1_pct}% ({'위험! 힐 필요' if candidates['hp1'] else '안전'})", fg="red" if candidates['hp1'] else "green")
        if self.enable_vars["enable_mp1"].get() and mp1_pct is not None:
            candidates["mp1"] = mp1_pct >= mp1_thresh
            self.mp1_label.config(text=f"계정1 MP: {'✨' if candidates['mp1'] else '⏳'} {mp1_pct}% ({'가득 참' if candidates['mp1'] else '회복 중'})", fg="blue" if candidates['mp1'] else "gray")
        if self.enable_vars["enable_hp2"].get() and hp2_pct is not None:
            candidates["hp2"] = hp2_pct <= hp2_thresh
            self.hp2_label.config(text=f"계정2 HP: {'⚠️' if candidates['hp2'] else '🟢'} {hp2_pct}% ({'위험! 힐 필요' if candidates['hp2'] else '안전'})", fg="red" if candidates['hp2'] else "green")
        if self.enable_vars["enable_mp"].get() and mp_pct is not None:
            candidates["mp"] = mp_pct >= mp_thresh
            self.mp_label.config(text=f"계정2 MP: {'✨' if candidates['mp'] else '⏳'} {mp_pct}% ({'가득 참' if candidates['mp'] else '회복 중'})", fg="blue" if candidates['mp'] else "gray")
        if self.enable_vars["enable_pet"].get() and pet_pcts is not None:
            candidates["pet"] = bool(pet_pcts) and any(p <= pet_thresh for p in pet_pcts)
            if not pet_pcts:
                self.pet_label.config(text="펫 HP (최대3): 🔍 감지된 펫 바 없음", fg="gray")
            else:
                pet_str = " / ".join(f"{p}%" for p in pet_pcts)
                self.pet_label.config(text=f"펫 HP ({len(pet_pcts)}마리): {'⚠️' if candidates['pet'] else '🟢'} {pet_str} ({'힐 필요!' if candidates['pet'] else '안전'})", fg="red" if candidates['pet'] else "green")
        monster_count = values.get("monster")
        if self.enable_vars["enable_monster"].get() and monster_count is not None:
            monster_alarm_count = self._int_var(self.monster_count_var, 3)
            candidates["monster"] = monster_count >= monster_alarm_count
            self.monster_label.config(text=f"{'⚠' if candidates['monster'] else ''} 선공몹 감지: {monster_count}마리 (기준 {monster_alarm_count})", fg="red" if candidates['monster'] else "green")
            self.mon_status_label.config(text=f"선공몹 감지: {monster_count}마리" if candidates['monster'] else "선공몹 감지: 정상", fg="red" if candidates['monster'] else "green")
        red_count = values.get("redblood")
        if self.enable_vars["enable_redblood"].get() and red_count is not None:
            red_threshold = max(1, self._int_var(self.red_count_var, 1))
            candidates["redblood"] = red_count >= red_threshold
            self.redblood_label.config(text=f"{'⚠' if candidates['redblood'] else ''} 적혈 감지: {red_count}개 (기준 {red_threshold})", fg="red" if candidates['redblood'] else "green")
            self.red_status_label.config(text=f"적혈 감지: {red_count}개" if candidates['redblood'] else "적혈 감지: 정상", fg="red" if candidates['redblood'] else "green")
        # 몹/적혈은 이미지 폴더가 비어 있으면 스캔값이 None → 안내 문구 표시 (v3 동작 유지)
        if "monster" in values and values["monster"] is None and self.enable_vars["enable_monster"].get() and self.get_area_rect("monster_rect") and not self.monster_templates:
            self.monster_label.config(text="이미지 폴더 확인 필요" if self.config.get("monster_dir") else "감시영역 지정됨 · 이미지 폴더를 선택하세요", fg="orange")
        if "redblood" in values and values["redblood"] is None and self.enable_vars["enable_redblood"].get() and self.get_area_rect("redblood_rect") and not self.redblood_templates:
            self.redblood_label.config(text="적혈 이미지 폴더 확인 필요", fg="orange")
        # Increment only on actual samples; safe samples reset that feature's streak.
        alarm_ready = False
        for key, sampled_now in sampled.items():
            if sampled_now:
                self.consecutive_hits[key] = self.consecutive_hits[key] + 1 if candidates[key] else 0
                required_hits = max(1, min(20, self._int_var(self.consecutive_vars[key], 1)))
                if candidates[key] and self.consecutive_hits[key] >= required_hits and self.alarm_vars[key].get():
                    alarm_ready = True
        for k, msg in errors.items():
            self._show_feature_error(k, msg)
        # ★ Phase 4 STEP 2: 통계 갱신
        self._maybe_reset_stats()
        source = self.sources.get(result.get("group")) if result.get("group") != "screen" else None
        account_label = getattr(source, "account_label", "미지정") if source else "미지정"
        account_stats_for_result = self.account_feature_stats.get(account_label)
        with self._stats_lock:
            # HP 최저값
            for k, val in (("hp1", hp1_pct), ("hp2", hp2_pct)):
                if val is not None:
                    fs = self.feature_stats[k]
                    if fs["min_pct"] is None or val < fs["min_pct"]:
                        fs["min_pct"] = val
                    fs["sample_count"] = fs.get("sample_count", 0) + 1
            # MP 최저값 (계정1 mp1, 계정2 mp)
            for k, val in (("mp1", mp1_pct), ("mp", mp_pct)):
                if val is not None:
                    fs = self.feature_stats.setdefault(k, {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0})
                    if fs["min_pct"] is None or val < fs["min_pct"]:
                        fs["min_pct"] = val
                    fs["sample_count"] = fs.get("sample_count", 0) + 1
            # 펫 HP 최저값
            if pet_pcts:
                min_pet = min(pet_pcts)
                fs = self.feature_stats["pet"]
                if fs["min_pct"] is None or min_pet < fs["min_pct"]:
                    fs["min_pct"] = min_pet
                fs["sample_count"] = fs.get("sample_count", 0) + 1
            # 몹/적혈 최대 마릿수
            if monster_count is not None:
                fs = self.feature_stats["monster"]
                if monster_count > fs.get("max_count", 0):
                    fs["max_count"] = monster_count
                fs["sample_count"] = fs.get("sample_count", 0) + 1
            if red_count is not None:
                fs = self.feature_stats["redblood"]
                if red_count > fs.get("max_count", 0):
                    fs["max_count"] = red_count
                fs["sample_count"] = fs.get("sample_count", 0) + 1
            # 기능별 계정 귀속 (hp1/mp1→계정1, hp2/mp→계정2, 나머지는 창 지정 우선·미지정 시 기본 귀속)
            for key, val in (("hp1", hp1_pct), ("mp1", mp1_pct), ("hp2", hp2_pct), ("mp", mp_pct)):
                if val is not None:
                    target_acc = self._resolve_feature_account(key, account_label)
                    target_stats = self.account_feature_stats.get(target_acc)
                    if target_stats is not None:
                        fs = target_stats.setdefault(key, {"min_pct": None, "alarm_count": 0, "disconnect_count": 0, "sample_count": 0})
                        if fs["min_pct"] is None or val < fs["min_pct"]:
                            fs["min_pct"] = val
                        fs["sample_count"] = fs.get("sample_count", 0) + 1
            if pet_pcts:
                target_acc = self._resolve_feature_account("pet", account_label)
                target_stats = self.account_feature_stats.get(target_acc)
                if target_stats is not None:
                    fs = target_stats["pet"]
                    pet_min = min(pet_pcts)
                    if fs["min_pct"] is None or pet_min < fs["min_pct"]:
                        fs["min_pct"] = pet_min
                    fs["sample_count"] = fs.get("sample_count", 0) + 1
            for key, count in (("monster", monster_count), ("redblood", red_count)):
                if count is not None:
                    target_acc = self._resolve_feature_account(key, account_label)
                    target_stats = self.account_feature_stats.get(target_acc)
                    if target_stats is not None:
                        fs = target_stats[key]
                        fs["max_count"] = max(int(fs.get("max_count", 0)), int(count))
                        fs["sample_count"] = fs.get("sample_count", 0) + 1
        for target_acc in ("계정1", "계정2"):
            acc_hp1 = hp1_pct if self._resolve_feature_account("hp1", account_label) == target_acc else None
            acc_mp1 = mp1_pct if self._resolve_feature_account("mp1", account_label) == target_acc else None
            acc_hp2 = hp2_pct if self._resolve_feature_account("hp2", account_label) == target_acc else None
            acc_mp = mp_pct if self._resolve_feature_account("mp", account_label) == target_acc else None
            acc_pet = pet_pcts if self._resolve_feature_account("pet", account_label) == target_acc else None
            acc_mon = monster_count if self._resolve_feature_account("monster", account_label) == target_acc else None
            acc_red = red_count if self._resolve_feature_account("redblood", account_label) == target_acc else None
            if any(x is not None for x in (acc_hp1, acc_mp1, acc_hp2, acc_mp, acc_mon, acc_red)) or acc_pet:
                self._record_character_sample(target_acc, acc_hp1, acc_hp2, acc_mp, acc_pet, acc_mon, acc_red, mp1_pct=acc_mp1)
        self._persist_monitor_stats()
        try:
            self._dispatch_direct_monitor_alerts(
                sampled,
                candidates,
                values,
                errors,
                {
                    "hp1": hp1_thresh,
                    "mp1": mp1_thresh,
                    "hp2": hp2_thresh,
                    "mp": mp_thresh,
                    "pet": pet_thresh,
                    "monster": self._int_var(self.monster_count_var, 3),
                    "red": max(1, self._int_var(self.red_count_var, 1)),
                },
            )
        except Exception:
            pass
        if alarm_ready and (time.time() - self.last_alarm_time > 1.5):
            self.play_tone(1800, 0.35)
            self.last_alarm_time = time.time()
            # ★ Phase 4 STEP 2: 알람 카운트 (기능별 계정 귀속 포함)
            with self._stats_lock:
                for key, sampled_now in sampled.items():
                    if not sampled_now or not candidates.get(key):
                        continue
                    req = max(1, min(20, self._int_var(self.consecutive_vars[key], 1)))
                    if self.consecutive_hits.get(key, 0) >= req:
                        if key in self.feature_stats:
                            self.feature_stats[key]["alarm_count"] += 1
                        target_acc = self._resolve_feature_account(key, account_label)
                        target_stats = self.account_feature_stats.get(target_acc)
                        if target_stats is not None and key in target_stats:
                            target_stats[key]["alarm_count"] += 1
            for target_acc in ("계정1", "계정2"):
                acc_sampled = {k: v for k, v in sampled.items() if self._resolve_feature_account(k, account_label) == target_acc}
                if acc_sampled:
                    self._record_character_alarm(target_acc, acc_sampled, candidates)
            self._persist_monitor_stats(force=True)


def _load_startup_update_client(cfg_gamelog_dir: str = ""):
    try:
        import update_client
        return update_client
    except Exception:
        cands = []
        if cfg_gamelog_dir:
            cands.append(cfg_gamelog_dir)
        cands.append(os.path.abspath(os.path.join(BASE_DIR, "..", "03_GameLog", "GameLog")))
        cands.append(os.path.abspath(os.path.join(BASE_DIR, "03_GameLog", "GameLog")))
        for p in cands:
            if p and os.path.isdir(p) and p not in sys.path:
                sys.path.insert(0, p)
        try:
            import update_client
            return update_client
        except Exception:
            return None


def main():
    def _thread_hook(args):
        _log("thread error: " + "".join(traceback.format_exception(args.exc_type, args.exc_value, args.exc_traceback)))
    threading.excepthook = _thread_hook
    root = tk.Tk()
    root.withdraw()

    saved_tok = ""
    saved_url = ""
    saved_gl = ""
    try:
        if os.path.exists(CONFIG_FILE):
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                saved = json.load(f)
                saved_tok = str(saved.get("homepage_upload_token") or "").strip()
                saved_url = str(saved.get("homepage_url") or "").strip()
                saved_gl = str(saved.get("gamelog_dir") or "").strip()
    except Exception:
        pass

    uc = _load_startup_update_client(saved_gl)
    if uc is None:
        messagebox.showerror("인증 오류", "인증 모듈(update_client)을 불러올 수 없어 프로그램을 종료합니다.")
        root.destroy()
        sys.exit(1)

    verified_tok = uc.ensure_tk_token_gate(
        root,
        base_url=saved_url or uc.DEFAULT_HOMEPAGE_URL,
        initial_token=saved_tok,
        app_name="LinMonitor 고급형",
    )
    if not verified_tok:
        try:
            root.destroy()
        except Exception:
            pass
        sys.exit(0)

    root.deiconify()
    app = LineageMonitorApp(root, verified_token=verified_tok)
    root.report_callback_exception = app.report_callback_exception
    root.mainloop()


if __name__ == "__main__":
    main()