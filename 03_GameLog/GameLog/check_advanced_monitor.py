# -*- coding: utf-8 -*-
"""고급형 감시 집계(경보/끊김)가 왜 0으로 나오는지 확인하는 진단 스크립트 - 읽기 전용

사용법 (03_GameLog\\GameLog 폴더에서, 고급형을 켠 상태로):
    python check_advanced_monitor.py        (계정1)
    python check_advanced_monitor.py 2      (계정2)

확인하는 것
  1) 고급형이 저장하는 파일(advanced_monitor.sqlite3)에 오늘 데이터가 실제로 쌓이고 있는가
  2) 쌓인 경보/끊김 합계가 실제로 0인가 (정말 한 번도 안 울린 것인지)
  3) 대시보드가 '오늘 대표 캐릭터'의 감시 기록을 찾을 때 쓰는 식별값(uid)이 저장된 것과 일치하는가
  4) 지금 켜져 있는 대시보드가 실제로 내려주는 값
"""
import json
import os
import sqlite3
import sys
import urllib.request
from datetime import datetime
from pathlib import Path

try:
    sys.stdout.reconfigure(errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
BASE = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "GameLogLocal"
PARTS = ("hp1", "hp2", "mp", "pet", "monster", "redblood")


def hr(t):
    print("\n" + "=" * 8 + f" {t} " + "=" * 8)


def totals(stats):
    a = d = s = 0
    mins = {}
    for k in PARTS:
        v = (stats or {}).get(k) or {}
        a += int(v.get("alarm_count") or 0)
        d += int(v.get("disconnect_count") or 0)
        s += int(v.get("sample_count") or 0)
        if v.get("min_pct") is not None:
            mins[k] = v.get("min_pct")
    return a, d, s, mins


def main():
    account = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] in ("1", "2") else "1"
    label = f"계정{account}"
    port = 8765 if account == "1" else 8766
    game_db = BASE / ("gamelog.sqlite3" if account == "1" else "gamelog-account2.sqlite3")
    mon_db = BASE / "advanced_monitor.sqlite3"
    today = datetime.now().astimezone().date().isoformat()
    verdict = []

    hr("0. 기본 정보")
    print("계정            :", label)
    print("오늘 날짜(키)   :", today)
    print("감시 DB         :", mon_db, "(있음)" if mon_db.exists() else "(없음)")
    print("게임로그 DB     :", game_db, "(있음)" if game_db.exists() else "(없음)")
    if not mon_db.exists():
        print("\n★ 감시 DB 파일이 없습니다 → 고급형(LinMonitor)이 한 번도 집계를 저장하지 못했습니다.")
        print("  고급형이 켜져 있고 감시창(HP/MP/펫)이 설정되어 있는지 확인하세요.")
        return

    con = sqlite3.connect(f"file:{mon_db.as_posix()}?mode=ro", uri=True, timeout=10)
    con.row_factory = sqlite3.Row

    hr("1. 감시 DB 테이블 / 최근 기록")
    tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
    print("테이블:", tables)
    for t in ("monitor_daily_stats", "monitor_account_daily_stats", "monitor_character_daily_stats"):
        if t not in tables:
            print(f"  {t}: (없음)")
            continue
        n = con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
        print(f"  {t}: {n}행")
        order = "updated_at DESC"
        for r in con.execute(f"SELECT * FROM {t} ORDER BY {order} LIMIT 6"):
            d = dict(r)
            try:
                a, dc, s, mins = totals(json.loads(d.get("stats_json") or "{}"))
            except Exception:
                a = dc = s = -1
                mins = {}
            name = d.get("character_name", "")
            lab = d.get("account_label", "")
            uid = (d.get("character_uid") or "")[:16]
            print(f"    {d.get('summary_date')} {lab:<5} {name:<10} uid={uid:<16} 갱신={d.get('updated_at')}  경보합={a} 끊김합={dc} 표본합={s}")

    hr("2. 오늘 기록의 부위별 상세")
    shown = False
    for t in ("monitor_character_daily_stats", "monitor_account_daily_stats", "monitor_daily_stats"):
        if t not in tables:
            continue
        for r in con.execute(f"SELECT * FROM {t} WHERE summary_date=?", (today,)):
            d = dict(r)
            shown = True
            st = json.loads(d.get("stats_json") or "{}")
            print(f"  [{t}] {d.get('account_label','')} {d.get('character_name','')}")
            for k in PARTS:
                v = st.get(k) or {}
                print(f"     {k:<9} 최저%={v.get('min_pct')}  경보={v.get('alarm_count')}  끊김={v.get('disconnect_count')}  표본={v.get('sample_count')}")
    if not shown:
        print("  ★ 오늘 날짜(%s) 행이 하나도 없습니다 → 오늘 고급형이 집계를 저장하지 않았습니다." % today)
        verdict.append("N) 오늘 날짜의 감시 기록이 없음 (고급형이 오늘 저장하지 않음 / 날짜 키 불일치)")

    hr("3. 대시보드가 찾는 식별값(uid) vs 저장된 식별값")
    stored_uids = {}
    if "monitor_character_daily_stats" in tables:
        for r in con.execute("SELECT * FROM monitor_character_daily_stats WHERE summary_date=?", (today,)):
            stored_uids[r["character_uid"]] = dict(r)
    latest = None
    if game_db.exists():
        g = sqlite3.connect(f"file:{game_db.as_posix()}?mode=ro", uri=True, timeout=10)
        g.row_factory = sqlite3.Row
        try:
            row = g.execute("SELECT character_id, character_name, server_name FROM progress_samples ORDER BY id DESC LIMIT 1").fetchone()
            latest = dict(row) if row else None
        except Exception as e:
            print("  게임로그 최신 샘플 조회 실패:", e)
    print("  대시보드가 보는 '현재 대표 캐릭터'(게임로그 최신 샘플):", latest)
    if latest:
        try:
            from character_identity import character_uid
            uid = character_uid(label, latest.get("server_name"), latest.get("character_id"), latest.get("character_name"))
            print("  대시보드가 계산한 uid :", uid)
            print("  저장된 uid 목록(오늘) :", [f"{v.get('character_name')}:{k[:14]}" for k, v in stored_uids.items()] or "없음")
            if uid in stored_uids:
                print("  → 일치: 대시보드는 이 캐릭터의 기록을 정상적으로 찾습니다.")
            elif stored_uids:
                print("  ★ 불일치: 저장된 기록은 있는데 대시보드가 다른 uid 로 찾고 있습니다.")
                verdict.append("U) uid 불일치: 고급형이 저장한 식별값과 대시보드가 계산한 식별값이 다름 → 경보가 0으로 보임")
            else:
                print("  (오늘 캐릭터 단위 기록 없음 → 계정 단위 기록으로 대체 조회)")
        except Exception as e:
            print("  uid 계산 실패(character_identity.py 를 같은 폴더에 두세요):", e)

    hr("4. 지금 켜져 있는 대시보드의 응답 (advanced_monitor)")
    url = f"http://127.0.0.1:{port}/api/analytics"
    try:
        with urllib.request.urlopen(url, timeout=8) as r:
            data = json.loads(r.read().decode("utf-8", errors="replace"))
        am = data.get("advanced_monitor") or {}
        a, dc, s, mins = totals(am.get("stats"))
        print(f"  available={am.get('available')} scope={am.get('scope')} 날짜={am.get('summary_date')} 캐릭터={am.get('character_name')}")
        print(f"  경보합={a} 끊김합={dc} 표본합={s} 최저%={mins}")
        if not am.get("available"):
            verdict.append("A) 대시보드가 감시 기록을 찾지 못함 (available=False)")
        elif a == 0 and s > 0:
            print("  → 표본은 쌓이는데 경보가 0: 감시는 동작 중이고, 경보가 실제로 한 번도 울리지 않은 상태입니다.")
            verdict.append("Z) 감시는 정상 동작 중이며 오늘 경보가 실제로 0회 (집계 오류 아님)")
        elif s == 0:
            verdict.append("S) 감시 표본이 0개: 고급형이 HP/MP 등을 읽고 있지 않음 (감시창 설정/인식 확인)")
    except Exception as e:
        print(f"  접속 실패: {url} ({e!r}) → 수집기/고급형이 꺼져 있거나 포트가 다름")

    hr("판정")
    if verdict:
        for v in verdict:
            print(" ★", v)
    else:
        print(" 문제를 찾지 못했습니다. 위 출력 전체를 보내 주세요.")


if __name__ == "__main__":
    main()
