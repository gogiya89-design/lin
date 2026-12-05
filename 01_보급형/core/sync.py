# -*- coding: utf-8 -*-
"""공통 GameLog 홈페이지 동기화 엔진으로 연결하는 보급형 호환 모듈."""
from __future__ import annotations
import sys
from core.paths import get_gamelog_dir

_shared_dir = str(get_gamelog_dir())
if _shared_dir not in sys.path:
    sys.path.insert(0, _shared_dir)

from homepage_sync import HomepageSyncService, format_account_summary  # noqa: E402,F401
