import sys
import threading
import types
import unittest
from pathlib import Path

_GAMELOG_DIR = str(Path(__file__).resolve().parent.parent / "03_GameLog" / "GameLog")
if _GAMELOG_DIR not in sys.path:
    sys.path.insert(0, _GAMELOG_DIR)

try:
    import tkinter as _tk  # noqa: F401
except ModuleNotFoundError:
    _dummy_tk = types.ModuleType("tkinter")
    _dummy_ttk = types.ModuleType("tkinter.ttk")
    _dummy_mb = types.ModuleType("tkinter.messagebox")
    _dummy_fd = types.ModuleType("tkinter.filedialog")
    _dummy_tk.ttk = _dummy_ttk
    _dummy_tk.messagebox = _dummy_mb
    _dummy_tk.filedialog = _dummy_fd
    sys.modules.setdefault("tkinter", _dummy_tk)
    sys.modules.setdefault("tkinter.ttk", _dummy_ttk)
    sys.modules.setdefault("tkinter.messagebox", _dummy_mb)
    sys.modules.setdefault("tkinter.filedialog", _dummy_fd)

from advanced_monitor_store import default_stats
from character_identity import character_uid
import LinMonitor_v9


class AccountAttributionTests(unittest.TestCase):
    def test_window_source_account_assignment_round_trip(self):
        source = LinMonitor_v9.WindowSource('w1', 'Game 1')
        source.account_label = '계정2'
        restored = LinMonitor_v9.WindowSource.from_dict(source.to_dict())
        self.assertEqual(restored.account_label, '계정2')

    def test_legacy_window_defaults_to_unassigned(self):
        restored = LinMonitor_v9.WindowSource.from_dict({'id': 'w1', 'name': 'old window'})
        self.assertEqual(restored.account_label, '미지정')

    def test_account_stats_do_not_bleed_between_accounts(self):
        app = LinMonitor_v9.LineageMonitorApp.__new__(LinMonitor_v9.LineageMonitorApp)
        app._stats_lock = threading.Lock()
        app.account_feature_stats = {'계정1': default_stats(), '계정2': default_stats()}
        app.account_feature_stats['계정1']['pet'].update(min_pct=31.0, sample_count=4)
        app.account_feature_stats['계정2']['pet'].update(min_pct=86.0, sample_count=2)
        app._compute_monitor_state = lambda account_label=None: 'normal'
        one = app._get_account_stats('계정1')
        two = app._get_account_stats('계정2')
        self.assertEqual(one['pet_min_hp_pct'], 31.0)
        self.assertEqual(two['pet_min_hp_pct'], 86.0)
        self.assertEqual(one['pet_sample_count'], 4)
        self.assertEqual(two['pet_sample_count'], 2)

    def test_character_samples_do_not_bleed_after_representative_switch(self):
        app = LinMonitor_v9.LineageMonitorApp.__new__(LinMonitor_v9.LineageMonitorApp)
        app._stats_lock = threading.Lock()
        app.character_feature_stats = {}
        current = {"account_label": "계정1", "server_name": "데포로쥬", "character_id": "A", "character_name": "캐릭터A", "character_uid": "uid-A"}
        app._resolve_account_character = lambda account, force=False: current
        app._record_character_sample("계정1", 25.0, None, None, None, None, None)
        current = {"account_label": "계정1", "server_name": "데포로쥬", "character_id": "B", "character_name": "캐릭터B", "character_uid": "uid-B"}
        app._record_character_sample("계정1", 80.0, None, None, None, None, None)
        self.assertEqual(app.character_feature_stats["uid-A"]["hp1"]["min_pct"], 25.0)
        self.assertEqual(app.character_feature_stats["uid-B"]["hp1"]["min_pct"], 80.0)

    def test_character_stats_lookup_supports_custom_homepage_slot_mapping(self):
        app = LinMonitor_v9.LineageMonitorApp.__new__(LinMonitor_v9.LineageMonitorApp)
        app._stats_lock = threading.Lock()
        app.config = {"homepage_slot1_label": "계정3", "homepage_slot2_label": "계정4"}
        local_uid = character_uid("계정1", "데포로쥬", "cid-301", "국민의힘")
        mapped_uid = character_uid("계정3", "데포로쥬", "cid-301", "국민의힘")
        self.assertNotEqual(local_uid, mapped_uid)

        app.character_feature_stats = {local_uid: default_stats()}
        app.character_feature_stats[local_uid]["hp1"].update(min_pct=44.5, sample_count=6, alarm_count=1)
        app._resolve_account_character = lambda account, force=False: (
            {
                "account_label": "계정1",
                "server_name": "데포로쥬",
                "character_id": "cid-301",
                "character_name": "국민의힘",
                "character_uid": local_uid,
            }
            if account == "계정1"
            else None
        )
        app._compute_monitor_state = lambda account_label=None: "warning"

        payload = {
            "characters": [
                {
                    "account_label": "계정3",
                    "_local_account_label": "계정1",
                    "server_name": "데포로쥬",
                    "character_id": "cid-301",
                    "character_name": "국민의힘",
                    "character_uid": mapped_uid,
                }
            ],
            "daily_summaries": [
                {
                    "account_label": "계정3",
                    "server_name": "데포로쥬",
                    "character_id": "cid-301",
                    "character_name": "국민의힘",
                    "character_uid": mapped_uid,
                }
            ],
            "hunt_sessions": [],
        }

        extra = app._homepage_extra_payload(payload)
        self.assertEqual(len(extra["advanced_monitor"]), 1)
        self.assertEqual(extra["advanced_monitor"][0]["account_label"], "계정3")
        self.assertEqual(extra["advanced_monitor"][0]["character_uid"], mapped_uid)
        self.assertEqual(extra["advanced_monitor"][0]["min_hp_pct"], 44.5)
        self.assertEqual(payload["daily_summaries"][0]["alarm_count"], 1)

        # 다른 캐릭터 UID로 바뀐 경우에는 기존처럼 stats를 붙이지 않아야 한다.
        mismatch_payload = {
            "characters": [
                {
                    "account_label": "계정3",
                    "_local_account_label": "계정1",
                    "server_name": "데포로쥬",
                    "character_id": "cid-999",
                    "character_name": "다른캐릭",
                    "character_uid": character_uid("계정3", "데포로쥬", "cid-999", "다른캐릭"),
                }
            ],
            "daily_summaries": [],
            "hunt_sessions": [],
        }
        mismatch_extra = app._homepage_extra_payload(mismatch_payload)
        self.assertEqual(mismatch_extra["advanced_monitor"], [])

    def test_placeholder_character_names_are_rejected(self):
        for bad in ("", "   ", "계정1", "계정계정1", "계정계정2", "기본 캐릭터", "로그인", "Account 1", "캐릭터"):
            self.assertTrue(LinMonitor_v9.LineageMonitorApp._is_placeholder_character_name(bad), msg=bad)
        for good in ("국민의힘", "데스나이트", "서커스단장"):
            self.assertFalse(LinMonitor_v9.LineageMonitorApp._is_placeholder_character_name(good), msg=good)


if __name__ == '__main__':
    unittest.main()
