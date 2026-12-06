# -*- coding: utf-8 -*-
"""서커스단장의 뇌.

화면의 버프 타이머는 수집과 분리되어 있다.
계정 로그인만 그 계정의 PlayNC 수집기를 켜고, 기록열람은 홈페이지를 연다.
"""
from __future__ import annotations

import sys
import threading
import traceback
import webbrowser
from pathlib import Path

from PySide6.QtCore import QObject, Signal
from PySide6.QtGui import QFont
from PySide6.QtWidgets import QApplication, QMessageBox

from circus_brain_ui import MainWindow
from core.accounts import AccountWorkerManager, classify_account_state
from core.config import StandardConfig
from core.paths import get_local_data_dir, run_embedded_worker
from core.sync import HomepageSyncService, format_account_summary


if __name__ == "__main__" and "--worker" in sys.argv:
    run_embedded_worker()
    sys.exit(0)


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


class UiSignals(QObject):
    accounts = Signal()
    sync = Signal(str, str)
    account_note = Signal(int, str)


class AppController:
    def __init__(self, win: MainWindow, cfg: StandardConfig):
        self.win = win
        self.cfg = cfg
        self.signals = UiSignals()
        self.signals.accounts.connect(self.refresh_accounts)
        self.signals.sync.connect(self._show_sync)
        self.signals.account_note.connect(self._account_note)

        self.accounts = AccountWorkerManager(on_update=self.signals.accounts.emit)
        self.sync_svc = HomepageSyncService(
            cfg,
            on_status=lambda text, fg, running: self.signals.sync.emit(text, fg),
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

    def persist(self):
        win = self.win
        self.cfg.set("buff_minutes", int(win.minutes.value()))
        self.cfg.set("buff_alarm", not win.shield.muted)
        self.cfg.set("dark", bool(win.dark))
        self.cfg.set("homepage_auto_sync", bool(win.chk_auto.isChecked()))
        self.cfg.set("homepage_upload_token", win.token.text().strip())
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

    def _show_sync(self, text, color):
        self.win.set_sync_status(text, color or None)
        self.win.say(text, 6000)

    def _account_note(self, n, text):
        if not text:
            return
        card = self.win.cards[n - 1]
        card.push_event(text)
        self.win.say(text.splitlines()[0], 7000)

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
                try:
                    summary = format_account_summary(snap.get("analytics")).replace("\n", " · ")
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
            card.push_event("Chrome 실행 · PlayNC 로그인 대기")
            self.accounts.start_account(
                key,
                open_dashboard=False,
                on_done=lambda err, n=n: self.signals.account_note.emit(n, err or ""),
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
        self.cfg.set("homepage_upload_token", token)
        self.cfg.save()
        if len(token) < 24:
            self.win.set_sync_status("토큰이 짧습니다. 24자 이상이어야 합니다.", "#d44c60")
            self.win.say("토큰이 너무 짧습니다.")
            return
        self.win.set_sync_status("토큰 확인 중...")

        def work():
            ok, msg = self.sync_svc.verify_token(token)
            color = "#198754" if ok else "#d44c60"
            prefix = "연결됨 · " if ok else "연결 실패 · "
            self.signals.sync.emit(prefix + msg, color)

        threading.Thread(target=work, daemon=True).start()

    def on_sync(self):
        self.persist()
        self.win.set_sync_status("동기화 요청...")
        self.sync_svc.sync_async()

    def on_autosync(self, on):
        self.cfg.set("homepage_auto_sync", bool(on))
        self.cfg.save()
        self.win.say("30분마다 자동 sync 켜짐" if on else "자동 sync 꺼짐")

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
            self.accounts.shutdown_all(graceful=True)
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
    win = MainWindow(cfg.data)
    AppController(win, cfg)
    win.show()
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
