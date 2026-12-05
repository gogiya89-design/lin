# diag_capture.py
import time, traceback, subprocess, sys

print("=== import 점검 ===")
try:
    from windows_capture import WindowsCapture
    import inspect
    print("windows-capture OK, signature:", inspect.signature(WindowsCapture.__init__))
except Exception as e:
    print("windows-capture FAIL:", e); WindowsCapture = None

try:
    from PIL import Image
    print("PIL OK")
except Exception as e:
    print("PIL FAIL:", e); Image = None

try:
    import numpy as np
    print("numpy OK", np.__version__)
except Exception as e:
    print("numpy FAIL:", e); np = None

try:
    import win32gui, win32process
    print("pywin32 OK")
except Exception as e:
    print("pywin32 FAIL:", e); sys.exit()

if not WindowsCapture:
    sys.exit()

print("\n=== 메모장 캡처 테스트 ===")
p = subprocess.Popen(["notepad.exe"]); time.sleep(1.5)

hwnd = None
def cb(h, _):
    global hwnd
    if win32gui.IsWindowVisible(h) and win32gui.GetWindowText(h).strip():
        hwnd = h; return False
    return True
win32gui.EnumWindows(cb, None)
print("HWND:", hwnd, "|", win32gui.GetWindowText(hwnd) if hwnd else "")

frames = []; closed = [False]; err = [""]

# 1) window_hwnd 파라미터 시도
cap = None
try:
    cap = WindowsCapture(cursor_capture=False, draw_border=False,
                         minimum_update_interval=100, window_hwnd=int(hwnd))
    print("WindowsCapture(window_hwnd=...) 생성 OK")
except TypeError as e:
    print("window_hwnd 미지원:", e)
    try:
        title = win32gui.GetWindowText(hwnd)
        cap = WindowsCapture(cursor_capture=False, draw_border=False,
                             minimum_update_interval=100, window_name=title)
        print("WindowsCapture(window_name=...) 생성 OK")
    except Exception as e2:
        print("window_name 도 실패:", e2)

if cap:
    @cap.event
    def on_frame_arrived(frame, ctrl):
        try:
            if not frames:
                print("첫 프레임 도착, frame attrs:",
                      [a for a in dir(frame) if not a.startswith('_')])
                print("frame_buffer type:", type(getattr(frame, 'frame_buffer', None)))
            frames.append(1)
            if len(frames) >= 3:
                ctrl.stop()
        except Exception as e:
            err[0] = repr(e); traceback.print_exc()

    @cap.event
    def on_closed():
        closed[0] = True; print("on_closed 호출됨")

    try:
        ctrl = cap.start_free_threaded(); print("start_free_threaded OK")
        t0 = time.time()
        while time.time() - t0 < 5 and len(frames) < 3 and not closed[0]:
            time.sleep(0.1)
        try: ctrl.stop()
        except Exception: pass
    except Exception as e:
        print("start_free_threaded FAIL:", e); traceback.print_exc()

print(f"\n결과: frames={len(frames)} closed={closed[0]} err={err[0]}")
try: p.terminate()
except: pass