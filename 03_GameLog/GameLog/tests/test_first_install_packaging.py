# -*- coding: utf-8 -*-
import sys
import tempfile
import unittest
from pathlib import Path

GAMELOG_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = GAMELOG_DIR.parent.parent
if str(GAMELOG_DIR) not in sys.path:
    sys.path.insert(0, str(GAMELOG_DIR))

import homepage_sync  # noqa: E402


class FirstInstallAndPackagingTests(unittest.TestCase):
    def test_nuitka_builders_include_embedded_worker_web_and_playwright_data(self):
        for rel_path in ("01_보급형/build_nuitka.py", "02_고급형/build_nuitka.py"):
            src = (REPO_ROOT / rel_path).read_text(encoding="utf-8")
            self.assertIn("gamelog_worker_mod.py", src, rel_path)
            self.assertIn("--include-module=gamelog_worker_mod", src, rel_path)
            self.assertIn("--include-package=playwright", src, rel_path)
            self.assertIn("--include-package-data=playwright", src, rel_path)
            self.assertIn("--include-package=psutil", src, rel_path)
            self.assertIn("--include-data-dir={web_dir}=web", src, rel_path)

        adv_src = (REPO_ROOT / "02_고급형" / "build_nuitka.py").read_text(encoding="utf-8")
        self.assertIn("advanced_monitor_store.py", adv_src)
        self.assertIn("--include-module=advanced_monitor_store", adv_src)

    def test_linmonitor_supports_embedded_worker_before_tk_and_defaults_autosync_on(self):
        src = (REPO_ROOT / "02_고급형" / "LinMonitor_v9.py").read_text(encoding="utf-8")
        worker_pos = src.index('if __name__ == "__main__" and "--worker" in sys.argv:')
        tk_pos = src.index("import tkinter as tk")
        self.assertLess(worker_pos, tk_pos)
        self.assertIn('"homepage_auto_sync": True', src)
        self.assertIn('self.config.get("homepage_auto_sync", True)', src)
        self.assertIn("gamelog_worker_mod", src)
        self.assertNotIn("if getattr(sys, \"frozen\", False):", src)

    def test_gamelog_app_has_edge_fallback_web_exe_fallback_and_stdio_guard(self):
        src = (GAMELOG_DIR / "app.py").read_text(encoding="utf-8")
        self.assertIn("if sys.stdout is None:", src)
        self.assertIn("if sys.stderr is None:", src)
        self.assertIn('Path(sys.executable).resolve().parent / "web"', src)
        chrome_pos = src.index('("Chrome", "chrome")')
        edge_pos = src.index('("Microsoft Edge", "msedge")')
        chromium_pos = src.index('("Playwright Chromium", None)')
        self.assertLess(chrome_pos, edge_pos)
        self.assertLess(edge_pos, chromium_pos)

    def test_homepage_sync_initial_nudge_and_android_interval_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            svc = homepage_sync.HomepageSyncService(
                config={"homepage_upload_token": "x" * 32, "homepage_auto_sync": True},
                local_dir=Path(tmp),
            )
            self.assertFalse(svc._session_char_synced)
            svc.request_initial_sync()
            self.assertTrue(svc.trigger_evt.is_set())

        kt = (
            REPO_ROOT
            / "06_안드로이드보급형/app/src/main/java/com/circus/standardmobile/sync/HomepageIngestClient.kt"
        ).read_text(encoding="utf-8")
        self.assertIn('json.has("sync_interval_min")', kt)

    def test_nuitka_builders_bundle_and_verify_playwright_driver(self):
        for rel_path in ("01_보급형/build_nuitka.py", "02_고급형/build_nuitka.py"):
            src = (REPO_ROOT / rel_path).read_text(encoding="utf-8")
            self.assertIn("_ensure_playwright_driver_bundled", src, rel_path)
            self.assertIn('"playwright" / "driver" / "package" / "cli.js"', src, rel_path)

        std_app = (REPO_ROOT / "01_보급형" / "app.py").read_text(encoding="utf-8")
        self.assertLess(std_app.index('"--worker" in sys.argv'), std_app.index("from PySide6"))
        gamelog_app = (GAMELOG_DIR / "app.py").read_text(encoding="utf-8")
        self.assertIn("PLAYWRIGHT_NODEJS_PATH", gamelog_app)

    def test_resolve_self_executable_recovers_when_sys_executable_is_stale(self):
        import importlib.util
        from unittest.mock import patch

        paths_file = REPO_ROOT / "01_보급형" / "core" / "paths.py"
        spec = importlib.util.spec_from_file_location("std_core_paths_test", str(paths_file))
        mod = importlib.util.module_from_spec(spec)
        assert spec and spec.loader
        spec.loader.exec_module(mod)

        with tempfile.TemporaryDirectory() as td:
            dist_dir = Path(td)
            real_exe = dist_dir / "CircusStandard.exe"
            real_exe.write_bytes(b"MZ")
            stale_exe = dist_dir / "app.exe"
            with patch.object(mod.sys, "executable", str(stale_exe)), \
                 patch.object(mod.sys, "argv", [str(stale_exe)]), \
                 patch.object(mod.sys, "__nuitka_binary_dir", str(dist_dir), create=True):
                resolved = mod.resolve_self_executable(("CircusStandard.exe",))
                self.assertEqual(resolved, real_exe.resolve())

    def test_homepage_sync_resolves_runtime_port_file(self):
        import json as _json

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            svc = homepage_sync.HomepageSyncService(
                config={"homepage_upload_token": "x" * 32, "homepage_auto_sync": True},
                local_dir=tmp_dir,
            )
            self.assertEqual(svc._resolve_account_port("1", 8765), 8765)
            (tmp_dir / "worker-account1.port").write_text(_json.dumps({"port": 8775}), encoding="utf-8")
            self.assertEqual(svc._resolve_account_port("1", 8765), 8775)


if __name__ == "__main__":
    unittest.main()
