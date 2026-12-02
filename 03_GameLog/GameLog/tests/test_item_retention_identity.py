import datetime, os, sqlite3, tempfile, unittest
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from retention import compact_db

class ItemRetentionIdentityTests(unittest.TestCase):
    def setUp(self):
        self.path = tempfile.mktemp(suffix='.sqlite')
        c = sqlite3.connect(self.path)
        c.executescript('''
        CREATE TABLE progress_samples(id INTEGER PRIMARY KEY,captured_at TEXT,character_name TEXT,server_name TEXT,character_key TEXT,character_id TEXT,level INTEGER,exp_total INTEGER,exp_percent REAL,total_adena INTEGER);
        CREATE TABLE item_scans(id INTEGER PRIMARY KEY,captured_at TEXT,item_type TEXT,items_json TEXT,adena INTEGER,source_text TEXT,character_key TEXT,character_id TEXT,character_name TEXT,server_name TEXT);
        CREATE TABLE item_total_samples(id INTEGER PRIMARY KEY,captured_at TEXT,items_json TEXT,character_key TEXT,character_id TEXT,character_name TEXT,server_name TEXT);
        CREATE TABLE network_json(id INTEGER PRIMARY KEY,captured_at TEXT); CREATE TABLE snapshots(id INTEGER PRIMARY KEY,captured_at TEXT);
        ''')
        old=(datetime.datetime.now().astimezone()-datetime.timedelta(days=100)).isoformat(timespec='seconds')
        for key,cid,name,server,items,adena in [
            ('id:A','101','A','데포로쥬','[{"name":"장궁","count":1}]',100),
            ('id:B','202','B','데포로쥬','[{"name":"단검","count":2}]',200)]:
            c.execute('INSERT INTO item_scans(captured_at,item_type,items_json,adena,character_key,character_id,character_name,server_name) VALUES(?,?,?,?,?,?,?,?)',(old,'인벤토리',items,adena,key,cid,name,server))
            c.execute('INSERT INTO item_total_samples(captured_at,items_json,character_key,character_id,character_name,server_name) VALUES(?,?,?,?,?,?)',(old,items,key,cid,name,server))
        c.commit(); c.close()
    def tearDown(self):
        if os.path.exists(self.path): os.unlink(self.path)
    def test_item_scan_and_total_daily_rows_remain_character_scoped(self):
        compact_db(self.path)
        c=sqlite3.connect(self.path)
        rows=c.execute('SELECT character_key,character_name,items_json,adena,scan_count FROM item_daily_summaries WHERE identity_status="known" ORDER BY character_key').fetchall()
        self.assertEqual([(r[0],r[1],r[3],r[4]) for r in rows],[('id:A','A',100,1),('id:B','B',200,1)])
        totals=c.execute('SELECT character_key,character_name,items_json,sample_count FROM item_total_daily_summaries WHERE identity_status="known" ORDER BY character_key').fetchall()
        self.assertEqual([(r[0],r[1],r[3]) for r in totals],[('id:A','A',1),('id:B','B',1)])
        self.assertEqual(c.execute('SELECT COUNT(*) FROM item_scans').fetchone()[0],0)
        self.assertEqual(c.execute('SELECT COUNT(*) FROM item_total_samples').fetchone()[0],0)
        c.close()
    def test_old_unscoped_item_summary_is_preserved_as_unassigned(self):
        c=sqlite3.connect(self.path)
        c.execute('CREATE TABLE item_daily_summaries(summary_date TEXT,item_type TEXT,items_json TEXT,adena INTEGER,scan_count INTEGER,updated_at TEXT,PRIMARY KEY(summary_date,item_type))')
        c.execute('INSERT INTO item_daily_summaries VALUES(?,?,?,?,?,?)',('2020-01-01','인벤토리','[]',99,3,'2020-01-01'))
        c.commit(); c.close()
        compact_db(self.path)
        c=sqlite3.connect(self.path)
        row=c.execute('SELECT character_key,identity_status,scan_count,adena FROM item_daily_summaries WHERE summary_date="2020-01-01"').fetchone()
        self.assertEqual(row,('legacy:unassigned','legacy_unassigned',3,99))
        c.close()

if __name__=='__main__': unittest.main()
