# Character-scoped 90-day local detail retention and safe daily compaction.
import sqlite3, datetime
from pathlib import Path
DETAIL_DAYS = 90

def _cutoff():
    return (datetime.datetime.now().astimezone() - datetime.timedelta(days=DETAIL_DAYS)).date().isoformat()

def _ensure_progress_summary_schema(conn):
    cols = {r[1] for r in conn.execute("PRAGMA table_info(progress_daily_summaries)")}
    if not cols:
        conn.execute("""CREATE TABLE progress_daily_summaries(
          summary_date TEXT NOT NULL, character_key TEXT NOT NULL DEFAULT '', character_id TEXT NOT NULL DEFAULT '',
          character_name TEXT NOT NULL DEFAULT '', server_name TEXT NOT NULL DEFAULT '', identity_status TEXT NOT NULL DEFAULT 'known',
          start_level INTEGER, end_level INTEGER, start_exp INTEGER, end_exp INTEGER, start_percent REAL, end_percent REAL,
          exp_delta INTEGER, percent_delta REAL, start_adena INTEGER, end_adena INTEGER, adena_delta INTEGER,
          sample_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
          PRIMARY KEY(summary_date, server_name, character_key, character_id, character_name))""")
        return
    required = {'character_key','character_id','server_name','identity_status'}
    pk = [r[1] for r in sorted((r for r in conn.execute("PRAGMA table_info(progress_daily_summaries)") if r[5]), key=lambda x:x[5])]
    if required.issubset(cols) and pk == ['summary_date','server_name','character_key','character_id','character_name']:
        return
    # Preserve every legacy summary row without guessing its account/character identity.
    conn.execute("ALTER TABLE progress_daily_summaries RENAME TO progress_daily_summaries_legacy12")
    conn.execute("""CREATE TABLE progress_daily_summaries(
      summary_date TEXT NOT NULL, character_key TEXT NOT NULL DEFAULT '', character_id TEXT NOT NULL DEFAULT '',
      character_name TEXT NOT NULL DEFAULT '', server_name TEXT NOT NULL DEFAULT '', identity_status TEXT NOT NULL DEFAULT 'known',
      start_level INTEGER, end_level INTEGER, start_exp INTEGER, end_exp INTEGER, start_percent REAL, end_percent REAL,
      exp_delta INTEGER, percent_delta REAL, start_adena INTEGER, end_adena INTEGER, adena_delta INTEGER,
      sample_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
      PRIMARY KEY(summary_date, server_name, character_key, character_id, character_name))""")
    oldcols = {r[1] for r in conn.execute("PRAGMA table_info(progress_daily_summaries_legacy12)")}
    names = ['summary_date','character_name','start_level','end_level','start_exp','end_exp','start_percent','end_percent','exp_delta','percent_delta','start_adena','end_adena','adena_delta','sample_count','updated_at']
    select = ','.join(n if n in oldcols else ("'' AS "+n if n in ('character_name','updated_at') else 'NULL AS '+n) for n in names)
    rows = conn.execute('SELECT '+select+' FROM progress_daily_summaries_legacy12').fetchall()
    for row in rows:
        d=dict(zip(names,row))
        conn.execute("""INSERT OR IGNORE INTO progress_daily_summaries(summary_date,character_key,character_id,character_name,server_name,identity_status,
          start_level,end_level,start_exp,end_exp,start_percent,end_percent,exp_delta,percent_delta,start_adena,end_adena,adena_delta,sample_count,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (d['summary_date'],'legacy:unassigned','','','', 'legacy_unassigned',d['start_level'],d['end_level'],d['start_exp'],d['end_exp'],d['start_percent'],d['end_percent'],d['exp_delta'],d['percent_delta'],d['start_adena'],d['end_adena'],d['adena_delta'],d['sample_count'] or 0,d['updated_at'] or datetime.datetime.now().astimezone().isoformat(timespec='seconds')))
    conn.execute("DROP TABLE progress_daily_summaries_legacy12")

def compact_db(db_path):
    db_path=Path(db_path)
    if not db_path.exists(): return {"skipped":"db_missing"}
    cutoff=_cutoff(); conn=sqlite3.connect(db_path,timeout=15); conn.row_factory=sqlite3.Row; result={}
    try:
        conn.execute("PRAGMA busy_timeout=15000"); conn.execute("BEGIN IMMEDIATE")
        progress_cols = {r[1] for r in conn.execute("PRAGMA table_info(progress_samples)")}
        for col, typ in (("server_name", "TEXT DEFAULT ''"), ("character_key", "TEXT NOT NULL DEFAULT ''"), ("character_id", "TEXT DEFAULT ''")):
            if col not in progress_cols:
                conn.execute(f"ALTER TABLE progress_samples ADD COLUMN {col} {typ}")
        _ensure_progress_summary_schema(conn)
        for table in ("item_scans", "item_total_samples"):
            cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
            for col, typ in (("character_key", "TEXT NOT NULL DEFAULT ''"), ("character_id", "TEXT DEFAULT ''"), ("character_name", "TEXT DEFAULT ''"), ("server_name", "TEXT DEFAULT ''")):
                if cols and col not in cols:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {typ}")
        def ensure_identity_summary(table, date_col, kind_col=None):
            cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
            pk = [r[1] for r in sorted((r for r in conn.execute(f"PRAGMA table_info({table})") if r[5]), key=lambda x:x[5])]
            identity = ["character_key", "character_id", "character_name", "server_name", "identity_status"]
            wanted_pk = [date_col] + ([kind_col] if kind_col else []) + identity[:4]
            if cols and set(identity).issubset(cols) and pk == wanted_pk:
                return
            if cols:
                legacy = table + "_legacy13"
                conn.execute(f"DROP TABLE IF EXISTS {legacy}")
                conn.execute(f"ALTER TABLE {table} RENAME TO {legacy}")
            if kind_col:
                conn.execute(f"""CREATE TABLE {table}(
                    {date_col} TEXT NOT NULL, {kind_col} TEXT NOT NULL,
                    character_key TEXT NOT NULL DEFAULT '', character_id TEXT NOT NULL DEFAULT '',
                    character_name TEXT NOT NULL DEFAULT '', server_name TEXT NOT NULL DEFAULT '',
                    identity_status TEXT NOT NULL DEFAULT 'known',
                    items_json TEXT NOT NULL DEFAULT '[]', adena INTEGER,
                    scan_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
                    PRIMARY KEY({','.join(wanted_pk)}))""")
            else:
                conn.execute(f"""CREATE TABLE {table}(
                    {date_col} TEXT NOT NULL, character_key TEXT NOT NULL DEFAULT '',
                    character_id TEXT NOT NULL DEFAULT '', character_name TEXT NOT NULL DEFAULT '',
                    server_name TEXT NOT NULL DEFAULT '', identity_status TEXT NOT NULL DEFAULT 'known',
                    items_json TEXT NOT NULL DEFAULT '[]', sample_count INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL, PRIMARY KEY({','.join(wanted_pk)}))""")
            if cols:
                legacy_cols = {r[1] for r in conn.execute(f"PRAGMA table_info({legacy})")}
                rows = conn.execute(f"SELECT * FROM {legacy}").fetchall()
                for old in rows:
                    d = dict(zip([x[1] for x in conn.execute(f"PRAGMA table_info({legacy})")], old))
                    date_value = d.get(date_col) or ""
                    kind_value = d.get(kind_col) if kind_col else None
                    values = [date_value]
                    if kind_col: values.append(kind_value or "unknown")
                    values += ["legacy:unassigned", "", "", "", "legacy_unassigned", d.get("items_json") or "[]"]
                    if kind_col:
                        values += [d.get("adena"), int(d.get("scan_count") or 0)]
                    else:
                        values += [int(d.get("sample_count") or 0)]
                    values += [d.get("updated_at") or datetime.datetime.now().astimezone().isoformat(timespec="seconds")]
                    placeholders = ",".join("?" for _ in values)
                    conn.execute(f"INSERT OR IGNORE INTO {table} VALUES({placeholders})", values)
                conn.execute(f"DROP TABLE {legacy}")
        
        ensure_identity_summary("item_daily_summaries", "summary_date", "item_type")
        ensure_identity_summary("item_total_daily_summaries", "summary_date")
        days=[r[0] for r in conn.execute("SELECT DISTINCT substr(captured_at,1,10) FROM progress_samples WHERE substr(captured_at,1,10) < ? ORDER BY 1",(cutoff,))]
        for day in days:
            groups=conn.execute("""SELECT COALESCE(server_name,''),COALESCE(character_key,''),COALESCE(character_id,''),COALESCE(character_name,'')
              FROM progress_samples WHERE substr(captured_at,1,10)=? GROUP BY 1,2,3,4 ORDER BY 1,2,3,4""",(day,)).fetchall()
            for server,key,cid,name in groups:
                rows=conn.execute("""SELECT captured_at,character_name,server_name,character_key,character_id,level,exp_total,exp_percent,total_adena
                  FROM progress_samples WHERE substr(captured_at,1,10)=? AND COALESCE(server_name,'')=? AND COALESCE(character_key,'')=?
                  AND COALESCE(character_id,'')=? AND COALESCE(character_name,'')=? ORDER BY id""",(day,server,key,cid,name)).fetchall()
                if not rows: continue
                first,last=rows[0],rows[-1]
                ed=int(last['exp_total'])-int(first['exp_total']) if first['exp_total'] is not None and last['exp_total'] is not None else None
                pd=float(last['exp_percent'])-float(first['exp_percent']) if first['exp_percent'] is not None and last['exp_percent'] is not None and first['level']==last['level'] else None
                ad=int(last['total_adena'])-int(first['total_adena']) if first['total_adena'] is not None and last['total_adena'] is not None else None
                status='known' if key or cid or name else 'legacy_unassigned'
                conn.execute("""INSERT INTO progress_daily_summaries(summary_date,character_key,character_id,character_name,server_name,identity_status,
                  start_level,end_level,start_exp,end_exp,start_percent,end_percent,exp_delta,percent_delta,start_adena,end_adena,adena_delta,sample_count,updated_at)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(summary_date,server_name,character_key,character_id,character_name) DO UPDATE SET
                  identity_status=excluded.identity_status,start_level=excluded.start_level,end_level=excluded.end_level,start_exp=excluded.start_exp,end_exp=excluded.end_exp,
                  start_percent=excluded.start_percent,end_percent=excluded.end_percent,exp_delta=excluded.exp_delta,percent_delta=excluded.percent_delta,
                  start_adena=excluded.start_adena,end_adena=excluded.end_adena,adena_delta=excluded.adena_delta,sample_count=excluded.sample_count,updated_at=excluded.updated_at""",
                  (day,key,cid,name,server,status,first['level'],last['level'],first['exp_total'],last['exp_total'],first['exp_percent'],last['exp_percent'],ed,pd,first['total_adena'],last['total_adena'],ad,len(rows),datetime.datetime.now().astimezone().isoformat(timespec='seconds')))
                v=conn.execute("SELECT sample_count,end_exp,end_adena FROM progress_daily_summaries WHERE summary_date=? AND server_name=? AND character_key=? AND character_id=? AND character_name=?",(day,server,key,cid,name)).fetchone()
                if not v or int(v['sample_count'])!=len(rows) or v['end_exp']!=last['exp_total'] or v['end_adena']!=last['total_adena']: raise RuntimeError(f"progress summary validation failed for {day}/{server}/{name}")
                result['progress_groups']=result.get('progress_groups',0)+1
            result['progress_days']=result.get('progress_days',0)+1
        itemdates=conn.execute("""SELECT DISTINCT substr(captured_at,1,10) FROM item_scans
            WHERE substr(captured_at,1,10) < ? ORDER BY 1""",(cutoff,)).fetchall()
        for (day,) in itemdates:
            groups=conn.execute("""SELECT COALESCE(item_type,''),COALESCE(character_key,''),COALESCE(character_id,''),
                COALESCE(character_name,''),COALESCE(server_name,'') FROM item_scans
                WHERE substr(captured_at,1,10)=? GROUP BY 1,2,3,4,5 ORDER BY 1,2,3,4,5""",(day,)).fetchall()
            for typ,key,cid,name,server in groups:
                r=conn.execute("""SELECT items_json,adena FROM item_scans WHERE item_type=?
                    AND substr(captured_at,1,10)=? AND COALESCE(character_key,'')=?
                    AND COALESCE(character_id,'')=? AND COALESCE(character_name,'')=?
                    AND COALESCE(server_name,'')=? ORDER BY id DESC LIMIT 1""",
                    (typ,day,key,cid,name,server)).fetchone()
                cnt=conn.execute("""SELECT COUNT(*) FROM item_scans WHERE item_type=?
                    AND substr(captured_at,1,10)=? AND COALESCE(character_key,'')=?
                    AND COALESCE(character_id,'')=? AND COALESCE(character_name,'')=?
                    AND COALESCE(server_name,'')=?""",(typ,day,key,cid,name,server)).fetchone()[0]
                status='known' if key or cid or name else 'legacy_unassigned'
                conn.execute("""INSERT INTO item_daily_summaries(summary_date,item_type,character_key,character_id,
                    character_name,server_name,identity_status,items_json,adena,scan_count,updated_at)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(summary_date,item_type,character_key,character_id,character_name,server_name)
                    DO UPDATE SET identity_status=excluded.identity_status,items_json=excluded.items_json,
                    adena=excluded.adena,scan_count=excluded.scan_count,updated_at=excluded.updated_at""",
                    (day,typ,key,cid,name,server,status,r['items_json'] if r else '[]',r['adena'] if r else None,cnt,
                     datetime.datetime.now().astimezone().isoformat(timespec='seconds')))
                check=conn.execute("""SELECT scan_count,items_json,adena FROM item_daily_summaries WHERE
                    summary_date=? AND item_type=? AND character_key=? AND character_id=? AND character_name=? AND server_name=?""",
                    (day,typ,key,cid,name,server)).fetchone()
                if not check or int(check['scan_count'])!=cnt or check['items_json']!=(r['items_json'] if r else '[]') or check['adena']!=(r['adena'] if r else None):
                    raise RuntimeError(f"item scan summary validation failed for {day}/{typ}/{server}/{name}")
        totaldates=conn.execute("SELECT DISTINCT substr(captured_at,1,10) FROM item_total_samples WHERE substr(captured_at,1,10) < ? ORDER BY 1",(cutoff,)).fetchall()
        for (day,) in totaldates:
            groups=conn.execute("""SELECT COALESCE(character_key,''),COALESCE(character_id,''),
                COALESCE(character_name,''),COALESCE(server_name,'') FROM item_total_samples
                WHERE substr(captured_at,1,10)=? GROUP BY 1,2,3,4 ORDER BY 1,2,3,4""",(day,)).fetchall()
            for key,cid,name,server in groups:
                rows=conn.execute("""SELECT items_json FROM item_total_samples WHERE substr(captured_at,1,10)=?
                    AND COALESCE(character_key,'')=? AND COALESCE(character_id,'')=?
                    AND COALESCE(character_name,'')=? AND COALESCE(server_name,'')=? ORDER BY id""",
                    (day,key,cid,name,server)).fetchall()
                if not rows: continue
                latest=rows[-1][0]; status='known' if key or cid or name else 'legacy_unassigned'
                conn.execute("""INSERT INTO item_total_daily_summaries(summary_date,character_key,character_id,
                    character_name,server_name,identity_status,items_json,sample_count,updated_at)
                    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(summary_date,character_key,character_id,character_name,server_name)
                    DO UPDATE SET identity_status=excluded.identity_status,items_json=excluded.items_json,
                    sample_count=excluded.sample_count,updated_at=excluded.updated_at""",
                    (day,key,cid,name,server,status,latest,len(rows),datetime.datetime.now().astimezone().isoformat(timespec='seconds')))
                check=conn.execute("""SELECT sample_count,items_json FROM item_total_daily_summaries WHERE
                    summary_date=? AND character_key=? AND character_id=? AND character_name=? AND server_name=?""",
                    (day,key,cid,name,server)).fetchone()
                if not check or int(check['sample_count'])!=len(rows) or check['items_json']!=latest:
                    raise RuntimeError(f"item total summary validation failed for {day}/{server}/{name}")
        pdel=conn.execute("DELETE FROM progress_samples WHERE substr(captured_at,1,10) < ?",(cutoff,)).rowcount
        idel=conn.execute("DELETE FROM item_scans WHERE substr(captured_at,1,10) < ?",(cutoff,)).rowcount
        tdel=conn.execute("DELETE FROM item_total_samples WHERE substr(captured_at,1,10) < ?",(cutoff,)).rowcount
        nold=conn.execute("DELETE FROM network_json WHERE substr(captured_at,1,10) < ?",(cutoff,)).rowcount
        sold=conn.execute("DELETE FROM snapshots WHERE substr(captured_at,1,10) < ?",(cutoff,)).rowcount
        conn.commit(); result.update(cutoff=cutoff,deleted_progress_samples=pdel,deleted_item_scans=idel,deleted_item_total_samples=tdel,deleted_network_json=nold,deleted_snapshots=sold)
    except Exception: conn.rollback(); raise
    finally: conn.close()
    return result

def retention_loop(db_path, stop_event):
    while not stop_event.wait(24 * 60 * 60):
        try: compact_db(db_path)
        except Exception: pass
