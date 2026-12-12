package com.circus.standardmobile

import com.circus.standardmobile.collector.PlayNcParser
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayNcParserTest {
    @Test
    fun parseCharacterListAndSubFilterMatchesDesktopContract() {
        val raw = """
            {
              "characters": [
                {
                  "characterId": "1001",
                  "characterName": "서커스단장",
                  "serverName": "데포로쥬",
                  "level": 56,
                  "exp": 123456789,
                  "adena": 5000000,
                  "location": "기란 감옥 2층"
                },
                {
                  "characterId": "1002",
                  "characterName": "창고부캐",
                  "serverName": "데포로쥬",
                  "level": 5,
                  "adena": 2500
                },
                {
                  "characterId": "1003",
                  "characterName": "신규부캐",
                  "serverName": "데포로쥬",
                  "level": 3,
                  "adena": 50
                }
              ]
            }
        """.trimIndent()
        val parsed = PlayNcParser.parseCharacterListPayload(JSONObject(raw))
        assertEquals(3, parsed.size)
        val subs = PlayNcParser.filterEligibleSubCharacters(parsed, "1001", "서커스단장")
        assertEquals(2, subs.size)
        assertTrue(subs.any { it.characterName == "서커스단장" })
        assertTrue(subs.any { it.characterName == "창고부캐" })
    }

    @Test
    fun parseStructuredItemsProducesStableLi1ItemKey() {
        val raw = """
            {
              "items": [
                {
                  "itemId": "501",
                  "itemName": "요정족 활",
                  "enchantLevel": 7,
                  "blessType": "bless",
                  "amount": 1,
                  "bodyPartName": "무기"
                }
              ]
            }
        """.trimIndent()
        val items = PlayNcParser.parseStructuredItems(JSONObject(raw), equipment = true)
        assertEquals(1, items.size)
        assertEquals("+7 요정족 활", items[0].name)
        assertEquals("축복", items[0].bless)
        assertTrue(items[0].itemKey.startsWith("li1_"))
        assertEquals(36, items[0].itemKey.length)
        assertEquals(7, PlayNcParser.computeEquipEnhanceSum(items))
    }
}
