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


def get_app_root() -> Path:
    if getattr(sys, "frozen", False):
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            cand = Path(meipass)
            if (cand / "GameLog" / "app.py").exists():
                return cand
        exe_dir = Path(sys.executable).resolve().parent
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
    Legacy in-product GameLog paths remain supported for backward compatibility.
    """
    root = get_app_root()
    candidates = [
        root.parent / "03_GameLog" / "GameLog",
        root / "GameLog",
    ]
    exe_dir = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else root
    candidates.extend([
        exe_dir.parent / "03_GameLog" / "GameLog",
        exe_dir / "GameLog",
    ])
    for cand in candidates:
        if (cand / "app.py").exists():
            return cand
    return candidates[0]


def run_embedded_worker():
    """EXE에서 --worker 로 GameLog 수집기를 같은 프로세스 계열로 실행."""
    import runpy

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
