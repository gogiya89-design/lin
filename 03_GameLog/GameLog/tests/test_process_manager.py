import json
import socket
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from process_manager import SharedGameLogProcessManager


FAKE_APP = r'''import json, os, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
port = int(os.environ['GAMELOG_PORT'])
account = os.environ['GAMELOG_ACCOUNT_LABEL']
count_file = Path(os.environ['GAMELOG_PROFILE_DIR']).parent / 'spawn-count.txt'
count_file.parent.mkdir(parents=True, exist_ok=True)
with count_file.open('a', encoding='utf-8') as f:
    f.write('spawned\n')
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/api/health':
            body = json.dumps({'account': account, 'port': port, 'version': 'test'}).encode()
            self.send_response(200); self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
        else:
            self.send_error(404)
    def do_POST(self):
        if self.path == '/api/shutdown':
            self.send_response(200); self.end_headers()
            threading.Thread(target=self.server.shutdown, daemon=True).start()
        else:
            self.send_error(404)
    def log_message(self, *args): pass
HTTPServer(('127.0.0.1', port), H).serve_forever()
'''


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


class SharedProcessManagerTests(unittest.TestCase):
    def test_concurrent_start_from_two_products_spawns_one_worker(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gamelog = root / 'GameLog'
            gamelog.mkdir()
            app_py = gamelog / 'app.py'
            app_py.write_text(FAKE_APP, encoding='utf-8')
            count_file = root / 'local' / 'spawn-count.txt'
            port = free_port()
            accounts = {
                '1': {'key': '1', 'label': 'test account', 'env_account': 'Account 1',
                      'port': port, 'profile': 'chrome-profile', 'db': 'gamelog.sqlite3'}
            }
            m1 = SharedGameLogProcessManager(gamelog, root / 'local', accounts)
            m2 = SharedGameLogProcessManager(gamelog, root / 'local', accounts)
            command = [sys.executable, str(app_py)]

            def start(manager):
                return manager.start_worker('1', command, cwd=gamelog, startup_timeout=8)

            with ThreadPoolExecutor(max_workers=2) as pool:
                futures = [pool.submit(start, m1), pool.submit(start, m2)]
                results = [f.result(timeout=15) for f in futures]

            self.assertTrue(all(r['ok'] for r in results), results)
            self.assertEqual(sum(1 for r in results if not r['attached']), 1, results)
            self.assertEqual(sum(1 for r in results if r['attached']), 1, results)
            self.assertEqual(len(count_file.read_text(encoding='utf-8').splitlines()), 1)

            owner = next((r for r in results if r.get('process') is not None), None)
            shutdown = m1.shutdown_worker('1', process=(owner or {}).get('process'), timeout_sec=5)
            self.assertTrue(shutdown['closed'], shutdown)

    def test_stop_when_not_running_is_idempotent(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gamelog = root / 'GameLog'
            gamelog.mkdir()
            (gamelog / 'app.py').write_text('# test placeholder\n', encoding='utf-8')
            port = free_port()
            accounts = {'1': {'key': '1', 'label': 'test', 'env_account': 'Account 1',
                              'port': port, 'profile': 'p', 'db': 'd.sqlite3'}}
            manager = SharedGameLogProcessManager(gamelog, root / 'local', accounts)
            result = manager.shutdown_worker('1')
            self.assertTrue(result['ok'])
            self.assertTrue(result['closed'])

    def test_embedded_worker_command_starts_without_app_py_on_disk(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            # Simulate Nuitka release dir containing NO app.py on disk
            exe_dir = root / 'CircusStandard'
            exe_dir.mkdir()
            stub = root / 'embedded_stub.py'
            stub.write_text('import sys\n' + FAKE_APP, encoding='utf-8')
            port = free_port()
            accounts = {
                '1': {'key': '1', 'label': '계정1', 'env_account': 'Account 1',
                      'port': port, 'profile': 'chrome-profile', 'db': 'gamelog.sqlite3'}
            }
            manager = SharedGameLogProcessManager(exe_dir, root / 'local', accounts)
            result = manager.start_worker('1', [sys.executable, str(stub), '--worker'], cwd=exe_dir, startup_timeout=8)
            self.assertTrue(result['ok'], result)
            self.assertFalse(result['attached'])
            shutdown = manager.shutdown_worker('1', process=result.get('process'), timeout_sec=5)
            self.assertTrue(shutdown['closed'], shutdown)

    def test_missing_executable_reports_exact_path_and_logs_command(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            exe_dir = root / 'CircusStandard'
            exe_dir.mkdir()
            missing_exe = exe_dir / 'app.exe'
            port = free_port()
            accounts = {
                '1': {'key': '1', 'label': '계정1', 'env_account': 'Account 1',
                      'port': port, 'profile': 'chrome-profile', 'db': 'gamelog.sqlite3'}
            }
            manager = SharedGameLogProcessManager(exe_dir, root / 'local', accounts)
            result = manager.start_worker('1', [str(missing_exe), '--worker'], cwd=exe_dir, startup_timeout=3)
            self.assertFalse(result['ok'])
            self.assertIn(str(missing_exe), result['error'])
            self.assertIn('실행 파일을 찾을 수 없습니다', result['error'])
            log_text = Path(result['log_path']).read_text(encoding='utf-8')
            self.assertIn('[start_worker]', log_text)
            self.assertIn(str(missing_exe), log_text)

    def test_fallback_port_when_default_port_is_blocked(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gamelog = root / 'GameLog'
            gamelog.mkdir()
            app_py = gamelog / 'app.py'
            app_py.write_text(FAKE_APP, encoding='utf-8')
            blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            blocker.bind(('127.0.0.1', 0))
            blocker.listen(1)
            blocked_port = blocker.getsockname()[1]
            try:
                accounts = {
                    '1': {'key': '1', 'label': '계정1', 'env_account': 'Account 1',
                          'port': blocked_port, 'profile': 'chrome-profile', 'db': 'gamelog.sqlite3'}
                }
                manager = SharedGameLogProcessManager(gamelog, root / 'local', accounts)
                result = manager.start_worker('1', [sys.executable, str(app_py)], cwd=gamelog, startup_timeout=8)
                self.assertTrue(result['ok'], result)
                live_port = int(result['health']['port'])
                self.assertNotEqual(live_port, blocked_port)
                self.assertEqual(manager.get_effective_port('1'), live_port)
                self.assertIsNotNone(manager.probe('1'))
                shutdown = manager.shutdown_worker('1', process=result.get('process'), timeout_sec=5)
                self.assertTrue(shutdown['closed'], shutdown)
                self.assertFalse((root / 'local' / 'worker-account1.port').exists())
            finally:
                blocker.close()

    def test_early_exit_includes_log_tail(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gamelog = root / 'GameLog'
            gamelog.mkdir()
            app_py = gamelog / 'app.py'
            app_py.write_text("import sys\nprint('대시보드 포트 바인딩 실패 테스트')\nsys.exit(2)\n", encoding='utf-8')
            port = free_port()
            accounts = {
                '1': {'key': '1', 'label': '계정1', 'env_account': 'Account 1',
                      'port': port, 'profile': 'chrome-profile', 'db': 'gamelog.sqlite3'}
            }
            manager = SharedGameLogProcessManager(gamelog, root / 'local', accounts)
            result = manager.start_worker('1', [sys.executable, str(app_py)], cwd=gamelog, startup_timeout=5)
            self.assertFalse(result['ok'])
            self.assertIn('종료 코드: 2', result['error'])
            self.assertIn('대시보드 포트 바인딩 실패 테스트', result['error'])


if __name__ == '__main__':
    unittest.main()
