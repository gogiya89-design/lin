import datetime, os, sqlite3, tempfile, unittest
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from retention import compact_db

class RetentionTests(unittest.TestCase):
    def setUp(self):
        self.path=tempfile.mktemp(suffix='.sqlite')
        c=sqlite3.connect(self.path)
        c.executescript('''CREATE TABLE progress_samples(id INTEGER PRIMARY KEY,captured_at TEXT,character_name TEXT,level INTEGER,exp_total INTEGER,exp_percent REAL,total_adena INTEGER);
        CREATE TABLE item_scans(id INTEGER PRIMARY KEY,captured_at TEXT,item_type TEXT,items_json TEXT,adena INTEGER);
        CREATE TABLE item_total_samples(id INTEGER PRIMARY KEY,captured_at TEXT,items_json TEXT);
        CREATE TABLE network_json(id INTEGER PRIMARY KEY,captured_at TEXT); CREATE TABLE snapshots(id INTEGER PRIMARY KEY,captured_at TEXT);''')
        old=(datetime.datetime.now().astimezone()-datetime.timedelta(days=100)).isoformat(timespec='seconds')
        recent=datetime.datetime.now().astimezone().isoformat(timespec='seconds')
        c.executemany('INSERT INTO progress_samples(captured_at,character_name,level,exp_total,exp_percent,total_adena) VALUES(?,?,?,?,?,?)',[(old,'Test',40,1000,10.0,5000),(old,'Test',40,1200,10.2,6000),(recent,'Test',40,1300,10.3,6500)])
        c.execute('INSERT INTO item_scans(captured_at,item_type,items_json,adena) VALUES(?,?,?,?)',(old,'인벤토리','[]',1))
        c.execute('INSERT INTO item_total_samples(captured_at,items_json) VALUES(?,?)',(old,'[]'))
        c.commit(); c.close()
    def tearDown(self):
        if os.path.exists(self.path): os.unlink(self.path)
    def test_compacts_and_validates_before_deletion(self):
        result=compact_db(self.path); c=sqlite3.connect(self.path)
        self.assertEqual(c.execute('SELECT COUNT(*) FROM progress_samples').fetchone()[0],1)
        self.assertEqual(c.execute('SELECT sample_count,exp_delta,adena_delta FROM progress_daily_summaries').fetchone(),(2,200,1000))
        self.assertEqual(c.execute('SELECT scan_count FROM item_daily_summaries').fetchone()[0],1)
        self.assertEqual(c.execute('SELECT sample_count FROM item_total_daily_summaries').fetchone()[0],1)
        self.assertEqual(result['deleted_progress_samples'],2)
        c.close()
    def test_recent_details_remain(self):
        compact_db(self.path); c=sqlite3.connect(self.path)
        self.assertEqual(c.execute('SELECT COUNT(*) FROM progress_samples').fetchone()[0],1)
        c.close()

if __name__=='__main__': unittest.main()
