import threading
import unittest
from advanced_monitor_store import default_stats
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

if __name__ == '__main__':
    unittest.main()
