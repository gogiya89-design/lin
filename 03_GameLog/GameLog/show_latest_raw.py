# -*- coding: utf-8 -*-
"""가장 최근 1건의 PlayNC 원문만 보여주는 스크립트 (읽기 전용, DB를 수정하지 않음)

보여주는 것: ① 그 원문이 DB에 마지막으로 들어온 시각(몇 시 몇 분 몇 초) ② 원문 전체
보여주지 않는 것: 과거 기록, 여러 건 합산, 해석/판정

사용법 (cmd, 어느 폴더에서든):
    python show_latest_raw.py              계정1 · /api/character/list 최신 1건
    python show_latest_raw.py 2            계정2
    python show_latest_raw.py --endpoint profile    다른 응답(예: /api/character/profile)

전체 원문은 같은 폴더의 latest_raw_계정N.json 파일로도 저장됩니다.
"""
import argparse
import json
import os
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

try:
    sys.stdout.reconfigure(errors="replace")
except Exception:
    pass

BASE = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "GameLogLocal"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("account", nargs="?", default="1", choices=["1", "2"])
    ap.add_argument("--endpoint", default="character/list", help="예: character/list, character/profile")
    ap.add_argument("--db", default="")
    args = ap.parse_args()

    db = Path(args.db) if args.db else BASE / ("gamelog.sqlite3" if args.account == "1" else "gamelog-account2.sqlite3")
    if not db.exists():
        print("DB 파일이 없습니다:", db)
        return

    con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True, timeout=10)
    con.row_factory = sqlite3.Row
    row = con.execute(
        "SELECT id, captured_at, status, body_bytes, host_path, route_context, body "
        "FROM network_json WHERE host_path LIKE ? ORDER BY captured_at DESC, id DESC LIMIT 1",
        (f"%/api/{args.endpoint}%",),
    ).fetchone()

    print(f"DB      : {db}")
    print(f"대상    : /api/{args.endpoint}  (가장 최근 1건)")
    if not row:
        print("\n저장된 원문이 한 건도 없습니다.")
        return

    dt = None
    try:
        dt = datetime.fromisoformat(str(row["captured_at"]).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.astimezone()
        dt = dt.astimezone()  # PC 현지 시각으로
    except Exception:
        pass

    print("-" * 60)
    if dt:
        sec = int((datetime.now().astimezone() - dt).total_seconds())
        if sec < 0:
            ago = "방금"
        elif sec < 90:
            ago = f"{sec}초 전"
        elif sec < 5400:
            ago = f"{sec // 60}분 전"
        else:
            ago = f"{sec // 3600}시간 {(sec % 3600) // 60}분 전"
        print(f"수신 시각 : {dt.strftime('%Y-%m-%d %H:%M:%S')}  ({ago})")
        print(f"현재 시각 : {datetime.now().astimezone().strftime('%Y-%m-%d %H:%M:%S')}")
    else:
        print(f"수신 시각 : {row['captured_at']}")
    print(f"HTTP      : {row['status']}   크기: {row['body_bytes']:,} bytes   (행 번호 #{row['id']})")
    print(f"수집 당시 PlayNC 화면: {row['route_context'] or '-'}")
    print("※ 같은 내용이 다시 오면 같은 행의 수신 시각만 갱신됩니다. 즉 위 시각 = PlayNC가 이 응답을 마지막으로 보내온 시각입니다.")
    print("-" * 60)

    body = row["body"]
    try:
        pretty = json.dumps(json.loads(body), ensure_ascii=False, indent=2)
    except Exception:
        pretty = body
    print(pretty)
    print("-" * 60)

    out = Path(__file__).resolve().parent / f"latest_raw_계정{args.account}.json"
    try:
        out.write_text(
            f"// 수신 시각: {row['captured_at']}  endpoint: {row['host_path']}\n{pretty}\n", encoding="utf-8"
        )
        print(f"전체 원문을 파일로도 저장했습니다 → {out}")
    except Exception as e:
        print("파일 저장 실패:", e)


if __name__ == "__main__":
    main()
