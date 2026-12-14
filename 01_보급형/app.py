# -*- coding: utf-8 -*-
"""서커스단장의 뇌.

화면의 버프 타이머는 수집과 분리되어 있다.
계정 로그인만 그 계정의 PlayNC 수집기를 켜고, 기록열람은 홈페이지를 연다.
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading
import traceback
import webbrowser
from pathlib import Path

from core.paths import (
    get_app_root,
    get_local_data_dir,
    is_frozen_binary,
    resolve_self_executable,
    run_embedded_worker,
)

APP_VERSION = "1.0.1"

if __name__ == "__main__" and "--worker" in sys.argv:
    run_embedded_worker()
    sys.exit(0)

from PySide6.QtCore import QObject, QTimer, Signal
from PySide6.QtGui import QFont
from PySide6.QtWidgets import QApplication, QMessageBox

from circus_brain_ui import MainWindow
from core.accounts import AccountWorkerManager, classify_account_state
from core.config import StandardConfig
from core.sync import HomepageSyncService, format_account_summary


def _import_update_client():
    try:
        import update_client
        return update_client
    except Exception:
        gamelog_dir = get_app_root().parent / "03_GameLog" / "GameLog"
        if gamelog_dir.is_dir() and str(gamelog_dir) not in sys.path:
            sys.path.insert(0, str(gamelog_dir))
        try:
            import update_client
            return update_client
        except Exception:
            return None


def _ui_log_path() -> Path:
    log_dir = get_local_data_dir() / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    return log_dir / "ui.log"


def _write_ui_log(text: str):
    try:
        with _ui_log_path().open("a", encoding="utf-8") as f:
            f.write(text.rstrip() + "\n")
    except Exception:
        pass


def _is_running_inside_temp_archive(target_path: Path) -> bool:
    low = str(target_path).lower().replace("/", "\\")
    return any(tok in low for tok in ("\\appdata\\local\\temp\\temp", "\\temp\\rar$", "\\temp\\7z", "\\temp\\wz"))


def _get_windows_desktop_dir() -> Path | None:
    if os.name != "nt":
        return None
    try:
        import win32com.client  # type: ignore
        shell = win32com.client.Dispatch("WScript.Shell")
        desk = str(shell.SpecialFolders("Desktop") or "").strip()
        if desk:
            return Path(desk)
    except Exception:
        pass
    try:
        out = subprocess.check_output(
            ["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command",
             "[Environment]::GetFolderPath('Desktop')"],
            stderr=subprocess.DEVNULL,
            timeout=4.0,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).decode("utf-8", errors="ignore").strip()
        if out:
            return Path(out)
    except Exception:
        pass
    cand = Path.home() / "Desktop"
    return cand if cand.exists() else None


def _create_windows_desktop_shortcut(shortcut_name: str, target: Path, workdir: Path, desc: str) -> tuple[bool, str]:
    if os.name != "nt":
        return False, "Windows에서만 지원됩니다."
    desktop = _get_windows_desktop_dir()
    if not desktop:
        return False, "바탕화면 폴더를 찾을 수 없습니다."
    lnk_path = desktop / f"{shortcut_name}.lnk"
    try:
        import win32com.client  # type: ignore
        shell = win32com.client.Dispatch("WScript.Shell")
        sc = shell.CreateShortcut(str(lnk_path))
        sc.TargetPath = str(target)
        sc.WorkingDirectory = str(workdir)
        sc.Description = desc
        if target.suffix.lower() == ".exe":
            sc.IconLocation = f"{target},0"
        sc.save()
        return lnk_path.exists(), str(lnk_path)
    except Exception:
        pass
    try:
        env = dict(os.environ)
        env["LNK_PATH"] = str(lnk_path)
        env["LNK_TARGET"] = str(target)
        env["LNK_WORKDIR"] = str(workdir)
        env["LNK_DESC"] = desc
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
            check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return lnk_path.exists(), str(lnk_path)
    except Exception as exc:
        return False, str(exc)


class UiSignals(QObject):
    accounts = Signal()
    sync = Signal(str, str)
    account_note = Signal(int, str, bool)
    update_found = Signal(object)
    auth_revoked = Signal(str)
    token_check_done = Signal(bool, int, str, str)


class AppController:
    def __init__(self, win: MainWindow, cfg: StandardConfig):
        self.win = win
        self.cfg = cfg
        self._auth_lock_active = False
        self._last_verified_token = str(cfg.get("homepage_upload_token") or "").strip()
        self.signals = UiSignals()
        self.signals.accounts.connect(self.refresh_accounts)
        self.signals.sync.connect(self._show_sync)
        self.signals.account_note.connect(self._account_note)
        self.signals.update_found.connect(self._handle_update_release)
        self.signals.auth_revoked.connect(self._handle_auth_revoked)
        self.signals.token_check_done.connect(self._on_token_check_done)

        self.accounts = AccountWorkerManager(on_update=self.signals.accounts.emit)
        self.sync_svc = HomepageSyncService(
            cfg,
            on_status=lambda text, fg, running: self.signals.sync.emit(text, fg),
            on_auth_revoked=lambda _code, msg: self.signals.auth_revoked.emit(str(msg or "인증이 만료되었거나 차단되었습니다.")),
        )
        self.win.prefs_hook = self.persist
        self.win.close_guard = self.close_guard
        self.win.backend_login = self.on_login
        self.win.backend_records = self.on_records
        self.win.backend_save_token = self.on_save_token
        self.win.backend_sync = self.on_sync
        self.win.backend_autosync = self.on_autosync

        self.accounts.start_polling()
        self.sync_svc.start()
        self._startup_notes()
        if os.name == "nt":
            QTimer.singleShot(500, self._maybe_prompt_desktop_shortcut)
        QTimer.singleShot(1200, self._start_update_check)

    def _handle_auth_revoked(self, reason: str):
        if self._auth_lock_active:
            return
        self._auth_lock_active = True
        app = QApplication.instance()
        prev_quit_last = app.quitOnLastWindowClosed() if app is not None else True
        if app is not None:
            app.setQuitOnLastWindowClosed(False)
        try:
            try:
                self.win.buff_timer.stop()
            except Exception:
                pass
            try:
                self.sync_svc.stop()
            except Exception:
                pass
            try:
                self.accounts.shutdown_all(graceful=True, stop_workers=True)
            except Exception:
                pass
            self.win.hide()

            uc = _import_update_client()
            if uc is None:
                QMessageBox.critical(None, "인증 오류", "인증 모듈을 불러올 수 없어 프로그램을 종료합니다.")
                if app is not None:
                    app.quit()
                return

            base_url = self.sync_svc.get_homepage_url() or uc.DEFAULT_HOMEPAGE_URL
            new_tok = uc.ensure_qt_token_gate(
                None,
                base_url=base_url,
                initial_token=str(self.cfg.get("homepage_upload_token") or "").strip(),
                app_name="서커스단 보급형",
                reason_message=reason or "회원 인증이 만료되었거나 차단되었습니다. 다시 인증해 주세요.",
            )
            if not new_tok:
                if app is not None:
                    app.quit()
                return

            self._last_verified_token = new_tok
            self.cfg.set("homepage_upload_token", new_tok)
            self.cfg.save()
            self.win.token.setText(new_tok)
            self.win.set_sync_status("토큰 재인증 완료", "#198754")
            self.accounts.start_polling()
            self.sync_svc.start()
            self.win.show()
        finally:
            if app is not None:
                app.setQuitOnLastWindowClosed(prev_quit_last)
            self._auth_lock_active = False

    def _start_update_check(self):
        uc = _import_update_client()
        if uc is None:
            return
        install_dir = resolve_self_executable(("CircusStandard.exe",)).parent if is_frozen_binary() else get_app_root()
        uc.apply_pending_updater_swap(install_dir)
        token = str(self.cfg.get("homepage_upload_token") or "").strip()
        if not token:
            return
        base_url = self.sync_svc.get_homepage_url() or uc.DEFAULT_HOMEPAGE_URL

        def _bg():
            rel = uc.fetch_latest_release(base_url, token, "standard", APP_VERSION)
            if rel:
                self.signals.update_found.emit(rel)

        threading.Thread(target=_bg, daemon=True).start()

    def _handle_update_release(self, release):
        uc = _import_update_client()
        if uc is None or not isinstance(release, dict):
            return
        action = uc.show_qt_update_dialog(
            self.win,
            product="standard",
            app_name="서커스단 보급형",
            current_version=APP_VERSION,
            release=release,
        )
        if action == "update":
            self_exe = resolve_self_executable(("CircusStandard.exe",)) if is_frozen_binary() else (get_app_root() / "app.py")
            install_dir = self_exe.parent if is_frozen_binary() else get_app_root()
            target_exe = self_exe
            token = str(self.cfg.get("homepage_upload_token") or "").strip()
            ok, err = uc.launch_updater(
                product="standard",
                app_name="서커스단 보급형",
                install_dir=install_dir,
                target_exe=target_exe,
                release=release,
                token=token,
            )
            if not ok:
                QMessageBox.warning(self.win, "업데이트 실행 실패", err)
                return
            self._shutdown(stop_workers=True)
            app = QApplication.instance()
            if app is not None:
                app.quit()
        elif action == "exit":
            self._shutdown(stop_workers=False)
            app = QApplication.instance()
            if app is not None:
                app.quit()

    def persist(self):
        win = self.win
        self.cfg.set("buff_minutes", int(win.minutes.value()))
        self.cfg.set("buff_alarm", not win.shield.muted)
        self.cfg.set("dark", bool(win.dark))
        self.cfg.set("homepage_auto_sync", bool(win.chk_auto.isChecked()))
        tok_txt = win.token.text().strip()
        if len(tok_txt) >= 24:
            self.cfg.set("homepage_upload_token", tok_txt)
        elif self._last_verified_token:
            self.cfg.set("homepage_upload_token", self._last_verified_token)
        if hasattr(win, "slot1_label") and hasattr(win, "slot2_label"):
            self.cfg.set("homepage_slot1_label", win.slot1_label.currentText().strip() or "계정1")
            self.cfg.set("homepage_slot2_label", win.slot2_label.currentText().strip() or "계정2")
        self.cfg.set("open_dashboard_on_start", False)
        self.cfg.save()

    def _startup_notes(self):
        notes = []
        try:
            import playwright  # noqa: F401
        except Exception:
            notes.append("playwright 미설치 · install.bat 실행")
        try:
            import psutil  # noqa: F401
        except Exception:
            notes.append("psutil 미설치 · 창 숨김이 안 될 수 있음")
        try:
            data = get_local_data_dir()
            data.mkdir(parents=True, exist_ok=True)
            probe = data / ".write_test"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink()
        except Exception as exc:
            notes.append(f"데이터 폴더 쓰기 실패: {exc}")
        if notes:
            text = " · ".join(notes)
            self.win.set_sync_status(text, "#d44c60")
            self.win.say(text, 8000)
            _write_ui_log(text)
        elif self.cfg.get("homepage_upload_token"):
            self.win.set_sync_status("저장된 토큰을 불러왔습니다.")

    def _maybe_prompt_desktop_shortcut(self):
        if os.name != "nt":
            return
        if is_frozen_binary():
            target = resolve_self_executable(("CircusStandard.exe",))
            workdir = target.parent
        else:
            workdir = get_app_root()
            bat = workdir / "run.bat"
            target = bat if bat.exists() else resolve_self_executable()

        if _is_running_inside_temp_archive(target):
            QMessageBox.warning(
                self.win,
                "압축 해제 필요",
                "ZIP 압축 창 안에서 바로 실행된 것으로 보입니다.\n"
                "반드시 새 폴더에 압축을 완전히 푼 뒤 실행해 주세요.",
            )
            return

        if self.cfg.get("shortcut_prompted"):
            return
        shortcut_name = "린클 서커스단 보급형"
        desktop = _get_windows_desktop_dir()
        if desktop and (desktop / f"{shortcut_name}.lnk").exists():
            self.cfg.set("shortcut_prompted", True)
            self.cfg.save()
            return

        reply = QMessageBox.question(
            self.win,
            "바탕화면 바로가기",
            "바탕화면에 바로가기를 만들까요?\n\n"
            "(실행 파일만 따로 빼면 오류가 나므로 바로가기를 권장합니다.\n"
            "이 안내는 처음 한 번만 표시됩니다.)",
            QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
            QMessageBox.StandardButton.Yes,
        )
        self.cfg.set("shortcut_prompted", True)
        self.cfg.save()
        if reply == QMessageBox.StandardButton.Yes:
            ok, info = _create_windows_desktop_shortcut(
                shortcut_name, target, workdir, "린클 서커스단 보급형 수집기"
            )
            if ok:
                self.win.say("바탕화면 바로가기를 만들었습니다.")
            else:
                _write_ui_log(f"shortcut failed: {info}")
                self.win.say("바로가기 생성에 실패했습니다. (직접 우클릭 → 바로 가기 만들기)")

    def _show_sync(self, text, color):
        self.win.set_sync_status(text, color or None)
        duration = 15000 if str(text or "").startswith("🔔") else 6000
        self.win.say(text, duration)

    def _account_note(self, n, text, is_error=False):
        if not text:
            return
        card = self.win.cards[n - 1]
        card.push_event(text)
        self.win.say(text.splitlines()[0], 7000)
        if is_error:
            _write_ui_log(f"account {n} worker error: {text}")
            QMessageBox.warning(self.win, f"계정 {n} 수집기 실행 오류", text)

    def refresh_accounts(self):
        for key in ("1", "2"):
            snap = self.accounts.get_snapshot(key)
            starting = key in self.accounts.starting or self.accounts.is_worker_running(key)
            code, badge, color = classify_account_state(
                snap.get("health"), snap.get("status"), is_starting=starting and not snap.get("health")
            )
            if snap.get("health"):
                pass
            elif starting and code == "stopped":
                code, badge, color = ("starting", "◐ 수집기 시작 중...", "#b07820")
            card = self.win.cards[int(key) - 1]
            card.set_running(code != "stopped")
            card.set_status(badge, color)
            if card.last_code != code:
                card.last_code = code
                card.push_event(badge)
            err = str((snap.get("status") or {}).get("error") or "").strip()
            if err and err != card.last_err:
                card.last_err = err
                card.push_event(err)
            elif not err:
                card.last_err = ""
            if snap.get("analytics"):
                analytics_obj = snap.get("analytics") or {}
                lat = analytics_obj.get("latest") or {}
                cs = analytics_obj.get("character_summary") or {}
                cur_cname = str(lat.get("character_name") or cs.get("character_name") or "").strip()
                cur_csrv = str(lat.get("server_name") or cs.get("server_name") or "").strip()
                cur_ckey = str(lat.get("character_key") or f"{cur_csrv}:{cur_cname}").strip()
                prev_ckey = getattr(card, "last_char_key", "")
                prev_cname = getattr(card, "last_char_name", "")
                if cur_cname and not HomepageSyncService._is_placeholder_character_name(cur_cname):
                    if prev_ckey and cur_ckey != prev_ckey and prev_cname:
                        card.push_event(f"🔄 캐릭터 전환 감지: {prev_cname} → {cur_cname}")
                    card.last_char_key = cur_ckey
                    card.last_char_name = cur_cname
                    if not getattr(self.sync_svc, "_session_char_synced", False) and hasattr(self.sync_svc, "request_initial_sync"):
                        self.sync_svc.request_initial_sync()
                try:
                    summary = format_account_summary(analytics_obj).replace("\n", " · ")
                except Exception:
                    summary = ""
                if summary and summary != card.last_summary:
                    card.last_summary = summary
                    card.push_event(summary)

    def on_login(self, n):
        key = str(n)
        card = self.win.cards[n - 1]
        snap = self.accounts.get_snapshot(key)
        alive = bool(snap.get("health")) or self.accounts.is_worker_running(key) or key in self.accounts.starting
        if not alive:
            card.set_running(True)
            card.set_status("◐ 수집기 시작 중...", "#b07820")
            card.push_event("Chrome/Edge 실행 · PlayNC 로그인 대기")
            self.accounts.start_account(
                key,
                open_dashboard=False,
                on_done=lambda err, n=n: self.signals.account_note.emit(n, err or "", bool(err)),
            )
            return
        card.push_event("계정 중지")
        threading.Thread(target=self.accounts.shutdown_account, args=(key,), daemon=True).start()

    def on_records(self, _n):
        url = self.sync_svc.get_homepage_url() or "https://lin.pierrot.workers.dev"
        webbrowser.open(url)
        self.win.say("홈페이지를 열었습니다.")

    def on_save_token(self):
        token = self.win.token.text().strip()
        if len(token) < 24:
            if self._last_verified_token:
                self.win.token.setText(self._last_verified_token)
            self.win.set_sync_status("토큰이 짧아 기존 인증 토큰을 유지했습니다. (24자 이상)", "#d44c60")
            self.win.say("토큰이 너무 짧습니다.")
            return
        uc = _import_update_client()
        if uc is None:
            self.win.set_sync_status("인증 모듈을 불러올 수 없습니다.", "#d44c60")
            return
        self.win.set_sync_status("토큰 확인 중...")
        base_url = self.sync_svc.get_homepage_url() or uc.DEFAULT_HOMEPAGE_URL

        def work():
            ok, code, msg, _body = uc.verify_upload_token(base_url, token)
            self.signals.token_check_done.emit(ok, code, msg, token)

        threading.Thread(target=work, daemon=True).start()

    def _on_token_check_done(self, ok: bool, code: int, msg: str, token: str):
        if ok:
            self._last_verified_token = token
            self.cfg.set("homepage_upload_token", token)
            self.cfg.save()
            self.win.set_sync_status(f"연결됨 · {msg}", "#198754")
            self.win.say("새 연동 토큰이 확인되었습니다.")
            return
        if code == 403:
            self._handle_auth_revoked(msg)
            return
        if self._last_verified_token:
            self.win.token.setText(self._last_verified_token)
        self.win.set_sync_status(f"연결 실패 · {msg}", "#d44c60")
        self.win.say(msg, 6000)

    def on_sync(self):
        self.persist()
        self.win.set_sync_status("동기화 요청...")
        self.sync_svc.sync_async()

    def on_autosync(self, on):
        self.cfg.set("homepage_auto_sync", bool(on))
        self.cfg.save()
        self.win.say("자동 sync (원격 주기 적용) 켜짐" if on else "자동 sync 꺼짐")

    def close_guard(self):
        self.persist()
        running = []
        for key in ("1", "2"):
            snap = self.accounts.get_snapshot(key)
            if snap.get("health") or self.accounts.is_worker_running(key) or key in self.accounts.starting:
                running.append(key)
        if running:
            box = QMessageBox(self.win)
            box.setWindowTitle("종료")
            box.setText("수집 중인 계정이 있습니다.\n수집기도 같이 종료할까요?")
            stop_btn = box.addButton("수집까지 종료", QMessageBox.ButtonRole.AcceptRole)
            keep_btn = box.addButton("수집은 유지", QMessageBox.ButtonRole.ActionRole)
            cancel_btn = box.addButton("취소", QMessageBox.ButtonRole.RejectRole)
            box.setDefaultButton(cancel_btn)
            box.exec()
            chosen = box.clickedButton()
            if chosen is cancel_btn or chosen is None:
                return False
            self._shutdown(stop_workers=chosen is stop_btn)
            return True
        self._shutdown(stop_workers=False)
        return True

    def _shutdown(self, stop_workers):
        try:
            self.sync_svc.stop()
        except Exception:
            pass
        if stop_workers:
            self.accounts.shutdown_all(graceful=True, stop_workers=True)
        else:
            self.accounts.stop_polling()


def main():
    def hook(exc_type, exc, tb):
        text = "".join(traceback.format_exception(exc_type, exc, tb))
        _write_ui_log(text)
        sys.__excepthook__(exc_type, exc, tb)

    sys.excepthook = hook
    app = QApplication(sys.argv)
    app.setStyle("Fusion")
    font = QFont("Malgun Gothic")
    font.setPixelSize(13)
    app.setFont(font)

    cfg = StandardConfig()
    uc = _import_update_client()
    if uc is None:
        QMessageBox.critical(None, "오류", "인증 모듈(update_client)을 불러올 수 없어 프로그램을 종료합니다.")
        sys.exit(1)

    base_url = str(cfg.get("homepage_url") or uc.DEFAULT_HOMEPAGE_URL).strip() or uc.DEFAULT_HOMEPAGE_URL
    verified_tok = uc.ensure_qt_token_gate(
        None,
        base_url=base_url,
        initial_token=str(cfg.get("homepage_upload_token") or "").strip(),
        app_name="서커스단 보급형",
    )
    if not verified_tok:
        sys.exit(0)

    cfg.set("homepage_upload_token", verified_tok)
    cfg.save()

    win = MainWindow(cfg.data)
    AppController(win, cfg)
    win.show()
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
