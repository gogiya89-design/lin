import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

GAMELOG_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(GAMELOG_DIR))

import app as gamelog_app
from homepage_sync import HomepageSyncService


class PipelineOverhaulTests(unittest.TestCase):
    def test_detect_enchant_events_worn_equip_and_scroll_variants(self):
        # 1) 착용 장비 +6 -> +7 상승 + 띄어쓰기 다른 주문서 소모 감지
        events = gamelog_app.detect_enchant_events(
            prev_items={"축복받은 무기마법주문서": 2, "체력 회복제": 100},
            cur_items={"축복받은 무기마법주문서": 1, "체력 회복제": 100},
            prev_equip=[{"name": "+6 요정족 활"}],
            cur_equip=[{"name": "+7 요정족 활"}],
        )
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["result"], "success")
        self.assertEqual(events[0]["before_level"], 6)
        self.assertEqual(events[0]["after_level"], 7)
        self.assertIn("무기마법주문서", events[0]["scroll_name"])

        # 2) 주문서 소모 없어도 동일 장비 +7 -> +8 상승 감지
        events_no_scroll = gamelog_app.detect_enchant_events(
            prev_items={"체력 회복제": 100},
            cur_items={"체력 회복제": 100},
            prev_equip=[{"name": "+7 요정족 활"}],
            cur_equip=[{"name": "+8 요정족 활"}],
        )
        self.assertEqual(len(events_no_scroll), 1)
        self.assertEqual(events_no_scroll[0]["result"], "success")
        self.assertEqual(events_no_scroll[0]["before_level"], 7)
        self.assertEqual(events_no_scroll[0]["after_level"], 8)

        # 3) 주문서 소모 + 장비 증발 실패 감지
        events_fail = gamelog_app.detect_enchant_events(
            prev_items={"갑옷 마법 주문서": 1, "+6 요정족 판금 갑옷": 1},
            cur_items={"갑옷 마법 주문서": 0},
        )
        self.assertEqual(len(events_fail), 1)
        self.assertEqual(events_fail[0]["result"], "fail")
        self.assertEqual(events_fail[0]["before_level"], 6)
        self.assertIsNone(events_fail[0]["after_level"])

    def test_filter_sub_characters_lv10_and_max5(self):
        rows = [
            {"character_name": "저렙1", "level": 5, "is_active": 0, "is_online": 0},
            {"character_name": "저렙9", "level": 9, "is_active": 0, "is_online": 0},
            {"character_name": "부캐10", "level": 10, "is_active": 0, "is_online": 0},
            {"character_name": "부캐20", "level": 20, "is_active": 0, "is_online": 0},
            {"character_name": "부캐30", "level": 30, "is_active": 0, "is_online": 0},
            {"character_name": "부캐40", "level": 40, "is_active": 0, "is_online": 0},
            {"character_name": "부캐50", "level": 50, "is_active": 0, "is_online": 0},
            {"character_name": "본캐45", "level": 45, "is_active": 1, "is_online": 1},
        ]
        filtered = gamelog_app._filter_sub_characters(rows, min_level=10, limit=5)
        self.assertEqual(len(filtered), 5)
        names = [r["character_name"] for r in filtered]
        self.assertNotIn("저렙1", names)
        self.assertNotIn("저렙9", names)
        self.assertEqual(names[0], "본캐45")
        self.assertNotIn("부캐10", names)

    def test_filter_sub_characters_level_or_adena_and_max10(self):
        rows = [
            {"character_name": "저렙가난", "level": 9, "adena": 154, "is_active": 0, "is_online": 0},
            {"character_name": "저렙부자", "level": 7, "adena": 1000, "is_active": 0, "is_online": 0},
            {"character_name": "레벨11", "level": 11, "adena": 107, "is_active": 0, "is_online": 0},
            {"character_name": "본캐44", "level": 44, "adena": 22960, "is_active": 1, "is_online": 0},
        ]
        filtered = gamelog_app._filter_sub_characters(rows)
        names = [r["character_name"] for r in filtered]
        self.assertEqual(names, ["본캐44", "레벨11", "저렙부자"])
        self.assertNotIn("저렙가난", names)
        reasons = {r["character_name"]: r["filter_reason"] for r in gamelog_app._annotate_raw_sub_characters(rows, filtered)}
        self.assertEqual(reasons["저렙부자"], "정상 연동 (아데나 1,000 이상)")
        self.assertEqual(reasons["저렙가난"], "Lv.10 미만 · 아데나 1,000 미만 제외")

        many = [{"character_name": f"부캐{i:02d}", "level": 10 + i, "adena": 0, "is_active": 0, "is_online": 0} for i in range(12)]
        capped = gamelog_app._filter_sub_characters(many)
        self.assertEqual(len(capped), 10)
        self.assertEqual(capped[0]["character_name"], "부캐11")
        why = {r["character_name"]: r["filter_reason"] for r in gamelog_app._annotate_raw_sub_characters(many, capped)}
        self.assertEqual(why["부캐00"], "10캐릭 초과 제외")

    def test_latest_network_signals_parses_count_and_captcha(self):
        conn = sqlite3.connect(":memory:")
        conn.execute("CREATE TABLE network_json(id INTEGER PRIMARY KEY AUTOINCREMENT, captured_at TEXT, host_path TEXT, body TEXT)")
        conn.execute(
            "INSERT INTO network_json(captured_at, host_path, body) VALUES(?,?,?)",
            ("2026-12-02T10:00:00+09:00", "api.plaync.com/api/common/count.json", json.dumps({"unreadCount": 4})),
        )
        conn.execute(
            "INSERT INTO network_json(captured_at, host_path, body) VALUES(?,?,?)",
            ("2026-12-02T10:01:00+09:00", "captcha.plaync.com/captcha/info", json.dumps({"required": True, "status": "REQUIRED"})),
        )
        sig = gamelog_app.latest_network_signals(conn)
        self.assertEqual(sig["unread_notifications"], 4)
        self.assertTrue(sig["captcha_required"])
        self.assertEqual(sig["captcha_status"], "REQUIRED")

    def test_homepage_sync_excludes_weight_caps_subchars_and_enriches_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            svc = HomepageSyncService(
                {"homepage_auto_sync": False, "homepage_upload_token": "x" * 32},
                local_dir=Path(tmp),
            )
            analytics = {
                "latest": {
                    "character_name": "테스트요정",
                    "server_name": "데포로쥬",
                    "level": 52,
                    "exp_percent": 34.5,
                    "now_hp": 400,
                    "max_hp": 400,
                },
                "character_summary": {
                    "character_name": "테스트요정",
                    "party_name": "혈맹파티",
                    "weight": 48.0,
                },
                "network_signals": {
                    "unread_notifications": 3,
                    "captcha_required": True,
                    "captcha_status": "REQUIRED",
                },
                "samples": [
                    {"captured_at": "2026-12-02T10:00:00+09:00", "now_hp": 300, "max_hp": 400},
                    {"captured_at": "2026-12-02T10:30:00+09:00", "now_hp": 200, "max_hp": 400},
                ],
                "sessions": [
                    {
                        "started_at": "2026-12-02T10:00:00+09:00",
                        "ended_at": "2026-12-02T10:40:00+09:00",
                        "duration_minutes": 40,
                        "hunt_location": "용의 계곡",
                        "exp_gain_percent": 0.8,
                        "adena_gain": 50000,
                    }
                ],
                "sub_characters": [
                    {"character_name": "저렙캐", "level": 7},
                    {"character_name": "부캐1", "level": 15, "is_active": True},
                    {"character_name": "부캐2", "level": 25},
                    {"character_name": "부캐3", "level": 35},
                    {"character_name": "부캐4", "level": 45},
                    {"character_name": "부캐5", "level": 55},
                    {"character_name": "부캐6", "level": 12},
                ],
                "equip_history": [],
                "item_changes": [{"name": "축복받은 무기 마법 주문서", "delta": 1}],
                "summary": {
                    "today_exp_gain_percent": 0.8,
                    "today_adena_gain": 50000,
                    "today_hunt_minutes": 40,
                },
            }
            svc._fetch_local = lambda port, path: (
                analytics
                if path == "/api/analytics" and port == 8765
                else ({} if path == "/api/items" and port == 8765 else None)
            )
            svc._fetch_enchant_events = lambda db_name, label, character_key="": []
            payload, error = svc.build_payload()
            self.assertEqual(error, "")

            char_obj = payload["characters"][0]
            self.assertNotIn("weight", char_obj)
            self.assertEqual(char_obj["party_name"], "혈맹파티")
            self.assertEqual(char_obj["monitor_state"], "warning")
            self.assertIn("캡차", char_obj["summary_memo"])

            subs = payload["sub_characters"]
            # Lv10 이상 6명 모두 전송 (최대 10캐릭), Lv7 저렙캐(아데나 없음)는 제외
            self.assertEqual(len(subs), 6)
            self.assertTrue(all(int(s["level"]) >= 10 for s in subs))
            self.assertNotIn("저렙캐", [s["character_name"] for s in subs])

            sess = payload["hunt_sessions"][0]
            self.assertEqual(sess["min_hp_pct"], 50.0)
            self.assertEqual(sess["risk_level"], "caution")

            daily = payload["daily_summaries"][0]
            self.assertIn("축복받은 무기 마법 주문서", daily["highlights"])


if __name__ == "__main__":
    unittest.main()
