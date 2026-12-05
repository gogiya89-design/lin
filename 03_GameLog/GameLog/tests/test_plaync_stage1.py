import datetime
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app as gamelog_app
import plaync_parser
from retention import compact_db


SAMPLE_LIST_PAYLOAD = {
    "1": [
        {
            "accountId": "0401C0B4-9B62-4523-BBEA-C630B8D1CF09",
            "adena": 5611,
            "characterId": "1010000000000030611",
            "characterName": "국민의힘",
            "encryptCharacterId": None,
            "exp": 332306362,
            "genderId": 1,
            "genderName": "여",
            "guildId": "1010000000000009596",
            "guildName": "은원",
            "level": 44,
            "location": "타락한 축복의 땅의 겨울",
            "loginTime": "2026-11-30T09:54:21.600Z",
            "logoutTime": "2026-11-28T16:10:15.847Z",
            "pcidId": 2,
            "pcidName": "요정",
            "serverId": 1,
            "serverName": "데포로쥬",
        },
        {
            "accountId": "0401C0B4-9B62-4523-BBEA-C630B8D1CF09",
            "adena": 154,
            "characterId": "1010000000000801668",
            "characterName": "린드삐오르",
            "encryptCharacterId": None,
            "exp": 4795,
            "genderId": 0,
            "genderName": "남",
            "guildId": "0",
            "guildName": "",
            "level": 9,
            "location": "기란 마을",
            "loginTime": "2026-11-28T01:00:00.000Z",
            "logoutTime": "2026-11-28T02:00:00.000Z",
            "pcidId": 0,
            "pcidName": "군주",
            "serverId": 1,
            "serverName": "데포로쥬",
        },
    ]
}

SAMPLE_PROFILE_PAYLOAD = {
    "align": "LAWFUL",
    "alignPoint": 32767,
    "cha": 9,
    "con": 13,
    "createTime": "2026-02-08T05:40:36.153+09:00",
    "dex": 18,
    "exp": 332306362,
    "expPercent": "48.8904",
    "intl": 12,
    "lastLoginTime": "2026-12-01T03:54:21.6+09:00",
    "level": 44,
    "maxHp": 356,
    "maxMp": 112,
    "nowHp": 398,
    "nowMp": 165,
    "partyName": "은원",
    "pkCount": 0,
    "str": 11,
    "wis": 12,
}

SAMPLE_PREV_LIST_PAYLOAD = {
    "1": [
        {
            **SAMPLE_LIST_PAYLOAD["1"][0],
            "adena": 5600,
            "exp": 332305924,
        },
        SAMPLE_LIST_PAYLOAD["1"][1],
    ]
}

SAMPLE_PREV_PROFILE_PAYLOAD = {
    **SAMPLE_PROFILE_PAYLOAD,
    "exp": 332305924,
    "expPercent": "48.8892",
}

SAMPLE_EQUIPMENT_PAYLOAD = {
    "items": [
        {
            "itemName": "요정족 활",
            "enchantLevel": 6,
            "bless": "blessed",
            "bodyPartName": "무기",
            "categoryName": "활",
            "iconUrl": "https://assets.plaync.com/items/elven_bow.png",
        },
        {
            "itemName": "+4 요정족 티셔츠",
            "enchant": 4,
            "bless": 0,
            "bodyPart": "상의",
            "category": "방어구",
            "iconUrl": "https://assets.plaync.com/items/elven_tshirt.png",
        },
    ]
}

SAMPLE_WAREHOUSE_INV_PAYLOAD = {
    "adena": 5611,
    "items": [
        {
            "itemName": "무기 마법 주문서",
            "amount": 2,
            "bless": "축복",
            "categoryName": "주문서",
            "iconUrl": "https://assets.plaync.com/items/weapon_scroll.png",
        },
        {
            "itemName": "초록 물약",
            "amount": 15,
            "categoryName": "물약",
        },
    ],
}


