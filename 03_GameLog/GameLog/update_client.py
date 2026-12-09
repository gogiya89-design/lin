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
import queue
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


def verify_upload_token(
    base_url: str,
    token: str,
    timeout_sec: float = 8.0,
) -> tuple[bool, int, str, dict[str, Any] | None]:
    """Verify upload token + IP/HWID blacklist against Worker `/api/ingest`.

    Returns `(ok, http_status, message, body)`.
    """
    tok = str(token or "").strip()
    if len(tok) < 24:
        return (
            False,
            0,
            "연동 토큰을 입력해 주세요. (홈페이지 [다운] 탭에서 24자 이상의 토큰을 복사하세요.)",
            None,
        )

    root = str(base_url or DEFAULT_HOMEPAGE_URL).strip().rstrip("/")
    url = f"{root}/api/ingest"
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {tok}",
        "X-Upload-Token": tok,
        "Accept": "application/json",
        "User-Agent": "CircusTokenGate/1.0",
        **get_device_headers(),
    }
    req = urllib.request.Request(url, data=b"{}", method="POST", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                body = json.loads(raw)
            except Exception:
                body = {}
            if isinstance(body, dict) and body.get("ok"):
                nick = str(body.get("nickname") or "승인 회원").strip()
                return True, int(getattr(resp, "status", 200)), f"인증 완료 ({nick})", body
            return False, int(getattr(resp, "status", 200)), "서버 인증 응답이 올바르지 않습니다.", None
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        err_msg = ""
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                err_msg = str(parsed.get("error") or "").strip()
        except Exception:
            pass
        if not err_msg:
            if exc.code == 401:
                err_msg = "유효하지 않은 토큰입니다. 홈페이지 [다운] 탭에서 토큰을 확인해 주세요."
            elif exc.code == 403:
                err_msg = "승인되지 않았거나 차단된 계정/기기입니다."
            else:
                err_msg = f"인증 서버 오류 (HTTP {exc.code})"
        return False, int(exc.code), err_msg, None
    except Exception:
        return (
            False,
            0,
            "홈페이지 서버에 연결할 수 없습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.",
            None,
        )


def ensure_qt_token_gate(
    parent: Any,
    *,
    base_url: str,
    initial_token: str = "",
    app_name: str = "서커스단",
    reason_message: str = "",
) -> str | None:
    """Require server-verified upload token via PySide6 dialog. Returns token or None."""
    import webbrowser
    from PySide6.QtCore import QObject, Qt, Signal
    from PySide6.QtWidgets import (
        QDialog,
        QHBoxLayout,
        QLabel,
        QLineEdit,
        QPushButton,
        QVBoxLayout,
    )

    class _GateSignals(QObject):
        done = Signal(bool, int, str, str)

    root_url = str(base_url or DEFAULT_HOMEPAGE_URL).strip().rstrip("/")
    init_tok = str(initial_token or "").strip()

    dlg = QDialog(parent)
    dlg.setWindowTitle(f"{app_name} — 회원 토큰 인증")
    dlg.setModal(True)
    dlg.setFixedWidth(460)
    dlg.setStyleSheet(
        """
        QDialog { background: #11161f; color: #f1f5f9; border: 1px solid #263144; }
        QLabel { color: #e2e8f0; }
        QLineEdit {
            background: #0b0f16; color: #f8fafc; border: 1px solid #334155;
            border-radius: 6px; padding: 8px 10px; font-size: 13px;
        }
        QLineEdit:focus { border-color: #3b82f6; }
        QPushButton#primaryBtn {
            background: #2563eb; color: #ffffff; border: none; border-radius: 6px;
            padding: 9px 14px; font-weight: bold; font-size: 13px;
        }
        QPushButton#primaryBtn:hover { background: #1d4ed8; }
        QPushButton#primaryBtn:disabled { background: #334155; color: #94a3b8; }
        QPushButton#secondaryBtn {
            background: #1e293b; color: #cbd5e1; border: 1px solid #334155;
            border-radius: 6px; padding: 9px 12px; font-size: 12px;
        }
        QPushButton#secondaryBtn:hover { background: #273549; }
        """
    )

    layout = QVBoxLayout(dlg)
    layout.setContentsMargins(22, 20, 22, 18)
    layout.setSpacing(10)

    heading = QLabel("회원 인증 필요")
    heading.setStyleSheet("font-size: 17px; font-weight: bold; color: #60a5fa;")
    layout.addWidget(heading)

    desc = QLabel(
        "승인된 서커스단 회원만 프로그램을 실행할 수 있습니다.\n"
        "홈페이지 [다운] 탭의 'PC 통합 프로그램 연동 토큰'을 복사해 입력해 주세요."
    )
    desc.setWordWrap(True)
    desc.setStyleSheet("font-size: 12px; color: #cbd5e1;")
    layout.addWidget(desc)

    inp_row = QHBoxLayout()
    inp_row.setSpacing(6)
    token_edit = QLineEdit(init_tok)
    token_edit.setEchoMode(QLineEdit.EchoMode.Password)
    token_edit.setPlaceholderText("홈페이지 [다운] 탭 연동 토큰 입력")
    toggle_btn = QPushButton("보기")
    toggle_btn.setObjectName("secondaryBtn")
    toggle_btn.setFixedWidth(60)
    inp_row.addWidget(token_edit, 1)
    inp_row.addWidget(toggle_btn)
    layout.addLayout(inp_row)

    status_lbl = QLabel(reason_message or "")
    status_lbl.setWordWrap(True)
    status_lbl.setStyleSheet(
        "font-size: 12px; color: #f87171;" if reason_message else "font-size: 12px; color: #94a3b8;"
    )
    layout.addWidget(status_lbl)

    btn_row = QHBoxLayout()
    btn_row.setSpacing(8)
    verify_btn = QPushButton("인증 후 시작")
    verify_btn.setObjectName("primaryBtn")
    open_web_btn = QPushButton("홈페이지 열기")
    open_web_btn.setObjectName("secondaryBtn")
    exit_btn = QPushButton("종료")
    exit_btn.setObjectName("secondaryBtn")
    btn_row.addWidget(verify_btn, 1)
    btn_row.addWidget(open_web_btn)
    btn_row.addWidget(exit_btn)
    layout.addLayout(btn_row)

    sigs = _GateSignals()
    dlg._gate_sigs = sigs
    result = {"token": None, "busy": False}

    def _toggle_echo():
        if token_edit.echoMode() == QLineEdit.EchoMode.Password:
            token_edit.setEchoMode(QLineEdit.EchoMode.Normal)
            toggle_btn.setText("숨김")
        else:
            token_edit.setEchoMode(QLineEdit.EchoMode.Password)
            toggle_btn.setText("보기")

    def _set_busy(busy: bool, msg: str = "", color: str = "#94a3b8"):
        result["busy"] = busy
        verify_btn.setEnabled(not busy)
        token_edit.setEnabled(not busy)
        verify_btn.setText("인증 확인 중..." if busy else "인증 후 시작")
        if msg:
            status_lbl.setStyleSheet(f"font-size: 12px; color: {color};")
            status_lbl.setText(msg)

    def _on_done(ok: bool, _code: int, msg: str, tok: str):
        if ok:
            result["token"] = tok
            _set_busy(False, msg, "#4ade80")
            dlg.accept()
        else:
            _set_busy(False, msg, "#f87171")

    def _start_verify():
        if result["busy"]:
            return
        tok = token_edit.text().strip()
        if len(tok) < 24:
            _set_busy(False, "연동 토큰을 입력해 주세요. (24자 이상)", "#f87171")
            return
        _set_busy(True, "서버에서 회원 및 기기 권한을 확인 중입니다...", "#93c5fd")

        def _bg():
            try:
                ok, code, msg, _body = verify_upload_token(root_url, tok)
            except Exception as exc:
                ok, code, msg = False, 0, f"인증 확인 중 오류가 발생했습니다: {exc}"
            sigs.done.emit(ok, code, msg, tok)

        threading.Thread(target=_bg, daemon=True).start()

    sigs.done.connect(_on_done)
    toggle_btn.clicked.connect(_toggle_echo)
    verify_btn.clicked.connect(_start_verify)
    token_edit.returnPressed.connect(_start_verify)
    open_web_btn.clicked.connect(lambda: webbrowser.open(root_url))
    exit_btn.clicked.connect(dlg.reject)

    # 저장된 토큰이 있고 강제 재입력 사유가 없으면 자동 검증부터 시도한다.
    if len(init_tok) >= 24 and not reason_message:
        _start_verify()

    dlg.exec()
    return result["token"]


def ensure_tk_token_gate(
    root: Any,
    *,
    base_url: str,
    initial_token: str = "",
    app_name: str = "LinMonitor",
    reason_message: str = "",
) -> str | None:
    """Require server-verified upload token via Tkinter dialog. Returns token or None."""
    import tkinter as tk
    import webbrowser

    root_url = str(base_url or DEFAULT_HOMEPAGE_URL).strip().rstrip("/")
    init_tok = str(initial_token or "").strip()

    dlg = tk.Toplevel(root)
    dlg.title(f"{app_name} — 회원 토큰 인증")
    dlg.configure(bg="#11161f")
    dlg.resizable(False, False)
    dlg.attributes("-topmost", True)

    wrap = tk.Frame(dlg, bg="#11161f", padx=22, pady=18)
    wrap.pack(fill="both", expand=True)

    tk.Label(
        wrap, text="회원 인증 필요", fg="#60a5fa", bg="#11161f",
        font=("Malgun Gothic", 14, "bold"), anchor="w",
    ).pack(fill="x", pady=(0, 6))

    tk.Label(
        wrap,
        text="승인된 서커스단 회원만 프로그램을 실행할 수 있습니다.\n홈페이지 [다운] 탭의 'PC 통합 프로그램 연동 토큰'을 복사해 입력해 주세요.",
        fg="#cbd5e1", bg="#11161f", font=("Malgun Gothic", 9),
        justify="left", anchor="w", wraplength=410,
    ).pack(fill="x", pady=(0, 10))

    inp_row = tk.Frame(wrap, bg="#11161f")
    inp_row.pack(fill="x", pady=(0, 6))

    tok_var = tk.StringVar(value=init_tok)
    entry = tk.Entry(
        inp_row, textvariable=tok_var, show="*", width=42,
        bg="#0b0f16", fg="#f8fafc", insertbackground="#f8fafc",
        relief="flat", highlightthickness=1, highlightbackground="#334155",
        font=("Consolas", 10),
    )
    entry.pack(side="left", fill="x", expand=True, ipady=6)

    shown = {"val": False}

    def _toggle_show():
        shown["val"] = not shown["val"]
        entry.configure(show="" if shown["val"] else "*")
        show_btn.configure(text="숨김" if shown["val"] else "보기")

    show_btn = tk.Button(
        inp_row, text="보기", command=_toggle_show,
        bg="#1e293b", fg="#cbd5e1", relief="flat", font=("Malgun Gothic", 9),
        padx=10, pady=4, cursor="hand2",
    )
    show_btn.pack(side="left", padx=(6, 0))

    status_lbl = tk.Label(
        wrap, text=reason_message or "",
        fg="#f87171" if reason_message else "#94a3b8",
        bg="#11161f", font=("Malgun Gothic", 9),
        justify="left", anchor="w", wraplength=410,
    )
    status_lbl.pack(fill="x", pady=(2, 10))

    btn_row = tk.Frame(wrap, bg="#11161f")
    btn_row.pack(fill="x")

    result: dict[str, Any] = {"token": None, "busy": False, "closed": False}
    result_q: queue.Queue[tuple[bool, str, str]] = queue.Queue()

    def _set_busy(busy: bool, msg: str = "", color: str = "#94a3b8"):
        if result["closed"]:
            return
        result["busy"] = busy
        verify_btn.configure(
            state=("disabled" if busy else "normal"),
            text=("인증 확인 중..." if busy else "인증 후 시작"),
        )
        entry.configure(state=("disabled" if busy else "normal"))
        if msg:
            status_lbl.configure(text=msg, fg=color)

    def _on_done(ok: bool, msg: str, tok: str):
        if result["closed"]:
            return
        if ok:
            result["token"] = tok
            result["closed"] = True
            dlg.destroy()
        else:
            _set_busy(False, msg, "#f87171")

    def _poll_queue():
        if result["closed"]:
            return
        try:
            while True:
                ok, msg, tok = result_q.get_nowait()
                _on_done(ok, msg, tok)
                if result["closed"]:
                    return
        except queue.Empty:
            pass
        try:
            if dlg.winfo_exists():
                dlg.after(80, _poll_queue)
        except Exception:
            pass

    def _start_verify(_event=None):
        if result["busy"] or result["closed"]:
            return
        tok = tok_var.get().strip()
        if len(tok) < 24:
            _set_busy(False, "연동 토큰을 입력해 주세요. (24자 이상)", "#f87171")
            return
        _set_busy(True, "서버에서 회원 및 기기 권한을 확인 중입니다...", "#93c5fd")

        def _bg():
            try:
                ok, _code, msg, _body = verify_upload_token(root_url, tok)
            except Exception as exc:
                ok, msg = False, f"인증 확인 중 오류가 발생했습니다: {exc}"
            result_q.put((ok, msg, tok))

        threading.Thread(target=_bg, daemon=True).start()

    def _on_exit():
        result["token"] = None
        result["closed"] = True
        dlg.destroy()

    verify_btn = tk.Button(
        btn_row, text="인증 후 시작", command=_start_verify,
        bg="#2563eb", fg="#ffffff", activebackground="#1d4ed8", activeforeground="#ffffff",
        relief="flat", font=("Malgun Gothic", 10, "bold"), padx=14, pady=7, cursor="hand2",
    )
    verify_btn.pack(side="left", fill="x", expand=True)

    tk.Button(
        btn_row, text="홈페이지 열기", command=lambda: webbrowser.open(root_url),
        bg="#1e293b", fg="#cbd5e1", relief="flat", font=("Malgun Gothic", 9),
        padx=10, pady=7, cursor="hand2",
    ).pack(side="left", padx=(6, 0))

    tk.Button(
        btn_row, text="종료", command=_on_exit,
        bg="#1e293b", fg="#cbd5e1", relief="flat", font=("Malgun Gothic", 9),
        padx=10, pady=7, cursor="hand2",
    ).pack(side="left", padx=(6, 0))

    entry.bind("<Return>", _start_verify)
    dlg.protocol("WM_DELETE_WINDOW", _on_exit)
    dlg.update_idletasks()
    w = max(450, dlg.winfo_reqwidth())
    h = max(210, dlg.winfo_reqheight())
    sw, sh = dlg.winfo_screenwidth(), dlg.winfo_screenheight()
    dlg.geometry(f"{w}x{h}+{(sw - w) // 2}+{(sh - h) // 2}")
    dlg.deiconify()
    dlg.lift()
    try:
        dlg.grab_set()
    except Exception:
        pass
    try:
        entry.focus_set()
    except Exception:
        pass

    dlg.after(80, _poll_queue)
    if len(init_tok) >= 24 and not reason_message:
        dlg.after(120, _start_verify)

    root.wait_window(dlg)
    return result["token"]

