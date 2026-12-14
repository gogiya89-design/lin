# -*- coding: utf-8 -*-
"""계정 1·2 수집기 시작, 상태 확인, 종료."""
from __future__ import annotations

import json
import importlib
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

from core.paths import get_gamelog_dir, get_local_data_dir, is_frozen_binary, resolve_self_executable

# Account ports, Chrome profiles and database names have one canonical source.
_GAMELOG_DIR = get_gamelog_dir()
if str(_GAMELOG_DIR) not in sys.path:
    sys.path.insert(0, str(_GAMELOG_DIR))
_process_manager_module = importlib.import_module("process_manager")
ACCOUNT_SPECS = _process_manager_module.ACCOUNT_SPECS
SharedGameLogProcessManager = _process_manager_module.SharedGameLogProcessManager

DEFAULT_ACCOUNTS = {
    key: {**spec, "is_main": key == "1"}
    for key, spec in ACCOUNT_SPECS.items()
}


def classify_account_state(health: dict | None, status: dict | None, is_starting: bool = False) -> tuple[str, str, str]:
    """
    워커 /api/health + /api/status 결합 판정.
    Returns: (code, badge_text, hex_color)
      code in {'collecting', 'login_required', 'starting', 'stopped'}
    """
    if not health:
        if is_starting:
            return ("starting", "◐ 수집기 시작 중...", "#b07820")
        return ("stopped", "○ 대기 중 (로그인 버튼을 누르세요)", "#6c757d")

    st = str((status or {}).get("state") or "").strip()
    seen = bool((status or {}).get("character_api_seen"))
    err = str((status or {}).get("error") or "").strip()

    if any(k in st for k in ("로그인 대기", "로그인 필요", "인증 필요", "인증 확인")):
        return ("login_required", "◐ PlayNC 로그인 필요 (Chrome 창 확인)", "#d97706")
    if "수집 오류" in st:
        return ("login_required", f"◐ 수집 오류 ({err[:40] or '확인 필요'})", "#dc2626")
    if seen or any(k in st for k in ("수집 정상", "숨김", "첫 데이터")):
        last = str((status or {}).get("last") or "").strip()
        tail = f" · 최근 {last[11:16]}" if len(last) >= 16 else ""
        return ("collecting", f"● 수집 정상 (PlayNC 로그인 유지{tail})", "#198754")
    return ("starting", f"◐ {st or '로그인 확인 중...'}", "#b07820")


