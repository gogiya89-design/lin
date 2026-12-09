# -*- coding: utf-8 -*-
"""서커스단장의 뇌 · 화면.

상단 시작/방패는 버프 알람이다. 수집과 홈페이지 연동은 app.py 가 붙인다.
"""
import threading
from datetime import datetime

from PySide6.QtCore import QPointF, QRectF, Qt, QTimer, Signal
from PySide6.QtGui import QColor, QFont, QLinearGradient, QPainter, QPainterPath, QPalette, QPen
from PySide6.QtWidgets import (
    QAbstractSpinBox,
    QApplication,
    QCheckBox,
    QComboBox,
    QFrame,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QMainWindow,
    QPlainTextEdit,
    QPushButton,
    QSpinBox,
    QVBoxLayout,
    QWidget,
)

DARK = dict(
    bg="#111c2b", panel="#18283b", line="#344b65", text="#e7edf5", muted="#aebdd0",
    field="#0d1927", button="#26394f", accent="#2586e8", ok="#65d69a",
    blue_bg="#1766b2", blue_bd="#277dcc", blue_fg="#ffffff",
    green_bg="#18804d", green_bd="#23945e", green_fg="#ffffff",
    red_bg="#a92d42", red_bd="#d44c60", red_fg="#ffffff",
)
LIGHT = dict(
    bg="#f4f6f9", panel="#f8fafc", line="#c7d0dc", text="#202a36", muted="#657386",
    field="#ffffff", button="#e9edf2", accent="#1672d4", ok="#1c8a52",
    blue_bg="#dcecff", blue_bd="#277dcc", blue_fg="#0754a6",
    green_bg="#d9f3e3", green_bd="#23945e", green_fg="#12613b",
    red_bg="#ffe0e3", red_bd="#d44c60", red_fg="#a32135",
)


def make_qss(c):
    def role(name):
        return (
            f'QPushButton[role="{name}"] {{ background:{c[name + "_bg"]}; '
            f'border-color:{c[name + "_bd"]}; color:{c[name + "_fg"]}; }}\n'
        )

    base = (
        f"QMainWindow, QDialog, #root {{ background:{c['bg']}; }}\n"
        f"QLabel {{ background:transparent; }}\n"
        f"QLabel#unit {{ color:{c['muted']}; }}\n"
        f"QLabel#muted {{ color:{c['muted']}; }}\n"
        f"QLabel#title {{ font-size:14px; font-weight:bold; }}\n"
        f"QLabel#expire {{ color:{c['red_bd']}; font-size:11px; font-weight:bold; }}\n"
        f"QCheckBox {{ color:{c['text']}; }}\n"
        f"QLabel#dot {{ background:#21c66b; border-radius:4px; }}\n"
        f"QFrame#card {{ background:{c['panel']}; border:1px solid {c['line']}; border-radius:8px; }}\n"
        f"QFrame#sep {{ background:{c['line']}; border:none; }}\n"
        f"QPushButton {{ background:{c['button']}; color:{c['text']}; border:1px solid {c['line']}; "
        f"border-radius:6px; padding:0 13px; min-height:29px; max-height:29px; font-weight:bold; }}\n"
        f"QPushButton:hover, QPushButton:focus {{ border-color:{c['accent']}; }}\n"
        f"QPushButton#theme {{ padding:0; min-width:40px; max-width:40px; font-size:18px; }}\n"
        f"QSpinBox, QLineEdit, QComboBox {{ background:{c['field']}; color:{c['text']}; border:1px solid {c['line']}; "
        f"border-radius:5px; selection-background-color:{c['accent']}; }}\n"
        f"QSpinBox {{ font-size:15px; }}\n"
        f"QLineEdit {{ padding:0 8px; min-height:27px; }}\n"
        f"QComboBox {{ padding:0 8px; min-height:25px; min-width:68px; }}\n"
        f"QComboBox QAbstractItemView {{ background:{c['panel']}; color:{c['text']}; border:1px solid {c['line']}; selection-background-color:{c['accent']}; selection-color:#ffffff; }}\n"
        f"QSpinBox:focus, QLineEdit:focus, QComboBox:focus {{ border-color:{c['accent']}; }}\n"
        f"QPlainTextEdit {{ background:{c['field']}; color:{c['muted']}; border:1px solid {c['line']}; "
        f"border-radius:5px; padding:4px 6px; }}\n"
        f"QStatusBar {{ color:{c['muted']}; }}\n"
        f"QToolTip {{ background:{c['panel']}; color:{c['text']}; border:1px solid {c['line']}; }}\n"
    )
    return base + role("blue") + role("green") + role("red")


