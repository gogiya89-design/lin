import os
import sys
import threading
import time
import json
import urllib.request
import shutil
import tkinter as tk
from tkinter import messagebox
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOCAL = Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'GameLogLocal'
from process_manager import ACCOUNT_SPECS, SharedGameLogProcessManager
ACCOUNTS = {
    key: {**spec, 'profile': LOCAL / spec['profile'], 'db': LOCAL / spec['db'],
          'color': '#155b9a' if key == '1' else '#7441a8'}
    for key, spec in ACCOUNT_SPECS.items()
}
workers = {}
workers_lock = threading.Lock()
status_cache = {k: None for k in ACCOUNTS}
status_lock = threading.Lock()
status_stop = threading.Event()
starting = set()
APP_VERSION = 'Newlin V1'

PROCESS_MANAGER = SharedGameLogProcessManager(ROOT, LOCAL)


def pythonw_executable():
    """Use a uniquely named interpreter process where the Python installation permits it."""
    exe = Path(sys.executable)
    candidate = exe.with_name('pythonw.exe')
    source = candidate if candidate.exists() else exe
    renamed = source.with_name('newlinV1.exe')
    try:
        if not renamed.exists() or renamed.stat().st_size != source.stat().st_size:
            shutil.copy2(source, renamed)
        return str(renamed)
    except Exception:
        return str(source)


ANALYTICS_CACHE = {k: None for k in ACCOUNTS}
ANALYTICS_LOCK = threading.Lock()


def fetch_analytics_for_account(key, timeout=3):
    """Fetch /api/analytics for the given account."""
    port = ACCOUNTS[key]['port']
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/analytics', timeout=timeout) as r:
            return json.loads(r.read().decode('utf-8'))
    except Exception:
        return None


def format_analytics_text(data):
    """Convert /api/analytics payload into LinMonitor v9-style multi-line text."""
    if not data:
        return "GameLog 연결 실패 (수집기 실행/DB 확인 필요)"

    latest = data.get('latest') or {}
    samples = data.get('samples') or []

    level = latest.get('level')
    exp_pct = latest.get('exp_percent')
    inv = latest.get('inventory_adena')
    wh = latest.get('warehouse_adena')
    total = latest.get('total_adena')

    from datetime import datetime as _dt
    today = _dt.now().date()
    today_exp = None
    today_adena = None
    day_samples = []
    for x in samples:
        stamp = x.get('captured_at') or x.get('time')
        if not stamp:
            continue
        try:
            d = _dt.fromisoformat(stamp.replace('Z', '+00:00')).replace(tzinfo=None)
            if d.date() == today:
                day_samples.append((d, x))
        except Exception:
            continue
    if len(day_samples) >= 2:
        day_samples.sort(key=lambda p: p[0])
        first = day_samples[0][1]
        last = day_samples[-1][1]
        if (first.get('level') == last.get('level')
                and first.get('exp_percent') is not None
                and last.get('exp_percent') is not None):
            today_exp = float(last['exp_percent']) - float(first['exp_percent'])
        if (first.get('total_adena') is not None
                and last.get('total_adena') is not None):
            today_adena = int(last['total_adena']) - int(first['total_adena'])

    lines = []
    if level is not None and exp_pct is not None:
        lines.append(f"{level} Lv · {float(exp_pct):.4f}%")
    else:
        lines.append("레벨 정보 없음")

    if today_exp is not None:
        lines.append(f"오늘 {today_exp:+.4f}% 증가")
    else:
        lines.append("오늘 경험치 변동: 데이터 부족")

    if total is not None:
        lines.append(f"총 아데나 {int(total):,}")
    elif inv is not None or wh is not None:
        lines.append(f"총 아데나 {int(inv or 0) + int(wh or 0):,}")
    else:
        lines.append("아데나 정보 없음")

    if inv is not None or wh is not None:
        line = f"인벤토리 {int(inv or 0):,} · 창고 {int(wh or 0):,}"
        if today_adena is not None:
            line += f" · 오늘 {today_adena:+,}"
        lines.append(line)

    return "\n".join(lines)


def poll_analytics_loop():
    """Background thread: fetch analytics every 10s."""
    while not status_stop.is_set():
        for key in ACCOUNTS:
            if status_stop.is_set():
                break
            data = fetch_analytics_for_account(key)
            with ANALYTICS_LOCK:
                ANALYTICS_CACHE[key] = data
        ui_call(render_analytics)
        status_stop.wait(10)


def render_analytics():
    """Update info labels with formatted analytics."""
    for key in ACCOUNTS:
        with ANALYTICS_LOCK:
            data = ANALYTICS_CACHE.get(key)
        text = format_analytics_text(data)
        if key in info_labels:
            try:
                info_labels[key].config(text=text)
            except Exception:
                pass


def quit_account_async(key):
    """Shut down a specific account worker."""
    if not messagebox.askyesno('종료', f'{ACCOUNTS[key]["label"]} 워커를 종료할까요?\n(진행 중인 수집은 다음 시작 시 재개됩니다)'):
        return
    threading.Thread(target=_quit_account_bg, args=(key,), daemon=True).start()


