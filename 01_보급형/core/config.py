# -*- coding: utf-8 -*-
"""로컬 설정. 토큰은 이 파일에만 저장한다."""
from __future__ import annotations

import json
from pathlib import Path

from core.paths import get_app_root, get_local_data_dir

DEFAULT_HOMEPAGE = "https://lin.pierrot.workers.dev"


class StandardConfig:
    """%LOCALAPPDATA%\\GameLogLocal\\lin_standard_config.json"""

    def __init__(self, config_path: Path | None = None, import_candidates: list[Path] | None = None):
        self.path = Path(config_path) if config_path else (get_local_data_dir() / "lin_standard_config.json")
        self.import_candidates = import_candidates or [
            get_app_root() / "lineage_monitor_config.json",
            get_local_data_dir() / "lineage_monitor_config.json",
        ]
        self.data = {
            "homepage_url": DEFAULT_HOMEPAGE,
            "homepage_upload_token": "",
            "homepage_auto_sync": True,
            "homepage_slot1_label": "계정1",
            "homepage_slot2_label": "계정2",
            "open_dashboard_on_start": False,
            "buff_minutes": 20,
            "buff_alarm": True,
            "dark": True,
            "shortcut_prompted": False,
        }
        self.load()

    def load(self):
        loaded = {}
        if self.path.exists():
            try:
                loaded = json.loads(self.path.read_text(encoding="utf-8"))
                if not isinstance(loaded, dict):
                    loaded = {}
            except Exception:
                loaded = {}

        for k, v in loaded.items():
            self.data[k] = v

        # 기존 고급형 설정에 저장된 토큰/주소가 있고 보급형이 비어 있으면 자동 가져오기
        if not str(self.data.get("homepage_upload_token") or "").strip():
            for cand in self.import_candidates:
                try:
                    if cand.exists():
                        raw = json.loads(cand.read_text(encoding="utf-8"))
                        tok = str(raw.get("homepage_upload_token") or "").strip()
                        url = str(raw.get("homepage_url") or "").strip()
                        s1 = str(raw.get("homepage_slot1_label") or "").strip()
                        s2 = str(raw.get("homepage_slot2_label") or "").strip()
                        if tok:
                            self.data["homepage_upload_token"] = tok
                        if url:
                            self.data["homepage_url"] = url
                        if s1:
                            self.data["homepage_slot1_label"] = s1
                        if s2:
                            self.data["homepage_slot2_label"] = s2
                        if tok or url:
                            break
                except Exception:
                    continue

        if not str(self.data.get("homepage_url") or "").strip():
            self.data["homepage_url"] = DEFAULT_HOMEPAGE

    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.path)

    def get(self, key: str, default=None):
        return self.data.get(key, default)

    def set(self, key: str, value):
        self.data[key] = value