def make_palette(c):
    p = QPalette()
    for r, k in (
        (QPalette.ColorRole.Window, "bg"),
        (QPalette.ColorRole.WindowText, "text"),
        (QPalette.ColorRole.Base, "field"),
        (QPalette.ColorRole.AlternateBase, "panel"),
        (QPalette.ColorRole.Text, "text"),
        (QPalette.ColorRole.Button, "button"),
        (QPalette.ColorRole.ButtonText, "text"),
        (QPalette.ColorRole.Highlight, "accent"),
        (QPalette.ColorRole.PlaceholderText, "muted"),
    ):
        p.setColor(r, QColor(c[k]))
    p.setColor(QPalette.ColorRole.HighlightedText, QColor("#ffffff"))
    return p


def set_role(widget, role):
    widget.setProperty("role", role)
    widget.style().unpolish(widget)
    widget.style().polish(widget)


def make_dot():
    d = QLabel()
    d.setObjectName("dot")
    d.setFixedSize(9, 9)
    return d


def sep():
    s = QFrame()
    s.setObjectName("sep")
    s.setFixedHeight(1)
    return s


def stamp():
    return datetime.now().strftime("%H:%M:%S")


def shield_path(r):
    x, y, w, h = r.x(), r.y(), r.width(), r.height()
    p = QPainterPath()
    p.moveTo(x + w * 0.5, y)
    p.cubicTo(x + w * 0.72, y + h * 0.10, x + w * 0.88, y + h * 0.14, x + w, y + h * 0.14)
    p.lineTo(x + w, y + h * 0.50)
    p.cubicTo(x + w, y + h * 0.78, x + w * 0.72, y + h * 0.92, x + w * 0.5, y + h)
    p.cubicTo(x + w * 0.28, y + h * 0.92, x, y + h * 0.78, x, y + h * 0.50)
    p.lineTo(x, y + h * 0.14)
    p.cubicTo(x + w * 0.12, y + h * 0.14, x + w * 0.28, y + h * 0.10, x + w * 0.5, y)
    p.closeSubpath()
    return p


def play_alarm():
    """만료 알림. Windows 는 비프, 그 외에는 Qt 비프."""

    def _run():
        try:
            import winsound

            for freq, dur in ((880, 160), (660, 120), (988, 220)):
                winsound.Beep(freq, dur)
        except Exception:
            try:
                QApplication.beep()
            except Exception:
                pass

    threading.Thread(target=_run, daemon=True).start()


class ShieldBadge(QWidget):
    """방패를 누르면 알람 소리만 켜고 끈다."""

    clicked = Signal()

    def __init__(self):
        super().__init__()
        self.setFixedSize(32, 30)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.bg, self.line = QColor("#18283b"), QColor("#344b65")
        self.muted = False
        self._refresh_tip()

    def set_colors(self, bg, line):
        self.bg, self.line = QColor(bg), QColor(line)
        self.update()

    def set_muted(self, muted):
        self.muted = bool(muted)
        self._refresh_tip()
        self.update()

    def _refresh_tip(self):
        self.setToolTip("알람 소리 꺼짐 · 만료 시 글자만" if self.muted else "알람 소리 켜짐 · 클릭하면 소리만 끔")

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton:
            self.clicked.emit()
        super().mousePressEvent(event)

    def paintEvent(self, _event):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setPen(QPen(self.line, 1))
        p.setBrush(self.bg)
        p.drawRoundedRect(QRectF(0.5, 0.5, 31, 29), 6, 6)

        outer = QRectF(7, 4, 18, 22)
        inner = outer.adjusted(2, 2, -2, -2)
        p.setPen(QPen(QColor("#2b3a4d"), 1))
        p.setBrush(QColor("#cfd8e3"))
        p.drawPath(shield_path(outer))

        grad = QLinearGradient(inner.topLeft(), inner.bottomLeft())
        grad.setColorAt(0, QColor("#8aa0b8" if self.muted else "#58aaff"))
        grad.setColorAt(1, QColor("#3d4d63" if self.muted else "#1a4a8f"))
        body = shield_path(inner)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(grad)
        p.drawPath(body)

        if not self.muted:
            p.save()
            p.setClipPath(body)
            p.fillRect(
                QRectF(inner.left(), inner.top(), inner.width() / 2, inner.height()),
                QColor(255, 255, 255, 50),
            )
            p.restore()
            p.setPen(QPen(QColor(255, 255, 255, 140), 1))
            cx = inner.center().x()
            p.drawLine(QPointF(cx, inner.top() + 1.5), QPointF(cx, inner.bottom() - 2))
        else:
            p.setPen(QPen(QColor("#d44c60"), 2))
            p.drawLine(QPointF(8, 7), QPointF(24, 23))
        p.end()


