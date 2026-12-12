package com.circus.standardmobile.collector

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.text.Normalizer
import java.time.Instant
import java.time.OffsetDateTime
import java.util.Locale

data class ParsedCharacter(
    val characterId: String,
    val characterName: String,
    val serverId: Int?,
    val serverName: String,
    val characterClass: String,
    val genderName: String,
    val guildId: String,
    val guildName: String,
    val level: Int?,
    val expTotal: Long?,
    val adena: Long?,
    val location: String,
    val loginTime: String,
    val logoutTime: String,
    val isOnline: Boolean?
)

data class ParsedProfile(
    val level: Int? = null,
    val expTotal: Long? = null,
    val expPercent: Double? = null,
    val characterClass: String = "",
    val characterCreatedAt: String = "",
    val lastLoginTime: String = "",
    val partyName: String = "",
    val statStr: Int? = null,
    val statDex: Int? = null,
    val statInt: Int? = null,
    val statCon: Int? = null,
    val statWis: Int? = null,
    val statCha: Int? = null,
    val maxHp: Int? = null,
    val maxMp: Int? = null,
    val nowHp: Int? = null,
    val nowMp: Int? = null,
    val ac: Int? = null,
    val mr: Int? = null,
    val weight: Int? = null,
    val pkCount: Int? = null,
    val align: String = "",
    val alignPoint: Int? = null,
    val lawful: Int? = null
)

data class ParsedItem(
    val name: String,
    val baseName: String,
    var quantity: Long,
    val enchant: Int?,
    val itemKey: String,
    val bless: String = "",
    val blessCode: Int? = null,
    val category: String = "",
    val bodyPart: String = "",
    val itemId: String? = null,
    val instanceId: String? = null,
    val ident: Boolean? = null
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("name", name)
        put("base_name", baseName)
        put("quantity", quantity)
        if (enchant != null) put("enchant", enchant) else put("enchant", JSONObject.NULL)
        put("item_key", itemKey)
        put("identity_version", 1)
        if (bless.isNotEmpty()) put("bless", bless)
        if (blessCode != null) put("bless_code", blessCode)
        if (category.isNotEmpty()) put("category", category)
        if (bodyPart.isNotEmpty()) put("body_part", bodyPart)
        if (itemId != null) put("item_id", itemId)
        if (instanceId != null) put("instance_id", instanceId)
        if (ident != null) put("ident", ident)
    }
}

/**
 * Exact Kotlin port of 03_GameLog/GameLog/plaync_parser.py & sub-character rules
 * from 03_GameLog/GameLog/homepage_sync.py.
 */
object PlayNcParser {
    private val NAME_KEYS = listOf("charactername", "charname", "charnm", "chrname", "characname", "nickname", "name")
    private val LEVEL_KEYS = listOf("level", "charlevel", "lv", "charlv", "chrlv")
    private val EXP_KEYS = listOf("exp", "experience", "expvalue", "totalexp", "experiencepoint", "exppoint")
    private val ID_KEYS = listOf("characterid", "charid", "characterno", "charno", "charsn")
    private val SERVER_KEYS = listOf("servername", "worldname", "servernm", "worldnm")

    private val ITEM_NAME_KEYS = listOf("itemname", "name", "displayname", "itemtitle", "goodsname", "productname")
    private val ITEM_QTY_KEYS = listOf("amount", "quantity", "count", "stackcount", "itemcount", "possesscount", "ownedcount", "cnt")
    private val ITEM_ENCHANT_KEYS = listOf("enchant", "enchantlevel", "enchantvalue", "itemenchant", "itemenchantlevel", "enchantcount", "upgrade", "reinforce", "reinforcelevel")
    private val ITEM_CAT_KEYS = listOf("category", "categoryname", "itemcategory", "type", "itemtype", "typename")
    private val ITEM_PART_KEYS = listOf("bodypart", "bodypartname", "slot", "slotname", "equipslot", "part")
    private val ITEM_BLESS_KEYS = listOf("bless", "blesstype", "blessname")
    private val ITEM_ID_KEYS = listOf("itemid", "itemno", "goodsid", "goodsno", "productid")
    private val ITEM_INSTANCE_KEYS = listOf(
        "iteminstanceid", "instanceid", "inventoryitemid", "warehouseitemid",
        "itemuid", "uniqueitemid", "itemuniqueid"
    )
    private val ADENA_KEYS = setOf("adena", "adenaamount", "adenacount", "gold", "goldamount")

