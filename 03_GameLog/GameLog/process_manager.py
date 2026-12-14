# -*- coding: utf-8 -*-
"""Shared cross-product GameLog worker lifecycle manager.

Both Basic and Advanced UIs use this module to start/attach/stop the two
account collectors.  UI-specific status presentation remains in each product.
"""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import threading
import time
import urllib.request
from contextlib import contextmanager
from pathlib import Path
from typing import Iterable

ACCOUNT_SPECS = {
    "1": {
        "key": "1", "label": "계정1", "env_account": "Account 1",
        "port": 8765, "profile": "chrome-profile", "db": "gamelog.sqlite3",
        "account_label": "계정1",
    },
    "2": {
        "key": "2", "label": "계정2", "env_account": "Account 2",
        "port": 8766, "profile": "chrome-profile-2", "db": "gamelog-account2.sqlite3",
        "account_label": "계정2",
    },
}


@contextmanager
def _interprocess_file_lock(path: Path):
    """OS-backed lock; stale lock files are harmless because the OS owns the lock."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fh = open(path, "a+b")
    try:
        fh.seek(0, os.SEEK_END)
        if fh.tell() == 0:
            fh.write(b"\0")
            fh.flush()
        fh.seek(0)
        if os.name == "nt":
            import msvcrt
            # LK_LOCK itself only retries a limited number of times on Windows.
            # Poll LK_NBLCK instead so a 30-second worker startup cannot time out
            # another product's simultaneous start request.
            deadline = time.monotonic() + 90.0
            while True:
                fh.seek(0)
                try:
                    msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError(f"계정 시작/종료 잠금 대기 시간 초과: {path}")
                    time.sleep(0.1)
            try:
                yield
            finally:
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
    finally:
        fh.close()


class SharedGameLogProcessManager:
    """Owns the common start/attach/stop protocol for GameLog account workers."""

    def __init__(self, gamelog_dir: str | Path, local_dir: str | Path | None = None,
                 accounts: dict | None = None):
        self.gamelog_dir = Path(gamelog_dir).resolve()
        base = os.environ.get("LOCALAPPDATA") or str(Path.home())
        self.local_dir = Path(local_dir) if local_dir else Path(base) / "GameLogLocal"
        self.accounts = accounts or ACCOUNT_SPECS
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def _lock_path(self, key: str) -> Path:
        return self.local_dir / f"worker-account{key}.startstop.lock"

    def _port_file_path(self, key: str) -> Path:
        return self.local_dir / f"worker-account{key}.port"

    def get_effective_port(self, key: str) -> int:
        default_port = int(self.accounts[key]["port"])
        port_file = self._port_file_path(key)
        try:
            if port_file.is_file():
                data = json.loads(port_file.read_text(encoding="utf-8"))
                port_val = int((data or {}).get("port") or 0)
                if 1 <= port_val <= 65535:
                    return port_val
        except Exception:
            pass
        return default_port

    def _write_port_file(self, key: str, port: int, pid: int | None = None):
        try:
            self.local_dir.mkdir(parents=True, exist_ok=True)
            payload = {
                "port": int(port),
                "pid": int(pid) if isinstance(pid, int) and pid > 0 else None,
                "account": self.accounts[key]["env_account"],
            }
            self._port_file_path(key).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        except Exception:
            pass

    def _clear_port_file(self, key: str):
        try:
            pf = self._port_file_path(key)
            if pf.is_file():
                pf.unlink()
        except Exception:
            pass

    @staticmethod
    def _find_bindable_port(preferred_port: int) -> int:
        candidates = [
            preferred_port,
            preferred_port + 10,
            preferred_port + 20,
            preferred_port + 100,
            preferred_port + 200,
            0,
        ]
        for cand in candidates:
            if cand < 0 or cand > 65535:
                continue
            try:
                with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
                    sock.bind(("127.0.0.1", cand))
                    return int(sock.getsockname()[1])
            except OSError:
                continue
        return preferred_port

    @staticmethod
    def _read_recent_log_tail(log_path: Path, offset: int = 0, max_lines: int = 6) -> str:
        try:
            if not log_path.is_file():
                return ""
            with log_path.open("rb") as fh:
                if offset > 0:
                    fh.seek(offset)
                chunk = fh.read()
            text = chunk.decode("utf-8", errors="replace")
            lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
            if not lines:
                return ""
            return "\n".join(lines[-max_lines:])[:400]
        except Exception:
            return ""

    def _url(self, key: str, path: str, port_override: int | None = None) -> str:
        port = int(port_override) if port_override else self.get_effective_port(key)
        return f"http://127.0.0.1:{port}{path}"

    def _request_json(self, key: str, path: str, method: str = "GET",
                      body: dict | None = None, timeout: float = 1.5, port_override: int | None = None):
        try:
            data = None if body is None else json.dumps(body).encode("utf-8")
            req = urllib.request.Request(
                self._url(key, path, port_override=port_override), data=data, method=method,
                headers={"Content-Type": "application/json"} if data is not None else {},
            )
            with self._opener.open(req, timeout=timeout) as response:
                raw = response.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except Exception:
            return None

    def probe(self, key: str, timeout: float = 1.5):
        eff_port = self.get_effective_port(key)
        res = self._request_json(key, "/api/health", timeout=timeout, port_override=eff_port)
        if res is not None:
            return res
        default_port = int(self.accounts[key]["port"])
        if eff_port != default_port:
            return self._request_json(key, "/api/health", timeout=timeout, port_override=default_port)
        return None

    def is_valid_health(self, key: str, health: dict | None) -> bool:
        if not isinstance(health, dict):
            return False
        cfg = self.accounts[key]
        try:
            return (health.get("account") == cfg["env_account"]
                    and int(health.get("port", 0)) > 0)
        except Exception:
            return False

    def start_worker(self, key: str, command: Iterable[str], cwd: str | Path | None = None,
                     startup_timeout: float = 30.0) -> dict:
        """Start once across both products, or attach to the already-running worker.

        Returns {ok, attached, process, health, error, log_path}.
        """
        if key not in self.accounts:
            return {"ok": False, "attached": False, "process": None,
                    "health": None, "error": f"알 수 없는 계정 키: {key}"}
        cfg = self.accounts[key]
        command_list = list(command)
        is_embedded_worker = "--worker" in command_list
        app_py = self.gamelog_dir / "app.py"
        if not is_embedded_worker and not app_py.exists():
            return {"ok": False, "attached": False, "process": None,
                    "health": None, "error": f"GameLog/app.py를 찾을 수 없습니다: {app_py}"}

        with _interprocess_file_lock(self._lock_path(key)):
            existing = self.probe(key, timeout=1.2)
            if self.is_valid_health(key, existing):
                try:
                    existing_port = int((existing or {}).get("port") or 0)
                    if existing_port > 0:
                        self._write_port_file(key, existing_port, (existing or {}).get("pid"))
                except Exception:
                    pass
                return {"ok": True, "attached": True, "process": None,
                        "health": existing, "error": None, "log_path": None}
            if existing:
                # A responding but mismatched service must never be killed blindly.
                # Only reject if it's on a custom mismatched port; if default port is taken by another service, fall back below.
                existing_port = int((existing or {}).get("port") or cfg["port"])
                if existing_port == int(cfg["port"]):
                    pass

            self._clear_port_file(key)
            chosen_port = self._find_bindable_port(int(cfg["port"]))
            port_file = self._port_file_path(key)

            env = os.environ.copy()
            env.update({
                "PYTHONIOENCODING": "utf-8",
                "PYTHONUTF8": "1",
                "GAMELOG_MANAGED_WORKER": "1",
                "GAMELOG_ACCOUNT_LABEL": cfg["env_account"],
                "GAMELOG_PROFILE_DIR": str(self.local_dir / cfg["profile"]),
                "GAMELOG_DB_PATH": str(self.local_dir / cfg["db"]),
                "GAMELOG_PORT": str(chosen_port),
                "GAMELOG_PORT_FILE": str(port_file),
            })
            log_dir = self.local_dir / "logs"
            log_dir.mkdir(parents=True, exist_ok=True)
            log_path = log_dir / f"worker-account{key}.log"
            creationflags = 0
            if os.name == "nt":
                creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(
                    subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            work_cwd = Path(cwd) if cwd else self.gamelog_dir
            if not work_cwd.is_dir() and command_list:
                exe_parent = Path(command_list[0]).resolve().parent
                if exe_parent.is_dir():
                    work_cwd = exe_parent
            if not work_cwd.is_dir():
                work_cwd = self.local_dir
            if not command_list or not str(command_list[0] or "").strip():
                return {"ok": False, "attached": False, "process": None,
                        "health": None, "error": f"{cfg['label']} 실행 명령이 비어 있습니다.",
                        "log_path": str(log_path)}
            cmd0 = str(command_list[0])
            cmd0_exists = Path(cmd0).is_file() or bool(shutil.which(cmd0))
            log_offset = log_path.stat().st_size if log_path.is_file() else 0
            try:
                with open(log_path, "a", encoding="utf-8", buffering=1) as log_file:
                    log_file.write(
                        f"[start_worker] cmd={command_list!r} cwd={str(work_cwd)!r} port={chosen_port}\n"
                    )
            except Exception:
                pass
            if not cmd0_exists:
                return {"ok": False, "attached": False, "process": None,
                        "health": None,
                        "error": f"{cfg['label']} 실행 파일을 찾을 수 없습니다: {cmd0}\n작업 폴더: {work_cwd}\n로그: {log_path}",
                        "log_path": str(log_path)}
            proc = None
            try:
                with open(log_path, "a", encoding="utf-8", buffering=1) as log_file:
                    proc = subprocess.Popen(
                        command_list, cwd=str(work_cwd), env=env,
                        stdin=subprocess.DEVNULL, stdout=log_file, stderr=subprocess.STDOUT,
                        creationflags=creationflags, close_fds=True,
                    )
                deadline = time.monotonic() + startup_timeout
                health = None
                while time.monotonic() < deadline:
                    if proc.poll() is not None:
                        break
                    active_port = self.get_effective_port(key)
                    if active_port == int(cfg["port"]) and chosen_port != active_port:
                        active_port = chosen_port
                    health = self._request_json(key, "/api/health", timeout=1.0, port_override=active_port)
                    if self.is_valid_health(key, health):
                        live_port = int((health or {}).get("port") or active_port)
                        self._write_port_file(key, live_port, (health or {}).get("pid"))
                        return {"ok": True, "attached": False, "process": proc,
                                "health": health, "error": None, "log_path": str(log_path)}
                    if health:
                        break
                    time.sleep(0.35)

                if proc.poll() is None:
                    try:
                        proc.terminate()
                        proc.wait(timeout=2)
                    except Exception:
                        pass
                code = proc.poll()
                if health:
                    reason = "다른 서비스가 해당 포트에 응답합니다."
                else:
                    reason = f"시작 시간 초과 또는 조기 종료 (종료 코드: {code})"
                tail = self._read_recent_log_tail(log_path, offset=log_offset)
                detail = f"\n내용:\n{tail}" if tail else ""
                return {"ok": False, "attached": False, "process": None,
                        "health": health,
                        "error": f"{cfg['label']} GameLog 시작 실패: {reason}{detail}\n로그: {log_path}",
                        "log_path": str(log_path)}
            except Exception as exc:
                if proc and proc.poll() is None:
                    try:
                        proc.terminate()
                    except Exception:
                        pass
                return {"ok": False, "attached": False, "process": None,
                        "health": None, "error": f"{cfg['label']} 실행 오류: {exc}",
                        "log_path": str(log_path)}

    def shutdown_worker(self, key: str, process=None, timeout_sec: float = 10.0, force_pid: bool = False) -> dict:
        """Gracefully stop one account only; never terminate an unverified foreign process."""
        if key not in self.accounts:
            return {"ok": False, "closed": False, "error": f"알 수 없는 계정 키: {key}"}
        cfg = self.accounts[key]
        with _interprocess_file_lock(self._lock_path(key)):
            active_port = self.get_effective_port(key)
            health = self._request_json(key, "/api/health", timeout=1.0, port_override=active_port)
            if health is None and active_port != int(cfg["port"]):
                active_port = int(cfg["port"])
                health = self._request_json(key, "/api/health", timeout=1.0, port_override=active_port)
            if not health:
                if process is not None and process.poll() is None:
                    try:
                        process.wait(timeout=2.0)
                    except Exception:
                        try:
                            process.terminate()
                            process.wait(timeout=2.0)
                        except Exception:
                            try:
                                process.kill()
                                process.wait(timeout=1.0)
                            except Exception:
                                pass
                self._clear_port_file(key)
                return {"ok": True, "closed": True, "error": None}
            if not self.is_valid_health(key, health):
                return {"ok": False, "closed": False,
                        "error": "포트 응답이 해당 GameLog 계정인지 확인되지 않아 종료하지 않았습니다."}
            verified_pid = health.get("pid")
            self._request_json(key, "/api/shutdown", method="POST", body={}, timeout=3.0, port_override=active_port)
            deadline = time.monotonic() + timeout_sec
            while time.monotonic() < deadline:
                if self._request_json(key, "/api/health", timeout=0.7, port_override=active_port) is None:
                    if process is not None and process.poll() is None:
                        try:
                            process.wait(timeout=2.0)
                        except Exception:
                            try:
                                process.terminate()
                                process.wait(timeout=1.5)
                            except Exception:
                                pass
                    self._clear_port_file(key)
                    return {"ok": True, "closed": True, "error": None}
                time.sleep(0.25)
            # Terminate a Popen handle created by this UI process (with kill fallback).
            if process is not None and process.poll() is None:
                try:
                    process.terminate()
                    process.wait(timeout=2.0)
                except Exception:
                    try:
                        process.kill()
                        process.wait(timeout=1.0)
                    except Exception:
                        pass
            closed = self._request_json(key, "/api/health", timeout=0.7, port_override=active_port) is None
            # If user explicitly asked to stop workers and the worker was attached from a previous run,
            # terminate only the verified GameLog PID after graceful /api/shutdown timed out.
            if not closed and force_pid and isinstance(verified_pid, int) and verified_pid > 0 and verified_pid != os.getpid():
                try:
                    if os.name == "nt":
                        subprocess.run(
                            ["taskkill", "/PID", str(verified_pid), "/T", "/F"],
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                            timeout=5.0,
                            check=False,
                        )
                    else:
                        import signal
                        os.kill(verified_pid, signal.SIGTERM)
                    time.sleep(0.4)
                except Exception:
                    pass
                closed = self._request_json(key, "/api/health", timeout=0.7, port_override=active_port) is None
            if closed:
                self._clear_port_file(key)
            return {"ok": closed, "closed": closed,
                    "error": None if closed else f"{cfg['label']} 종료 응답을 확인하지 못했습니다."}

    def open_dashboard(self, key: str):
        import webbrowser
        webbrowser.open(self._url(key, "").rstrip("/"))
