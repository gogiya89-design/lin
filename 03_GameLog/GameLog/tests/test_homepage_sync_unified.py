import datetime
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from homepage_sync import HomepageSyncService


class HomepageSyncUnifiedTests(unittest.TestCase):
    def test_calc_today_delta_preserves_gain_across_level_up(self):
        today = datetime.datetime.now().strftime("%Y-%m-%d")
        samples = [
            {"captured_at": f"{today}T08:00:00", "level": 44, "exp_percent": 98.5, "total_adena": 1000},
            {"captured_at": f"{today}T09:00:00", "level": 45, "exp_percent": 2.25, "total_adena": 2500},
            {"captured_at": f"{today}T10:00:00", "level": 45, "exp_percent": 4.0, "total_adena": 3200},
        ]
        exp_delta, adena_delta = HomepageSyncService._calc_today_delta(samples)
        self.assertIsNotNone(exp_delta)
        self.assertAlmostEqual(exp_delta, 5.5, places=4)
        self.assertEqual(adena_delta, 2200)

    def test_hourly_sub_full_sync_bypasses_stale_hash_suppression(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = {
                "homepage_url": "http://127.0.0.1:9",
                "homepage_upload_token": "tok_" + ("x" * 28),
            }
            svc = HomepageSyncService(config=cfg, local_dir=Path(tmp))
            sub_raw = {
                "character_id": "c-sub-1",
                "character_name": "부캐A",
                "server_name": "데포로쥬",
                "character_class": "기사",
                "gender_name": "남",
                "guild_name": "",
                "level": 25,
                "exp_total": None,
                "adena": 12000,
                "location": "기란 마을",
                "login_time": "",
                "logout_time": "",
                "is_online": False,
                "is_active": False,
                "updated_at": "2026-12-03T10:00:00+09:00",
            }
            fake_acc_data = {
                "latest": {
                    "character_name": "대표캐",
                    "character_id": "c-main-1",
                    "server_name": "데포로쥬",
                    "level": 44,
                    "exp_percent": 50.0,
                    "is_online": 1,
                    "location": "용의 계곡",
                    "captured_at": "2026-12-03T10:00:00+09:00",
                },
                "character_summary": {"character_name": "대표캐", "server_name": "데포로쥬", "level": 44},
                "extended": {},
                "samples": [],
                "sessions": [],
                "sub_characters": [sub_raw],
                "heatmap": [],
                "equip_history": [],
                "equipment_events": [],
                "enchant_events": [],
            }

            def fake_fetch(port, path):
                if port == 8765 and path == "/api/analytics":
                    return fake_acc_data
                if port == 8765 and path == "/api/items":
                    return {}
                return None

            svc._fetch_local = fake_fetch
            svc._fetch_enchant_events = lambda *a, **kw: []

            # Pre-seed stale hash matching build_payload's hash input
            sub_payload_row = {
                "character_id": "c-sub-1",
                "character_name": "부캐A",
                "account_label": "계정1",
                "server_name": "데포로쥬",
                "character_class": "기사",
                "gender_name": "남",
                "guild_name": "",
                "level": 25,
                "exp_total": None,
                "adena": 12000,
                "location": "기란 마을",
                "login_time": "",
                "logout_time": "",
                "is_online": False,
                "is_active": False,
            }
            stale_key = svc._sub_character_state_key("계정1", sub_payload_row)
            stale_hash = hashlib.sha256(
                json.dumps(sub_payload_row, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
            ).hexdigest()
            svc._sub_character_hashes[stale_key] = stale_hash
            svc._save_sync_state()

            sent_payloads = []

            def fake_post(path, payload, token):
                sent_payloads.append(payload)
                return True, "ok", {}

            svc._post_api = fake_post

            # 1) First sync after startup (_last_sub_full_sync_ts == 0) forces sub_characters upload despite stale hash
            ok1, msg1 = svc.sync_once()
            self.assertTrue(ok1, msg1)
            self.assertEqual(len(sent_payloads), 1)
            self.assertEqual(len(sent_payloads[0]["sub_characters"]), 1)
            self.assertGreater(svc._last_sub_full_sync_ts, 0.0)

            # 2) Immediate second sync within 1 hour skips unchanged sub_characters
            sent_payloads.clear()
            ok2, msg2 = svc.sync_once()
            self.assertTrue(ok2, msg2)
            self.assertEqual(len(sent_payloads[0]["sub_characters"]), 0)

            # 3) Manual sync_once(force_sub=True) overrides hash skip even within 1 hour
            sent_payloads.clear()
            ok_manual, msg_manual = svc.sync_once(force_sub=True)
            self.assertTrue(ok_manual, msg_manual)
            self.assertEqual(len(sent_payloads[0]["sub_characters"]), 1)

            # 4) After 1 hour elapsed, forces full sub_characters resync again
            svc._last_sub_full_sync_ts -= 3700.0
            sent_payloads.clear()
            ok3, msg3 = svc.sync_once()
            self.assertTrue(ok3, msg3)
            self.assertEqual(len(sent_payloads[0]["sub_characters"]), 1)

    def test_post_api_distinguishes_unchanged_skip_from_uncollected_zero(self):
        with tempfile.TemporaryDirectory() as tmp:
            svc = HomepageSyncService(config={"homepage_upload_token": "tok_" + ("y" * 28)}, local_dir=Path(tmp))
            svc._last_sub_diag = {"eligible": 2, "raw": 2, "skipped": 2}
            class _FakeResp:
                def __init__(self, payload):
                    self._b = json.dumps(payload).encode("utf-8")
                def read(self):
                    return self._b
                def __enter__(self):
                    return self
                def __exit__(self, *a):
                    return False

            orig_urlopen = urllib.request.urlopen
            try:
                urllib.request.urlopen = lambda req, timeout=25: _FakeResp({
                    "saved": {"characters": 2, "sub_characters": 0, "hunt_sessions": 0, "progress_samples": 4}
                })
                ok, msg, _ = svc._post_api("/api/ingest", {"characters": [{}]}, "tok_" + ("y" * 28))
                self.assertTrue(ok)
                self.assertIn("부캐=0(변동없음 2건)", msg)

                svc._last_sub_diag = {"eligible": 0, "raw": 1, "skipped": 0}
                ok2, msg2, _ = svc._post_api("/api/ingest", {"characters": [{}]}, "tok_" + ("y" * 28))
                self.assertTrue(ok2)
                self.assertIn("부캐=0(기준미달 1건)", msg2)
            finally:
                urllib.request.urlopen = orig_urlopen

    def test_post_api_reports_server_side_sub_character_save_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            svc = HomepageSyncService(config={"homepage_upload_token": "tok_" + ("y" * 28)}, local_dir=Path(tmp))
            svc._last_sub_diag = {"eligible": 5, "raw": 5, "skipped": 0}

            class _FakeResp:
                def __init__(self, payload):
                    self._b = json.dumps(payload).encode("utf-8")
                def read(self):
                    return self._b
                def __enter__(self):
                    return self
                def __exit__(self, *a):
                    return False

            orig_urlopen = urllib.request.urlopen
            try:
                urllib.request.urlopen = lambda req, timeout=25: _FakeResp({
                    "saved": {"characters": 2, "sub_characters": 0, "sub_characters_failed": 5,
                              "sub_characters_error": "no such column: adena", "progress_samples": 4}
                })
                ok, msg, _ = svc._post_api("/api/ingest", {"characters": [{}]}, "tok_" + ("y" * 28))
                self.assertTrue(ok)
                self.assertIn("부캐=0(서버 저장 실패 5건: no such column: adena)", msg)
                self.assertEqual(svc._last_sub_server_failed, 5)

                urllib.request.urlopen = lambda req, timeout=25: _FakeResp({
                    "saved": {"characters": 2, "sub_characters": 5, "sub_characters_schema_fixed": ["+adena", "unique_index"]}
                })
                ok2, msg2, _ = svc._post_api("/api/ingest", {"characters": [{}]}, "tok_" + ("y" * 28))
                self.assertTrue(ok2)
                self.assertIn("부캐=5·서버 부캐 테이블 보정됨", msg2)
                self.assertEqual(svc._last_sub_server_failed, 0)
            finally:
                urllib.request.urlopen = orig_urlopen

    def test_sub_hashes_not_remembered_when_server_failed_to_save(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = {"homepage_url": "http://127.0.0.1:9", "homepage_upload_token": "tok_" + ("x" * 28)}
            svc = HomepageSyncService(config=cfg, local_dir=Path(tmp))
            sub_raw = {
                "character_id": "c-sub-1", "character_name": "부캐A", "server_name": "데포로쥬",
                "character_class": "기사", "gender_name": "남", "guild_name": "", "level": 25,
                "exp_total": None, "adena": 12000, "location": "기란 마을", "login_time": "",
                "logout_time": "", "is_online": False, "is_active": False,
                "updated_at": "2026-12-03T10:00:00+09:00",
            }
            fake_acc_data = {
                "latest": {"character_name": "대표캐", "character_id": "c-main-1", "server_name": "데포로쥬",
                           "level": 44, "exp_percent": 50.0, "is_online": 1, "location": "용의 계곡",
                           "captured_at": "2026-12-03T10:00:00+09:00"},
                "character_summary": {"character_name": "대표캐", "server_name": "데포로쥬", "level": 44},
                "extended": {}, "samples": [], "sessions": [], "sub_characters": [sub_raw],
                "heatmap": [], "equip_history": [], "equipment_events": [], "enchant_events": [],
            }

            def fake_fetch(port, path):
                if port == 8765 and path == "/api/analytics":
                    return fake_acc_data
                if port == 8765 and path == "/api/items":
                    return {}
                return None

            svc._fetch_local = fake_fetch
            svc._fetch_enchant_events = lambda *a, **kw: []
            sent = []
            server_failed = {"n": 1}

            def fake_post(path, payload, token):
                sent.append(payload)
                svc._last_sub_server_failed = server_failed["n"]  # 실제 _post_api 가 응답을 읽고 설정하는 값
                return True, "ok", {}

            svc._post_api = fake_post

            # 1) 서버가 부캐 저장에 실패 → '보냈다'고 기억하면 안 됨
            ok1, msg1 = svc.sync_once()
            self.assertTrue(ok1, msg1)
            self.assertEqual(len(sent[0]["sub_characters"]), 1)
            self.assertEqual(svc._sub_character_hashes, {})
            self.assertEqual(svc._last_sub_full_sync_ts, 0.0)

            # 2) 다음 자동 동기화에서도 다시 전송된다 ('변동없음'으로 건너뛰지 않음)
            sent.clear()
            ok2, msg2 = svc.sync_once()
            self.assertTrue(ok2, msg2)
            self.assertEqual(len(sent[0]["sub_characters"]), 1)

            # 3) 서버가 정상 저장하면 그때부터 기억하고, 이후엔 변동없음으로 생략
            server_failed["n"] = 0
            sent.clear()
            ok3, msg3 = svc.sync_once()
            self.assertTrue(ok3, msg3)
            self.assertEqual(len(sent[0]["sub_characters"]), 1)
            self.assertGreater(len(svc._sub_character_hashes), 0)
            sent.clear()
            ok4, msg4 = svc.sync_once()
            self.assertTrue(ok4, msg4)
            self.assertEqual(len(sent[0]["sub_characters"]), 0)

    def test_build_payload_skips_uncollected_and_placeholder_characters(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = {"homepage_url": "http://127.0.0.1:9", "homepage_upload_token": "tok_" + ("z" * 28)}
            svc = HomepageSyncService(config=cfg, local_dir=Path(tmp))

            empty_acc = {
                "latest": {"character_name": "", "server_name": "", "level": None},
                "character_summary": {},
                "extended": {},
                "samples": [],
                "sessions": [],
                "sub_characters": [],
                "heatmap": [],
                "equip_history": [],
                "equipment_events": [],
                "enchant_events": [],
            }
            placeholder_acc = {
                "latest": {"character_name": "계정계정2", "server_name": "", "level": None},
                "character_summary": {"character_name": "계정2"},
                "extended": {},
                "samples": [],
                "sessions": [],
                "sub_characters": [],
                "heatmap": [],
                "equip_history": [],
                "equipment_events": [],
                "enchant_events": [],
            }
            real_acc2 = {
                "latest": {
                    "character_name": "국민의힘",
                    "character_id": "c-real-2",
                    "server_name": "데포로쥬",
                    "level": 44,
                    "exp_percent": 12.34,
                    "is_online": 1,
                },
                "character_summary": {"character_name": "국민의힘", "server_name": "데포로쥬", "level": 44},
                "extended": {},
                "samples": [],
                "sessions": [],
                "sub_characters": [],
                "heatmap": [],
                "equip_history": [],
                "equipment_events": [],
                "enchant_events": [],
            }

            # 1) 계정1이 로그인 중(캐릭터 없음)이고 계정2도 아직 없으면 대기 상태 반환, 계정계정1 생성 금지
            svc._fetch_local = lambda port, path: (
                empty_acc if (port == 8765 and path == "/api/analytics") else ({} if path == "/api/items" else None)
            )
            svc._fetch_enchant_events = lambda *a, **kw: []
            payload, err = svc.build_payload()
            self.assertIsNone(payload)
            self.assertIn("PlayNC 로그인", err)

            ok_wait, wait_msg = svc.sync_once()
            self.assertFalse(ok_wait)
            self.assertIn("PlayNC 로그인", wait_msg)
            self.assertFalse(svc._session_char_synced)

            # 2) 계정1은 아직 placeholder("계정계정2"), 계정2는 실캐릭터("국민의힘") → 계정2만 전송
            def mixed_fetch(port, path):
                if port == 8765 and path == "/api/analytics":
                    return placeholder_acc
                if port == 8766 and path == "/api/analytics":
                    return real_acc2
                if path == "/api/items":
                    return {}
                return None

            svc._fetch_local = mixed_fetch
            payload2, err2 = svc.build_payload()
            self.assertEqual(err2, "")
            self.assertEqual(len(payload2["characters"]), 1)
            self.assertEqual(payload2["characters"][0]["character_name"], "국민의힘")
            self.assertEqual(payload2["characters"][0]["account_label"], "계정2")
            self.assertEqual(len(payload2["daily_summaries"]), 1)
            self.assertEqual(payload2["daily_summaries"][0]["character_name"], "국민의힘")

    def test_request_initial_sync_throttles_repeated_calls(self):
        with tempfile.TemporaryDirectory() as td:
            svc = HomepageSyncService(
                {
                    "homepage_auto_sync": True,
                    "homepage_upload_token": "tok_" + ("x" * 24),
                },
                local_dir=Path(td),
            )
            self.assertTrue(svc.request_initial_sync(cooldown_sec=15.0))
            self.assertTrue(svc.trigger_evt.is_set())
            svc.trigger_evt.clear()
            self.assertFalse(svc.request_initial_sync(cooldown_sec=15.0))
            self.assertFalse(svc.trigger_evt.is_set())


if __name__ == "__main__":
    unittest.main()
