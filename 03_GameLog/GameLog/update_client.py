# -*- coding: utf-8 -*-
"""Shared auto-update checker & 3-stage deferral UI for CircusStandard & LinMonitor.

Deferral UX (default max_defers = 2, configurable per release on server):
  - Stage 1 (defer_count == 0, not forced):
      "업데이트 필요" — [지금 업데이트] / [한 번 미루기]
  - Stage 2 (defer_count == max_defers - 1, not forced — 2nd run when max_defers=2):
      "마지막 미루기 기회" — "이번이 진짜 마지막 미루기입니다."
      [지금 업데이트] / [마지막으로 한 번 미루기]
  - Stage 3 (defer_count >= max_defers OR force_update == True):
      "필수 업데이트" — "업데이트를 완료해야 실행할 수 있습니다."
      [업데이트하고 실행하기] (no defer button; closing exits the app)
"""
from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DEFAULT_HOMEPAGE_URL = "https://lin.pierrot.workers.dev"


def _local_state_dir() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "GameLogLocal"
    base.mkdir(parents=True, exist_ok=True)
    return base


def _state_file(product: str) -> Path:
    safe = "advanced" if product == "advanced" else "standard"
    return _local_state_dir() / f"update_state_{safe}.json"


_HWID_LOCK = threading.Lock()
_CACHED_DEVICE_IDENTITY: tuple[str, str] | None = None


def _sanitize_device_label(raw: str) -> str:
    cleaned = re.sub(r"[\x00-\x1f\x7f]+", " ", str(raw or "")).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned[:48]


def _collect_hardware_seeds() -> list[str]:
    seeds: list[str] = []
    if os.name == "nt":
        try:
            import winreg  # type: ignore

            reg_targets = [
                (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography", "MachineGuid"),
                (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion", "ProductId"),
                (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\IDConfigDB\Hardware Profiles\0001", "HwProfileGuid"),
            ]
            wow64_flag = getattr(winreg, "KEY_WOW64_64KEY", 0)
            for hive, subkey, val_name in reg_targets:
                for access in (winreg.KEY_READ | wow64_flag, winreg.KEY_READ):
                    try:
                        with winreg.OpenKey(hive, subkey, 0, access) as key_handle:
                            val, _ = winreg.QueryValueEx(key_handle, val_name)
                            s = str(val or "").strip()
                            if s:
                                seeds.append(f"{val_name}:{s}")
                                break
                    except Exception:
                        continue
        except Exception:
            pass

    try:
        node_int = uuid.getnode()
        if node_int:
            seeds.append(f"node:{node_int:012x}")
    except Exception:
        pass
    try:
        mach = platform.machine()
        sysname = platform.system()
        if mach or sysname:
            seeds.append(f"arch:{sysname}:{mach}")
    except Exception:
        pass
    return seeds


def get_device_identity() -> tuple[str, str]:
    """Return deterministic (hwid, device_label) for this PC (cached in memory)."""
    global _CACHED_DEVICE_IDENTITY
    with _HWID_LOCK:
        if _CACHED_DEVICE_IDENTITY is not None:
            return _CACHED_DEVICE_IDENTITY

        seeds = _collect_hardware_seeds()
        hwid = ""
        if seeds:
            raw = "circus-hwid-v1|" + "|".join(seeds)
            digest = hashlib.sha256(raw.encode("utf-8", errors="replace")).hexdigest().upper()
            hwid = f"HW-{digest[:24]}"
        else:
            fallback_file = _local_state_dir() / "device_hwid.id"
            try:
                if fallback_file.is_file():
                    saved = fallback_file.read_text(encoding="utf-8", errors="ignore").strip().upper()
                    if re.match(r"^HW-[A-Z0-9_-]{8,64}$", saved):
                        hwid = saved
            except Exception:
                pass
            if not hwid:
                digest = hashlib.sha256(f"fallback-{uuid.uuid4()}-{platform.node()}".encode("utf-8")).hexdigest().upper()
                hwid = f"HW-{digest[:24]}"
                try:
                    fallback_file.write_text(hwid, encoding="utf-8")
                except Exception:
                    pass

        try:
            host = socket.gethostname() or platform.node() or "PC"
        except Exception:
            host = "PC"
        sys_label = platform.system() or "OS"
        label = _sanitize_device_label(f"{host[:28]} ({sys_label})") or "Unknown PC"

        _CACHED_DEVICE_IDENTITY = (hwid, label)
        return _CACHED_DEVICE_IDENTITY


def get_device_headers() -> dict[str, str]:
    """Return ASCII-safe HTTP headers carrying PC HWID and URL-encoded label."""
    try:
        hwid, label = get_device_identity()
        return {
            "X-Device-Hwid": hwid,
            "X-Device-Label": urllib.parse.quote(label, safe=" -_.()"),
        }
    except Exception:
        return {}


def _parse_semver(ver: str) -> tuple[int, int, int, str]:
    raw = str(ver or "").strip().lstrip("vV")
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$", raw)
    if not m:
        return (0, 0, 0, raw)
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)), raw)