class AccountWorkerManager:
    """계정 1·2 GameLog 워커 실행, 자동 재연결, 로그인 상태 감지 및 안전 종료."""

    def __init__(self, gamelog_dir: Path | None = None, local_dir: Path | None = None, on_update=None):
        self.gamelog_dir = Path(gamelog_dir) if gamelog_dir else get_gamelog_dir()
        self.local_dir = Path(local_dir) if local_dir else get_local_data_dir()
        self.on_update = on_update
        self.accounts = {k: dict(v) for k, v in DEFAULT_ACCOUNTS.items()}
        self.workers: dict[str, subprocess.Popen] = {}
        self.lock = threading.Lock()
        self.starting: set[str] = set()
        self.stop_evt = threading.Event()
        self.wake_evt = threading.Event()
        self.state_lock = threading.Lock()
        self.snapshots: dict[str, dict] = {
            k: {"health": None, "status": None, "analytics": None} for k in self.accounts
        }
        self._local_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.process_manager = SharedGameLogProcessManager(self.gamelog_dir, self.local_dir)
        self._poll_thread: threading.Thread | None = None

    def start_polling(self):
        if self._poll_thread and self._poll_thread.is_alive():
            return
        self.stop_evt.clear()
        self._poll_thread = threading.Thread(target=self._poll_loop, daemon=True, name="standard-worker-poll")
        self._poll_thread.start()

    def stop_polling(self):
        self.stop_evt.set()
        self.wake_evt.set()

    def _http_get_json(self, port: int, path: str, timeout: float = 1.5) -> dict | None:
        try:
            with self._local_opener.open(f"http://127.0.0.1:{port}{path}", timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception:
            return None

    def probe_account(self, key: str, include_analytics: bool = True) -> dict:
        default_port = int(self.accounts[key]["port"])
        port = self.process_manager.get_effective_port(key)
        health = self._http_get_json(port, "/api/health", timeout=1.5)
        if health is None and port != default_port:
            port = default_port
            health = self._http_get_json(port, "/api/health", timeout=1.5)
        status = self._http_get_json(port, "/api/status", timeout=1.5) if health else None
        analytics = self._http_get_json(port, "/api/analytics", timeout=2.5) if (health and include_analytics) else None
        return {"health": health, "status": status, "analytics": analytics}

    def refresh_once(self, include_analytics: bool = True):
        for k in self.accounts:
            if self.stop_evt.is_set():
                break
            snap = self.probe_account(k, include_analytics=include_analytics)
            with self.state_lock:
                self.snapshots[k] = snap
        if self.on_update:
            try:
                self.on_update()
            except Exception:
                pass

    def _poll_loop(self):
        tick = 0
        while not self.stop_evt.is_set():
            # 시작 직후 및 10초마다 analytics까지 포함 조회, 중간 4초마다 health/status 조회
            self.refresh_once(include_analytics=(tick % 2 == 0))
            tick += 1
            with self.state_lock:
                any_up = any(bool(v.get("health")) for v in self.snapshots.values()) or bool(self.starting)
            interval = 4.0 if any_up else 8.0
            self.wake_evt.wait(interval)
            self.wake_evt.clear()

    def get_snapshot(self, key: str) -> dict:
        with self.state_lock:
            return dict(self.snapshots.get(key) or {})

    def is_worker_running(self, key: str) -> bool:
        with self.lock:
            p = self.workers.get(key)
        return bool(p and p.poll() is None)

    def _resolve_pythonw(self) -> str:
        exe = resolve_self_executable()
        if not is_frozen_binary():
            cand = exe.with_name("pythonw.exe")
            return str(cand if cand.exists() else exe)
        found = shutil.which("pythonw.exe") or shutil.which("pyw.exe") or shutil.which("python.exe")
        if found and os.path.abspath(found) != os.path.abspath(str(exe)):
            return found
        return ""

    def _build_worker_command(self) -> tuple[list[str], str]:
        if is_frozen_binary():
            exe = resolve_self_executable(("CircusStandard.exe",))
            cwd = self.gamelog_dir if self.gamelog_dir.exists() else exe.parent
            return ([str(exe), "--worker"], str(cwd))
        app_py = self.gamelog_dir / "app.py"
        if not app_py.exists():
            raise FileNotFoundError(f"GameLog/app.py 를 찾을 수 없습니다: {self.gamelog_dir}")
        py = self._resolve_pythonw()
        if not py:
            raise FileNotFoundError("Python(pythonw.exe) 실행 파일을 찾을 수 없습니다.")
        return ([py, str(app_py)], str(self.gamelog_dir))

    def start_account(self, key: str, open_dashboard: bool = False, on_done=None):
        if key in self.starting:
            return
        self.starting.add(key)
        self.wake_evt.set()
        threading.Thread(
            target=self._start_bg,
            args=(key, open_dashboard, on_done),
            daemon=True,
            name=f"std-start-{key}",
        ).start()

    def _start_bg(self, key: str, open_dashboard: bool, on_done):
        err_msg = None
        try:
            cmd, cwd = self._build_worker_command()
            result = self.process_manager.start_worker(key, cmd, cwd=cwd, startup_timeout=30.0)
            if not result.get("ok"):
                err_msg = result.get("error") or "GameLog 수집기를 시작하지 못했습니다."
            else:
                proc = result.get("process")
                if proc is not None:
                    with self.lock:
                        self.workers[key] = proc
                snap = self.probe_account(key, include_analytics=False)
                with self.state_lock:
                    self.snapshots[key] = snap
        except Exception as exc:
            err_msg = f"{self.accounts[key]['label']} 실행 오류: {exc}"
        finally:
            self.starting.discard(key)
            self.wake_evt.set()
            if self.on_update:
                try:
                    self.on_update()
                except Exception:
                    pass
            if on_done:
                try:
                    on_done(err_msg)
                except Exception:
                    pass

    def shutdown_account(self, key: str, timeout_sec: float = 8.0) -> bool:
        """Use the common cross-product shutdown protocol for this account only."""
        with self.lock:
            proc = self.workers.pop(key, None)
        result = self.process_manager.shutdown_worker(key, process=proc, timeout_sec=timeout_sec)
        with self.state_lock:
            self.snapshots[key] = {"health": None, "status": None, "analytics": None}
        self.wake_evt.set()
        if self.on_update:
            try:
                self.on_update()
            except Exception:
                pass
        return bool(result.get("closed"))

    def shutdown_all(self, graceful: bool = True, stop_workers: bool = False, timeout_sec: float = 8.0):
        """Stop status polling, and when stop_workers=True shut down account workers cleanly."""
        self.stop_polling()
        if not stop_workers:
            return
        threads = []
        effective_timeout = timeout_sec if graceful else 2.0
        for key in tuple(self.accounts.keys()):
            with self.lock:
                proc = self.workers.pop(key, None)
            snap = self.get_snapshot(key)
            if proc is None and not snap.get("health") and key not in self.starting:
                if self.process_manager.probe(key, timeout=0.5) is None:
                    continue
            def _stop_one(k=key, p=proc):
                try:
                    self.process_manager.shutdown_worker(k, process=p, timeout_sec=effective_timeout, force_pid=True)
                except Exception:
                    pass
                with self.state_lock:
                    self.snapshots[k] = {"health": None, "status": None, "analytics": None}
            t = threading.Thread(target=_stop_one, daemon=True, name=f"std-stop-{key}")
            t.start()
            threads.append(t)
        for t in threads:
            t.join(timeout=effective_timeout + 2.5)
        self.wake_evt.set()

    def open_dashboard(self, key: str):
        self.process_manager.open_dashboard(key)