    const val SUB_MIN_LEVEL = 10
    const val SUB_MIN_ADENA = 1000L
    const val SUB_MAX_CHARACTERS = 10

    private fun normKey(k: String): String = k.replace("_", "").replace("-", "").lowercase(Locale.ROOT)

    fun toLongOrNull(value: Any?): Long? {
        if (value == null || value === JSONObject.NULL || value is Boolean) return null
        return when (value) {
            is Number -> value.toLong()
            is String -> {
                val s = value.replace(",", "").trim()
                s.toLongOrNull() ?: s.toDoubleOrNull()?.let { d ->
                    if (d % 1.0 == 0.0 && kotlin.math.abs(d) < 1e15) d.toLong() else null
                }
            }
            else -> null
        }
    }

    fun toIntOrNull(value: Any?): Int? = toLongOrNull(value)?.let { l ->
        if (l in Int.MIN_VALUE..Int.MAX_VALUE) l.toInt() else null
    }

    fun toDoubleOrNull(value: Any?): Double? {
        if (value == null || value === JSONObject.NULL || value is Boolean) return null
        return when (value) {
            is Number -> value.toDouble()
            is String -> value.replace(",", "").replace("%", "").trim().toDoubleOrNull()
            else -> null
        }
    }

    fun computeIsOnline(loginTime: String, logoutTime: String): Boolean? {
        val dtIn = parseInstant(loginTime) ?: return null
        val dtOut = parseInstant(logoutTime) ?: return true
        return dtIn.isAfter(dtOut)
    }

    private fun parseInstant(raw: String): Instant? {
        val s = raw.trim()
        if (s.isEmpty()) return null
        return runCatching { Instant.parse(s) }.getOrNull()
            ?: runCatching { OffsetDateTime.parse(s).toInstant() }.getOrNull()
    }

    private fun walkObjects(node: Any?, sink: MutableList<JSONObject>) {
        when (node) {
            is JSONObject -> {
                sink.add(node)
                val keys = node.keys()
                while (keys.hasNext()) {
                    walkObjects(node.opt(keys.next()), sink)
                }
            }
            is JSONArray -> {
                for (i in 0 until node.length()) {
                    walkObjects(node.opt(i), sink)
                }
            }
        }
    }

    private fun mergedKeys(obj: JSONObject): MutableMap<String, Any?> {
        val map = LinkedHashMap<String, Any?>()
        val it = obj.keys()
        while (it.hasNext()) {
            val k = it.next()
            map[normKey(k)] = obj.opt(k)
        }
        val it2 = obj.keys()
        while (it2.hasNext()) {
            val v = obj.opt(it2.next())
            if (v is JSONObject) {
                val cit = v.keys()
                while (cit.hasNext()) {
                    val ck = cit.next()
                    val nk = normKey(ck)
                    val cur = map[nk]
                    if (!map.containsKey(nk) || cur == null || cur === JSONObject.NULL || cur == "") {
                        map[nk] = v.opt(ck)
                    }
                }
            }
        }
        return map
    }

    private fun rowScore(row: ParsedCharacter): Int {
        var s = 0
        if (row.characterId.isNotEmpty()) s += 2
        if (row.serverName.isNotEmpty()) s += 2
        if (row.characterClass.isNotEmpty()) s += 2
        if (row.location.isNotEmpty()) s += 2
        if (row.loginTime.isNotEmpty()) s += 2
        if (row.level != null) s += 2
        if (row.expTotal != null) s += 1
        return s
    }

