import tempfile
import unittest
from pathlib import Path
from advanced_monitor_store import default_stats, load_daily_stats, save_daily_stats

class MonitorStoreTests(unittest.TestCase):
    def test_round_trip_today_stats(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / 'monitor.sqlite3'
            stats = default_stats()
            stats['hp1'].update(min_pct=41.5, sample_count=12, alarm_count=2)
            stats['pet'].update(min_pct=77.0, sample_count=3)
            save_daily_stats(path, stats, '2026-12-02')
            loaded = load_daily_stats(path, '2026-12-02')
            self.assertEqual(loaded['hp1']['min_pct'], 41.5)
            self.assertEqual(loaded['hp1']['sample_count'], 12)
            self.assertEqual(loaded['hp1']['alarm_count'], 2)
            self.assertEqual(loaded['pet']['min_pct'], 77.0)

    def test_days_are_preserved_independently(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / 'monitor.sqlite3'
            a = default_stats(); a['hp1']['sample_count'] = 10
            b = default_stats(); b['hp1']['sample_count'] = 2
            save_daily_stats(path, a, '2026-12-01')
            save_daily_stats(path, b, '2026-12-02')
            self.assertEqual(load_daily_stats(path, '2026-12-01')['hp1']['sample_count'], 10)
            self.assertEqual(load_daily_stats(path, '2026-12-02')['hp1']['sample_count'], 2)

    def test_missing_day_returns_clean_defaults(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / 'monitor.sqlite3'
            self.assertEqual(load_daily_stats(path, '2026-12-03'), default_stats())

    def test_invalid_values_are_sanitized(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / 'monitor.sqlite3'
            data = default_stats(); data['hp1'].update(min_pct=120, sample_count=-5, alarm_count='3')
            save_daily_stats(path, data, '2026-12-02')
            got = load_daily_stats(path, '2026-12-02')['hp1']
            self.assertEqual(got['min_pct'], 100.0)
            self.assertEqual(got['sample_count'], 0)
            self.assertEqual(got['alarm_count'], 3)

if __name__ == '__main__':
    unittest.main()

class AccountMonitorStoreTests(unittest.TestCase):
    def test_account_daily_stats_are_isolated(self):
        from advanced_monitor_store import load_account_daily_stats, save_account_daily_stats
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / 'monitor.sqlite3'
            a = default_stats(); a['pet'].update(min_pct=35.0, sample_count=8)
            b = default_stats(); b['pet'].update(min_pct=82.0, sample_count=2)
            save_account_daily_stats(path, '계정1', a, '2026-12-02')
            save_account_daily_stats(path, '계정2', b, '2026-12-02')
            self.assertEqual(load_account_daily_stats(path, '계정1', '2026-12-02')['pet']['min_pct'], 35.0)
            self.assertEqual(load_account_daily_stats(path, '계정2', '2026-12-02')['pet']['min_pct'], 82.0)

    def test_account_history_is_day_scoped(self):
        from advanced_monitor_store import load_account_daily_stats, save_account_daily_stats
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / 'monitor.sqlite3'
            a = default_stats(); a['monster']['max_count'] = 7
            b = default_stats(); b['monster']['max_count'] = 1
            save_account_daily_stats(path, '계정1', a, '2026-12-01')
            save_account_daily_stats(path, '계정1', b, '2026-12-02')
            self.assertEqual(load_account_daily_stats(path, '계정1', '2026-12-01')['monster']['max_count'], 7)
            self.assertEqual(load_account_daily_stats(path, '계정1', '2026-12-02')['monster']['max_count'], 1)

    def test_invalid_account_is_rejected(self):
        from advanced_monitor_store import save_account_daily_stats
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaises(ValueError):
                save_account_daily_stats(Path(td) / 'monitor.sqlite3', '기타', default_stats(), '2026-12-02')


class CharacterMonitorStoreTests(unittest.TestCase):
    def test_character_daily_stats_are_isolated_by_uid(self):
        import tempfile
        from pathlib import Path
        from advanced_monitor_store import save_character_daily_stats, load_character_daily_stats, default_stats
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "advanced_monitor.sqlite3"
            one = default_stats(); one["hp1"].update(min_pct=22.0, sample_count=4)
            two = default_stats(); two["hp1"].update(min_pct=71.0, sample_count=2)
            save_character_daily_stats(path, "계정1", "데포로쥬", "id-a", "캐릭터A", "uid-a", one, "2026-12-02")
            save_character_daily_stats(path, "계정1", "데포로쥬", "id-b", "캐릭터B", "uid-b", two, "2026-12-02")
            loaded_one = load_character_daily_stats(path, "계정1", "데포로쥬", "id-a", "캐릭터A", "uid-a", "2026-12-02")
            loaded_two = load_character_daily_stats(path, "계정1", "데포로쥬", "id-b", "캐릭터B", "uid-b", "2026-12-02")
            self.assertEqual(loaded_one["hp1"]["min_pct"], 22.0)
            self.assertEqual(loaded_two["hp1"]["min_pct"], 71.0)

