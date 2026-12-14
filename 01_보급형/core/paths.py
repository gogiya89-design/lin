# -*- coding: utf-8 -*-
"""실행 위치와 로컬 데이터 경로.

데이터는 예전과 같이 %LOCALAPPDATA%\\GameLogLocal 을 쓴다.
계정 프로필과 DB를 옮기지 않는다.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path


def get_local_data_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    return Path(base) / "GameLogLocal"


def is_frozen_binary() -> bool:
    """True when packaged via PyInstaller (sys.frozen) or Nuitka (__compiled__)."""
    if getattr(sys, "frozen", False):
        return True
    if "__compiled__" in globals():
        return True
    if getattr(sys, "__nuitka_binary_dir", ""):
        return True
    main_mod = sys.modules.get("__main__")
    if main_mod is not None and getattr(main_mod, "__compiled__", None) is not None:
        return True
    return False


def resolve_self_executable(expected_names: tuple[str, ...] = ("CircusStandard.exe",)) -> Path:
    """Resolve the actual running EXE path reliably even under Nuitka --output-filename."""
    candidates: list[Path] = []
    if os.name == "nt":
        try:
            import ctypes

            buf_size = 32768
            buf = ctypes.create_unicode_buffer(buf_size)
            length = ctypes.windll.kernel32.GetModuleFileNameW(None, buf, buf_size)
            if 0 < length < buf_size and buf.value:
                candidates.append(Path(buf.value))
        except Exception:
            pass
    if sys.executable:
        candidates.append(Path(sys.executable))
    if sys.argv and sys.argv[0]:
        try:
            candidates.append(Path(sys.argv[0]))
        except Exception:
            pass
    nuitka_dir = getattr(sys, "__nuitka_binary_dir", "")
    if nuitka_dir:
        nd = Path(nuitka_dir)
        for name in expected_names:
            candidates.append(nd / name)
    for cand in list(candidates):
        try:
            parent = cand.parent
            for name in expected_names:
                candidates.append(parent / name)
        except Exception:
            pass

    seen: set[str] = set()
    for cand in candidates:
        try:
            resolved = cand.resolve()
        except Exception:
            resolved = cand
        key = str(resolved).lower()
        if key in seen:
            continue
        seen.add(key)
        if resolved.is_file():
            return resolved
    if sys.executable:
        return Path(sys.executable).resolve()
    return Path(sys.argv[0]).resolve()


def _configure_bundled_playwright(exe_dir: Path) -> None:
    node_name = "node.exe" if os.name == "nt" else "node"
    node_exe = exe_dir / "playwright" / "driver" / node_name
    if node_exe.is_file() and not os.environ.get("PLAYWRIGHT_NODEJS_PATH"):
        os.environ["PLAYWRIGHT_NODEJS_PATH"] = str(node_exe.resolve())


def get_app_root() -> Path:
    if is_frozen_binary():
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            cand = Path(meipass)
            if (cand / "GameLog" / "app.py").exists():
                return cand
        exe_dir = resolve_self_executable().parent
        if (exe_dir / "GameLog" / "app.py").exists():
            return exe_dir
        return exe_dir
    return Path(__file__).resolve().parent.parent


def get_gamelog_dir() -> Path:
    """Find the single shared GameLog engine beside the product folders.

    Preferred layout:
      LineageTracker/01_보급형/
      LineageTracker/02_고급형/
      LineageTracker/03_GameLog/GameLog/app.py
    In Nuitka builds, GameLog Python modules are compiled into the executable
    itself so no plaintext app.py needs to be shipped.
    """
    root = get_app_root()
    candidates = [
        root.parent / "03_GameLog" / "GameLog",
        root / "GameLog",
    ]
    exe_dir = resolve_self_executable().parent if is_frozen_binary() else root
    candidates.extend([
        exe_dir.parent / "03_GameLog" / "GameLog",
        exe_dir / "GameLog",
    ])
    for cand in candidates:
        if (cand / "app.py").exists():
            return cand
    if is_frozen_binary():
        return exe_dir
    return candidates[0]


def run_embedded_worker():
    """EXE에서 --worker 로 GameLog 수집기를 같은 프로세스 계열로 실행."""
    import importlib
    import runpy

    if is_frozen_binary():
        _configure_bundled_playwright(resolve_self_executable().parent)

    # 1) Nuitka C-compiled build: run compiled module directly (zero .py shipped)
    try:
        worker_mod = importlib.import_module("gamelog_worker_mod")
    except ModuleNotFoundError:
        worker_mod = None
    if worker_mod is not None and callable(getattr(worker_mod, "main", None)):
        worker_mod.main()
        return

    # 2) Dev / PyInstaller fallback: run plaintext GameLog/app.py
    gamelog_dir = get_gamelog_dir()
    app_py = gamelog_dir / "app.py"
    if not app_py.exists():
        raise FileNotFoundError(f"GameLog/app.py 를 찾을 수 없습니다: {gamelog_dir}")
    gamelog_str = str(gamelog_dir)
    if gamelog_str not in sys.path:
        sys.path.insert(0, gamelog_str)
    os.chdir(gamelog_str)
    sys.argv = [str(app_py)]
    runpy.run_path(str(app_py), run_name="__main__")