    fun parseCharacterListPayload(root: Any?): List<ParsedCharacter> {
        if (root == null) return emptyList()
        val objects = mutableListOf<JSONObject>()
        walkObjects(root, objects)
        val candidates = mutableListOf<ParsedCharacter>()

        for (d in objects) {
            val keys = mergedKeys(d)
            val name = NAME_KEYS.firstNotNullOfOrNull { k ->
                (keys[k] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            } ?: ""
            val level = LEVEL_KEYS.firstNotNullOfOrNull { k ->
                if (keys.containsKey(k)) toIntOrNull(keys[k]) else null
            }
            val exp = EXP_KEYS.firstNotNullOfOrNull { k ->
                if (keys.containsKey(k)) toLongOrNull(keys[k]) else null
            }
            val charId = ID_KEYS.firstNotNullOfOrNull { k ->
                val v = keys[k]
                if (v != null && v !== JSONObject.NULL && v !is JSONObject && v !is JSONArray && v !is Boolean) {
                    v.toString().trim().takeIf { it.isNotEmpty() }
                } else null
            } ?: ""
            val serverName = SERVER_KEYS.firstNotNullOfOrNull { k ->
                (keys[k] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            } ?: ""

            if (name.isEmpty() || (level == null && (charId.isEmpty() || serverName.isEmpty()))) {
                continue
            }

            val loginTime = (keys["logintime"] as? String)?.trim() ?: ""
            val logoutTime = (keys["logouttime"] as? String)?.trim() ?: ""
            val row = ParsedCharacter(
                characterId = charId,
                characterName = name,
                serverId = toIntOrNull(keys["serverid"]),
                serverName = serverName,
                characterClass = ((keys["pcidname"] ?: keys["classname"]) as? String)?.trim() ?: "",
                genderName = (keys["gendername"] as? String)?.trim() ?: "",
                guildId = (keys["guildid"]?.takeIf { it !== JSONObject.NULL }?.toString())?.trim() ?: "",
                guildName = (keys["guildname"] as? String)?.trim() ?: "",
                level = level,
                expTotal = exp,
                adena = toLongOrNull(if (keys.containsKey("adena")) keys["adena"] else keys["gold"]),
                location = (keys["location"] as? String)?.trim() ?: "",
                loginTime = loginTime,
                logoutTime = logoutTime,
                isOnline = computeIsOnline(loginTime, logoutTime)
            )

            var replaced = false
            for (idx in candidates.indices) {
                val prev = candidates[idx]
                val sameId = charId.isNotEmpty() && charId == prev.characterId
                val sameName = name == prev.characterName &&
                    (serverName.isEmpty() || prev.serverName.isEmpty() || serverName == prev.serverName)
                if (!sameId && !sameName) continue
                if (rowScore(row) > rowScore(prev)) {
                    candidates[idx] = row
                }
                replaced = true
                break
            }
            if (!replaced) candidates.add(row)
        }
        return candidates
    }

    fun parseCharacterProfilePayload(root: Any?): ParsedProfile {
        if (root == null) return ParsedProfile()

        fun deepMerge(obj: JSONObject): Map<String, Any?> {
            val m = mergedKeys(obj)
            val it = obj.keys()
            while (it.hasNext()) {
                val v = obj.opt(it.next())
                if (v is JSONObject) {
                    val it2 = v.keys()
                    while (it2.hasNext()) {
                        val sv = v.opt(it2.next())
                        if (sv is JSONObject) {
                            val it3 = sv.keys()
                            while (it3.hasNext()) {
                                val ck = it3.next()
                                val nk = normKey(ck)
                                val cur = m[nk]
                                if (!m.containsKey(nk) || cur == null || cur === JSONObject.NULL || cur == "") {
                                    m[nk] = sv.opt(ck)
                                }
                            }
                        }
                    }
                }
            }
            return m
        }

        fun pickKey(m: Map<String, Any?>, vararg names: String): Any? {
            for (cand in names) {
                val v = m[cand]
                if (v == null || v === JSONObject.NULL || v == "") continue
                if (v is JSONObject) {
                    for (subk in listOf("total", "value", "current", "now", "sum", "base")) {
                        val sv = v.opt(subk)
                        if (sv != null && sv !== JSONObject.NULL && sv != "") return sv
                    }
                    continue
                }
                return v
            }
            return null
        }

        val objects = mutableListOf<JSONObject>()
        walkObjects(root, objects)
        var best: Map<String, Any?>? = null
        var bestScore = -1
        for (d in objects) {
            val keys = deepMerge(d)
            var score = 0
            if (listOf("exppercent", "nowhp", "maxhp", "align", "alignpoint").any { keys.containsKey(it) }) score += 5
            if (listOf("str", "statstr", "strength", "dex", "statdex", "con", "wis", "cha", "intl", "ac", "armorclass", "mr", "magicresist", "magicresistance").any { keys.containsKey(it) }) score += 3
            if (keys.containsKey("level")) score += 3
            if (listOf("exp", "experience", "expvalue", "totalexp").any { keys.containsKey(it) }) score += 3
            if (score > bestScore) {
                best = keys
                bestScore = score
            }
        }
        val b = best ?: (root as? JSONObject)?.let { deepMerge(it) } ?: return ParsedProfile()

        val createRaw = ((b["createtime"] ?: b["charactercreatedat"]) as? String)?.trim() ?: ""
        val createdDate = Regex("^(\\d{4}-\\d{2}-\\d{2})").find(createRaw)?.groupValues?.get(1) ?: createRaw.take(32)
        val alignStr = (b["align"] as? String)?.trim() ?: ""
        val alignPt = toIntOrNull(b["alignpoint"])
        val lawful = alignPt ?: toIntOrNull(b["lawful"])

        return ParsedProfile(
            level = toIntOrNull(pickKey(b, "level", "lv")),
            expTotal = toLongOrNull(pickKey(b, "exp", "totalexp", "expvalue", "experience")),
            expPercent = toDoubleOrNull(pickKey(b, "exppercent", "exprate")),
            characterClass = ((b["pcidname"] ?: b["classname"]) as? String)?.trim() ?: "",
            characterCreatedAt = createdDate,
            lastLoginTime = (b["lastlogintime"] as? String)?.trim() ?: "",
            partyName = (b["partyname"] as? String)?.trim() ?: "",
            statStr = toIntOrNull(pickKey(b, "str", "statstr", "strength", "totalstr", "basestr")),
            statDex = toIntOrNull(pickKey(b, "dex", "statdex", "dexterity", "totaldex", "basedex")),
            statInt = toIntOrNull(pickKey(b, "intl", "int", "statint", "intelligence", "totalint", "baseint")),
            statCon = toIntOrNull(pickKey(b, "con", "statcon", "constitution", "totalcon", "basecon")),
            statWis = toIntOrNull(pickKey(b, "wis", "statwis", "wisdom", "totalwis", "basewis")),
            statCha = toIntOrNull(pickKey(b, "cha", "statcha", "charisma", "totalcha", "basecha")),
            maxHp = toIntOrNull(pickKey(b, "maxhp")),
            maxMp = toIntOrNull(pickKey(b, "maxmp")),
            nowHp = toIntOrNull(pickKey(b, "nowhp", "curhp", "hp")),
            nowMp = toIntOrNull(pickKey(b, "nowmp", "curmp", "mp")),
            ac = toIntOrNull(pickKey(b, "ac", "armorclass", "totalac", "defense")),
            mr = toIntOrNull(pickKey(b, "mr", "magicresist", "magicresistance", "totalmr", "mdef")),
            weight = toIntOrNull(pickKey(b, "weight")),
            pkCount = toIntOrNull(pickKey(b, "pkcount")),
            align = alignStr,
            alignPoint = alignPt,
            lawful = lawful
        )
    }

    fun selectActiveCharacter(
        candidates: List<ParsedCharacter>,
        profile: ParsedProfile? = null,
        visibleText: String = ""
    ): ParsedCharacter? {
        if (candidates.isEmpty()) return null
        val pExp = profile?.expTotal
        val pLv = profile?.level
        val lines = visibleText.lineSequence()
            .map { it.replace(Regex("\\s+"), " ").trim() }
            .filter { it.isNotEmpty() }
            .toSet()

        var matched: List<ParsedCharacter> = emptyList()
        if (pExp != null && pLv != null) {
            matched = candidates.filter { it.expTotal == pExp && it.level == pLv }
        }
        if (matched.isEmpty() && pExp != null) {
            matched = candidates.filter { it.expTotal == pExp }
        }
        if (matched.size == 1) return matched.first()
        if (matched.isNotEmpty()) {
            val vis = matched.filter { it.characterName in lines }
            if (vis.size == 1) return vis.first()
        }
        if (lines.isNotEmpty()) {
            val vis = candidates.filter { it.characterName in lines }
            if (vis.size == 1) return vis.first()
        }
        if (candidates.size == 1) return candidates.first()
        return candidates.firstOrNull { it.isOnline == true } ?: candidates.first()
    }

    fun extractAdena(root: Any?): Long? {
        if (root == null) return null
        val objects = mutableListOf<JSONObject>()
        walkObjects(root, objects)
        var best: Long? = null
        for (d in objects) {
            val keys = d.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                if (normKey(k) in ADENA_KEYS) {
                    val v = toLongOrNull(d.opt(k))
                    if (v != null && (best == null || v > best)) {
                        best = v
                    }
                }
            }
        }
        return best
    }

    private fun normalizeBless(rawBless: Any?, isBlessed: Any?): String {
        if (isBlessed == true) return "축복"
        if (rawBless == null || rawBless === JSONObject.NULL) return ""
        if (rawBless is Boolean) return if (rawBless) "축복" else ""
        val s = rawBless.toString().trim()
        if (s.isEmpty()) return ""
        return when (s.lowercase(Locale.ROOT)) {
            "bless", "blessed", "축복", "축복받은" -> "축복"
            "curse", "cursed", "저주", "저주받은" -> "저주"
            "normal", "일반" -> "일반"
            else -> ""
        }
    }

    fun buildItemVariantKey(
        itemId: String? = null,
        baseName: String = "",
        enchant: Int? = null,
        bless: String = "",
        blessCode: Int? = null,
        rawBless: Any? = null
    ): String {
        val stableId = itemId?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedName = Normalizer.normalize(baseName, Normalizer.Form.NFKC)
            .lowercase(Locale.ROOT)
            .split(Regex("\\s+"))
            .filter { it.isNotEmpty() }
            .joinToString(" ")
        val itemIdentity = if (stableId != null) "id:$stableId" else "name:$normalizedName"

        val rawBlessStr = rawBless?.takeIf { it !== JSONObject.NULL }?.toString()?.trim() ?: ""
        val blessIdentity = when {
            bless in setOf("축복", "저주", "일반") -> bless
            blessCode != null -> "code:$blessCode"
            rawBlessStr.isNotEmpty() -> {
                "raw:" + Normalizer.normalize(rawBlessStr, Normalizer.Form.NFKC)
                    .lowercase(Locale.ROOT)
                    .split(Regex("\\s+"))
                    .filter { it.isNotEmpty() }
                    .joinToString(" ")
            }
            else -> "unknown"
        }

        val enchantIdentity = enchant?.toString() ?: "unknown"
        val canonical = listOf("lineage-item-v1", itemIdentity, blessIdentity, enchantIdentity).joinToString("|")
        val sha = MessageDigest.getInstance("SHA-256").digest(canonical.toByteArray(Charsets.UTF_8))
        val hex = sha.joinToString("") { "%02x".format(it) }.take(32)
        return "li1_$hex"
    }

    fun parseStructuredItems(root: Any?, equipment: Boolean = false): List<ParsedItem> {
        if (root == null) return emptyList()
        val objects = mutableListOf<JSONObject>()
        walkObjects(root, objects)
        val found = LinkedHashMap<String, ParsedItem>()

        for (node in objects) {
            val lowered = LinkedHashMap<String, Any?>()
            val it = node.keys()
            while (it.hasNext()) {
                val k = it.next()
                lowered[normKey(k)] = node.opt(k)
            }
            val rawName = ITEM_NAME_KEYS.firstNotNullOfOrNull { k ->
                (lowered[k] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            } ?: continue

            val qty = ITEM_QTY_KEYS.firstNotNullOfOrNull { k ->
                if (lowered.containsKey(k)) toLongOrNull(lowered[k]) else null
            }
            val enchant = ITEM_ENCHANT_KEYS.firstNotNullOfOrNull { k ->
                if (lowered.containsKey(k)) toIntOrNull(lowered[k]) else null
            }
            val rawBless = ITEM_BLESS_KEYS.firstNotNullOfOrNull { k ->
                lowered[k]?.takeIf { it !== JSONObject.NULL }
            }
            val isBlessedFlag = if (lowered.containsKey("isblessed")) lowered["isblessed"] else lowered["isbless"]
            val blessLabel = normalizeBless(rawBless, isBlessedFlag)
            val blessCode = (rawBless as? Number)?.takeIf { rawBless !is Boolean }?.toInt()

            val category = ITEM_CAT_KEYS.firstNotNullOfOrNull { k ->
                (lowered[k] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            } ?: ""
            val bodyPart = ITEM_PART_KEYS.firstNotNullOfOrNull { k ->
                (lowered[k] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            } ?: ""
            val ident = (lowered["ident"] ?: lowered["isident"] ?: lowered["identified"]) as? Boolean

            val itemId = ITEM_ID_KEYS.firstNotNullOfOrNull { k ->
                val v = lowered[k]
                if (v != null && v !== JSONObject.NULL && v !is JSONObject && v !is JSONArray && v !is Boolean) {
                    v.toString().trim().takeIf { it.isNotEmpty() }?.take(80)
                } else null
            }
            val instanceId = ITEM_INSTANCE_KEYS.firstNotNullOfOrNull { k ->
                val v = lowered[k]
                if (v != null && v !== JSONObject.NULL && v !is JSONObject && v !is JSONArray && v !is Boolean) {
                    v.toString().trim().takeIf { it.isNotEmpty() }?.take(100)
                } else null
            }

            val baseName = rawName.replace(Regex("^\\+\\d+\\s+"), "").trim()
            val label = if (enchant != null && enchant > 0 && !rawName.startsWith("+")) {
                "+$enchant $rawName"
            } else {
                rawName
            }

            val amount = if (equipment) 1L else maxOf(0L, qty ?: 1L)
            if (!equipment && amount == 0L) continue

            val dedupKey = if (instanceId != null) {
                "instance|$instanceId"
            } else {
                listOf(
                    "item",
                    itemId ?: "",
                    label,
                    enchant?.toString() ?: "",
                    blessLabel.ifEmpty { blessCode?.toString() ?: "" },
                    category,
                    if (equipment) bodyPart else ""
                ).joinToString("|")
            }

            val existing = found[dedupKey]
            if (existing == null) {
                found[dedupKey] = ParsedItem(
                    name = label,
                    baseName = baseName,
                    quantity = amount,
                    enchant = enchant,
                    itemKey = buildItemVariantKey(
                        itemId = itemId,
                        baseName = baseName,
                        enchant = enchant,
                        bless = blessLabel,
                        blessCode = blessCode,
                        rawBless = rawBless
                    ),
                    bless = blessLabel,
                    blessCode = blessCode,
                    category = category,
                    bodyPart = bodyPart,
                    itemId = itemId,
                    instanceId = instanceId,
                    ident = ident
                )
            } else if (instanceId == null) {
                existing.quantity += amount
            }
        }
        return found.values.toList()
    }

    fun filterEligibleSubCharacters(
        candidates: List<ParsedCharacter>,
        activeCharacterId: String,
        activeCharacterName: String
    ): List<ParsedCharacter> {
        val eligible = candidates.filter { row ->
            val lvOk = (row.level ?: 0) >= SUB_MIN_LEVEL
            val adenaOk = (row.adena ?: 0L) >= SUB_MIN_ADENA
            lvOk || adenaOk
        }
        val activeIdx = eligible.indexOfFirst { row ->
            (activeCharacterId.isNotEmpty() && row.characterId == activeCharacterId) ||
                row.characterName == activeCharacterName
        }
        val ordered = if (activeIdx > 0) {
            listOf(eligible[activeIdx]) + eligible.filterIndexed { i, _ -> i != activeIdx }
        } else eligible
        return ordered.take(SUB_MAX_CHARACTERS)
    }

    fun computeEquipEnhanceSum(equipItems: List<ParsedItem>): Int =
        equipItems.sumOf { item ->
            val enh = item.enchant ?: Regex("^\\+(\\d+)\\s").find(item.name)?.groupValues?.get(1)?.toIntOrNull() ?: 0
            maxOf(0, enh)
        }

    fun buildEquipSnapshotJson(equipItems: List<ParsedItem>): String {
        val namesArr = JSONArray()
        val slotsObj = JSONObject()
        val structArr = JSONArray()
        for (it in equipItems) {
            namesArr.put(it.name)
            if (it.bodyPart.isNotEmpty() && !slotsObj.has(it.bodyPart)) {
                slotsObj.put(it.bodyPart, it.name)
            }
            structArr.put(it.toJson())
        }
        return JSONObject().apply {
            put("items", namesArr)
            put("slots", slotsObj)
            put("items_structured", structArr)
        }.toString()
    }

    fun buildItemSnapshotJson(items: List<ParsedItem>): String {
        val arr = JSONArray()
        for (it in items) {
            arr.put(it.toJson())
        }
        return arr.toString()
    }
}