def _quit_account_bg(key):
    with workers_lock:
        proc = workers.pop(key, None)
    result = PROCESS_MANAGER.shutdown_worker(key, process=proc, timeout_sec=10.0)
    if not result.get('closed') and result.get('error'):
        ui_call(show_warning, 'GameLog 종료 확인', result['error'])
    ui_call(render_status)
    ui_call(render_analytics)


def probe_server(key, timeout=1.5):
    """Use the shared account manager's health probe (background thread only)."""
    return PROCESS_MANAGER.probe(key, timeout=timeout)


def worker_running(key):
    with workers_lock:
        proc = workers.get(key)
    return bool(proc and proc.poll() is None)


def ui_call(fn, *args):
    try:
        root.after(0, lambda: fn(*args))
    except Exception:
        pass


def show_error(title, message):
    messagebox.showerror(title, message)


def show_warning(title, message):
    messagebox.showwarning(title, message)


def set_account_status(key, message, color='#777777'):
    labels[key].config(text=message, fg=color)


def open_dashboard_checked(key):
    health = probe_server(key)
    if not health or health.get('version') != APP_VERSION or health.get('account') != 'Account ' + key:
        ui_call(show_warning, '대시보드 연결 확인',
                f'{ACCOUNTS[key]["label"]}의 {APP_VERSION} 서버가 아직 확인되지 않았습니다.\n서버 시작을 확인한 뒤 대시보드를 열어 주세요.')
        return
    import webbrowser
    webbrowser.open(f'http://127.0.0.1:{ACCOUNTS[key]["port"]}')


def start_account_async(key):
    if key in starting:
        return
    starting.add(key)
    set_account_status(key, '서버 확인 중 · 화면은 계속 사용 가능', '#b07820')
    threading.Thread(target=_start_account_background, args=(key,), daemon=True,
                     name=f'gamelog-start-{key}').start()


def _start_account_background(key):
    try:
        cfg = ACCOUNTS[key]
        result = PROCESS_MANAGER.start_worker(
            key, [pythonw_executable(), str(ROOT / 'app.py')],
            cwd=ROOT, startup_timeout=30.0)
        if not result.get('ok'):
            ui_call(show_error, 'GameLog 실행 실패', result.get('error') or '수집기를 시작하지 못했습니다.')
            return
        proc = result.get('process')
        if proc is not None:
            with workers_lock:
                workers[key] = proc
        import webbrowser
        webbrowser.open(f'http://127.0.0.1:{cfg["port"]}')
    except Exception as exc:
        ui_call(show_error, '실행 실패', f'{ACCOUNTS[key]["label"]} 실행에 실패했습니다.\n{exc}')
    finally:
        starting.discard(key)
        ui_call(render_status)


def _wait_for_start_then_open(key):
    # 이미 시작 작업이 진행 중이면 같은 서버를 기다렸다가 대시보드만 연다.
    deadline = time.time() + 20
    while time.time() < deadline and key in starting:
        health = probe_server(key, timeout=0.8)
        if health and health.get('version') == APP_VERSION and health.get('account') == 'Account ' + key:
            import webbrowser
            webbrowser.open(f'http://127.0.0.1:{ACCOUNTS[key]["port"]}')
            return
        time.sleep(0.2)
    health = probe_server(key)
    if health and health.get('version') == APP_VERSION and health.get('account') == 'Account ' + key:
        import webbrowser
        webbrowser.open(f'http://127.0.0.1:{ACCOUNTS[key]["port"]}')
    elif key not in starting:
        ui_call(show_warning, '대시보드 연결 확인', '서버가 아직 준비되지 않았습니다. 로그인 여부와 관계없이 서버가 준비되면 대시보드를 열 수 있습니다.')


def open_dashboard_async(key):
    # 로그인 여부를 확인하지 않는다. 서버가 없으면 시작하고, 준비되는 즉시 주소를 연다.
    if key in starting:
        # 같은 시작 작업이 서버 준비 직후 대시보드를 연다. 중복 탭을 만들지 않는다.
        return
    if worker_running(key):
        threading.Thread(target=_wait_for_start_then_open, args=(key,), daemon=True,
                         name=f'gamelog-open-running-{key}').start()
        return
    start_account_async(key)


def poll_status_loop():
    """Poll servers off the Tk main thread; a slow local API can never freeze the window."""
    while not status_stop.is_set():
        for key in ACCOUNTS:
            if status_stop.is_set():
                break
            result = probe_server(key, timeout=1.5)
            with status_lock:
                status_cache[key] = result
        ui_call(render_status)
        status_stop.wait(4.0)


def render_status():
    for key in ACCOUNTS:
        with workers_lock:
            proc = workers.get(key)
        if proc and proc.poll() is not None:
            set_account_status(key, '수집기 종료됨', '#b33b3b')
            continue
        with status_lock:
            health = status_cache.get(key)
        if health and health.get('version') == APP_VERSION and health.get('account') == 'Account ' + key:
            prefix = '서버 정상' if proc and proc.poll() is None else '백그라운드 실행 중'
            set_account_status(key,
                f'{prefix} · 경험치 {health.get("progress_samples", 0)}건 · 아이템 {health.get("item_scans", 0)}건',
                '#198754')
        elif key in starting:
            set_account_status(key, '실행 준비 중 · 화면 사용 가능', '#b07820')
        elif health:
            set_account_status(key, '기존 서버 응답 · 버전 확인 필요', '#b07820')
        else:
            set_account_status(key, '서버 연결 대기 또는 실행 안 됨', '#777777')


