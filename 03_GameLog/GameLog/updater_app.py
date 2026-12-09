# -*- coding: utf-8 -*-
"""LinUpdater — Shared auto-updater executable for CircusStandard & LinMonitor.

Pure Python standard library + tkinter GUI so the compiled Nuitka binary stays
lightweight, fast to start, and minimizes antivirus false positives.

Flow:
  1. Wait for parent app PID to exit cleanly (and file lock on target EXE to clear).
  2. Download release ZIP from Worker/R2 endpoint with member upload/session token.
  3. Compute streaming SHA-256 and verify against expected server hash.
  4. Extract ZIP safely into temp staging folder (with Zip Slip path checks).
  5. Back up existing install files (preserving user data/config/DB & LinUpdater.exe).
  6. Copy new files in (if archive includes LinUpdater.exe, stage as LinUpdater.new.exe).
  7. On any error, automatically roll back from backup.
  8. Clean up temp/backup folders and relaunch target EXE.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

try:
    import tkinter as tk
    from tkinter import messagebox, ttk
except Exception:
    tk = None
    ttk = None
    messagebox = None


PROTECTED_DIR_NAMES = {
    "data",
    "logs",
    "log",
    "profiles",
    "browser_profiles",
    "backups",
    "_update_backup",
    "_update_stage",
}
PROTECTED_FILE_SUFFIXES = (".sqlite", ".sqlite3", ".db", ".db-wal", ".db-shm", ".log")
PROTECTED_EXACT_NAMES = {
    "config.json",
    "settings.json",
    "user_config.json",
    "standard_config.json",
    "monitor_config.json",
    "linmonitor_config.json",
    "linmonitor_v9_config.json",
    "lineage_monitor_config.json",
    "linupdater.exe",
    "linupdater.new.exe",
}


def _log_path() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "GameLogLocal" / "logs"
    base.mkdir(parents=True, exist_ok=True)
    return base / "lin_updater.log"


def _log(msg: str) -> None:
    try:
        ts = time.strftime("%Y-%m-%d %H:%M:%S")
        with open(_log_path(), "a", encoding="utf-8") as fh:
            fh.write(f"[{ts}] {msg}\n")
    except Exception:
        pass


def _is_pid_running(pid: int) -> bool:
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            STILL_ACTIVE = 259
            handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not handle:
                return False
            try:
                code = ctypes.c_ulong()
                if ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                    return code.value == STILL_ACTIVE
                return False
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _wait_for_exit_and_unlock(pid: int, target_exe: Path, timeout_sec: float = 35.0, on_status=None) -> None:
    deadline = time.time() + timeout_sec
    if pid > 0:
        if on_status:
            on_status("기존 프로그램 종료를 기다리는 중...", 4)
        while time.time() < deadline and _is_pid_running(pid):
            time.sleep(0.25)
    # Also wait until target EXE can be opened for append/write (file handle released)
    while time.time() < deadline and target_exe.exists():
        try:
            with open(target_exe, "r+b"):
                break
        except OSError:
            time.sleep(0.3)
    time.sleep(0.35)


def _is_protected_rel(rel: Path) -> bool:
    parts_lower = [p.lower() for p in rel.parts]
    if any(p in PROTECTED_DIR_NAMES for p in parts_lower):
        return True
    name_lower = rel.name.lower()
    if name_lower in PROTECTED_EXACT_NAMES:
        return True
    if name_lower.endswith(PROTECTED_FILE_SUFFIXES):
        return True
    return False


def _download_with_sha256(
    url: str,
    dest: Path,
    token: str,
    on_progress=None,
    hwid: str = "",
    device_label: str = "",
) -> str:
    headers = {
        "User-Agent": "LinUpdater/1.0",
        "Accept": "application/zip, application/octet-stream, */*",
    }
    if token:
        headers["X-Upload-Token"] = token
        headers["Authorization"] = f"Bearer {token}"
    if hwid:
        headers["X-Device-Hwid"] = str(hwid).strip()[:80]
    if device_label:
        headers["X-Device-Label"] = urllib.parse.quote(str(device_label).strip()[:48], safe=" -_.()")

    req = urllib.request.Request(url, headers=headers, method="GET")
    hasher = hashlib.sha256()
    with urllib.request.urlopen(req, timeout=120) as resp:
        total = int(resp.headers.get("Content-Length") or 0)
        downloaded = 0
        chunk_size = 256 * 1024
        with open(dest, "wb") as out:
            while True:
                chunk = resp.read(chunk_size)
                if not chunk:
                    break
                out.write(chunk)
                hasher.update(chunk)
                downloaded += len(chunk)
                if on_progress:
                    if total > 0:
                        pct = 10.0 + min(55.0, (downloaded / total) * 55.0)
                        mb_done = downloaded / (1024 * 1024)
                        mb_tot = total / (1024 * 1024)
                        on_progress(f"업데이트 파일 다운로드 중... ({mb_done:.1f} / {mb_tot:.1f} MB)", pct)
                    else:
                        mb_done = downloaded / (1024 * 1024)
                        on_progress(f"업데이트 파일 다운로드 중... ({mb_done:.1f} MB)", 35.0)
    return hasher.hexdigest().lower()


def _safe_extract_zip(zip_path: Path, dest_dir: Path, on_progress=None) -> Path:
    dest_resolved = dest_dir.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        members = zf.infolist()
        total = max(1, len(members))
        for idx, info in enumerate(members, start=1):
            member_name = info.filename.replace("\\", "/")
            if not member_name or member_name.startswith("/") or member_name.startswith(".."):
                raise RuntimeError(f"안전하지 않은 압축 경로가 감지되었습니다: {info.filename}")
            target = (dest_resolved / member_name).resolve()
            if target != dest_resolved and dest_resolved not in target.parents:
                raise RuntimeError(f"압축 경로 탈출 시도가 차단되었습니다: {info.filename}")
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src, open(target, "wb") as dst:
                    shutil.copyfileobj(src, dst, length=256 * 1024)
            if on_progress and (idx % 20 == 0 or idx == total):
                pct = 68.0 + (idx / total) * 14.0
                on_progress(f"압축 해제 중... ({idx}/{total})", pct)

    # If the archive wraps everything in a single top-level directory (e.g. 서커스단_보급형/...),
    # unwrap it automatically so files land directly inside install_dir.
    entries = [p for p in dest_resolved.iterdir() if p.name != "__MACOSX"]
    if len(entries) == 1 and entries[0].is_dir():
        return entries[0]
    return dest_resolved


def _replace_with_backup_and_rollback(payload_root: Path, install_dir: Path, on_progress=None) -> None:
    backup_dir = install_dir / "_update_backup"
    if backup_dir.exists():
        shutil.rmtree(backup_dir, ignore_errors=True)
    backup_dir.mkdir(parents=True, exist_ok=True)

    backed_up: list[Path] = []
    created_new: list[Path] = []

    all_files = sorted(p for p in payload_root.rglob("*") if p.is_file())
    total = max(1, len(all_files))

    try:
        for idx, src in enumerate(all_files, start=1):
            rel = src.relative_to(payload_root)
            rel_lower_name = rel.name.lower()

            # Stage self-update of LinUpdater.exe as LinUpdater.new.exe (swapped on next main app start)
            if rel_lower_name == "linupdater.exe" and len(rel.parts) == 1:
                dst_self = install_dir / "LinUpdater.new.exe"
                shutil.copy2(src, dst_self)
                continue

            if _is_protected_rel(rel):
                continue

            dst = install_dir / rel
            if dst.exists():
                bkp = backup_dir / rel
                bkp.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(dst, bkp)
                backed_up.append(rel)
            else:
                created_new.append(rel)

            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)

            if on_progress and (idx % 20 == 0 or idx == total):
                pct = 82.0 + (idx / total) * 15.0
                on_progress(f"새 버전 파일 적용 중... ({idx}/{total})", pct)
    except Exception as exc:
        _log(f"ERROR during replace, rolling back: {exc}\n{traceback.format_exc()}")
        if on_progress:
            on_progress("교체 실패 — 이전 버전으로 자동 복구 중...", 90.0)
        for rel in created_new:
            try:
                p = install_dir / rel
                if p.exists():
                    p.unlink()
            except Exception:
                pass
        for rel in backed_up:
            try:
                bkp = backup_dir / rel
                dst = install_dir / rel
                if bkp.exists():
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(bkp, dst)
            except Exception:
                pass
        raise
    finally:
        if backup_dir.exists():
            shutil.rmtree(backup_dir, ignore_errors=True)


def _relaunch(target_exe: Path, install_dir: Path) -> None:
    if not target_exe.exists():
        _log(f"Relaunch skipped; target not found: {target_exe}")
        return
    kwargs: dict = {"cwd": str(install_dir)}
    if os.name == "nt":
        DETACHED_PROCESS = 0x00000008
        CREATE_NEW_PROCESS_GROUP = 0x00000200
        kwargs["creationflags"] = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
    if target_exe.suffix.lower() == ".py":
        py_bin = sys.executable
        subprocess.Popen([py_bin, str(target_exe)], **kwargs)
    else:
        subprocess.Popen([str(target_exe)], **kwargs)


def perform_update(args: argparse.Namespace, on_progress=None) -> None:
    install_dir = Path(args.install_dir).resolve()
    target_exe = Path(args.exe).resolve()
    expected_sha = str(args.sha256 or "").strip().lower()
    if len(expected_sha) != 64:
        raise RuntimeError("서버 무결성 해시(SHA-256)가 올바르지 않아 업데이트를 중단했습니다.")
    if not install_dir.is_dir():
        raise RuntimeError(f"설치 폴더를 찾을 수 없습니다: {install_dir}")

    _log(f"Start update product={args.product} version={args.version} dir={install_dir}")
    _wait_for_exit_and_unlock(int(args.pid or 0), target_exe, on_status=on_progress)

    tmp_root = Path(tempfile.mkdtemp(prefix="lin_update_"))
    zip_path = tmp_root / "release.zip"
    extract_dir = tmp_root / "extracted"
    extract_dir.mkdir(parents=True, exist_ok=True)

    try:
        if on_progress:
            on_progress("업데이트 서버에 연결 중...", 8.0)
        actual_sha = _download_with_sha256(
            args.download_url,
            zip_path,
            args.token or "",
            on_progress=on_progress,
            hwid=getattr(args, "hwid", "") or "",
            device_label=getattr(args, "device_label", "") or "",
        )
        if on_progress:
            on_progress("파일 무결성(SHA-256) 검사 중...", 66.0)
        if actual_sha != expected_sha:
            raise RuntimeError(
                f"파일 무결성 검사에 실패했습니다.\n예상: {expected_sha[:16]}...\n실제: {actual_sha[:16]}..."
            )
        _log(f"SHA-256 verified OK: {actual_sha}")

        payload_root = _safe_extract_zip(zip_path, extract_dir, on_progress=on_progress)
        _replace_with_backup_and_rollback(payload_root, install_dir, on_progress=on_progress)

        if on_progress:
            on_progress("업데이트 완료! 프로그램을 다시 실행합니다...", 100.0)
        _log(f"Update completed successfully -> relaunching {target_exe}")
        time.sleep(0.4)
        _relaunch(target_exe, install_dir)
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)


def run_gui(args: argparse.Namespace) -> int:
    if tk is None:
        perform_update(args)
        return 0

    root = tk.Tk()
    title_label = args.app_name or "LinMonitor"
    root.title(f"{title_label} 업데이터")
    root.geometry("440x170")
    root.resizable(False, False)
    root.configure(bg="#11161f")

    try:
        root.update_idletasks()
        sw, sh = root.winfo_screenwidth(), root.winfo_screenheight()
        root.geometry(f"440x170+{(sw - 440) // 2}+{(sh - 170) // 2}")
    except Exception:
        pass

    style = ttk.Style(root)
    try:
        style.theme_use("clam")
    except Exception:
        pass
    style.configure("Upd.Horizontal.TProgressbar", troughcolor="#1e2636", background="#3b82f6", thickness=14)

    head = tk.Label(
        root,
        text=f"{title_label} v{args.version} 업데이트 진행 중",
        fg="#f1f5f9",
        bg="#11161f",
        font=("Malgun Gothic", 12, "bold"),
        anchor="w",
    )
    head.pack(fill="x", padx=22, pady=(20, 8))

    status_var = tk.StringVar(value="업데이트를 준비하고 있습니다...")
    status_lbl = tk.Label(
        root,
        textvariable=status_var,
        fg="#94a3b8",
        bg="#11161f",
        font=("Malgun Gothic", 9),
        anchor="w",
    )
    status_lbl.pack(fill="x", padx=22, pady=(0, 12))

    bar = ttk.Progressbar(root, style="Upd.Horizontal.TProgressbar", mode="determinate", maximum=100)
    bar.pack(fill="x", padx=22, pady=(0, 12))

    note_lbl = tk.Label(
        root,
        text="완료되면 프로그램이 자동으로 다시 실행됩니다. 창을 닫지 마세요.",
        fg="#64748b",
        bg="#11161f",
        font=("Malgun Gothic", 8),
        anchor="w",
    )
    note_lbl.pack(fill="x", padx=22)

    state = {"exit_code": 0, "done": False}

    def on_progress(text: str, pct: float) -> None:
        def _apply() -> None:
            status_var.set(text)
            bar["value"] = max(0.0, min(100.0, float(pct)))
        try:
            root.after(0, _apply)
        except Exception:
            pass

    def _worker() -> None:
        try:
            perform_update(args, on_progress=on_progress)
            state["done"] = True
            root.after(300, root.destroy)
        except Exception as exc:
            state["exit_code"] = 1
            state["done"] = True
            err_msg = str(exc)
            _log(f"Update failed: {err_msg}\n{traceback.format_exc()}")

            def _show_err() -> None:
                if messagebox:
                    messagebox.showerror(
                        f"{title_label} 업데이트 실패",
                        f"업데이트 중 오류가 발생해 이전 버전으로 복구했습니다.\n\n{err_msg}\n\n로그: {_log_path()}",
                    )
                root.destroy()

            root.after(0, _show_err)

    def _on_close() -> None:
        if state["done"]:
            root.destroy()

    root.protocol("WM_DELETE_WINDOW", _on_close)
    threading.Thread(target=_worker, daemon=True).start()
    root.mainloop()
    return state["exit_code"]


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Shared auto-updater for CircusStandard / LinMonitor")
    p.add_argument("--product", required=True, choices=["standard", "advanced"])
    p.add_argument("--app-name", default="LinMonitor")
    p.add_argument("--version", required=True)
    p.add_argument("--pid", type=int, default=0)
    p.add_argument("--install-dir", required=True)
    p.add_argument("--exe", required=True)
    p.add_argument("--download-url", required=True)
    p.add_argument("--sha256", required=True)
    p.add_argument("--token", default="")
    p.add_argument("--hwid", default="")
    p.add_argument("--device-label", default="")
    p.add_argument("--headless", action="store_true")
    return p.parse_args(argv)


def main() -> int:
    args = parse_args()
    if args.headless:
        perform_update(args)
        return 0
    return run_gui(args)


if __name__ == "__main__":
    raise SystemExit(main())
