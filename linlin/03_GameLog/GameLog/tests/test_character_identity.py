import unittest
from character_identity import character_uid, normalize_account_label, character_identity_parts

class CharacterIdentityTests(unittest.TestCase):
    def test_legacy_account_names_normalize_to_slots(self):
        self.assertEqual(normalize_account_label("기존계정"), "계정1")
        self.assertEqual(normalize_account_label("쫄군주"), "계정2")
        self.assertEqual(normalize_account_label("본캐"), "계정1")

    def test_character_id_is_preferred_over_name(self):
        a = character_uid("계정1", "데포로쥬", "12345", "캐릭터A")
        b = character_uid("계정1", "데포로쥬", "12345", "캐릭터B")
        self.assertEqual(a, b)

    def test_account_and_server_are_part_of_identity(self):
        base = character_uid("계정1", "데포로쥬", "12345", "캐릭터A")
        self.assertNotEqual(base, character_uid("계정2", "데포로쥬", "12345", "캐릭터A"))
        self.assertNotEqual(base, character_uid("계정1", "켄라우헬", "12345", "캐릭터A"))

    def test_name_fallback_is_stable(self):
        self.assertEqual(character_uid("계정1", "데포로쥬", "", "캐릭터A"), character_uid("계정1", "데포로쥬", None, "캐릭터A"))

if __name__ == "__main__":
    unittest.main()