def show_window():
    root.after(0, lambda: (root.deiconify(), root.lift()))


def quit_app(icon=None, item=None):
    if not messagebox.askyesno('관리창 종료',
            '관리창만 종료하고 계정 수집기와 캐릭터 Chrome 창은 계속 실행할까요?\n\n'
            '다음에 GameLog Local을 다시 실행하면 기존 수집기에 연결합니다.'):
        return
    status_stop.set()
    try:
        if icon:
            icon.stop()
    except Exception:
        pass
    root.after(0, root.destroy)


def setup_tray():
    try:
        import pystray
        from PIL import Image, ImageDraw
        im = Image.new('RGB', (64,64), '#17324d')
        d = ImageDraw.Draw(im)
        d.rounded_rectangle((8,8,56,56), radius=12, fill='#27845e')
        d.text((23,20), 'G', fill='white')
        icon = pystray.Icon('GameLogLocal', im, 'GameLog Local', menu=pystray.Menu(
            pystray.MenuItem('프로그램 열기', lambda: show_window()),
            pystray.MenuItem('관리창 종료 (수집·Chrome 유지)', lambda: root.after(0, lambda: quit_app(icon)))
        ))
        icon.run()
    except Exception:
        pass


root = tk.Tk()
root.title('GameLog Local v49 · 계정 관리')
root.geometry('500x560')
root.resizable(False, False)
root.configure(bg='#f4f6f9')
root.protocol('WM_DELETE_WINDOW', root.withdraw)

header = tk.Frame(root, bg='#17324d', padx=18, pady=16)
header.pack(fill='x')
tk.Label(header, text='GameLog Local', bg='#17324d', fg='white', font=('Malgun Gothic', 17, 'bold')).pack(anchor='w')
tk.Label(header, text='계정별 로그인 창과 수집기를 한 곳에서 관리합니다', bg='#17324d', fg='#d9e4ef', font=('Malgun Gothic', 9)).pack(anchor='w', pady=(4,0))

body = tk.Frame(root, bg='#0f1724', padx=18, pady=14)
body.pack(fill='both', expand=True)
labels = {}
info_labels = {}
for key, cfg in ACCOUNTS.items():
    card = tk.LabelFrame(
        body, text=f"GameLog Local · {cfg['label']}",
        font=('Malgun Gothic', 10, 'bold'),
        bg='#1b293b', fg='#e8edf5',
        padx=12, pady=8,
    )
    card.pack(fill='x', pady=8)

    info_labels[key] = tk.Label(
        card, text='연결 확인 중...',
        font=('Malgun Gothic', 9),
        bg='#1b293b', fg='#9eafc4',
        justify='left', anchor='w',
    )
    info_labels[key].pack(fill='x', pady=(0, 4))

    btn_row = tk.Frame(card, bg='#1b293b')
    btn_row.pack(fill='x', pady=(4, 0))
    tk.Button(
        btn_row, text='▶ 시작', width=8,
        font=('Malgun Gothic', 9, 'bold'),
        bg='#d1e7dd', fg='#0f5132',
        command=lambda k=key: start_account_async(k),
    ).pack(side='left', padx=2)
    tk.Button(
        btn_row, text='대시보드', width=9,
        font=('Malgun Gothic', 9),
        command=lambda k=key: open_dashboard_async(k),
    ).pack(side='left', padx=2)
    tk.Button(
        btn_row, text='종료', width=5,
        font=('Malgun Gothic', 9),
        bg='#f8d7da', fg='#842029',
        command=lambda k=key: quit_account_async(k),
    ).pack(side='left', padx=2)

    labels[key] = tk.Label(
        card, text='○ 대기 중',
        font=('Malgun Gothic', 8),
        bg='#1b293b', fg='#6c757d',
        anchor='w',
    )
    labels[key].pack(fill='x', pady=(4, 0))

foot = tk.Frame(body, bg='#0f1724')
foot.pack(fill='x', pady=(10,0))
tk.Label(foot, text='v49 · 계정별 10분 수집 · 관리창 종료 후에도 로그인 창 유지', bg='#0f1724', fg='#7a8599', font=('Malgun Gothic', 9)).pack(anchor='w')
tk.Label(foot, text='상태 확인과 서버 실행은 백그라운드에서 처리합니다.', bg='#0f1724', fg='#7a8599', font=('Malgun Gothic', 9)).pack(anchor='w', pady=(3,0))

threading.Thread(target=setup_tray, daemon=True).start()
threading.Thread(target=poll_status_loop, daemon=True, name='gamelog-status-poller').start()
threading.Thread(target=poll_analytics_loop, daemon=True, name='gamelog-analytics-poller').start()
root.after(500, render_status)
root.mainloop()
status_stop.set()
