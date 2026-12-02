import datetime, os, sqlite3, tempfile, unittest, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from retention import compact_db

class RetentionIdentityTests(unittest.TestCase):
    def setUp(self):
        self.path=tempfile.mktemp(suffix='.sqlite')
        c=sqlite3.connect(self.path)
        c.executescript('''CREATE TABLE progress_samples(id INTEGER PRIMARY KEY,captured_at TEXT,character_name TEXT,server_name TEXT,character_key TEXT,character_id TEXT,level INTEGER,exp_total INTEGER,exp_percent REAL,total_adena INTEGER);
        CREATE TABLE item_scans(id INTEGER PRIMARY KEY,captured_at TEXT,item_type TEXT,items_json TEXT,adena INTEGER);
        CREATE TABLE item_total_samples(id INTEGER PRIMARY KEY,captured_at TEXT,items_json TEXT);
        CREATE TABLE network_json(id INTEGER PRIMARY KEY,captured_at TEXT); CREATE TABLE snapshots(id INTEGER PRIMARY KEY,captured_at TEXT);''')
        self.old=(datetime.datetime.now().astimezone()-datetime.timedelta(days=100)).isoformat(timespec='seconds')
        c.executemany('''INSERT INTO progress_samples(captured_at,character_name,server_name,character_key,character_id,level,exp_total,exp_percent,total_adena) VALUES(?,?,?,?,?,?,?,?,?)''',[
            (self.old,'A','데포로쥬','id:A','101',40,1000,10.0,5000),
            (self.old,'A','데포로쥬','id:A','101',40,1200,10.2,6000),
            (self.old,'A','켄라우헬','id:A2','202',40,5000,20.0,9000),
            (self.old,'B','데포로쥬','id:B','303',41,7000,30.0,12000)])
        c.commit(); c.close()
    def tearDown(self):
        if os.path.exists(self.path): os.unlink(self.path)
    def test_same_day_characters_and_servers_compact_independently(self):
        compact_db(self.path); c=sqlite3.connect(self.path)
        rows=c.execute('SELECT server_name,character_key,character_name,sample_count,exp_delta FROM progress_daily_summaries WHERE identity_status="known" ORDER BY server_name,character_key').fetchall()
        self.assertEqual(rows,[('데포로쥬','id:A','A',2,200),('데포로쥬','id:B','B',1,0),('켄라우헬','id:A2','A',1,0)])
        self.assertEqual(c.execute('SELECT COUNT(*) FROM progress_samples').fetchone()[0],0)
        c.close()
    def test_legacy_summary_is_preserved_as_unassigned(self):
        c=sqlite3.connect(self.path)
        c.execute('''CREATE TABLE progress_daily_summaries(summary_date TEXT PRIMARY KEY,character_name TEXT,start_level INTEGER,end_level INTEGER,start_exp INTEGER,end_exp INTEGER,start_percent REAL,end_percent REAL,exp_delta INTEGER,percent_delta REAL,start_adena INTEGER,end_adena INTEGER,adena_delta INTEGER,sample_count INTEGER,updated_at TEXT)''')
        c.execute('INSERT INTO progress_daily_summaries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',('2020-01-01','이전캐릭터',39,40,1,2,1.0,2.0,1,1.0,10,20,10,2,'2020-01-01T00:00:00'))
        c.commit(); c.close()
        compact_db(self.path); c=sqlite3.connect(self.path)
        row=c.execute('SELECT character_key,character_name,identity_status,sample_count FROM progress_daily_summaries WHERE summary_date="2020-01-01"').fetchone()
        self.assertEqual(row,('legacy:unassigned','', 'legacy_unassigned',2))
        c.close()

if __name__=='__main__': unittest.main()
