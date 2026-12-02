import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest

GAMELOG_DIR = Path(__file__).resolve().parents[1]
PROJECT_DIR = Path(__file__).resolve().parents[3]
HIGH_DIR = PROJECT_DIR / "02_고급형"
sys.path.insert(0, str(GAMELOG_DIR))
sys.path.insert(0, str(HIGH_DIR))

from homepage_sync import HomepageSyncService
import LinMonitor_v9


class SharedSyncStage2Tests(unittest.TestCase):
    def test_shared_item_snapshot_preserves_all_identifiers(self):
        items = [
            {
                "name": f"테스트 아이템 {i}",
                "quantity": 1,
                "item_id": str(1000 + i),
                "instance_id": f"instance-{i}",
                "bless_code": 2,
                "body_part": "무기",
            }
            for i in range(135)
        ]
        snapshot = HomepageSyncService._summarize_item_list(items)
        parsed = json.loads(snapshot)
        self.assertEqual(len(parsed), 135)
        self.assertEqual(parsed[0]["item_id"], "1000")
        self.assertEqual(parsed[0]["instance_id"], "instance-0")
        self.assertEqual(parsed[0]["bless_code"], 2)

    def test_shared_item_snapshot_preserves_catalog_variant_identity(self):
        items = [{
            "name": "+7 요정족 활", "base_name": "요정족 활", "quantity": 1,
            "enchant": 7, "bless": "축복", "item_id": "501",
            "item_key": "li1_testvariant", "identity_version": 1,
        }]
        parsed = json.loads(HomepageSyncService._summarize_item_list(items))
        self.assertEqual(parsed[0]["item_key"], "li1_testvariant")
        self.assertEqual(parsed[0]["identity_version"], 1)
        self.assertEqual(parsed[0]["base_name"], "요정족 활")

    def test_shared_service_has_one_cross_process_upload_lock(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = {"homepage_auto_sync": False, "homepage_upload_token": "x" * 32}
            one = HomepageSyncService(cfg, local_dir=Path(tmp))
            two = HomepageSyncService(cfg, local_dir=Path(tmp))
            lock = one._acquire_process_lock()
            self.assertIsNotNone(lock)
            self.assertIsNone(two._acquire_process_lock())
            one._release_process_lock(lock)
            lock2 = two._acquire_process_lock()
            self.assertIsNotNone(lock2)
            two._release_process_lock(lock2)

    def test_heatmap_rows_keep_account_and_server_identity(self):
        svc = HomepageSyncService.__new__(HomepageSyncService)
        svc._heatmap_sent = {}
        analytics = {"samples": [
            {"captured_at": "2026-12-02T10:05:00+09:00", "level": 40, "exp_percent": 10.0, "total_adena": 1000},
            {"captured_at": "2026-12-02T10:15:00+09:00", "level": 40, "exp_percent": 11.0, "total_adena": 1500},
        ]}
        rows = svc._build_heatmap_rows(analytics, "동일닉네임", "계정2", "데포로쥬")
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["account_label"], "계정2")
        self.assertEqual(rows[0]["server_name"], "데포로쥬")
        key = ("계정2", "데포로쥬", "동일닉네임", rows[0]["hour_bucket"])
        self.assertNotIn(key, svc._heatmap_sent)
        svc._heatmap_sent[key] = (1.0, 500, 1)
        self.assertEqual(svc._heatmap_sent[key], (1.0, 500, 1))

    def test_shared_payload_accepts_optional_advanced_extension(self):
        with tempfile.TemporaryDirectory() as tmp:
            captured = {}
            def provider(payload):
                captured["base_payload"] = payload
                return {"advanced_monitor": [{"character_name": "국민의힘", "min_hp_pct": 72.5}]}

            svc = HomepageSyncService(
                {"homepage_auto_sync": False, "homepage_upload_token": "x" * 32},
                local_dir=Path(tmp), extra_payload_provider=provider,
            )
            analytics = {
                "latest": {"character_name": "국민의힘", "server_name": "데포로쥬", "level": 44, "exp_percent": 48.89},
                "character_summary": {"character_name": "국민의힘"},
                "samples": [], "sessions": [], "sub_characters": [],
                "equip_history": [], "item_changes": [],
            }
            svc._fetch_local = lambda port, path: analytics if path == "/api/analytics" and port == 8765 else ({} if path == "/api/items" and port == 8765 else None)
            svc._fetch_enchant_events = lambda db_name, label, character_key="": []
            payload, error = svc.build_payload()
            self.assertEqual(error, "")
            self.assertEqual(len(payload["characters"]), 1)
            self.assertTrue(payload["characters"][0]["character_uid"].startswith("ltc1_"))
            self.assertEqual(payload["advanced_monitor"][0]["min_hp_pct"], 72.5)
            self.assertEqual(captured["base_payload"]["characters"][0]["character_name"], "국민의힘")

    def test_linmonitor_extension_adds_daily_monitor_stats_to_shared_payload(self):
        app = LinMonitor_v9.LineageMonitorApp.__new__(LinMonitor_v9.LineageMonitorApp)
        stats = {
            "min_hp_pct": 72.5,
            "min_mp_pct": None,
            "pet_min_hp_pct": 88.0,
            "alarm_count": 2,
            "disconnect_count": 1,
            "hp_sample_count": 10,
            "mp_sample_count": 0,
            "pet_sample_count": 5,
            "max_monster_count": 2,
            "max_redblood_count": 0,
            "monitor_state": "warning",
        }
        from advanced_monitor_store import default_stats
        character_stats = default_stats()
        character_stats["hp1"].update(min_pct=72.5, alarm_count=1, sample_count=5)
        character_stats["hp2"].update(min_pct=80.0, sample_count=5)
        character_stats["pet"].update(min_pct=88.0, alarm_count=1, disconnect_count=1, sample_count=5)
        character_stats["monster"].update(max_count=2, sample_count=2)
        app._get_character_stats_for_payload = lambda character: character_stats
        app._compute_monitor_state = lambda account_label=None: "warning"
        payload = {
            "characters": [{
                "character_name": "국민의힘",
                "account_label": "계정1",
                "is_main": True,
                "monitor_state": "normal",
                "min_hp_pct": None,
                "pet_min_hp_pct": None,
                "alarm_count": 0,
                "disconnect_count": 0,
            }],
            "daily_summaries": [{
                "character_name": "국민의힘",
                "account_label": "계정1",
                "alarm_count": 0,
                "disconnect_count": 0,
            }],
        }
        extra = app._homepage_extra_payload(payload)
        char = payload["characters"][0]
        daily = payload["daily_summaries"][0]
        self.assertEqual(char["min_hp_pct"], 72.5)
        self.assertEqual(char["pet_min_hp_pct"], 88.0)
        self.assertEqual(char["alarm_count"], 2)
        self.assertEqual(char["disconnect_count"], 1)
        self.assertEqual(char["monitor_state"], "warning")
        self.assertEqual(daily["alarm_count"], 2)
        self.assertEqual(daily["disconnect_count"], 1)
        self.assertEqual(len(extra["advanced_monitor"]), 1)
        self.assertEqual(extra["advanced_monitor"][0]["character_name"], "국민의힘")


if __name__ == "__main__":
    unittest.main()
