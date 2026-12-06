# -*- coding: utf-8 -*-
"""Shared account/character identity contract for local collection and homepage sync."""
from __future__ import annotations

import hashlib
import json

ALLOWED_ACCOUNT_LABELS = ("계정1", "계정2", "계정3", "계정4", "계정5", "계정6")

LEGACY_ACCOUNT_LABELS = {
    "계정1": "계정1", "기존계정": "계정1", "본캐": "계정1", "Account 1": "계정1", "계정 1": "계정1",
    "계정2": "계정2", "쫄군주": "계정2", "쫄법": "계정2", "Account 2": "계정2", "계정 2": "계정2",
    "계정3": "계정3", "Account 3": "계정3", "계정 3": "계정3",
    "계정4": "계정4", "Account 4": "계정4", "계정 4": "계정4",
    "계정5": "계정5", "Account 5": "계정5", "계정 5": "계정5",
    "계정6": "계정6", "Account 6": "계정6", "계정 6": "계정6",
}

def normalize_account_label(value, default="계정1") -> str:
    raw = str(value or "").strip()
    if raw == "미지정":
        return "미지정"
    return LEGACY_ACCOUNT_LABELS.get(raw, raw if raw in ALLOWED_ACCOUNT_LABELS else default)

def character_identity_parts(account_label, server_name, character_id=None, character_name=None):
    account = normalize_account_label(account_label)
    server = str(server_name or "").strip()
    cid = str(character_id or "").strip()
    name = str(character_name or "").strip()
    if cid:
        kind, value = "id", cid
    elif server and name:
        kind, value = "server-name", name
    elif name:
        kind, value = "name", name
    else:
        kind, value = "unassigned", ""
    return account, server, kind, value

def character_uid(account_label, server_name, character_id=None, character_name=None) -> str:
    """Stable v1 UID; account slot is part of identity to prevent cross-account collisions."""
    parts = character_identity_parts(account_label, server_name, character_id, character_name)
    raw = json.dumps(parts, ensure_ascii=False, separators=(",", ":"))
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]
    return "ltc1_" + digest