class AccountCard(QFrame):
    loginPressed = Signal(int)
    recordsClicked = Signal(int)

    def __init__(self, n):
        super().__init__()
        self.n = n
        self.running = False
        self.events = []
        self.last_code = None
        self.last_summary = ""
        self.last_err = ""
        self.setObjectName("card")
        lay = QVBoxLayout(self)
        lay.setContentsMargins(8, 8, 8, 8)
        lay.setSpacing(7)

        head = QHBoxLayout()
        head.setSpacing(8)
        title = QLabel(f"계정 {n}")
        title.setObjectName("title")
        head.addWidget(make_dot())
        head.addWidget(title)
        head.addStretch(1)
        lay.addLayout(head)

        self.log = QPlainTextEdit()
        self.log.setReadOnly(True)
        self.log.setFixedHeight(91)
        self.log.setPlaceholderText("로그인 후 기록이 표시됩니다.")
        lay.addWidget(self.log)

        acts = QHBoxLayout()
        acts.setSpacing(8)
        self.btn_login = QPushButton("▶ 로그인")
        self.btn_rec = QPushButton("▤ 기록열람")
        set_role(self.btn_login, "blue")
        acts.addWidget(self.btn_login, 1)
        acts.addWidget(self.btn_rec, 1)
        lay.addLayout(acts)

        self.status = QLabel("대기 중")
        self.status.setObjectName("muted")
        self.status.setMinimumHeight(14)
        self.status.setWordWrap(True)
        lay.addWidget(self.status)

        self.btn_login.clicked.connect(lambda: self.loginPressed.emit(self.n))
        self.btn_rec.clicked.connect(lambda: self.recordsClicked.emit(self.n))

    def set_running(self, on):
        self.running = on
        self.btn_login.setText("■ 정지" if on else "▶ 로그인")
        set_role(self.btn_login, "red" if on else "blue")

    def set_status(self, text, color):
        self.status.setText(text)
        self.status.setStyleSheet(f"color:{color}; font-size:11px;")

    def push_event(self, text):
        line = " ".join(str(text).split())
        if not line:
            return
        self.events.append(f"[{stamp()}] {line}")
        del self.events[:-8]
        self.log.setPlainText("\n".join(self.events))


