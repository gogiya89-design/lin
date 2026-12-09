# -*- coding: utf-8 -*-
import http.server
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path

GAMELOG_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = GAMELOG_DIR.parent.parent
if str(GAMELOG_DIR) not in sys.path:
    sys.path.insert(0, str(GAMELOG_DIR))

import boss_alarm_client  # noqa: E402
import homepage_sync  # noqa: E402
import update_client  # noqa: E402


class _MockServerHandler(http.server.BaseHTTPRequestHandler):
    mode = "ok"
    last_headers = {}

    def log_message(self, format, *args):  # noqa: A002
        return

    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        _ = self.rfile.read(length) if length > 0 else b""
        type(self).last_headers = {k.lower(): v for k, v in self.headers.items()}
        mode = type(self).mode
        if mode == "ok":
            self._send_json(200, {"ok": True, "nickname": "서커스단원"})
        elif mode == "unapproved":
            self._send_json(403, {"error": "승인되지 않았거나 유효하지 않은 토큰입니다."})
        elif mode == "blacklisted":
            self._send_json(403, {"error": "접속이 차단된 기기(HWID)입니다."})
        else:
            self._send_json(401, {"error": "유효한 업로드 토큰이 필요합니다."})

    def do_GET(self):  # noqa: N802
        type(self).last_headers = {k.lower(): v for k, v in self.headers.items()}
        mode = type(self).mode
        if mode == "ok":
            self._send_json(200, {"ok": True, "enabled": False, "timers": [], "format": {}})
        elif mode == "blacklisted":
            self._send_json(403, {"error": "차단된 IP입니다."})
        else:
            self._send_json(401, {"error": "인증이 만료되었습니다."})


class TokenGateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockServerHandler)
        cls.port = cls.server.server_port
        cls.base_url = f"http://127.0.0.1:{cls.port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_short_or_empty_token_rejected_without_network(self):
        for bad in ("", "   ", "short_token"):
            ok, code, msg, body = update_client.verify_upload_token(self.base_url, bad)
            self.assertFalse(ok)
            self.assertEqual(code, 0)
            self.assertIn("토큰", msg)
            self.assertIsNone(body)

    def test_valid_token_passes_and_sends_device_headers(self):
        _MockServerHandler.mode = "ok"
        tok = "a" * 32
        ok, code, msg, body = update_client.verify_upload_token(self.base_url, tok)
        self.assertTrue(ok)
        self.assertEqual(code, 200)
        self.assertIn("서커스단원", msg)
        self.assertTrue(body.get("ok"))
        self.assertEqual(_MockServerHandler.last_headers.get("authorization"), f"Bearer {tok}")
        self.assertEqual(_MockServerHandler.last_headers.get("x-upload-token"), tok)
        self.assertTrue(_MockServerHandler.last_headers.get("x-device-hwid", "").startswith("HW-"))

    def test_401_and_403_block_access_with_server_message(self):
        tok = "b" * 32
        _MockServerHandler.mode = "invalid"
        ok, code, msg, _ = update_client.verify_upload_token(self.base_url, tok)
        self.assertFalse(ok)
        self.assertEqual(code, 401)
        self.assertIn("토큰", msg)

        _MockServerHandler.mode = "blacklisted"
        ok, code, msg, _ = update_client.verify_upload_token(self.base_url, tok)
        self.assertFalse(ok)
        self.assertEqual(code, 403)
        self.assertIn("차단", msg)

    def test_network_unreachable_fails_closed(self):
        ok, code, msg, _ = update_client.verify_upload_token("http://127.0.0.1:1", "c" * 32, timeout_sec=0.5)
        self.assertFalse(ok)
        self.assertEqual(code, 0)
        self.assertIn("연결", msg)

    def test_homepage_sync_and_boss_alarm_fire_on_auth_revoked(self):
        revoked_sync = []
        with tempfile.TemporaryDirectory() as tmpdir:
            svc = homepage_sync.HomepageSyncService(
                {"homepage_url": self.base_url, "homepage_upload_token": "d" * 32},
                local_dir=Path(tmpdir),
                on_auth_revoked=lambda c, m: revoked_sync.append((c, m)),
            )
            _MockServerHandler.mode = "unapproved"
            ok, _msg, _body = svc._post_api("/api/ingest", {}, "d" * 32)
            self.assertFalse(ok)
            self.assertEqual(len(revoked_sync), 1)
            self.assertEqual(revoked_sync[0][0], 403)

        revoked_alarm = []
        client = boss_alarm_client.BossAlarmClient(
            get_base_url=lambda: self.base_url,
            get_token=lambda: "d" * 32,
            on_auth_revoked=lambda c, m: revoked_alarm.append((c, m)),
        )
        _MockServerHandler.mode = "blacklisted"
        self.assertFalse(client.refresh_now())
        self.assertEqual(len(revoked_alarm), 1)
        self.assertEqual(revoked_alarm[0][0], 403)

    def test_clients_enforce_token_gate_before_main_window(self):
        std_app = (REPO_ROOT / "01_보급형" / "app.py").read_text(encoding="utf-8")
        std_main_start = std_app.index("def main():")
        gate_pos = std_app.index("ensure_qt_token_gate", std_main_start)
        win_pos = std_app.index("win = MainWindow(cfg.data)", std_main_start)
        self.assertLess(gate_pos, win_pos)
        self.assertIn("if uc is None:", std_app[std_main_start:])
        self.assertIn("sys.exit(1)", std_app[std_main_start:])

        adv_app = (REPO_ROOT / "02_고급형" / "LinMonitor_v9.py").read_text(encoding="utf-8")
        adv_main_start = adv_app.index("def main():")
        adv_gate_pos = adv_app.index("ensure_tk_token_gate", adv_main_start)
        adv_inst_pos = adv_app.index("app = LineageMonitorApp(root", adv_main_start)
        self.assertLess(adv_main_start, adv_gate_pos)
        self.assertLess(adv_gate_pos, adv_inst_pos)

    def test_token_gate_dialogs_are_thread_safe_and_well_formed(self):
        uc_src = (GAMELOG_DIR / "update_client.py").read_text(encoding="utf-8")
        qt_start = uc_src.index("def ensure_qt_token_gate(")
        tk_start = uc_src.index("def ensure_tk_token_gate(")
        qt_src = uc_src[qt_start:tk_start]
        tk_src = uc_src[tk_start:]

        self.assertIn("sigs = _GateSignals()", qt_src)
        self.assertIn("dlg._gate_sigs = sigs", qt_src)
        self.assertIn("result_q: queue.Queue", tk_src)
        self.assertIn("dlg.after(80, _poll_queue)", tk_src)
        bg_start = tk_src.index("def _bg():")
        bg_end = tk_src.index("threading.Thread(target=_bg", bg_start)
        bg_body = tk_src[bg_start:bg_end]
        self.assertNotIn("dlg.after", bg_body)
        self.assertIn("result_q.put", bg_body)

        std_app = (REPO_ROOT / "01_보급형" / "app.py").read_text(encoding="utf-8")
        self.assertIn("setQuitOnLastWindowClosed(False)", std_app)

        adv_app = (REPO_ROOT / "02_고급형" / "LinMonitor_v9.py").read_text(encoding="utf-8")
        self.assertIn("self._ui_event_queue = queue.Queue()", adv_app)
        self.assertIn('self._ui_event_queue.put(("auth_revoked"', adv_app)
        self.assertIn('self._ui_event_queue.put(("update_release"', adv_app)
        self.assertIn("self.root.deiconify()", adv_app)


if __name__ == "__main__":
    unittest.main()