def is_newer_version(current_version: str, latest_version: str) -> bool:
    c = _parse_semver(current_version)[:3]
    l = _parse_semver(latest_version)[:3]
    return l > c


def load_defer_count(product: str, target_version: str) -> int:
    path = _state_file(product)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if str(data.get("version") or "").strip() == str(target_version).strip():
            return max(0, int(data.get("defer_count") or 0))
    except Exception:
        pass
    return 0


def increment_defer_count(product: str, target_version: str) -> int:
    cur = load_defer_count(product, target_version)
    nxt = cur + 1
    path = _state_file(product)
    try:
        path.write_text(
            json.dumps({"version": str(target_version).strip(), "defer_count": nxt}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception:
        pass
    return nxt


def clear_defer_state(product: str) -> None:
    path = _state_file(product)
    try:
        if path.exists():
            path.unlink()
    except Exception:
        pass


def apply_pending_updater_swap(install_dir: Path) -> None:
    """Atomically swap LinUpdater.new.exe -> LinUpdater.exe when the main app starts."""
    try:
        staged = Path(install_dir) / "LinUpdater.new.exe"
        active = Path(install_dir) / "LinUpdater.exe"
        if staged.exists():
            if active.exists():
                backup = Path(install_dir) / "LinUpdater.old.exe"
                try:
                    if backup.exists():
                        backup.unlink()
                    active.replace(backup)
                except Exception:
                    return
            staged.replace(active)
            old = Path(install_dir) / "LinUpdater.old.exe"
            if old.exists():
                try:
                    old.unlink()
                except Exception:
                    pass
    except Exception:
        pass


@dataclass
class UpdatePromptState:
    stage: int  # 1 = first/normal defer, 2 = last chance defer, 3 = mandatory
    title: str
    heading: str
    subtitle: str
    version_line: str
    changelog_lines: list[str]
    primary_label: str
    defer_label: str  # empty when stage == 3
    footer_note: str
    mandatory: bool


def compute_update_prompt_state(
    app_name: str,
    current_version: str,
    release: dict[str, Any],
    defer_count: int,
) -> UpdatePromptState:
    latest = str(release.get("version") or "").strip().lstrip("vV")
    cur = str(current_version or "1.0.0").strip().lstrip("vV")
    force_update = bool(release.get("force_update"))
    max_defers = max(0, min(5, int(release.get("max_defers", 2))))
    raw_log = str(release.get("changelog") or "").strip()
    changelog_lines = [line.strip() for line in raw_log.splitlines() if line.strip()]
    if not changelog_lines:
        changelog_lines = ["- 감지 안정성 개선", "- 오류 수정", "- 프로그램 최적화"]

    version_line = f"현재 버전 v{cur}  →  최신 버전 v{latest}"

    if force_update or max_defers == 0 or defer_count >= max_defers:
        reason = (
            "운영자가 필수 업데이트를 적용했습니다.\n이번 버전은 더 이상 실행할 수 없습니다."
            if force_update
            else "업데이트를 완료해야 실행할 수 있습니다.\n이번 버전은 더 이상 실행할 수 없습니다."
        )
        return UpdatePromptState(
            stage=3,
            title=f"{app_name} 업데이트",
            heading="필수 업데이트",
            subtitle=reason,
            version_line=version_line,
            changelog_lines=changelog_lines,
            primary_label="업데이트하고 실행하기",
            defer_label="",
            footer_note="미루기 기능이 제공되지 않습니다.",
            mandatory=True,
        )

    remaining_after_check = max_defers - defer_count
    if remaining_after_check == 1:
        return UpdatePromptState(
            stage=2,
            title=f"{app_name} 업데이트",
            heading="마지막 미루기 기회",
            subtitle="이번이 진짜 마지막 미루기입니다.\n다음 실행부터는 업데이트를 완료해야 프로그램을 사용할 수 있습니다.",
            version_line=version_line,
            changelog_lines=changelog_lines,
            primary_label="지금 업데이트",
            defer_label="마지막으로 한 번 미루기",
            footer_note="이번 미루기 이후에는 업데이트가 필수로 전환됩니다.",
            mandatory=False,
        )

    return UpdatePromptState(
        stage=1,
        title=f"{app_name} 업데이트",
        heading="업데이트 필요",
        subtitle="새로운 버전이 있습니다.",
        version_line=version_line,
        changelog_lines=changelog_lines,
        primary_label="지금 업데이트",
        defer_label="한 번 미루기",
        footer_note=f"업데이트는 최대 {max_defers}번까지 미룰 수 있습니다. (남은 미루기: {remaining_after_check}회)",
        mandatory=False,
    )


def fetch_latest_release(
    base_url: str,
    token: str,
    product: str,
    current_version: str,
    timeout_sec: float = 6.0,
) -> dict[str, Any] | None:
    """Query Worker `/api/updates/latest`. Returns release dict if newer, else None."""
    tok = str(token or "").strip()
    if not tok:
        return None
    root = str(base_url or DEFAULT_HOMEPAGE_URL).strip().rstrip("/")
    qs = urllib.parse.urlencode({"product": product})
    url = f"{root}/api/updates/latest?{qs}"
    req_headers = {
        "X-Upload-Token": tok,
        "Authorization": f"Bearer {tok}",
        "Accept": "application/json",
        "User-Agent": f"CircusClient/{current_version}",
        **get_device_headers(),
    }
    req = urllib.request.Request(
        url,
        headers=req_headers,
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception:
        return None

    if not data or not data.get("hasRelease") or not isinstance(data.get("release"), dict):
        return None
    rel = data["release"]
    latest = str(rel.get("version") or "").strip()
    if not latest or not is_newer_version(current_version, latest):
        clear_defer_state(product)
        return None

    dl = str(rel.get("download_url") or "").strip()
    if dl.startswith("/"):
        rel["download_url"] = f"{root}{dl}"
    return rel


def find_updater_command(install_dir: Path) -> list[str] | None:
    """Locate compiled LinUpdater.exe or fall back to updater_app.py during development."""
    exe_candidate = Path(install_dir) / "LinUpdater.exe"
    if exe_candidate.is_file():
        return [str(exe_candidate)]
    # Dev fallback: sibling 03_GameLog/GameLog/updater_app.py
    here = Path(__file__).resolve().parent / "updater_app.py"
    if here.is_file():
        return [sys.executable, str(here)]
    return None


def launch_updater(
    *,
    product: str,
    app_name: str,
    install_dir: Path,
    target_exe: Path,
    release: dict[str, Any],
    token: str,
) -> tuple[bool, str]:
    cmd_prefix = find_updater_command(install_dir)
    if not cmd_prefix:
        return False, "LinUpdater.exe 파일을 찾을 수 없습니다. 최신 설치 파일로 다시 설치해 주세요."

    download_url = str(release.get("download_url") or "").strip()
    sha256 = str(release.get("sha256") or "").strip()
    version = str(release.get("version") or "").strip().lstrip("vV")
    if not download_url or len(sha256) != 64:
        return False, "업데이트 메타데이터(다운로드 주소/SHA-256)가 올바르지 않습니다."

    # Copy LinUpdater.exe to temp folder before running if desired? Not needed because
    # LinUpdater stages self-updates as LinUpdater.new.exe.
    dev_hwid, dev_label = get_device_identity()
    cmd = [
        *cmd_prefix,
        "--product", product,
        "--app-name", app_name,
        "--version", version,
        "--pid", str(os.getpid()),
        "--install-dir", str(Path(install_dir).resolve()),
        "--exe", str(Path(target_exe).resolve()),
        "--download-url", download_url,
        "--sha256", sha256,
        "--token", str(token or ""),
        "--hwid", dev_hwid,
        "--device-label", dev_label,
    ]
    kwargs: dict[str, Any] = {"cwd": str(Path(install_dir).resolve())}
    if os.name == "nt":
        DETACHED_PROCESS = 0x00000008
        CREATE_NEW_PROCESS_GROUP = 0x00000200
        kwargs["creationflags"] = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
    try:
        subprocess.Popen(cmd, **kwargs)
        return True, ""
    except Exception as exc:
        return False, f"업데이터 실행에 실패했습니다: {exc}"


def show_qt_update_dialog(
    parent: Any,
    *,
    product: str,
    app_name: str,
    current_version: str,
    release: dict[str, Any],
) -> str:
    """Show 3-stage update modal using PySide6. Returns 'update' | 'defer' | 'exit'."""
    from PySide6.QtCore import Qt
    from PySide6.QtWidgets import (
        QDialog,
        QHBoxLayout,
        QLabel,
        QPushButton,
        QTextEdit,
        QVBoxLayout,
    )

    target_ver = str(release.get("version") or "").strip()
    defer_count = load_defer_count(product, target_ver)
    ps = compute_update_prompt_state(app_name, current_version, release, defer_count)

    dlg = QDialog(parent)
    dlg.setWindowTitle(ps.title)
    dlg.setModal(True)
    dlg.setFixedWidth(440)
    if ps.mandatory:
        dlg.setWindowFlag(Qt.WindowType.WindowCloseButtonHint, False)

    accent = "#ef4444" if ps.stage == 3 else ("#f59e0b" if ps.stage == 2 else "#3b82f6")
    dlg.setStyleSheet(
        f"""
        QDialog {{ background: #11161f; color: #f1f5f9; border: 1px solid #263144; }}
        QLabel {{ color: #e2e8f0; }}
        QTextEdit {{
            background: #0b0f16; color: #cbd5e1; border: 1px solid #253042;
            border-radius: 6px; padding: 8px; font-size: 12px;
        }}
        QPushButton#primaryBtn {{
            background: {accent}; color: #ffffff; border: none; border-radius: 6px;
            padding: 10px 16px; font-weight: bold; font-size: 13px;
        }}
        QPushButton#primaryBtn:hover {{ background: #2563eb; }}
        QPushButton#deferBtn {{
            background: #1e293b; color: #cbd5e1; border: 1px solid #334155;
            border-radius: 6px; padding: 10px 14px; font-size: 12px;
        }}
        QPushButton#deferBtn:hover {{ background: #273549; }}
        """
    )

    layout = QVBoxLayout(dlg)
    layout.setContentsMargins(22, 20, 22, 18)
    layout.setSpacing(10)

    badge = QLabel(ps.heading)
    badge.setStyleSheet(f"font-size: 17px; font-weight: bold; color: {accent};")
    layout.addWidget(badge)

    sub = QLabel(ps.subtitle)
    sub.setWordWrap(True)
    sub.setStyleSheet("font-size: 13px; color: #e2e8f0;")
    layout.addWidget(sub)

    ver = QLabel(ps.version_line)
    ver.setStyleSheet(
        "background: #182030; border: 1px solid #263144; border-radius: 6px;"
        "padding: 7px 10px; font-weight: bold; font-size: 12px; color: #93c5fd;"
    )
    layout.addWidget(ver)

    if ps.changelog_lines:
        cl_title = QLabel("주요 변경 사항")
        cl_title.setStyleSheet("font-size: 12px; font-weight: bold; color: #94a3b8; margin-top: 4px;")
        layout.addWidget(cl_title)
        box = QTextEdit()
        box.setReadOnly(True)
        box.setFixedHeight(105)
        box.setPlainText("\n".join(ps.changelog_lines))
        layout.addWidget(box)

    choice = {"value": "exit" if ps.mandatory else "defer"}

    btn_row = QHBoxLayout()
    btn_row.setSpacing(8)
    primary = QPushButton(ps.primary_label)
    primary.setObjectName("primaryBtn")
    primary.clicked.connect(lambda: (choice.__setitem__("value", "update"), dlg.accept()))
    btn_row.addWidget(primary, 1)

    if not ps.mandatory and ps.defer_label:
        defer_btn = QPushButton(ps.defer_label)
        defer_btn.setObjectName("deferBtn")

        def _do_defer():
            increment_defer_count(product, target_ver)
            choice["value"] = "defer"
            dlg.reject()

        defer_btn.clicked.connect(_do_defer)
        btn_row.addWidget(defer_btn)

    layout.addLayout(btn_row)

    foot = QLabel(ps.footer_note)
    foot.setStyleSheet("font-size: 11px; color: #64748b;")
    foot.setAlignment(Qt.AlignmentFlag.AlignCenter)
    layout.addWidget(foot)

    dlg.exec()
    if choice["value"] == "defer" and not ps.mandatory:
        # Ensure closing with X button also counts as deferring once
        if load_defer_count(product, target_ver) == defer_count:
            increment_defer_count(product, target_ver)
    return choice["value"]


def show_tk_update_dialog(
    root: Any,
    *,
    product: str,
    app_name: str,
    current_version: str,
    release: dict[str, Any],
) -> str:
    """Show 3-stage update modal using tkinter. Returns 'update' | 'defer' | 'exit'."""
    import tkinter as tk

    target_ver = str(release.get("version") or "").strip()
    defer_count = load_defer_count(product, target_ver)
    ps = compute_update_prompt_state(app_name, current_version, release, defer_count)

    accent = "#ef4444" if ps.stage == 3 else ("#f59e0b" if ps.stage == 2 else "#3b82f6")
    dlg = tk.Toplevel(root)
    dlg.title(ps.title)
    dlg.configure(bg="#11161f")
    dlg.resizable(False, False)
    dlg.transient(root)
    dlg.grab_set()

    wrap = tk.Frame(dlg, bg="#11161f", padx=22, pady=18)
    wrap.pack(fill="both", expand=True)

    tk.Label(
        wrap, text=ps.heading, fg=accent, bg="#11161f",
        font=("Malgun Gothic", 14, "bold"), anchor="w",
    ).pack(fill="x", pady=(0, 6))

    tk.Label(
        wrap, text=ps.subtitle, fg="#e2e8f0", bg="#11161f",
        font=("Malgun Gothic", 10), justify="left", anchor="w", wraplength=396,
    ).pack(fill="x", pady=(0, 10))

    tk.Label(
        wrap, text=ps.version_line, fg="#93c5fd", bg="#182030",
        font=("Malgun Gothic", 9, "bold"), padx=10, pady=7, anchor="w",
    ).pack(fill="x", pady=(0, 10))

    if ps.changelog_lines:
        tk.Label(
            wrap, text="주요 변경 사항", fg="#94a3b8", bg="#11161f",
            font=("Malgun Gothic", 9, "bold"), anchor="w",
        ).pack(fill="x", pady=(0, 4))
        txt = tk.Text(
            wrap, height=5, width=48, bg="#0b0f16", fg="#cbd5e1",
            relief="flat", highlightthickness=1, highlightbackground="#253042",
            font=("Malgun Gothic", 9), padx=8, pady=6, wrap="word",
        )
        txt.insert("1.0", "\n".join(ps.changelog_lines))
        txt.configure(state="disabled")
        txt.pack(fill="x", pady=(0, 12))

    choice = {"value": "exit" if ps.mandatory else "defer"}
    btn_frame = tk.Frame(wrap, bg="#11161f")
    btn_frame.pack(fill="x", pady=(2, 8))

    def _on_update() -> None:
        choice["value"] = "update"
        dlg.destroy()

    def _on_defer() -> None:
        increment_defer_count(product, target_ver)
        choice["value"] = "defer"
        dlg.destroy()

    def _on_close() -> None:
        if ps.mandatory:
            choice["value"] = "exit"
            dlg.destroy()
        else:
            _on_defer()

    tk.Button(
        btn_frame, text=ps.primary_label, command=_on_update,
        bg=accent, fg="#ffffff", activebackground="#2563eb", activeforeground="#ffffff",
        relief="flat", font=("Malgun Gothic", 10, "bold"), padx=14, pady=8, cursor="hand2",
    ).pack(side="left", fill="x", expand=True)

    if not ps.mandatory and ps.defer_label:
        tk.Button(
            btn_frame, text=ps.defer_label, command=_on_defer,
            bg="#1e293b", fg="#cbd5e1", activebackground="#273549", activeforeground="#ffffff",
            relief="flat", font=("Malgun Gothic", 9), padx=12, pady=8, cursor="hand2",
        ).pack(side="left", padx=(8, 0))

    tk.Label(
        wrap, text=ps.footer_note, fg="#64748b", bg="#11161f",
        font=("Malgun Gothic", 8),
    ).pack(fill="x")

    dlg.protocol("WM_DELETE_WINDOW", _on_close)
    dlg.update_idletasks()
    w, h = dlg.winfo_reqwidth(), dlg.winfo_reqheight()
    sw, sh = dlg.winfo_screenwidth(), dlg.winfo_screenheight()
    dlg.geometry(f"{w}x{h}+{(sw - w) // 2}+{(sh - h) // 2}")
    root.wait_window(dlg)
    return choice["value"]