class MainWindow(QMainWindow):
    def __init__(self, prefs=None):
        super().__init__()
        self.setWindowTitle("서커스단장의 뇌")
        self.setFixedWidth(456)
        prefs = prefs or {}
        self.dark = bool(prefs.get("dark", True))
        self.buff_running = False
        self.prefs_hook = None
        self.close_guard = None
        self.backend_login = None
        self.backend_records = None
        self.backend_save_token = None
        self.backend_sync = None
        self.backend_autosync = None

        root = QWidget()
        root.setObjectName("root")
        self.setCentralWidget(root)
        col = QVBoxLayout(root)
        col.setContentsMargins(0, 0, 0, 0)
        col.setSpacing(0)
        col.addLayout(self._build_toolbar(prefs))
        col.addWidget(sep())
        col.addWidget(self._build_sync(prefs))
        col.addWidget(sep())
        col.addWidget(self._build_accounts())
        col.addStretch(1)
        self.statusBar().setSizeGripEnabled(False)

        self.buff_timer = QTimer(self)
        self.buff_timer.setSingleShot(True)
        self.buff_timer.timeout.connect(lambda: self._stop_buff(True))
        self.apply_theme()

    def _build_toolbar(self, prefs):
        row = QHBoxLayout()
        row.setContentsMargins(10, 9, 10, 9)
        row.setSpacing(8)
        self.shield = ShieldBadge()
        self.shield.set_muted(not bool(prefs.get("buff_alarm", True)))
        self.minutes = QSpinBox()
        self.minutes.setRange(1, 999)
        try:
            minutes = int(prefs.get("buff_minutes", 20))
        except (TypeError, ValueError):
            minutes = 20
        self.minutes.setValue(min(999, max(1, minutes)))
        self.minutes.setButtonSymbols(QAbstractSpinBox.ButtonSymbols.NoButtons)
        self.minutes.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.minutes.setFixedSize(48, 30)
        self.minutes.setToolTip("버프 알람까지 남은 기준(분). 수집 주기와는 별개입니다.")
        unit = QLabel("분")
        unit.setObjectName("unit")
        num = QHBoxLayout()
        num.setSpacing(4)
        num.addWidget(self.minutes)
        num.addWidget(unit)

        self.btn_run = QPushButton("▶ 시작")
        self.btn_run.setMinimumWidth(76)
        self.btn_run.setToolTip("버프 타이머 시작 / 정지")
        set_role(self.btn_run, "green")
        self.lbl_expire = QLabel("")
        self.lbl_expire.setObjectName("expire")
        self.btn_theme = QPushButton()
        self.btn_theme.setObjectName("theme")

        row.addWidget(self.shield)
        row.addLayout(num)
        row.addWidget(self.btn_run)
        row.addWidget(self.lbl_expire)
        row.addStretch(1)
        row.addWidget(self.btn_theme)
        self.btn_run.clicked.connect(self.toggle_buff)
        self.btn_theme.clicked.connect(self.toggle_theme)
        self.shield.clicked.connect(self.toggle_shield)
        self.minutes.valueChanged.connect(self._minutes_changed)
        return row

    def _build_sync(self, prefs):
        box = QWidget()
        lay = QVBoxLayout(box)
        lay.setContentsMargins(12, 9, 12, 10)
        lay.setSpacing(6)

        head = QHBoxLayout()
        head.setSpacing(7)
        t = QLabel("홈페이지 자동 연동")
        t.setObjectName("title")
        head.addWidget(make_dot())
        head.addWidget(t)
        head.addStretch(1)
        lay.addLayout(head)

        tok = QHBoxLayout()
        tok.setSpacing(7)
        lbl = QLabel("토큰:")
        lbl.setObjectName("muted")
        self.token = QLineEdit(str(prefs.get("homepage_upload_token") or ""))
        self.token.setEchoMode(QLineEdit.EchoMode.Password)
        self.token.setPlaceholderText("홈페이지 [다운] 탭 연동 토큰")
        btn_save = QPushButton("저장")
        tok.addWidget(lbl)
        tok.addWidget(self.token, 1)
        tok.addWidget(btn_save)
        lay.addLayout(tok)

        slot_opts = [f"계정{i}" for i in range(1, 7)]
        s1_init = str(prefs.get("homepage_slot1_label") or "계정1").strip()
        if s1_init not in slot_opts:
            s1_init = "계정1"
        s2_init = str(prefs.get("homepage_slot2_label") or "계정2").strip()
        if s2_init not in slot_opts or s2_init == s1_init:
            s2_init = next(x for x in slot_opts if x != s1_init)
        self._prev_slot1_label = s1_init
        self._prev_slot2_label = s2_init

        slot_row = QHBoxLayout()
        slot_row.setSpacing(6)
        sl_lbl = QLabel("전송 계정:")
        sl_lbl.setObjectName("muted")
        s1_lbl = QLabel("슬롯1")
        s1_lbl.setObjectName("muted")
        self.slot1_label = QComboBox()
        self.slot1_label.addItems(slot_opts)
        self.slot1_label.setCurrentText(s1_init)
        s2_lbl = QLabel("슬롯2")
        s2_lbl.setObjectName("muted")
        self.slot2_label = QComboBox()
        self.slot2_label.addItems(slot_opts)
        self.slot2_label.setCurrentText(s2_init)
        slot_row.addWidget(sl_lbl)
        slot_row.addWidget(s1_lbl)
        slot_row.addWidget(self.slot1_label)
        slot_row.addSpacing(6)
        slot_row.addWidget(s2_lbl)
        slot_row.addWidget(self.slot2_label)
        slot_row.addStretch(1)
        lay.addLayout(slot_row)

        def _on_slot_changed(which):
            v1 = self.slot1_label.currentText()
            v2 = self.slot2_label.currentText()
            if v1 == v2:
                if which == 1:
                    self.slot2_label.blockSignals(True)
                    self.slot2_label.setCurrentText(self._prev_slot1_label if self._prev_slot1_label != v1 else next(x for x in slot_opts if x != v1))
                    self.slot2_label.blockSignals(False)
                else:
                    self.slot1_label.blockSignals(True)
                    self.slot1_label.setCurrentText(self._prev_slot2_label if self._prev_slot2_label != v2 else next(x for x in slot_opts if x != v2))
                    self.slot1_label.blockSignals(False)
            self._prev_slot1_label = self.slot1_label.currentText()
            self._prev_slot2_label = self.slot2_label.currentText()
            self._notify_prefs()
            self.say(f"전송 계정 설정: 슬롯1→{self._prev_slot1_label}, 슬롯2→{self._prev_slot2_label}")

        self.slot1_label.currentTextChanged.connect(lambda _t: _on_slot_changed(1))
        self.slot2_label.currentTextChanged.connect(lambda _t: _on_slot_changed(2))

        bot = QHBoxLayout()
        bot.setSpacing(10)
        self.chk_auto = QCheckBox("자동 sync (원격 주기 적용)")
        self.chk_auto.setChecked(bool(prefs.get("homepage_auto_sync", True)))
        btn_sync = QPushButton("지금 sync")
        set_role(btn_sync, "blue")
        bot.addWidget(self.chk_auto)
        bot.addStretch(1)
        bot.addWidget(btn_sync)
        lay.addLayout(bot)

        self.sync_status = QLabel("토큰을 저장하면 연결을 확인합니다.")
        self.sync_status.setObjectName("muted")
        self.sync_status.setWordWrap(True)
        lay.addWidget(self.sync_status)

        btn_save.clicked.connect(self.save_token)
        btn_sync.clicked.connect(self.request_sync)
        self.chk_auto.toggled.connect(self._autosync_toggled)
        return box

    def _build_accounts(self):
        box = QWidget()
        lay = QVBoxLayout(box)
        lay.setContentsMargins(9, 9, 9, 9)
        lay.setSpacing(9)
        self.cards = [AccountCard(1), AccountCard(2)]
        for card in self.cards:
            card.loginPressed.connect(self._login_pressed)
            card.recordsClicked.connect(self._records_pressed)
            lay.addWidget(card)
        return box

    def say(self, msg, ms=4000):
        self.statusBar().showMessage(msg, ms)

    def set_sync_status(self, text, color=None):
        self.sync_status.setText(text)
        if color:
            self.sync_status.setStyleSheet(f"color:{color}; font-size:11px;")
        else:
            self.sync_status.setStyleSheet("")

    def _notify_prefs(self):
        if self.prefs_hook:
            self.prefs_hook()

    def toggle_buff(self):
        if self.buff_running:
            self._stop_buff(False)
        else:
            self._start_buff()

    def _start_buff(self):
        minutes = self.minutes.value()
        self.buff_running = True
        self.lbl_expire.setText("")
        self.btn_run.setText("■ 정지")
        set_role(self.btn_run, "red")
        self.minutes.setEnabled(False)
        self.buff_timer.start(minutes * 60_000)
        self.say(f"버프 타이머 {minutes}분")
        self._notify_prefs()

    def _stop_buff(self, expired):
        self.buff_timer.stop()
        self.buff_running = False
        self.minutes.setEnabled(True)
        self.btn_run.setText("▶ 시작")
        set_role(self.btn_run, "green")
        if expired:
            self.lbl_expire.setText("(버프 시간 만료)")
            self.say("버프 시간 만료", 10000)
            if not self.shield.muted:
                play_alarm()
        else:
            self.lbl_expire.setText("")
            self.say("버프 타이머 정지")

    def toggle_shield(self):
        self.shield.set_muted(not self.shield.muted)
        self.say("알람 소리 꺼짐" if self.shield.muted else "알람 소리 켜짐")
        self._notify_prefs()

    def _minutes_changed(self, _v):
        if not self.buff_running:
            self._notify_prefs()

    def _autosync_toggled(self, on):
        if self.backend_autosync:
            self.backend_autosync(bool(on))
        else:
            self.say("자동 sync (원격 주기 적용) 켜짐" if on else "자동 sync 꺼짐")
        self._notify_prefs()

    def save_token(self):
        if self.backend_save_token:
            self.backend_save_token()
        else:
            self.say("토큰 저장은 실행 파일에서만 됩니다.")

    def request_sync(self):
        if self.backend_sync:
            self.backend_sync()
        else:
            self.say("sync 연결 없음")

    def _login_pressed(self, n):
        if self.backend_login:
            self.backend_login(n)
        else:
            self.say(f"계정 {n} 수집기가 연결되지 않았습니다.")

    def _records_pressed(self, n):
        if self.backend_records:
            self.backend_records(n)

    def toggle_theme(self):
        self.dark = not self.dark
        self.apply_theme()
        self.say("다크모드" if self.dark else "라이트모드")
        self._notify_prefs()

    def apply_theme(self):
        c = DARK if self.dark else LIGHT
        app = QApplication.instance()
        app.setPalette(make_palette(c))
        app.setStyleSheet(make_qss(c))
        self.shield.set_colors(c["panel"], c["line"])
        self.btn_theme.setText("☾" if self.dark else "☀")
        self.btn_theme.setToolTip("라이트모드로 전환" if self.dark else "다크모드로 전환")

    def closeEvent(self, event):
        if self.close_guard and not self.close_guard():
            event.ignore()
            return
        super().closeEvent(event)


def main():
    from app import main as run

    run()


if __name__ == "__main__":
    main()