class PlayncStage1Tests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.orig_db = gamelog_app.DB
        gamelog_app.DB = Path(self.tmpdir.name) / "test_gamelog.sqlite3"
        gamelog_app.db_init()
        with gamelog_app.analytics_cache_lock:
            gamelog_app.analytics_cache.update({"at": 0.0, "payload": None, "fingerprint": None, "building": False})

    def tearDown(self):
        gamelog_app.DB = self.orig_db
        self.tmpdir.cleanup()


    def test_inventory_warehouse_and_equipment_are_isolated_by_representative_character(self):
        char_a = {"character_id": "char-A", "character_name": "캐릭터A", "server_name": "데포로쥬"}
        char_b = {"character_id": "char-B", "character_name": "캐릭터B", "server_name": "데포로쥬"}
        key_a = gamelog_app.character_identity(char_a)
        key_b = gamelog_app.character_identity(char_b)
        with gamelog_app.db_connect() as c:
            for info, key in ((char_a, key_a), (char_b, key_b)):
                c.execute(
                    "INSERT INTO progress_samples(captured_at,character_name,level,exp_total,exp_percent,server_name,character_key,character_id) VALUES(?,?,?,?,?,?,?,?)",
                    (datetime.datetime.now().astimezone().isoformat(), info["character_name"], 10, 100, 1.0, info["server_name"], key, info["character_id"]),
                )
        gamelog_app.save_dom_scan("인벤토리", [{"name": "A 전용 물약", "quantity": 5}], 100, "", char_a)
        gamelog_app.save_dom_scan("일반창고", [{"name": "A 창고 아이템", "quantity": 2}], 200, "", char_a)
        gamelog_app.record_equip_snapshot("캐릭터A", [{"name": "+6 A 무기"}], key_a, "char-A", "데포로쥬")
        gamelog_app.save_dom_scan("인벤토리", [{"name": "B 전용 물약", "quantity": 9}], 900, "", char_b)
        gamelog_app.save_dom_scan("일반창고", [{"name": "B 창고 아이템", "quantity": 7}], 800, "", char_b)
        gamelog_app.record_equip_snapshot("캐릭터B", [{"name": "+8 B 무기"}], key_b, "char-B", "데포로쥬")
        with gamelog_app.db_connect() as c:
            c.execute(
                "INSERT INTO progress_samples(captured_at,character_name,level,exp_total,exp_percent,server_name,character_key,character_id) VALUES(?,?,?,?,?,?,?,?)",
                (datetime.datetime.now().astimezone().isoformat(), "캐릭터B", 11, 200, 2.0, "데포로쥬", key_b, "char-B"),
            )
        payload = gamelog_app.fast_items_payload()
        names = {x.get("name") for x in payload["인벤토리"]}
        self.assertIn("B 전용 물약", names)
        self.assertNotIn("A 전용 물약", names)
        self.assertEqual(payload["아데나"]["인벤토리"], 900)
        with gamelog_app.db_connect() as c:
            equip = c.execute("SELECT character_key,snapshot_json FROM equip_snapshots_history ORDER BY id").fetchall()
        self.assertEqual([r[0] for r in equip], [key_a, key_b])
        self.assertIn("+6 A 무기", equip[0][1])
        self.assertIn("+8 B 무기", equip[1][1])

    def test_equipment_change_events_are_character_scoped_and_conservative(self):
        info={"character_id":"equip-A","character_name":"장비캐릭터","server_name":"데포로쥬"}
        key=gamelog_app.character_identity(info)
        self.assertTrue(gamelog_app.record_equip_snapshot("장비캐릭터",[{"name":"+6 강철검"}],key,"equip-A","데포로쥬"))
        self.assertFalse(gamelog_app.record_equip_snapshot("장비캐릭터",[{"name":"+6 강철검"}],key,"equip-A","데포로쥬"))
        self.assertTrue(gamelog_app.record_equip_snapshot("장비캐릭터",[{"name":"+7 강철검"}],key,"equip-A","데포로쥬"))
        self.assertTrue(gamelog_app.record_equip_snapshot("장비캐릭터",[{"name":"+7 강철검"},{"name":"+4 마법망토"}],key,"equip-A","데포로쥬"))
        with gamelog_app.db_connect() as c:
            rows=c.execute("SELECT event_type,item_name,previous_enchant,current_enchant,detail,account_label FROM equipment_change_events WHERE character_key=? ORDER BY id",(key,)).fetchall()
        self.assertEqual(rows[0][0],"enchant_changed")
        self.assertEqual((rows[0][2],rows[0][3]),(6,7))
        self.assertEqual(rows[1][0],"equipped_or_added")
        self.assertTrue(rows[0][5] in ("계정1", "계정2"))
        self.assertTrue(rows[1][5] in ("계정1", "계정2"))

    def test_plaync_parser_extracts_list_profile_and_online_status(self):
        candidates = plaync_parser.parse_character_list_payload(SAMPLE_LIST_PAYLOAD)
        self.assertEqual(len(candidates), 2)
        self.assertEqual(candidates[0]["character_name"], "국민의힘")
        self.assertEqual(candidates[0]["server_name"], "데포로쥬")
        self.assertEqual(candidates[0]["guild_name"], "은원")
        self.assertEqual(candidates[0]["character_class"], "요정")
        self.assertEqual(candidates[0]["location"], "타락한 축복의 땅의 겨울")
        self.assertIs(candidates[0]["is_online"], True)
        self.assertIs(candidates[1]["is_online"], False)

        profile = plaync_parser.parse_character_profile_payload(SAMPLE_PROFILE_PAYLOAD)
        self.assertEqual(profile["level"], 44)
        self.assertEqual(profile["exp_total"], 332306362)
        self.assertAlmostEqual(profile["exp_percent"], 48.8904, places=4)
        self.assertEqual(profile["stat_int"], 12)
        self.assertEqual(profile["stat_dex"], 18)
        self.assertEqual(profile["now_hp"], 398)
        self.assertEqual(profile["max_hp"], 356)
        self.assertEqual(profile["align"], "LAWFUL")
        self.assertEqual(profile["align_point"], 32767)
        self.assertEqual(profile["character_created_at"], "2026-02-08")

        active, annotated = plaync_parser.select_active_character(candidates, profile=profile)
        self.assertEqual(active["character_name"], "국민의힘")
        self.assertTrue(annotated[0]["is_active"])
        self.assertFalse(annotated[1]["is_active"])

    def test_character_identity_uses_stable_id_and_separates_servers(self):
        self.assertEqual(gamelog_app.character_identity({"character_id": "77", "server_name": "A", "character_name": "동명이인"}), "id:77")
        self.assertNotEqual(
            gamelog_app.character_identity({"server_name": "데포로쥬", "character_name": "동명이인"}),
            gamelog_app.character_identity({"server_name": "켄라우헬", "character_name": "동명이인"}),
        )

    def test_heatmap_rebuild_keeps_same_name_characters_on_different_servers_separate(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_db = gamelog_app.DB
            gamelog_app.DB = Path(tmp) / "heatmap-test.sqlite3"
            try:
                conn = sqlite3.connect(gamelog_app.DB)
                conn.execute("""CREATE TABLE progress_samples(
                    id INTEGER PRIMARY KEY AUTOINCREMENT, captured_at TEXT NOT NULL,
                    character_name TEXT, server_name TEXT, level INTEGER,
                    exp_percent REAL, total_adena INTEGER)""")
                conn.executemany("INSERT INTO progress_samples(captured_at,character_name,server_name,level,exp_percent,total_adena) VALUES(?,?,?,?,?,?)", [
                    ("2026-12-02T10:00:00+09:00", "동일닉네임", "데포로쥬", 40, 10.0, 1000),
                    ("2026-12-02T10:01:00+09:00", "동일닉네임", "켄라우헬", 40, 80.0, 5000),
                    ("2026-12-02T10:10:00+09:00", "동일닉네임", "데포로쥬", 40, 11.0, 1200),
                    ("2026-12-02T10:11:00+09:00", "동일닉네임", "켄라우헬", 40, 82.0, 5500),
                ])
                conn.commit()
                conn.close()
                gamelog_app.rebuild_progress_heatmap(days=30)
                conn = sqlite3.connect(gamelog_app.DB)
                rows = conn.execute("SELECT server_name, exp_delta, adena_delta FROM progress_heatmap ORDER BY server_name").fetchall()
                conn.close()
                self.assertEqual(len(rows), 2)
                by_server = {r[0]: (round(r[1], 3), r[2]) for r in rows}
                self.assertEqual(by_server["데포로쥬"], (1.0, 200))
                self.assertEqual(by_server["켄라우헬"], (2.0, 500))
            finally:
                gamelog_app.DB = old_db

    def test_active_character_is_not_guessed_when_profile_and_page_do_not_identify_one(self):
        candidates = plaync_parser.parse_character_list_payload(SAMPLE_LIST_PAYLOAD)
        active, annotated = plaync_parser.select_active_character(candidates, profile={})
        self.assertIsNone(active)
        self.assertTrue(all(row["is_active"] is False for row in annotated))
        ambiguous = [dict(candidates[0]), dict(candidates[1], character_id="other-id", level=candidates[0]["level"], exp_total=candidates[0]["exp_total"])]
        active, _ = plaync_parser.select_active_character(ambiguous, profile={"level": candidates[0]["level"], "exp_total": candidates[0]["exp_total"]})
        self.assertIsNone(active)
        active, _ = plaync_parser.select_active_character(candidates, profile={}, visible_text="캐릭터\n국민의힘\n기본 정보")
        self.assertEqual(active["character_name"], "국민의힘")

    def test_representative_switch_keeps_growth_and_hunts_separate(self):
        # A의 성장 표본과 사냥 기록 생성
        a0 = {"1": [{**SAMPLE_LIST_PAYLOAD["1"][0], "exp": 332305900}]}
        a1 = {"1": [{**SAMPLE_LIST_PAYLOAD["1"][0], "exp": 332306362}]}
        for listing, profile in ((a0, {**SAMPLE_PROFILE_PAYLOAD, "exp": 332305900}),
                                 (a1, SAMPLE_PROFILE_PAYLOAD)):
            gamelog_app.save_network_json("https://lineageclassic.plaync.com/api/character/list", 200, "application/json", json.dumps(listing, ensure_ascii=False))
            gamelog_app.save_network_json("https://lineageclassic.plaync.com/api/character/profile", 200, "application/json", json.dumps(profile, ensure_ascii=False))
            gamelog_app.record_progress("캐릭터\n국민의힘")

        # B로 PlayNC 대표 캐릭터를 직접 바꾼 뒤 B의 첫 표본은 A와 비교하지 않아야 한다.
        b0 = {"1": [{**SAMPLE_LIST_PAYLOAD["1"][0]}, {**SAMPLE_LIST_PAYLOAD["1"][1], "exp": 4795}]}
        b1 = {"1": [{**SAMPLE_LIST_PAYLOAD["1"][0]}, {**SAMPLE_LIST_PAYLOAD["1"][1], "exp": 5200}]}
        for listing, profile in ((b0, {"level": 9, "exp": 4795, "expPercent": "10.0"}),
                                 (b1, {"level": 9, "exp": 5200, "expPercent": "10.5"})):
            gamelog_app.save_network_json("https://lineageclassic.plaync.com/api/character/list", 200, "application/json", json.dumps(listing, ensure_ascii=False))
            gamelog_app.save_network_json("https://lineageclassic.plaync.com/api/character/profile", 200, "application/json", json.dumps(profile, ensure_ascii=False))
            gamelog_app.record_progress("캐릭터\n린드삐오르")

        with gamelog_app.db_connect() as c:
            rows = c.execute("SELECT character_name, character_key, COUNT(*) FROM progress_samples GROUP BY character_name, character_key").fetchall()
            self.assertEqual({r[0] for r in rows}, {"국민의힘", "린드삐오르"})
            sessions = c.execute("SELECT character_key, COUNT(*) FROM hunt_sessions GROUP BY character_key").fetchall()
            self.assertEqual(len(sessions), 2)
            self.assertTrue(all(r[1] >= 1 for r in sessions))

    def test_record_progress_saves_real_name_location_subchars_and_respects_manual_hunt_lock(self):
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/list",
            200,
            "application/json",
            json.dumps(SAMPLE_PREV_LIST_PAYLOAD, ensure_ascii=False),
        )
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/profile",
            200,
            "application/json",
            json.dumps(SAMPLE_PREV_PROFILE_PAYLOAD, ensure_ascii=False),
        )
        # DOM text intentionally starts with "캐릭터" UI header to verify API takes precedence.
        gamelog_app.record_progress("캐릭터\n기본 정보\n44 Lv. 48.8892%")

        # Advance EXP -> starts a hunt session with auto_location=1
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/list",
            200,
            "application/json",
            json.dumps(SAMPLE_LIST_PAYLOAD, ensure_ascii=False),
        )
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/profile",
            200,
            "application/json",
            json.dumps(SAMPLE_PROFILE_PAYLOAD, ensure_ascii=False),
        )
        gamelog_app.record_progress("캐릭터\nAC: -65\nMR: 80\n무게: 42%")

        payload = gamelog_app.fast_analytics_payload()
        latest = payload["latest"]
        self.assertEqual(latest["character_name"], "국민의힘")
        self.assertEqual(latest["server_name"], "데포로쥬")
        self.assertEqual(latest["guild_name"], "은원")
        self.assertEqual(latest["character_class"], "요정")
        self.assertEqual(latest["location"], "타락한 축복의 땅의 겨울")
        self.assertEqual(latest["is_online"], 1)
        self.assertEqual(latest["now_hp"], 398)
        self.assertEqual(latest["max_hp"], 356)

        self.assertEqual(len(payload["sub_characters"]), 1)
        with gamelog_app.db_connect() as c_chk:
            self.assertEqual(c_chk.execute("SELECT COUNT(*) FROM sub_characters").fetchone()[0], 2)
        self.assertEqual(payload["character_summary"]["character_name"], "국민의힘")
        self.assertEqual(payload["extended"]["ac"], -65)
        self.assertEqual(payload["extended"]["mr"], 80)
        self.assertEqual(payload["extended"]["stat_int"], 12)

        # Auto-populated hunt session location
        self.assertEqual(len(payload["sessions"]), 1)
        hunt = payload["sessions"][0]
        self.assertEqual(hunt["location"], "타락한 축복의 땅의 겨울")
        self.assertEqual(hunt["auto_location"], 1)

        # Simulate manual user edit (auto_location=0) and further EXP gain in a moved API location
        with gamelog_app.db_connect() as c:
            c.execute("UPDATE hunt_sessions SET location=?, auto_location=0 WHERE id=?", ("수동 지정 사냥터", hunt["id"]))

        moved_list = {
            "1": [
                {
                    **SAMPLE_LIST_PAYLOAD["1"][0],
                    "exp": 332307000,
                    "location": "글루디오 던전 4층",
                },
                SAMPLE_LIST_PAYLOAD["1"][1],
            ]
        }
        moved_profile = {**SAMPLE_PROFILE_PAYLOAD, "exp": 332307000, "expPercent": "48.8915"}
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/list",
            200,
            "application/json",
            json.dumps(moved_list, ensure_ascii=False),
        )
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/profile",
            200,
            "application/json",
            json.dumps(moved_profile, ensure_ascii=False),
        )
        gamelog_app.record_progress("")

        with gamelog_app.db_connect() as c:
            loc_after, auto_after = c.execute(
                "SELECT location, auto_location FROM hunt_sessions WHERE id=?", (hunt["id"],)
            ).fetchone()
            ext_count = c.execute("SELECT COUNT(*) FROM character_extended").fetchone()[0]
        self.assertEqual(loc_after, "수동 지정 사냥터")
        self.assertEqual(auto_after, 0)
        # Same KST day updates existing character_extended row instead of duplicating
        self.assertEqual(ext_count, 1)

    def test_structured_items_and_fast_items_payload_preserve_rich_metadata(self):
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/equipment",
            200,
            "application/json",
            json.dumps(SAMPLE_EQUIPMENT_PAYLOAD, ensure_ascii=False),
            route_context="https://lineageclassic.plaync.com/ko-kr/my/profile/character",
        )
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/warehouse",
            200,
            "application/json",
            json.dumps(SAMPLE_WAREHOUSE_INV_PAYLOAD, ensure_ascii=False),
            route_context="https://lineageclassic.plaync.com/ko-kr/my/profile/warehouse#warehouseType=0",
        )

        eq_items, _ = gamelog_app.extract_api_items_since("/api/character/equipment", equipment=True)
        inv_items, inv_adena = gamelog_app.extract_api_items_since(
            "/api/character/warehouse", route_filter="warehouseType=0", equipment=False
        )
        self.assertEqual(inv_adena, 5611)
        gamelog_app.save_dom_scan("장비", eq_items, None, "")
        gamelog_app.save_dom_scan("인벤토리", inv_items, inv_adena, "")

        fast_items = gamelog_app.fast_items_payload()
        self.assertEqual(fast_items["아데나"]["인벤토리"], 5611)
        bow = next(i for i in fast_items["장비"] if "요정족 활" in i["name"])
        self.assertEqual(bow["name"], "+6 요정족 활")
        self.assertEqual(bow["enchant"], 6)
        self.assertEqual(bow["bless"], "축복")
        self.assertEqual(bow["body_part"], "무기")
        self.assertEqual(bow["category"], "활")
        self.assertNotIn("image_url", bow)
        self.assertNotIn("icon_url", bow)

        tshirt = next(i for i in fast_items["장비"] if "티셔츠" in i["name"])
        self.assertEqual(tshirt["name"], "+4 요정족 티셔츠")
        self.assertEqual(tshirt.get("bless_code"), 0)

        scroll = next(i for i in fast_items["인벤토리"] if "무기 마법 주문서" in i["name"])
        self.assertEqual(scroll["quantity"], 2)
        self.assertEqual(scroll["bless"], "축복")
        self.assertNotIn("image_url", scroll)

        full_items = gamelog_app.build_items_payload()
        full_bow = next(i for i in full_items["장비"] if "요정족 활" in i["name"])
        self.assertEqual(full_bow["bless"], "축복")
        self.assertNotIn("image_url", full_bow)
        self.assertNotIn("icon_url", full_bow)

    def test_item_variant_identity_separates_bless_enchant_and_unknown_codes(self):
        base = {"itemName": "요정족 활", "itemId": 501, "enchantLevel": 6, "bless": "blessed"}
        blessed = plaync_parser.parse_structured_items({"items": [base]})[0]
        same_variant = plaync_parser.parse_structured_items({"items": [{**base, "itemName": "요정족 활"}]})[0]
        cursed = plaync_parser.parse_structured_items({"items": [{**base, "bless": "cursed"}]})[0]
        normal = plaync_parser.parse_structured_items({"items": [{**base, "bless": "normal"}]})[0]
        other_enchant = plaync_parser.parse_structured_items({"items": [{**base, "enchantLevel": 7}]})[0]
        unknown_code_a = plaync_parser.parse_structured_items({"items": [{**base, "bless": 17}]})[0]
        unknown_code_b = plaync_parser.parse_structured_items({"items": [{**base, "bless": 18}]})[0]

        self.assertEqual(blessed["item_key"], same_variant["item_key"])
        self.assertNotEqual(blessed["item_key"], cursed["item_key"])
        self.assertNotEqual(blessed["item_key"], normal["item_key"])
        self.assertNotEqual(blessed["item_key"], other_enchant["item_key"])
        self.assertNotEqual(unknown_code_a["item_key"], unknown_code_b["item_key"])
        self.assertEqual(unknown_code_a["bless_code"], 17)
        self.assertEqual(unknown_code_a["identity_version"], 1)

    def test_retention_preserves_sub_characters_and_character_extended(self):
        old_ts = (datetime.datetime.now().astimezone() - datetime.timedelta(days=120)).isoformat(timespec="seconds")
        with gamelog_app.db_connect() as c:
            c.execute(
                "INSERT INTO progress_samples(captured_at,character_name,level,exp_total,exp_percent,total_adena) VALUES(?,?,?,?,?,?)",
                (old_ts, "국민의힘", 40, 1000, 10.0, 5000),
            )
            c.execute(
                "INSERT INTO sub_characters(character_key,character_name,level,updated_at) VALUES(?,?,?,?)",
                ("1010000000000030611", "국민의힘", 44, old_ts),
            )
            c.execute(
                "INSERT INTO character_extended(captured_at,character_name,ac) VALUES(?,?,?)",
                (old_ts, "국민의힘", -60),
            )
        compact_db(gamelog_app.DB)
        with gamelog_app.db_connect() as c:
            self.assertEqual(c.execute("SELECT COUNT(*) FROM progress_samples").fetchone()[0], 0)
            self.assertEqual(c.execute("SELECT COUNT(*) FROM progress_daily_summaries").fetchone()[0], 1)
            self.assertEqual(c.execute("SELECT COUNT(*) FROM sub_characters").fetchone()[0], 1)
            self.assertEqual(c.execute("SELECT COUNT(*) FROM character_extended").fetchone()[0], 1)

    def test_warehouse_adena_preserved_when_load_more_returns_zero(self):
        # First page (before '더보기') has real warehouse Adena
        page1 = {
            "adena": 25000000,
            "items": [{"itemName": "젤", "amount": 3, "categoryName": "주문서"}],
        }
        # Second page (after clicking '더보기') triggers PlayNC bug returning adena=0
        page2 = {
            "adena": 0,
            "items": [{"itemName": "데이", "amount": 2, "categoryName": "주문서"}],
        }
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/warehouse?page=1",
            200,
            "application/json",
            json.dumps(page1, ensure_ascii=False),
            route_context="https://lineageclassic.plaync.com/ko-kr/my/profile/warehouse#warehouseType=1",
        )
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/warehouse?page=2",
            200,
            "application/json",
            json.dumps(page2, ensure_ascii=False),
            route_context="https://lineageclassic.plaync.com/ko-kr/my/profile/warehouse#warehouseType=1",
        )

        items, wh_adena = gamelog_app.extract_api_items_since(
            "/api/character/warehouse", route_filter="warehouseType=1", equipment=False
        )
        self.assertEqual(wh_adena, 25000000)
        self.assertEqual(len(items), 2)

        full_items = gamelog_app.build_items_payload()
        self.assertEqual(full_items["아데나"]["일반창고"], 25000000)

        self.assertEqual(gamelog_app.parse_dom_adena("일반창고\n25,000,000 아데나\n젤"), 25000000)
        self.assertEqual(gamelog_app.parse_dom_adena("아데나: 25,000,000"), 25000000)

    def test_inventory_plus4_swap_equipment_promoted_without_icons(self):
        eq_payload = {
            "items": [
                {"itemName": "요정족 활", "enchantLevel": 6, "bodyPartName": "무기", "iconUrl": "https://assets.plaync.com/bow.png"},
            ]
        }
        inv_payload = {
            "adena": 1000,
            "items": [
                {"itemName": "+4 보호 망토", "enchantLevel": 4, "categoryName": "방어구", "iconUrl": "https://assets.plaync.com/cloak.png"},
                {"itemName": "+3 강철 부츠", "enchantLevel": 3, "categoryName": "방어구"},
                {"itemName": "+7 크로스보우", "categoryName": "활"},
                {"itemName": "체력 회복제", "amount": 50, "categoryName": "물약"},
            ],
        }
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/equipment",
            200, "application/json", json.dumps(eq_payload, ensure_ascii=False),
            route_context="https://lineageclassic.plaync.com/ko-kr/my/profile/character",
        )
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/warehouse",
            200, "application/json", json.dumps(inv_payload, ensure_ascii=False),
            route_context="https://lineageclassic.plaync.com/ko-kr/my/profile/warehouse#warehouseType=0",
        )
        eq_items, _ = gamelog_app.extract_api_items_since("/api/character/equipment", equipment=True)
        inv_items, inv_adena = gamelog_app.extract_api_items_since(
            "/api/character/warehouse", route_filter="warehouseType=0", equipment=False
        )
        gamelog_app.save_dom_scan("장비", eq_items, None, "")
        gamelog_app.save_dom_scan("인벤토리", inv_items, inv_adena, "")

        fast_items = gamelog_app.fast_items_payload()
        equip_names = {i["name"]: i for i in fast_items["장비"]}
        self.assertIn("+6 요정족 활", equip_names)
        self.assertFalse(equip_names["+6 요정족 활"].get("swap"))
        self.assertIn("+4 보호 망토", equip_names)
        self.assertTrue(equip_names["+4 보호 망토"].get("swap"))
        self.assertIn("+7 크로스보우", equip_names)
        self.assertTrue(equip_names["+7 크로스보우"].get("swap"))
        self.assertNotIn("+3 강철 부츠", equip_names)
        for grp in ("장비", "인벤토리"):
            for it in fast_items[grp]:
                self.assertNotIn("image_url", it)
                self.assertNotIn("icon_url", it)

        self.assertEqual(gamelog_app.calc_equip_enhance_sum(fast_items["장비"]), 17)

    def test_town_exp_gain_merges_with_recent_hunt_and_preserves_active_hunt(self):
        now = datetime.datetime.now().astimezone()
        t_prior = (now - datetime.timedelta(minutes=8)).isoformat(timespec="seconds")
        with gamelog_app.db_connect() as c:
            c.execute(
                "INSERT INTO progress_samples(captured_at,character_name,level,exp_total,exp_percent,total_adena,location) VALUES(?,?,?,?,?,?,?)",
                (t_prior, "국민의힘", 44, 332305000, 48.8800, 5000, "글루디오 던전 4층"),
            )

        town_list = {
            "1": [{**SAMPLE_LIST_PAYLOAD["1"][0], "exp": 332306000, "location": "기란 마을"}]
        }
        town_profile = {**SAMPLE_PROFILE_PAYLOAD, "exp": 332306000, "expPercent": "48.8850"}
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/list",
            200, "application/json", json.dumps(town_list, ensure_ascii=False),
        )
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/profile",
            200, "application/json", json.dumps(town_profile, ensure_ascii=False),
        )
        gamelog_app.record_progress("")

        payload = gamelog_app.fast_analytics_payload()
        self.assertEqual(len(payload["sessions"]), 1)
        self.assertEqual(payload["sessions"][0]["location"], "글루디오 던전 4층")

        # Next EXP gain still in 기란 마을 must not overwrite the active hunting ground
        town_list_2 = {
            "1": [{**SAMPLE_LIST_PAYLOAD["1"][0], "exp": 332306800, "location": "기란 마을"}]
        }
        town_profile_2 = {**SAMPLE_PROFILE_PAYLOAD, "exp": 332306800, "expPercent": "48.8880"}
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/list",
            200, "application/json", json.dumps(town_list_2, ensure_ascii=False),
        )
        gamelog_app.save_network_json(
            "https://lineageclassic.plaync.com/api/character/profile",
            200, "application/json", json.dumps(town_profile_2, ensure_ascii=False),
        )
        gamelog_app.record_progress("")
        payload2 = gamelog_app.fast_analytics_payload()
        self.assertEqual(payload2["sessions"][0]["location"], "글루디오 던전 4층")

    def test_hunt_location_edit_only_allowed_for_town_with_recent_hunt_history(self):
        from http.server import ThreadingHTTPServer
        import threading
        import urllib.request

        now = datetime.datetime.now().astimezone()
        t1 = (now - datetime.timedelta(minutes=30)).isoformat(timespec="seconds")
        t2 = (now - datetime.timedelta(minutes=10)).isoformat(timespec="seconds")
        t_old = (now - datetime.timedelta(days=5)).isoformat(timespec="seconds")

        with gamelog_app.db_connect() as c:
            # Isolated standalone town session far from any non-town hunting record
            c.execute(
                "INSERT INTO hunt_sessions(started_at,last_gain_at,ended_at,start_level,end_level,exp_gained,location,auto_location) VALUES(?,?,?,?,?,?,?,?)",
                (t_old, t_old, t_old, 44, 44, 1000, "기란 마을", 1),
            )
            isolated_town_id = c.execute("SELECT last_insert_rowid()").fetchone()[0]
            # Normal non-town hunt session
            c.execute(
                "INSERT INTO hunt_sessions(started_at,last_gain_at,ended_at,start_level,end_level,exp_gained,location,auto_location) VALUES(?,?,?,?,?,?,?,?)",
                (t1, t1, t1, 44, 44, 2000, "용의 계곡", 1),
            )
            hunt_id = c.execute("SELECT last_insert_rowid()").fetchone()[0]
            # Town session shortly after a hunt
            c.execute(
                "INSERT INTO hunt_sessions(started_at,last_gain_at,ended_at,start_level,end_level,exp_gained,location,auto_location) VALUES(?,?,?,?,?,?,?,?)",
                (t2, t2, t2, 44, 44, 1500, "기란 마을", 1),
            )
            recent_town_id = c.execute("SELECT last_insert_rowid()").fetchone()[0]

        analytics = gamelog_app.fast_analytics_payload()
        by_id = {h["id"]: h for h in analytics["sessions"]}
        self.assertFalse(by_id[isolated_town_id]["can_edit_location"])
        self.assertFalse(by_id[hunt_id]["can_edit_location"])
        self.assertTrue(by_id[recent_town_id]["can_edit_location"])
        self.assertIn("용의 계곡", by_id[recent_town_id]["editable_locations"])

        srv = ThreadingHTTPServer(("127.0.0.1", 0), gamelog_app.Handler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        port = srv.server_address[1]
        try:
            def post_hunt(hid, body):
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/hunt/{hid}",
                    data=json.dumps(body).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    return json.loads(resp.read().decode("utf-8"))

            res_isolated = post_hunt(isolated_town_id, {"location": "용의 계곡"})
            self.assertFalse(res_isolated["ok"])

            res_non_town = post_hunt(hunt_id, {"location": "아덴 마을"})
            self.assertFalse(res_non_town["ok"])

            res_unrecorded = post_hunt(recent_town_id, {"location": "임의 사냥터"})
            self.assertFalse(res_unrecorded["ok"])

            res_ok = post_hunt(recent_town_id, {"location": "용의 계곡"})
            self.assertTrue(res_ok["ok"])
            self.assertTrue(res_ok["location_edited"])
        finally:
            srv.shutdown()
            srv.server_close()

        with gamelog_app.db_connect() as c:
            loc, edited, orig = c.execute(
                "SELECT location, location_edited, original_location FROM hunt_sessions WHERE id=?",
                (recent_town_id,),
            ).fetchone()
        self.assertEqual(loc, "용의 계곡")
        self.assertEqual(edited, 1)
        self.assertEqual(orig, "기란 마을")

    def test_list_parser_accepts_missing_exp_and_merges_burst_responses_with_raw_diagnostics(self):
        # PlayNC /api/character/list may omit exp on non-active characters or arrive per-server in separate calls
        srv1_payload = {
            "1": [
                {"characterId": "c1", "nickname": "대표요정", "lv": 44, "worldname": "데포로쥬", "pcidName": "요정", "gold": 50000, "location": "기란 마을", "loginTime": "2026-12-03T01:00:00Z"},
                {"characterId": "c2", "characterName": "부캐하나", "level": 25, "serverName": "데포로쥬", "pcidName": "기사", "adena": 1000},
                {"characterId": "c3", "characterName": "저렙부캐", "level": 7, "serverName": "데포로쥬", "pcidName": "마법사", "adena": 100},
            ]
        }
        srv2_payload = {
            "2": [
                {"characterId": "c4", "characterName": "부캐둘", "level": 32, "serverName": "켄라우헬", "pcidName": "다크엘프", "adena": 2000},
                {"characterId": "c5", "characterName": "부캐셋", "level": 28, "serverName": "켄라우헬", "pcidName": "요정", "adena": 3000},
                {"characterId": "c6", "characterName": "부캐넷", "level": 22, "serverName": "켄라우헬", "pcidName": "군주", "adena": 4000},
                {"characterId": "c7", "characterName": "부캐다섯", "level": 18, "serverName": "켄라우헬", "pcidName": "기사", "adena": 5000},
            ]
        }
        parsed1 = plaync_parser.parse_character_list_payload(srv1_payload)
        self.assertEqual(len(parsed1), 3)
        self.assertEqual(parsed1[0]["character_name"], "대표요정")
        self.assertEqual(parsed1[0]["server_name"], "데포로쥬")
        self.assertEqual(parsed1[0]["adena"], 50000)

        gamelog_app.save_network_json("https://lineageclassic.plaync.com/api/character/list", 200, "application/json", json.dumps(srv1_payload, ensure_ascii=False))
        gamelog_app.save_network_json("https://lineageclassic.plaync.com/api/character/list", 200, "application/json", json.dumps(srv2_payload, ensure_ascii=False))
        gamelog_app.save_network_json("https://lineageclassic.plaync.com/api/character/profile", 200, "application/json", json.dumps(SAMPLE_PROFILE_PAYLOAD, ensure_ascii=False))
        gamelog_app.record_progress("캐릭터\n대표요정")

        payload = gamelog_app.fast_analytics_payload()
        # 기준: Lv10 이상 또는 아데나 1,000 이상, 최대 10캐릭 → 저렙부캐(Lv7, 아데나 100)만 제외
        self.assertEqual(len(payload["sub_characters"]), 6)
        raw = payload.get("sub_characters_raw") or []
        self.assertEqual(len(raw), 7)
        reasons = {r["character_name"]: r["filter_reason"] for r in raw}
        self.assertEqual(reasons["대표요정"], "대표 (연동 포함)")
        self.assertEqual(reasons["저렙부캐"], "Lv.10 미만 · 아데나 1,000 미만 제외")
        self.assertEqual(reasons["부캐다섯"], "정상 연동")
        self.assertEqual(reasons["부캐둘"], "정상 연동")

    def test_sub_characters_saved_without_active_and_backfilled_in_analytics(self):
        srv_payload = {
            "1": [
                {"characterId": "c1", "characterName": "캐릭하나", "level": 44, "serverName": "데포로쥬", "pcidName": "요정"},
                {"characterId": "c2", "characterName": "캐릭둘", "level": 25, "serverName": "데포로쥬", "pcidName": "기사"},
            ]
        }
        gamelog_app.save_network_json("https://lineageclassic.plaync.com/api/character/list", 200, "application/json", json.dumps(srv_payload, ensure_ascii=False))
        # sub_characters table starts empty; fast_analytics_payload backfills from network_json
        payload = gamelog_app.fast_analytics_payload()
        self.assertEqual(len(payload["sub_characters"]), 2)

        # Clear sub_characters table and verify record_progress still saves them even when active character is unresolved
        with gamelog_app.db_connect() as c:
            c.execute("DELETE FROM sub_characters")
        gamelog_app.record_progress("")
        with gamelog_app.db_connect() as c:
            cnt = c.execute("SELECT COUNT(*) FROM sub_characters").fetchone()[0]
        self.assertEqual(cnt, 2)


if __name__ == "__main__":
    unittest.main()
