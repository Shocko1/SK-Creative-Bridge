"""Launch one verified Adobe installation. No synthetic input or changes to other windows."""
import argparse
import ctypes as C
import ctypes.wintypes as W
import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
ROOT = HERE.parents[1]
NODE = ROOT / 'Tools/In use/Node/node.exe'
MATRIX_FILE = HERE / 'compatibility-matrix.json'
HIDDEN_DESKTOP = 'SK_Background'
USER = C.WinDLL('user32', use_last_error=True)
_REAL_USER = USER
EVENT = C.WINFUNCTYPE(None, W.HANDLE, W.DWORD, W.HWND, W.LONG, W.LONG, W.DWORD, W.DWORD)
ENUM = C.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
FOREGROUND, RESTORED, SHOW = 3, 0x17, 0x8002
SW_SHOWMINNOACTIVE, SW_MINIMIZE, SW_FORCEMINIMIZE = 7, 6, 11
WINEVENT_SKIPOWNPROCESS = 2
GENERIC_ALL = 0x10000000
DESKTOP_READ_ENUM = 0x0001 | 0x0040  # DESKTOP_READOBJECTS | DESKTOP_ENUMERATE
# Allow a normal queued minimize one frame to complete before the busy-window path.
BUSY_MAIN_DELAY = .024
COLD_MAIN_DELAY = .064
WS_MINIMIZEBOX, WS_CHILD, WS_EX_TOOLWINDOW = 0x20000, 0x40000000, 0x80
USER.SetWinEventHook.argtypes = [W.DWORD, W.DWORD, W.HMODULE, EVENT, W.DWORD, W.DWORD, W.DWORD]
USER.SetWinEventHook.restype = W.HANDLE
USER.UnhookWinEvent.argtypes = [W.HANDLE]
USER.GetWindowThreadProcessId.argtypes = [W.HWND, C.POINTER(W.DWORD)]
USER.GetForegroundWindow.restype = W.HWND
USER.GetWindow.argtypes = [W.HWND, W.UINT]
USER.GetWindow.restype = W.HWND
USER.GetWindowRect.argtypes = [W.HWND, C.POINTER(W.RECT)]
USER.GetClientRect.argtypes = [W.HWND, C.POINTER(W.RECT)]
USER.ClientToScreen.argtypes = [W.HWND, C.POINTER(W.POINT)]
USER.MonitorFromRect.argtypes = [C.POINTER(W.RECT), W.DWORD]
USER.MonitorFromRect.restype = W.HANDLE
USER.GetClassNameW.argtypes = [W.HWND, W.LPWSTR, C.c_int]
USER.GetWindowLongW.argtypes = [W.HWND, C.c_int]
USER.GetWindowLongW.restype = W.LONG
USER.IsIconic.argtypes = USER.IsWindowVisible.argtypes = USER.IsWindowEnabled.argtypes = [W.HWND]
USER.ShowWindow.argtypes = USER.ShowWindowAsync.argtypes = [W.HWND, C.c_int]
USER.SetWindowPos.argtypes = [W.HWND, W.HWND, C.c_int, C.c_int, C.c_int, C.c_int, W.UINT]
HWND_BOTTOM = 1
BACKGROUND_FLAGS = 0x0001 | 0x0002 | 0x0010 | 0x0200 | 0x4000  # NOSIZE, NOMOVE, NOACTIVATE, NOOWNERZORDER, ASYNC
USER.EnumWindows.argtypes = [ENUM, W.LPARAM]
USER.CreateDesktopW.argtypes = [W.LPCWSTR, W.LPCWSTR, C.c_void_p, W.DWORD, W.DWORD, C.c_void_p]
USER.CreateDesktopW.restype = W.HANDLE
USER.OpenDesktopW.argtypes = [W.LPCWSTR, W.DWORD, W.BOOL, W.DWORD]
USER.OpenDesktopW.restype = W.HANDLE
USER.CloseDesktop.argtypes = [W.HANDLE]
USER.CloseDesktop.restype = W.BOOL
USER.EnumDesktopWindows.argtypes = [W.HANDLE, ENUM, W.LPARAM]
USER.EnumDesktopWindows.restype = W.BOOL
USER.PostMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
USER.PostMessageW.restype = W.BOOL
USER.PeekMessageW.argtypes = [C.POINTER(W.MSG), W.HWND, W.UINT, W.UINT, W.UINT]
USER.DispatchMessageW.argtypes = USER.TranslateMessage.argtypes = [C.POINTER(W.MSG)]
USER.DispatchMessageW.restype = W.LPARAM


KERNEL = C.WinDLL('kernel32', use_last_error=True)
_REAL_KERNEL = KERNEL
KERNEL.GetTickCount64.restype = C.c_ulonglong
KERNEL.CloseHandle.argtypes = [W.HANDLE]
KERNEL.WaitForSingleObject.argtypes = [W.HANDLE, W.DWORD]
KERNEL.WaitForSingleObject.restype = W.DWORD
KERNEL.GetExitCodeProcess.argtypes = [W.HANDLE, C.POINTER(W.DWORD)]
KERNEL.GetExitCodeProcess.restype = W.BOOL
KERNEL.CreateToolhelp32Snapshot.argtypes = [W.DWORD, W.DWORD]
KERNEL.CreateToolhelp32Snapshot.restype = W.HANDLE


class STARTUPINFOW(C.Structure):
    _fields_ = [
        ('cb', W.DWORD), ('lpReserved', W.LPWSTR), ('lpDesktop', W.LPWSTR), ('lpTitle', W.LPWSTR),
        ('dwX', W.DWORD), ('dwY', W.DWORD), ('dwXSize', W.DWORD), ('dwYSize', W.DWORD),
        ('dwXCountChars', W.DWORD), ('dwYCountChars', W.DWORD), ('dwFillAttribute', W.DWORD),
        ('dwFlags', W.DWORD), ('wShowWindow', W.WORD), ('cbReserved2', W.WORD),
        ('lpReserved2', C.POINTER(C.c_byte)), ('hStdInput', W.HANDLE), ('hStdOutput', W.HANDLE), ('hStdError', W.HANDLE)
    ]


class PROCESS_INFORMATION(C.Structure):
    _fields_ = [('hProcess', W.HANDLE), ('hThread', W.HANDLE), ('dwProcessId', W.DWORD), ('dwThreadId', W.DWORD)]


KERNEL.CreateProcessW.argtypes = [
    W.LPCWSTR, W.LPWSTR, C.c_void_p, C.c_void_p, W.BOOL, W.DWORD, C.c_void_p, W.LPCWSTR,
    C.POINTER(STARTUPINFOW), C.POINTER(PROCESS_INFORMATION)
]
KERNEL.CreateProcessW.restype = W.BOOL


class MODULEENTRY32W(C.Structure):
    _fields_ = [
        ('dwSize', W.DWORD), ('th32ModuleID', W.DWORD), ('th32ProcessID', W.DWORD),
        ('GlblcntUsage', W.DWORD), ('ProccntUsage', W.DWORD), ('modBaseAddr', C.POINTER(C.c_byte)),
        ('modBaseSize', W.DWORD), ('hModule', W.HMODULE),
        ('szModule', C.c_wchar * 256), ('szExePath', C.c_wchar * 260)
    ]


KERNEL.Module32FirstW.argtypes = KERNEL.Module32NextW.argtypes = [W.HANDLE, C.POINTER(MODULEENTRY32W)]
KERNEL.Module32FirstW.restype = KERNEL.Module32NextW.restype = W.BOOL


class XINPUT_GAMEPAD(C.Structure):
    _fields_ = [
        ('wButtons', W.WORD), ('bLeftTrigger', C.c_ubyte), ('bRightTrigger', C.c_ubyte),
        ('sThumbLX', C.c_short), ('sThumbLY', C.c_short), ('sThumbRX', C.c_short), ('sThumbRY', C.c_short)
    ]


class XINPUT_STATE(C.Structure):
    _fields_ = [('dwPacketNumber', W.DWORD), ('Gamepad', XINPUT_GAMEPAD)]


def _load_xinput():
    for dll in ('xinput1_4', 'xinput9_1_0', 'xinput1_3'):
        try:
            lib = C.WinDLL(dll)
            fn = lib.XInputGetState
            fn.argtypes = [W.DWORD, C.POINTER(XINPUT_STATE)]
            fn.restype = W.DWORD
            return fn
        except OSError:
            continue
    return None


_XINPUT_GET_STATE = _load_xinput()
_GAMEPAD_TRACKER = {'packets': {}, 'stamp': None}
_GAME_PID_CACHE = {}
_GAME_ENGINE_DLLS = frozenset({
    'steam_api64.dll', 'steam_api.dll', 'eossdk-win64-shipping.dll', 'eossdk-win32-shipping.dll',
    'unityplayer.dll', 'nvngx_dlss.dll', 'nvngx_dlssg.dll', 'amd_fidelityfx_dx12.dll',
    'amd_fidelityfx_vk.dll', 'xess.dll', 'bink2w64.dll', 'fmodstudio.dll', 'ak.soundengine.dll',
    'physx3_x64.dll', 'physx_64.dll', 'oo2core_9_win64.dll', 'oo2core_8_win64.dll'
})


def poll_gamepad():
    """Detect controller buttons, triggers, sticks or packet changes without logging devices."""
    if _XINPUT_GET_STATE is None:
        return False, None
    state = XINPUT_STATE()
    pressed = False
    changed = False
    packets = _GAMEPAD_TRACKER['packets']
    for slot in range(4):
        if _XINPUT_GET_STATE(slot, C.byref(state)) == 0:
            gp = state.Gamepad
            active_now = bool(
                gp.wButtons != 0 or gp.bLeftTrigger > 30 or gp.bRightTrigger > 30 or
                abs(gp.sThumbLX) > 8000 or abs(gp.sThumbLY) > 8000 or
                abs(gp.sThumbRX) > 8000 or abs(gp.sThumbRY) > 8000
            )
            prev = packets.get(slot)
            if prev is not None and prev != state.dwPacketNumber:
                changed = True
            packets[slot] = state.dwPacketNumber
            if active_now:
                pressed = True
        else:
            packets.pop(slot, None)
    if pressed or changed:
        _GAMEPAD_TRACKER['stamp'] = int(_REAL_KERNEL.GetTickCount64() & 0xffffffff)
    return pressed, _GAMEPAD_TRACKER['stamp']


def foreground_game_active(win):
    """Detect windowed or borderless 3D games in foreground without reading titles or paths."""
    if USER is not _REAL_USER or KERNEL is not _REAL_KERNEL or not win:
        return False
    pressed, _ = poll_gamepad()
    if pressed:
        return True
    pid = owner(win)
    if not pid or pid == os.getpid():
        return False
    bucket = int(_REAL_KERNEL.GetTickCount64() // 2000)
    cached = _GAME_PID_CACHE.get(pid)
    if cached and cached[0] == bucket:
        return cached[1]
    snap = _REAL_KERNEL.CreateToolhelp32Snapshot(0x00000008 | 0x00000010, pid)  # SNAPMODULE | SNAPMODULE32
    invalid = W.HANDLE(-1).value
    if not snap or snap == invalid:
        return False
    is_game = False
    try:
        entry = MODULEENTRY32W()
        entry.dwSize = C.sizeof(entry)
        ok = _REAL_KERNEL.Module32FirstW(snap, C.byref(entry))
        while ok:
            if entry.szModule.lower() in _GAME_ENGINE_DLLS:
                is_game = True
                break
            ok = _REAL_KERNEL.Module32NextW(snap, C.byref(entry))
    finally:
        _REAL_KERNEL.CloseHandle(snap)
    if len(_GAME_PID_CACHE) > 32:
        _GAME_PID_CACHE.clear()
    _GAME_PID_CACHE[pid] = (bucket, is_game)
    return is_game


def client_fills_monitor(win, mon):
    """Catch borderless fullscreen games that keep WS_CAPTION set while stripping titlebars."""
    if USER is not _REAL_USER:
        return False
    client = W.RECT()
    origin = W.POINT(0, 0)
    if not _REAL_USER.GetClientRect(win, C.byref(client)) or not _REAL_USER.ClientToScreen(win, C.byref(origin)):
        return False
    cw, ch = client.right - client.left, client.bottom - client.top
    mw, mh = mon.right - mon.left, mon.bottom - mon.top
    return (mw > 0 and mh > 0 and origin.x <= mon.left and origin.y <= mon.top and
            origin.x + cw >= mon.right and origin.y + ch >= mon.bottom)


# A user may be playing or watching a full-screen presentation without touching
# the keyboard. Use the Windows notification state plus the active monitor
# bounds for borderless games. Do not query a third-party title, path or process.
SHELL = C.WinDLL('shell32', use_last_error=True)
SHELL.SHQueryUserNotificationState.argtypes = [C.POINTER(C.c_int)]
SHELL.SHQueryUserNotificationState.restype = C.c_long
USER.MonitorFromWindow.argtypes = [W.HWND, W.DWORD]
USER.MonitorFromWindow.restype = W.HANDLE
USER.GetDesktopWindow.restype = USER.GetShellWindow.restype = W.HWND

class MonitorInfo(C.Structure):
    _fields_ = [('cbSize', W.DWORD), ('rcMonitor', W.RECT), ('rcWork', W.RECT), ('dwFlags', W.DWORD)]

USER.GetMonitorInfoW.argtypes = [W.HANDLE, C.POINTER(MonitorInfo)]

def shell_status():
    state = C.c_int()
    return state.value if SHELL.SHQueryUserNotificationState(C.byref(state)) == 0 else None


def fullscreen_window():
    w = USER.GetForegroundWindow()
    # Windows can return NULL while the active window is changing. A game
    # switching to full-screen can occupy the next foreground slot.
    if not w:
        return None
    if w in (USER.GetDesktopWindow(), USER.GetShellWindow()):
        return False
    if not USER.IsWindowVisible(w) or USER.IsIconic(w):
        return False
    # A normally maximized window can fill the monitor with an auto-hiding
    # taskbar. Captioned windows are covered unless their client area fills the entire monitor
    # (borderless fullscreen game) or the foreground process is an active 3D game.
    captioned = (USER.GetWindowLongW(w, -16) & 0x00C00000 == 0x00C00000)
    if captioned and not foreground_game_active(w):
        monitor = USER.MonitorFromWindow(w, 0)
        info = MonitorInfo()
        info.cbSize = C.sizeof(info)
        if not monitor or not USER.GetMonitorInfoW(monitor, C.byref(info)):
            return False
        return client_fills_monitor(w, info.rcMonitor)
    if foreground_game_active(w):
        return True
    monitor = USER.MonitorFromWindow(w, 0)
    info, rect = MonitorInfo(), W.RECT()
    info.cbSize = C.sizeof(info)
    if not monitor or not USER.GetMonitorInfoW(monitor,C.byref(info)) or not USER.GetWindowRect(w,C.byref(rect)):
        return None
    if w != USER.GetForegroundWindow():
        return None
    m = info.rcMonitor
    return (m.right > m.left and m.bottom > m.top and rect.left <= m.left and
            rect.top <= m.top and rect.right >= m.right and rect.bottom >= m.bottom)


def desktop_block():
    state = shell_status()
    if state in (2,3,4):
        return 'DESKTOP_FULLSCREEN_OR_PRESENTING'
    if state is None:
        return 'DESKTOP_UNVERIFIED'
    full = fullscreen_window()
    if full is None:
        return 'DESKTOP_UNVERIFIED'
    return 'DESKTOP_FULLSCREEN_OR_PRESENTING' if full else None


def checked_desktop():
    """Resolve a transient foreground handoff locally, before any Adobe send."""
    code = desktop_block()
    for delay in (.08, .16, .32, .64):
        if code != 'DESKTOP_UNVERIFIED':
            break
        time.sleep(delay)
        code = desktop_block()
    return code


def ready_for_change(limit=12, gap_ms=2600):
    return (checked_desktop() or
            ('DESKTOP_IN_USE' if not wait_quiet(limit, gap_ms) else checked_desktop()))


def input_age_ms(stamp):
    if stamp is None:
        return None
    age = (KERNEL.GetTickCount64()-stamp) & 0xffffffff
    return age if age < 0x80000000 else None


def wait_quiet(limit=12, gap_ms=2600):
    """Delay only document transitions, not regular background edits."""
    deadline = time.monotonic() + limit
    while True:
        stamp = input_stamp()
        if stamp is None:
            return False
        age = input_age_ms(stamp)
        if age is not None and gap_ms <= age:
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(.05)


class LastInput(C.Structure):
    _fields_ = [('cbSize', W.UINT), ('dwTime', W.DWORD)]


def input_stamp():
    # Only the opaque time of the last input event (keyboard, mouse or XInput controller).
    data = LastInput()
    data.cbSize = C.sizeof(data)
    kb_mouse = data.dwTime if USER.GetLastInputInfo(C.byref(data)) else None
    if USER is not _REAL_USER or kb_mouse is None:
        return kb_mouse
    _, gp_stamp = poll_gamepad()
    if gp_stamp is None:
        return kb_mouse
    now = int(_REAL_KERNEL.GetTickCount64() & 0xffffffff)
    kb_age = (now - kb_mouse) & 0xffffffff
    gp_age = (now - gp_stamp) & 0xffffffff
    return gp_stamp if gp_age < kb_age else kb_mouse


def owner(window):
    if not window:
        return 0
    pid = W.DWORD()
    USER.GetWindowThreadProcessId(window, C.byref(pid))
    return pid.value


def window_class(window):
    result = C.create_unicode_buffer(128)
    USER.GetClassNameW(window, result, len(result))
    return result.value


def foreground_kind(pid, win=None):
    """Classify the editor only. Never identify or log any other application."""
    if win is None:
        win = USER.GetForegroundWindow()
    if not pid or not win or owner(win) != pid:
        return 'outside-editor'
    if not USER.IsWindowVisible(win):
        return 'hidden'
    if USER.IsIconic(win):
        return 'iconic'
    name = window_class(win)
    if name == '#32770':
        return 'dialog'
    if name == 'DroverLord - Window Class' and offscreen_owned(pid, win):
        return 'offscreen-owned'
    return 'visible'


def offscreen_owned(pid, win):
    # Premiere and AE 27 can leave a Win32 tool window on the minimized owner's bar.
    # It still counts as a focus event. Never move it or grant strict attachment.
    parent = USER.GetWindow(win, 4)
    if not parent or owner(parent) != pid or not USER.IsIconic(parent) or not USER.IsWindowEnabled(parent):
        return False
    if window_class(parent) not in ('Premiere Pro', 'AE_CApplication_27.0') or not USER.GetWindowLongW(win, -20) & WS_EX_TOOLWINDOW:
        return False
    rect = W.RECT()
    if not USER.GetWindowRect(win, C.byref(rect)):
        return False
    return (0 < rect.right - rect.left <= 480 and 0 < rect.bottom - rect.top <= 120
            and not USER.MonitorFromRect(C.byref(rect), 0) and owner(win) == pid and USER.IsIconic(parent))


def _premiere_correction_rules():
    try:
        data = json.loads(MATRIX_FILE.read_text(encoding='utf-8-sig'))
        block = data.get('premiere', {}).get('coldLaunchCorrection') or {}
        return list(block.get('verifiedBuilds', ())) + list(block.get('eligibleFamilies', ()))
    except Exception:
        return []


def cold_correction_supported(app, version):
    # Match dynamically against compatibility-matrix.json rules for stable Premiere builds.
    if app != 'pr' or not isinstance(version, str) or not re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2,3}', version):
        return False
    for rule in _premiere_correction_rules():
        if rule == version:
            return True
        if isinstance(rule, str) and re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){0,2}\.\*', rule) and version.startswith(rule[:-1]):
            return True
    return False


def hidden_desktop_view(pid, existing_handle=None):
    """Inspect an editor isolated on Winsta0\\SK_Background without switching desktops."""
    if USER is not _REAL_USER or not pid or pid <= 0:
        return None
    hdesk = existing_handle or _REAL_USER.OpenDesktopW(HIDDEN_DESKTOP, 0, False, DESKTOP_READ_ENUM)
    if not hdesk:
        return None
    hidden_all = []
    hidden_mains = []
    hidden_dialogs = []
    default_visible = []
    default_all = set()
    try:
        @ENUM
        def scan_hidden(hwnd, _):
            if owner(hwnd) != pid:
                return True
            cls = window_class(hwnd)
            vis = bool(_REAL_USER.IsWindowVisible(hwnd))
            ico = bool(_REAL_USER.IsIconic(hwnd))
            hidden_all.append((hwnd, cls, vis, ico))
            if cls == '#32770' and vis:
                hidden_dialogs.append(hwnd)
            elif vis and main_window(cls, _REAL_USER.GetWindowLongW(hwnd, -16),
                                     _REAL_USER.GetWindowLongW(hwnd, -20),
                                     _REAL_USER.GetWindow(hwnd, 4), _REAL_USER.IsWindowEnabled(hwnd)):
                hidden_mains.append((hwnd, cls, ico))
            return True

        @ENUM
        def scan_default(hwnd, _):
            if owner(hwnd) == pid:
                default_all.add(hwnd)
                if _REAL_USER.IsWindowVisible(hwnd):
                    default_visible.append(hwnd)
            return True

        hdefault = _REAL_USER.OpenDesktopW('Default', 0, False, DESKTOP_READ_ENUM)
        try:
            if (not hdefault or not _REAL_USER.EnumDesktopWindows(hdesk, scan_hidden, 0)
                    or not _REAL_USER.EnumDesktopWindows(hdefault, scan_default, 0)):
                return None
        finally:
            if hdefault:
                _REAL_USER.CloseDesktop(hdefault)
        if not hidden_all or default_visible:
            return None
        fg = _REAL_USER.GetForegroundWindow()
        fg_leak = bool(fg and fg in default_all)
        windows = [dict(windowClass=cls, minimized=True, isolated=True) for _, cls, _ in hidden_mains]
        if not windows:
            windows = [dict(windowClass=HIDDEN_DESKTOP, minimized=True, isolated=True)]
        return dict(
            isolatedDesktop=HIDDEN_DESKTOP,
            hasMain=bool(hidden_mains),
            mainHandles=[h for h, _, _ in hidden_mains],
            mainWindows=windows,
            minimized=not fg_leak,
            foreground=fg_leak,
            foregroundKind='isolated-desktop' if not fg_leak else 'visible',
            blockingDialog=bool(hidden_dialogs),
        )
    finally:
        if not existing_handle:
            _REAL_USER.CloseDesktop(hdesk)


def main_settled(guard, now, since):
    """A legacy launch-only call may skip bridge readiness, never window protection."""
    if (guard.failed or len(guard.candidates) != 1 or
            not next(iter(guard.candidates.values()))[1] or
            any(owner(d) == guard.pid and USER.IsWindowVisible(d) for d in guard.dialogs)):
        return None, False
    first = now if since is None else since
    return first, now-first >= 1.3


def minimize_mode(window):
    # If the Adobe main window already took focus, let the OS pick the next window.
    # Never activate it in order to minimize it. The initial STARTUPINFO stays at 7.
    return SW_MINIMIZE if USER.GetForegroundWindow() == window else SW_SHOWMINNOACTIVE


def main_window(name, style, extended, owned, enabled):
    return bool(name and enabled and not owned and style & WS_MINIMIZEBOX and
                not style & WS_CHILD and not extended & WS_EX_TOOLWINDOW and
                not re.search(r'(?i)^#|dialog|splash|alert|tooltip|menu|popup', name))


def discover(app, version=None):
    args = [NODE, HERE / 'adobe-discovery.cjs', '--app', app, '--select']
    if version:
        args.extend(['--version', str(version)])
    choice = json.loads(subprocess.check_output(args, creationflags=subprocess.CREATE_NO_WINDOW, timeout=30))
    if not choice.get('processCheck') or not choice.get('eligible') or choice.get('app') != app:
        raise ValueError('Process list not verified')
    return choice


def validate_exe(choice):
    exe = Path(choice['path']).resolve(strict=True)
    signature = subprocess.check_output(
        ['powershell.exe', '-NonInteractive', '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-Command',
         '$s=Get-AuthenticodeSignature -LiteralPath $env:SK_TEST_EXE; if($s.Status -eq "Valid" -and $s.SignerCertificate.Subject -match "Adobe"){Write-Output "Adobe"}'],
        env={**{k: v for k, v in os.environ.items() if k.upper() != 'PSMODULEPATH'}, 'SK_TEST_EXE': str(exe)},
        timeout=25, creationflags=subprocess.CREATE_NO_WINDOW)
    if signature.strip() != b'Adobe':
        raise ValueError('Adobe signature not verified')
    return exe


def host_ready(app, host):
    return bool(host.get('connected') and host.get('readiness') != 'busy'
                and (app != 'pr' or host.get('uxpReady') is True))


def probe_host(app, stop, latest):
    previous = None
    while not stop.wait(0.65):
        try:
            response = subprocess.run([NODE, HERE / 'cli.cjs', 'state', '--app', app], timeout=10,
                                      creationflags=subprocess.CREATE_NO_WINDOW, capture_output=True)
            host = json.loads(response.stdout)['hosts'][0]
            ready = host_ready(app, host)
            key = host.get('sessionId') or host.get('adapterPid')
            latest['host'] = host
            latest['stable'] = bool(ready and key and previous == key)
            if latest['stable']:
                return
            previous = key if ready else None
        except (ValueError, IndexError, KeyError, OSError, subprocess.TimeoutExpired):
            previous = None
            latest['stable'] = False
            continue


class Guard:
    """Single startup only. Inspect styles and classes of this PID. Ignore all existing editors."""
    def __init__(self):
        self.pid = None
        self.events = []
        self.repaired = set()
        self.launch_requests = {}
        self.launch_seen = {}
        self.launch_ms = {}
        self.busy_attempted = False
        self.busy_allowed = False
        self.seen_minimized = set()
        self.candidates = {}
        self.stopped = False
        self.hooks = []
        self.watcher = EVENT(self.event)
        self.enumerator = ENUM(self.inspect)
        self.begin = time.monotonic()
        self.read_only = False
        self.repair_window = None
        self.repair_stamp = None
        self.settled_once = False
        self.failed = False
        self.focused = False
        self.focus_events = []
        self.dialogs = set()
        self.boundary = None

    def install(self):
        for code in [FOREGROUND, RESTORED, SHOW]:
            hook = USER.SetWinEventHook(code, code, None, self.watcher, 0, 0, WINEVENT_SKIPOWNPROCESS)
            if not hook:
                raise C.WinError(C.get_last_error())
            self.hooks.append(hook)

    def release(self):
        self.stopped = True
        failures = [h for h in self.hooks if not USER.UnhookWinEvent(h)]
        self.hooks = failures
        return not failures

    def log(self, kind, name):
        if len(self.events) < 100:
            self.events.append(dict(event=kind, timestampMs=round(1000*(time.monotonic()-self.begin)),
                                    pid=self.pid, windowClass=name))

    def event(self, hook, code, window, obj, child, thread, timestamp):
        try:
            if not self.pid or not window or obj or child or owner(window) != self.pid:
                return
            name = window_class(window)
            if name == '#32770' and code in (FOREGROUND, SHOW):
                self.dialogs.add(window)
            if code == FOREGROUND:
                self.focused = True
                self.log('foreground', name)
                if len(self.focus_events) < 16:
                    self.focus_events.append(dict(ms=round(1000*(time.monotonic()-self.begin)),
                                                  kind=foreground_kind(self.pid, window)))
                if window in self.seen_minimized:
                    self.stopped = True
            if code == RESTORED:
                self.stopped = True
                self.log('restored', name)
            elif code == SHOW or code == FOREGROUND:
                self.inspect(window, 0)
            if self.boundary is not None and window == self.boundary.panel:
                if code == FOREGROUND:
                    self.boundary.on_activation()
                self.boundary.tick()
        except Exception:
            self.failed = self.stopped = True

    def inspect(self, window, _):
        try:
            if not self.pid or owner(window) != self.pid or not USER.IsWindowVisible(window):
                return True
            name = window_class(window)
            if name == '#32770':
                self.dialogs.add(window)
            if not main_window(name, USER.GetWindowLongW(window, -16), USER.GetWindowLongW(window, -20),
                               USER.GetWindow(window, 4), USER.IsWindowEnabled(window)):
                return True
            minimized = bool(USER.IsIconic(window))
            self.candidates[window] = (name, minimized)
            if not self.read_only:
                if not minimized:
                    self.launch_seen.setdefault(window, time.monotonic())
                elif window in self.launch_seen:
                    started = self.launch_seen.pop(window)
                    self.launch_ms[window] = self.launch_ms.get(window, 0) + (time.monotonic()-started)*1000
            if minimized:
                self.seen_minimized.add(window)
            elif window in self.seen_minimized:
                # A restore, including a taskbar click, always takes precedence.
                self.stopped = True
            elif not self.read_only and not self.stopped and window not in self.repaired and owner(window) == self.pid:
                self.repaired.add(window)
                self.keep_behind(window, name, self.repair_stamp)
                sent = USER.ShowWindowAsync(window, minimize_mode(window))
                self.log('minimize-request' if sent else 'minimize-failed', name)
                if sent:
                    self.launch_requests[window] = time.monotonic()
        except Exception:
            self.failed = self.stopped = True
        return True

    def minimize_busy_main(self, window, name, stamp):
        """One bounded cross-thread minimize when an earlier asynchronous request is stuck.

        The launch/operation guard owns no editor windows. This affects only the
        previously identified main window. It never invokes an application close,
        changes focus explicitly, hides a dialog or interferes with a user restore.
        """
        if (not self.busy_allowed or self.failed or not self.pid or self.pid == os.getpid() or stamp is None or
                owner(window) != self.pid or input_stamp() != stamp or
                not USER.IsWindowVisible(window) or USER.IsIconic(window) or
                window_class(window) != name or not USER.IsWindowEnabled(window)):
            return False
        ex = USER.GetWindowLongW(window, -20)
        if (ex & 8 or not main_window(name, USER.GetWindowLongW(window, -16), ex,
                                     USER.GetWindow(window, 4), USER.IsWindowEnabled(window))):
            return False
        self.scan()
        if (len(self.candidates) != 1 or self.candidates.get(window) != (name, False) or
                any(owner(d) == self.pid and USER.IsWindowVisible(d) for d in self.dialogs) or
                self.failed or owner(window) != self.pid or window_class(window) != name or
                not USER.IsWindowEnabled(window) or USER.IsIconic(window) or input_stamp() != stamp):
            return False
        # ShowWindow's return value is previous visibility. Read back IsIconic.
        USER.ShowWindow(window, SW_FORCEMINIMIZE)
        self.log('busy-main-minimized' if USER.IsIconic(window) else 'busy-main-requested', name)
        return True

    def settle_during_launch(self):
        # Never wait for the bridge handshake to repair a restore that occurs
        # while loading the UI. Settle once with unchanged input time, exact PID,
        # enabled main window and no dialogs. A manual restore always wins.
        if self.read_only or self.failed or self.settled_once or len(self.candidates) != 1:
            return False
        w, (_, minimized) = next(iter(self.candidates.items()))
        if minimized or w not in self.seen_minimized or self.repair_stamp is None:
            return False
        if self.repair_stamp != input_stamp():
            self.stopped = self.settled_once = True
            self.log('left-user-restore-alone', self.candidates[w][0])
            return False
        return self.settle()

    def check_launch_request(self, now):
        if not self.busy_allowed or self.read_only or self.stopped or self.busy_attempted or len(self.candidates) != 1:
            return
        w, (name, minimized) = next(iter(self.candidates.items()))
        since = self.launch_requests.get(w)
        if since is not None and not minimized and w not in self.seen_minimized and now-since >= COLD_MAIN_DELAY:
            self.busy_attempted = True
            self.minimize_busy_main(w, name, self.repair_stamp)

    def keep_behind(self, w, name, stamp):
        """Best effort while the editor processes an asynchronous minimization request."""
        if (stamp is None or owner(w) != self.pid or window_class(w) != name or
                USER.GetWindow(w, 4) or USER.GetWindowLongW(w, -20) & 8 or
                not USER.IsWindowEnabled(w) or not USER.IsWindowVisible(w) or
                any(owner(h) == self.pid and USER.IsWindowVisible(h) for h in self.dialogs) or
                input_stamp() != stamp):
            return False
        sent = USER.SetWindowPos(w, HWND_BOTTOM, 0, 0, 0, 0, BACKGROUND_FLAGS)
        self.log('background-request' if sent else 'background-declined', name)
        return bool(sent)

    def arm_settle(self):
        # Only applicable inside the explicit launch/open boundary. A user restore must win.
        if self.read_only or self.settled_once:
            return
        self.repair_stamp = input_stamp()
        if len(self.candidates) == 1:
            self.repair_window = next(iter(self.candidates))

    def settle(self):
        """A single late correction for a window restored by Adobe without intervening user input."""
        if self.read_only or self.settled_once or self.repair_stamp is None:
            return False
        self.settled_once = True
        if self.failed or len(self.candidates) != 1:
            return False
        window, (name, minimized) = next(iter(self.candidates.items()))
        if self.repair_window is not None and self.repair_window != window:
            return False
        if window not in self.seen_minimized or minimized or owner(window) != self.pid:
            return False
        if not USER.IsWindowEnabled(window) or not USER.IsWindowVisible(window) or window_class(window) != name:
            return False
        if any(owner(h) == self.pid and USER.IsWindowVisible(h) for h in self.dialogs):
            return False
        if input_stamp() != self.repair_stamp:
            self.log('left-user-restore-alone', name)
            return False
        sent = USER.ShowWindowAsync(window, minimize_mode(window))
        self.log('settled-minimize' if sent else 'minimize-failed', name)
        if sent:
            for _ in range(20):
                time.sleep(0.025)
                self.pump()
                if USER.IsIconic(window):
                    break
            self.scan()
        return bool(sent and USER.IsIconic(window))

    def pump(self):
        msg = W.MSG()
        while USER.PeekMessageW(C.byref(msg), None, 0, 0, 1):
            USER.TranslateMessage(C.byref(msg))
            USER.DispatchMessageW(C.byref(msg))
        if self.pid and owner(USER.GetForegroundWindow()) == self.pid and not getattr(self, 'focused', False):
            self.focused = True
            self.log('foreground', window_class(USER.GetForegroundWindow()))

    def scan(self):
        self.candidates.clear()
        USER.EnumWindows(self.enumerator, 0)


class Boundary:
    """Watch only a single, already minimized editor for a bounded operation.

    ShowWindowAsync does not wait for Premiere's UI thread. Submit as early as
    possible and separately time how long Windows actually kept it non-iconic.
    """
    def __init__(self, g, panel):
        self.g, self.panel = g, panel
        assert g.read_only and len(g.candidates) == 1 and g.candidates[panel][1]
        self.name = g.candidates[panel][0]
        self.stamp = input_stamp()
        self.original_stamp = self.stamp
        self.first_stamp = self.first_minimized = self.second_post = None
        self.second_busy = False
        self.spans = []
        self.count = 0
        self.pending = self.manual = self.inside = False
        self.early = None
        self.pre_restore_posted = False
        # The launch boundary is armed after the idle interval. Its creation is
        # not a new input event. Premiere may send FOREGROUND immediately.
        self.stamp_time = time.monotonic() - min(10, (input_age_ms(self.stamp) or 0)/1000)
        self.start = self.active = None
        self.initial_focus = foreground_kind(g.pid)
        self.initial_events = len(g.focus_events)
        self.longest = self.visible = self.foreground = 0
        self.promotions = 0
        self.held_since = self.first_post_ms = None
        self.held_total = 0.0
        self.observe = True
        g.boundary = self

    def on_activation(self):
        # Premiere first activates an iconic main window during project load. Post
        # one minimize to that window's own queue before restoration/painting.
        w, g = self.panel, self.g
        if (self.inside or not self.observe or self.pending or self.count or self.manual or g.failed
                or self.stamp is None or owner(w) != g.pid or USER.GetForegroundWindow() != w
                or not USER.IsIconic(w) or not USER.IsWindowVisible(w) or not USER.IsWindowEnabled(w)
                or window_class(w) != self.name or any(owner(h) == g.pid and USER.IsWindowVisible(h) for h in g.dialogs)):
            return
        if self.stamp != input_stamp() or time.monotonic()-self.stamp_time < .16:
            self.manual = True
            g.log('left-user-restore-alone', self.name)
            return
        self.early = time.monotonic()
        self.pre_restore_posted = True
        self.pending = True
        self.count += 1
        g.keep_behind(w, self.name, self.stamp)
        sent = USER.ShowWindowAsync(w, SW_MINIMIZE)
        g.log('early-minimize' if sent else 'minimize-failed', self.name)
        if not sent:
            g.failed = True

    def tick(self):
        if self.inside or not self.observe:
            return
        self.inside = True
        try:
            self.sample()
        finally:
            self.inside = False

    def second_restore(self, now):
        """One more automatic restore on the same Premiere window, within the same open.

        A verified minimized interval has to separate the two. Never re-arm
        after a change in input, another window, a third promotion, or a
        delayed personal restore. Raw clicks and key values are never read.
        """
        g, w = self.g, self.panel
        if (self.promotions != 2 or self.manual or g.failed or
                self.first_minimized is None or now-self.first_minimized > 3 or
                self.original_stamp is None or self.second_busy or self.count == 0):
            return
        # Preserve the two normal posts on all builds. The extra bounded
        # request is exclusive to tested Premiere builds with an unchanged
        # stamp across the entire operation.
        extra = self.count >= 2 or self.second_post is not None
        if extra and not g.busy_allowed:
            return
        if (self.first_stamp is None or input_stamp() != self.first_stamp or self.stamp != self.first_stamp
                or extra and self.first_stamp != self.original_stamp):
            self.manual = True
            g.log('left-user-restore-alone',self.name)
            return
        if not self.second_post:
            g.scan()
            if (len(g.candidates) != 1 or g.candidates.get(w) != (self.name, False)
                    or g.failed or owner(w) != g.pid or window_class(w) != self.name
                    or USER.IsIconic(w) or not USER.IsWindowVisible(w) or not USER.IsWindowEnabled(w)
                    or any(owner(d) == g.pid and USER.IsWindowVisible(d) for d in g.dialogs)):
                return
            mode = minimize_mode(w)
            g.keep_behind(w, self.name, self.first_stamp)
            if input_stamp() != self.first_stamp or owner(w) != g.pid or USER.IsIconic(w):
                self.manual = True
                return
            self.second_post = now
            self.count += 1
            self.pending = True
            sent = USER.ShowWindowAsync(w, mode)
            g.log('second-restore-minimize' if sent else 'minimize-failed', self.name)
            if not sent:
                g.failed = True
        elif now-self.second_post >= BUSY_MAIN_DELAY:
            self.second_busy = True
            if g.minimize_busy_main(w, self.name, self.original_stamp):
                self.count += 1

    def track_disabled(self, now, blocked):
        # Time only the target window, never identify a different application.
        if blocked and self.held_since is None:
            self.held_since = now
        elif not blocked and self.held_since is not None:
            self.held_total += now-self.held_since
            self.held_since = None

    def sample(self):
        g, w = self.g, self.panel
        if g.failed or owner(w) != g.pid or window_class(w) != self.name:
            g.failed = True
            return
        now = time.monotonic()
        current = USER.GetForegroundWindow()
        if owner(current) == g.pid:
            if self.active is None:
                self.active = now
                g.focused = True
        elif self.active is not None:
            self.foreground += now - self.active
            self.active = None
        iconic = USER.IsIconic(w)
        if iconic or not USER.IsWindowVisible(w):
            self.track_disabled(now, False)
            if self.start is not None:
                duration = now - self.start
                self.longest = max(self.longest, duration)
                self.visible += duration
                if len(self.spans) < 6:
                    self.spans.append(round(duration*1000))
                if iconic and self.promotions == 1:
                    self.first_minimized = now
                self.start = None
                g.log('minimized-again' if iconic else 'no-longer-visible', self.name)
            if iconic:
                if self.early is not None and now-self.early < .32:
                    return
                self.pending = False
                self.early = None
                # Establish input age while the panel is still minimized. Never
                # overwrite the stamp on an event announcing the user's restore.
                if not self.manual and not g.stopped:
                    stamp = input_stamp()
                    if USER.IsIconic(w) and stamp != self.stamp:
                        self.stamp = stamp
                        self.stamp_time = now
            return
        if self.start is None:
            self.start = now
            self.promotions += 1
            if self.promotions == 1:
                self.first_stamp = self.stamp
            g.log('non-iconic', self.name)
        blocked = not USER.IsWindowEnabled(w) or any(owner(d) == g.pid and USER.IsWindowVisible(d) for d in g.dialogs)
        self.track_disabled(now, blocked)
        # Wait out a disabled frame or an active prompt. Never consume the one
        # busy-window attempt while the target is ineligible.
        if blocked:
            return
        if self.promotions > 1:
            self.second_restore(now)
            return
        # A preliminary post while still iconic is not a second visible restore.
        # An editor can start painting a full second later. Allow the same single
        # busy-window correction for its first real, still-uninterrupted restore.
        budget = self.count < 2 or (self.pre_restore_posted and self.count == 2 and self.promotions == 1)
        if self.pending and g.busy_allowed and not g.busy_attempted and not self.manual and budget and now-self.start >= BUSY_MAIN_DELAY:
            g.busy_attempted = True
            if self.stamp is None or input_stamp() != self.stamp:
                self.manual = True
                g.log('left-user-restore-alone', self.name)
                return
            if g.minimize_busy_main(w, self.name, self.stamp):
                self.count += 1
                self.early = None
                return
            g.log('busy-correction-skipped', self.name)
        if self.early is not None and now-self.start >= BUSY_MAIN_DELAY:
            # Adobe can consume the first request before restoring the window.
            # Once a real restore is observed, re-check input, PID and dialogs
            # after one frame. The normal async path must not wait half a second.
            self.pending = False
            self.early = None
        if self.manual or self.pending or self.count >= 2:
            return
        if self.stamp is None or input_stamp() != self.stamp:
            self.manual = True
            g.log('left-user-restore-alone', self.name)
            return
        g.scan()
        if (g.failed or len(g.candidates) != 1 or g.candidates.get(w) != (self.name, False)
                or any(owner(d) == g.pid and USER.IsWindowVisible(d) for d in g.dialogs)
                or owner(w) != g.pid or not USER.IsWindowEnabled(w) or USER.IsIconic(w)):
            return
        if input_stamp() != self.stamp:
            self.manual = True
            g.log('left-user-restore-alone', self.name)
            return
        self.count += 1
        self.pending = True
        # If the main window is already active let Windows select the next window
        # on minimize. Otherwise never request activation. No focus injection.
        mode = minimize_mode(w)
        if self.first_post_ms is None:
            self.first_post_ms = round(1000*(now-self.start))
        g.keep_behind(w, self.name, self.stamp)
        sent = USER.ShowWindowAsync(w, mode)
        g.log('settled-minimize' if sent else 'minimize-failed', self.name)
        if not sent:
            g.failed = True

    def finish(self):
        self.tick()
        self.observe = False
        self.g.boundary = None
        now = time.monotonic()
        elapsed = now-self.start if self.start is not None else 0
        on_top = now-self.active if self.active is not None else 0
        self.track_disabled(now,False)
        return dict(visibleMs=round(1000*(self.visible+elapsed)), disabledVisibleMs=round(self.held_total*1000),
                    firstVisiblePostMs=self.first_post_ms, visibleSpansMs=self.spans,
                    secondRestoreRequested=self.second_post is not None, secondBusyCheck=self.second_busy,
                    longestVisibleMs=round(1000*max(elapsed, self.longest)),
                    foregroundMs=round(1000*(self.foreground+on_top)),
                    mainRestores=self.promotions, restoredDuringInput=self.manual,
                    corrections=self.count, busyMainRequested=any(e['event'].startswith('busy-main-') for e in self.g.events),
                    preliminaryPost=self.pre_restore_posted, busyCheck=self.g.busy_attempted,
                    foregroundAtStart=self.initial_focus,
                    foregroundAtEnd=foreground_kind(self.g.pid), focusEvents=self.g.focus_events[self.initial_events:])


def wait_for_minimize(window, pid, name, steps=180):
    """One asynchronous request can be queued behind an Adobe save. Observe, never repeat it."""
    first = None
    for step in range(steps):
        if (owner(window) != pid or not USER.IsWindowVisible(window) or
                not USER.IsWindowEnabled(window) or window_class(window) != name):
            return 'window-changed'
        if USER.IsIconic(window):
            if first is None:
                first = step
            if step-first >= 7:
                return 'minimized'
        elif first is not None:
            return 'restored'
        time.sleep(0.05)
    return 'pending'


def window_mode(app, version=None, expected_pid=None, minimize_once=False, observe=0, **other):
    """Read existing editor display state. A separate, explicit one-shot request may minimize one verified PID."""
    choice = discover(app, version)
    pid = choice.get('pid')
    if not pid or (expected_pid is not None and pid != expected_pid):
        raise ValueError('No matching editor PID')
    if minimize_once:
        if expected_pid is None or other.get('project') or observe:
            raise ValueError('A separate request and an explicit expected PID are required')
        validate_exe(choice)
    if not 0 <= observe <= 600:
        raise ValueError('Invalid observation interval')
    hidden = hidden_desktop_view(pid)
    if hidden is not None and observe:
        from visible_observer import observe as measure
        return dict(measure(pid, observe), app=app, version=choice['version'], isolatedDesktop=HIDDEN_DESKTOP)
    if hidden is not None and not observe:
        ok = hidden['minimized'] and not hidden['blockingDialog'] and (hidden['hasMain'] or not minimize_once)
        res = dict(
            app=app, pid=pid, version=choice['version'],
            mode='minimize-once' if minimize_once else 'observe',
            status='success' if ok else 'unverified',
            isolatedDesktop=hidden['isolatedDesktop'],
            mainWindows=hidden['mainWindows'],
            minimized=hidden['minimized'],
            foreground=hidden['foreground'],
            foregroundKind=hidden['foregroundKind'],
            blockingDialog=hidden['blockingDialog'],
            foregroundObserved=False if observe else None,
            events=[],
            hooksReleased=True,
        )
        if minimize_once:
            res['requestResult'] = 'minimized'
        return res
    guard = Guard()
    guard.pid = pid
    guard.read_only = True
    result = dict(app=app, pid=pid, version=choice['version'], mode='minimize-once' if minimize_once else 'observe')
    try:
        if observe:
            guard.install()
        guard.scan()
        if minimize_once:
            if len(guard.candidates) != 1:
                raise ValueError('One unambiguous main window required')
            window, (name, minimized) = next(iter(guard.candidates.items()))
            if not minimized:
                if owner(window) != pid or not USER.IsWindowEnabled(window) or window_class(window) != name:
                    raise ValueError('Window changed')
                if not USER.ShowWindowAsync(window, minimize_mode(window)):
                    raise ValueError('Minimize request failed')
                guard.log('minimize-request', name)
                outcome = wait_for_minimize(window, pid, name)
                result['requestResult'] = outcome
                guard.log('minimize-'+outcome, name)
        if observe:
            print(json.dumps(dict(event='observing', pid=pid, app=app)), flush=True)
            while time.monotonic()-guard.begin < observe:
                guard.pump()
                time.sleep(0.008)
            guard.pump()
        guard.scan()
        windows = [dict(windowClass=name, minimized=state) for name, state in guard.candidates.values()]
        minimized = bool(windows and all(window['minimized'] for window in windows))
        confirmed = minimized and result.get('requestResult', 'minimized') == 'minimized'
        focus = foreground_kind(pid)
        result.update(status='success' if confirmed or (not minimize_once and windows) else 'unverified',
                      mainWindows=windows, minimized=minimized, foreground=focus!='outside-editor', foregroundKind=focus,
                      blockingDialog=any(owner(h) == pid and USER.IsWindowVisible(h) for h in guard.dialogs),
                      foregroundObserved=guard.focused if observe else None, events=guard.events)
    finally:
        result['hooksReleased'] = guard.release()
    return result


def attach_project(app, project, pid, timeout, *, require_open=False, build=None):
    """Attach only to an existing authorized project after idle startup, with no shell activation."""
    hidden = hidden_desktop_view(pid)
    if hidden is not None:
        if hidden['blockingDialog'] or not hidden['minimized']:
            return dict(status='error', code='QUIET_WINDOW_REQUIRED', hooksReleased=True,
                        isolatedDesktop=hidden['isolatedDesktop'])
        args = [NODE, HERE / 'attach-project.cjs', app, project]
        if require_open:
            args.append('--already-open')
        begin = time.monotonic()
        result = {}
        with subprocess.Popen(args, creationflags=subprocess.CREATE_NO_WINDOW,
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
            while child.poll() is None:
                if time.monotonic() - begin > max(timeout, 70):
                    child.kill()
                    child.wait()
                    raise TimeoutError('Open response unknown. Inspect the active project before retrying.')
                time.sleep(0.02)
            result.update(json.loads(child.stdout.read()))
        after = hidden_desktop_view(pid)
        result.update(observationMode='endpoint-desktop-snapshot', openFocusFree=None,
                      visibleMs=None, foregroundMs=None, hooksReleased=True)
        if after is None:
            result.update(status='unverified', code='PROJECT_WINDOW_UNVERIFIED', minimized=None)
            return result
        if after['foreground'] or not after['minimized']:
            result.update(status='unverified', code='PROJECT_WINDOW_UNVERIFIED')
        if after['blockingDialog']:
            result.update(status='unverified', blockingDialog=True, code='EDITOR_DIALOG_REQUIRES_REVIEW')
        result.update(openFocusFree=False if after['foreground'] else None, minimized=after['minimized'],
                      isolatedDesktop=after['isolatedDesktop'],
                      events=[], hooksReleased=True)
        return result
    guard = Guard()
    guard.read_only = True
    guard.pid = pid
    guard.busy_allowed = not require_open and cold_correction_supported(app, build)
    result = {}
    try:
        guard.install()
        guard.scan()
        if len(guard.candidates) != 1 or not all(v[1] for v in guard.candidates.values()) or guard.dialogs:
            result.update(status='error', code='QUIET_WINDOW_REQUIRED')
            return result
        blocked = None if require_open else ready_for_change()
        if blocked:
            result.update(status='unverified', code=blocked, dispatched=False)
            return result
        guard.pump()
        guard.scan()
        if guard.failed or guard.stopped or guard.dialogs or len(guard.candidates) != 1 or not all(v[1] for v in guard.candidates.values()):
            result.update(status='unverified', code='QUIET_WINDOW_REQUIRED', dispatched=False)
            return result
        boundary = Boundary(guard, next(iter(guard.candidates)))
        args = [NODE, HERE / 'attach-project.cjs', app, project]
        if require_open:
            args.append('--already-open')
        with subprocess.Popen(args, creationflags=subprocess.CREATE_NO_WINDOW,
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
            while child.poll() is None:
                guard.pump()
                boundary.tick()
                if time.monotonic() - guard.begin > max(timeout, 70):
                    child.kill()
                    child.wait()
                    raise TimeoutError('Open response unknown. Inspect the active project before retrying.')
                time.sleep(0.008)
            result.update(json.loads(child.stdout.read()))
        end = time.monotonic() + 1.35
        while time.monotonic() < end:
            guard.pump()
            boundary.tick()
            time.sleep(0.008)
        result.update(boundary.finish())
        guard.scan()
        if any(owner(h) == pid and USER.IsWindowVisible(h) for h in guard.dialogs):
            result.update(status='unverified', blockingDialog=True, code='EDITOR_DIALOG_REQUIRES_REVIEW')
        result.update(openFocusFree=not guard.focused and not guard.failed,
                      minimized=bool(guard.candidates and all(v[1] for v in guard.candidates.values())),
                      events=guard.events)
        if guard.failed:
            result.update(status='unverified', code='PROJECT_WINDOW_UNVERIFIED')
        if result.get('status') == 'success' and (not result['minimized'] or not result['openFocusFree']):
            result['warning'] = 'PROJECT_OPEN_CHANGED_FOCUS'
        if not result['minimized']:
            result.update(status='unverified', code='MINIMIZE_UNVERIFIED')
    finally:
        result['hooksReleased'] = guard.release()
    return result


def _start_hidden_desktop(app, choice, exe, timeout, no_wait, encoder_args, ready_path):
    """Launch Adobe inside Winsta0\\SK_Background so 0 pixels and 0 focus events ever touch Default desktop."""
    hdesk = _REAL_USER.CreateDesktopW(HIDDEN_DESKTOP, None, None, 0, GENERIC_ALL, None)
    if not hdesk:
        raise C.WinError(C.get_last_error())
    end_probe = threading.Event()
    begin = time.monotonic()
    latest, result = {}, {}
    pi = PROCESS_INFORMATION()
    spawned = False
    try:
        cmd_parts = [f'"{exe}"']
        if encoder_args and app == 'me':
            for arg in encoder_args:
                s = str(arg)
                cmd_parts.append(f'"{s}"' if ' ' in s and not s.startswith('"') else s)
        cmd_buf = C.create_unicode_buffer(' '.join(cmd_parts))
        si = STARTUPINFOW()
        si.cb = C.sizeof(si)
        si.lpDesktop = f'Winsta0\\{HIDDEN_DESKTOP}'
        si.dwFlags = subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = SW_SHOWMINNOACTIVE
        if not _REAL_KERNEL.CreateProcessW(str(exe), cmd_buf, None, None, False, 0, None, str(exe.parent), C.byref(si), C.byref(pi)):
            raise C.WinError(C.get_last_error())
        spawned = True
        _REAL_KERNEL.CloseHandle(pi.hThread)
        pi.hThread = None
        pid = int(pi.dwProcessId)
        if not no_wait and (app != 'me' or not ready_path):
            threading.Thread(target=probe_host, args=(app, end_probe, latest), daemon=True).start()
        ready_at = None
        settled_since = None
        early_ready = False
        fg_leaks = 0
        default_leaks = 0
        samples = 0
        incomplete = False

        def exited_code():
            if _REAL_KERNEL.WaitForSingleObject(pi.hProcess, 0) == 0x00000102:  # WAIT_TIMEOUT
                return None
            code = W.DWORD()
            return int(code.value) if _REAL_KERNEL.GetExitCodeProcess(pi.hProcess, C.byref(code)) else 1

        while exited_code() is None and time.monotonic() - begin < timeout:
            now = time.monotonic()
            fg = _REAL_USER.GetForegroundWindow()
            samples += 1
            if fg and owner(fg) == pid:
                fg_leaks += 1
            view = hidden_desktop_view(pid, hdesk)
            if view is None:
                hdefault = _REAL_USER.OpenDesktopW('Default', 0, False, DESKTOP_READ_ENUM)
                if hdefault:
                    try:
                        @ENUM
                        def check_leak(hwnd, _):
                            nonlocal default_leaks
                            if owner(hwnd) == pid and _REAL_USER.IsWindowVisible(hwnd):
                                default_leaks += 1
                            return True
                        if not _REAL_USER.EnumDesktopWindows(hdefault, check_leak, 0):
                            incomplete = True
                    finally:
                        _REAL_USER.CloseDesktop(hdefault)
                else:
                    incomplete = True
            if no_wait and view and view['hasMain'] and not view['blockingDialog']:
                settled_since = now if settled_since is None else settled_since
                if now - settled_since >= 1.0:
                    early_ready = True
                    break
            else:
                settled_since = None
            host = latest.get('host', {})
            ready = latest.get('stable') and host_ready(app, host)
            if app == 'me':
                if ready_path:
                    ready = Path(ready_path).is_file()
                elif not ready and view and view['hasMain'] and now - begin > 12:
                    ready = True
            if not ready:
                ready_at = None
            else:
                if not ready_at:
                    ready_at = now
                if (view and now - ready_at >= 0.8) or now - ready_at >= 3.0:
                    break
            time.sleep(0.04)

        final_exit = exited_code()
        view = hidden_desktop_view(pid, hdesk)
        if view is None:
            result.update(status='unverified', code='PROJECT_WINDOW_UNVERIFIED', pid=pid, app=app,
                          version=choice['version'], exited=final_exit, isolatedDesktop=HIDDEN_DESKTOP,
                          observationMode='sampled-main-process', samples=samples, coverage='unknown',
                          minimized=None, coldLaunchFocusFree=None, visibleMs=None, foregroundMs=None)
            return result
        dialogs = view['blockingDialog']
        minimized = bool(view['minimized'] and default_leaks == 0)
        focus_free = (fg_leaks == 0 and default_leaks == 0)
        complete = bool(ready_at and final_exit is None and minimized and not dialogs and focus_free)
        result.update(
            status='success' if complete else 'unverified',
            app=app, version=choice['version'], pid=pid, exited=final_exit,
            isolatedDesktop=HIDDEN_DESKTOP,
            events=[], foregroundKind=view['foregroundKind'], focusEvents=[],
            blockingDialog=dialogs, mainWindows=view['mainWindows'], minimized=minimized,
            guardStoppedEarly=False,
            observationMode='sampled-main-process', samples=samples,
            coverage='unknown' if incomplete else 'main-process-only',
            observedFocusEvents=fg_leaks, visibleLeaks=default_leaks,
            visibleMs=None, foregroundMs=None,
            coldLaunchFocusFree=False if not focus_free else None,
            connection=latest.get('host'), elapsed=round(time.monotonic() - begin, 2),
        )
        if no_wait:
            result.update(observed=True, connectionChecked=False)
            if early_ready and minimized and final_exit is None and not dialogs:
                result['status'] = 'starting'
            elif not dialogs:
                result['code'] = 'MINIMIZE_UNVERIFIED'
        elif dialogs:
            result['code'] = 'EDITOR_DIALOG_REQUIRES_REVIEW'
        elif not ready_at:
            result['code'] = ('PREMIERE_WORKER_NOT_READY' if app == 'pr' and latest.get('host', {}).get('connected')
                              else 'HOST_CONNECTION_UNVERIFIED')
        elif not minimized:
            result['code'] = 'MINIMIZE_UNVERIFIED'
        return result
    finally:
        end_probe.set()
        if spawned and pi.hProcess:
            _REAL_KERNEL.CloseHandle(pi.hProcess)
        _REAL_USER.CloseDesktop(hdesk)
        result['hooksReleased'] = True


def save_and_retire_hidden(app='all', version=None, paths=(), manual=False):
    from safe_retire import run
    return run(sys.modules[__name__], app, version, True, paths, manual)


def retire_hidden(app, version=None):
    from safe_retire import run
    return run(sys.modules[__name__], app, version)


def start(app, version=None, project=None, timeout=90, no_wait=False, *, encoder_args=(), ready_path=None, strict=False, allow_active=False, background_desktop=False):
    if strict:
        choice = discover(app, version)
        if not choice.get('pid'):
            return dict(status='partial', code='QUIET_START_REQUIRES_RUNNING_EDITOR', dispatched=False, hooksReleased=True, app=app)
        view = window_mode(app, version, choice['pid'])
        if (view.get('status') != 'success' or view.get('hooksReleased') is not True or
                view.get('blockingDialog') is not False or view.get('minimized') is not True or
                view.get('foreground') is not False or view.get('pid') != choice['pid'] or
                view.get('version') != choice.get('version') or view.get('app') != app):
            return dict(status='partial', code='QUIET_WINDOW_REQUIRED', dispatched=False,
                        hooksReleased=view.get('hooksReleased') is True, app=app)
        if project:
            target = Path(project).resolve(strict=True)
            attach = attach_project(app, target, choice['pid'], timeout, require_open=True)
            view.update(attach)
        view.update(alreadyRunning=True, coldLaunchFocusFree=None)
        return view
    if project:
        target = Path(project).resolve(strict=True)
        if not target.is_file() or target.suffix.lower() != {'pr': '.prproj', 'ae': '.aep'}.get(app):
            raise ValueError('Project type mismatch')
        # Passing a project as argv to Adobe restores its window over the user's active program.
        # Always wait for the bridge and submit one explicit open after startup.
        result = start(app, version, timeout=timeout, background_desktop=background_desktop)
        if result.get('status') != 'success' or result.get('blockingDialog'):
            return result
        job = attach_project(app, target, result['pid'], timeout, build=result.get('version'))
        result.update(projectOpen=job, status=job['status'], connection=job.get('connection'),
                      openFocusFree=job.get('openFocusFree'), minimized=job.get('minimized'),
                      hooksReleased=result.get('hooksReleased', True) and job.get('hooksReleased', False))
        if job.get('code'):
            result['code'] = job['code']
        return result
    if app not in ['pr', 'ae', 'me'] or not (1 <= timeout <= 300):
        raise ValueError('Invalid launch options')
    choice = discover(app, version)
    if choice.get('pid'):
        view = window_mode(app, version, choice['pid'])
        view.update(alreadyRunning=True, coldLaunchFocusFree=None)
        if view.get('blockingDialog'):
            view.update(status='unverified', code='EDITOR_DIALOG_REQUIRES_REVIEW')
        elif not view.get('minimized'):
            view['warning'] = 'EDITOR_NOT_MINIMIZED'
        elif view.get('foreground'):
            view['warning'] = 'EDITOR_HAS_FOCUS'
        return view
    exe = validate_exe(choice)
    if background_desktop and USER is _REAL_USER:
        return _start_hidden_desktop(app, choice, exe, timeout, no_wait, encoder_args, ready_path)
    # A new splash can take focus. Defer if someone is using the desktop.
    # An explicit, one-launch operator choice only. This never applies to a saved profile.
    blocked = checked_desktop() if allow_active else ready_for_change(limit=15, gap_ms=5500)
    if blocked:
        return dict(status='partial', code=blocked, dispatched=False, app=app,
                    hooksReleased=True, coldLaunchFocusFree=None)
    args = [exe]
    if encoder_args and app == 'me':
        args.extend(encoder_args)
    guard = Guard()
    end_probe = threading.Event()
    result, latest = {}, {}
    try:
        guard.install()
        guard.arm_settle()
        guard.busy_allowed = cold_correction_supported(app, choice.get('version'))
        info = subprocess.STARTUPINFO()
        info.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        info.wShowWindow = SW_SHOWMINNOACTIVE
        proc = subprocess.Popen(args, cwd=exe.parent, startupinfo=info, stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        guard.pid = proc.pid
        # Even when the caller skips connection checks, stay until the main
        # window is minimized. Never abandon a splash with unobserved hooks.
        settled_since = None
        early_ready = False
        if not no_wait and (app != 'me' or not ready_path):
            threading.Thread(target=probe_host, args=(app, end_probe, latest), daemon=True).start()
        scan_at = 0
        ready_at = None
        while proc.poll() is None and time.monotonic()-guard.begin < timeout:
            guard.pump()
            now = time.monotonic()
            if now >= scan_at:
                guard.scan()
                guard.check_launch_request(now)
                guard.settle_during_launch()
                scan_at = now+(.016 if guard.launch_seen else .05)
                if no_wait:
                    settled_since, early_ready = main_settled(guard, now, settled_since)
                    if early_ready:
                        break
            host = latest.get('host', {})
            ready = latest.get('stable') and host_ready(app, host)
            if app == 'me':
                if ready_path:
                    ready = Path(ready_path).is_file()
                if not ready_path and not ready and guard.candidates and now-guard.begin > 25:
                    break
            if not ready:
                ready_at = None
            if ready:
                if not ready_at:
                    ready_at = now
                if guard.candidates and now-ready_at >= 1 or now-ready_at >= 4:
                    break
            time.sleep(0.008)
        guard.pump()
        guard.scan()
        if ready_at or early_ready:
            guard.settle()
        dialogs = sum(1 for h in guard.dialogs if owner(h) == proc.pid and USER.IsWindowVisible(h))
        now = time.monotonic()
        windows = [dict(windowClass=name, minimized=value,
                        observedVisibleMs=round(guard.launch_ms.get(w, 0)+(now-guard.launch_seen.get(w, now))*1000))
                   for w,(name,value) in guard.candidates.items()]
        minimized = bool(windows and all(w['minimized'] for w in windows))
        complete = bool(ready_at and proc.poll() is None and minimized and not dialogs and not guard.failed)
        result.update(status='success' if complete else 'unverified',
                      app=app, version=choice['version'], pid=proc.pid, exited=proc.poll(),
                      events=guard.events, foregroundKind=foreground_kind(proc.pid), focusEvents=guard.focus_events,
                      blockingDialog=bool(dialogs), mainWindows=windows, minimized=minimized, guardStoppedEarly=guard.stopped,
                      coldLaunchFocusFree=False if getattr(guard, 'focused', False) else
                      (True if complete else None),
                      connection=latest.get('host'), elapsed=round(time.monotonic()-guard.begin, 2))
        if no_wait:
            result.update(observed=True, connectionChecked=False)
        if dialogs:
            result['code'] = 'EDITOR_DIALOG_REQUIRES_REVIEW'
        elif guard.failed or not windows:
            result['code'] = 'MAIN_WINDOW_UNVERIFIED'
        elif no_wait:
            if early_ready and minimized and proc.poll() is None:
                result['status'] = 'starting'
            else:
                result['code'] = 'MINIMIZE_UNVERIFIED'
        elif not ready_at:
            result['code'] = ('PREMIERE_WORKER_NOT_READY' if app == 'pr' and latest.get('host', {}).get('connected')
                              else 'HOST_CONNECTION_UNVERIFIED')
        elif not minimized:
            result['code'] = 'MINIMIZE_UNVERIFIED'
        if not result['minimized'] or guard.focused:
            result['warning'] = 'EDITOR_CHANGED_FOCUS' if guard.focused else 'MINIMIZE_UNVERIFIED'
    finally:
        end_probe.set()
        result['hooksReleased'] = guard.release()
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('app', choices=['pr', 'ae', 'me', 'all'])
    parser.add_argument('--version', type=int)
    parser.add_argument('--project')
    parser.add_argument('--save-target', action='append', default=[], help='Named editable project to save and close')
    parser.add_argument('--manual-confirm', action='store_true', help='Interactive operator confirmation, never for automation')
    parser.add_argument('--no-wait', action='store_true')
    parser.add_argument('--timeout', type=int, default=90)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--inspect', action='store_true')
    group.add_argument('--desktop-check', action='store_true', help='Check full-screen protection without connecting to an editor')
    group.add_argument('--minimize-once', action='store_true')
    group.add_argument('--retire-hidden', action='store_true', help='Cleanly close an idle editor running on SK_Background')
    group.add_argument('--save-and-retire', action='store_true', help='Save open projects and cleanly close hidden SK_Background hosts')
    parser.add_argument('--expected-pid', type=int)
    parser.add_argument('--allow-active', action='store_true', help='Operator accepts a possible focus change for this single minimized launch')
    parser.add_argument('--strict', action='store_true', help='Only reuse an already minimized editor with the requested document already active')
    parser.add_argument('--background-desktop', action='store_true', help='Isolate cold launch on Win32 desktop Winsta0\\SK_Background')
    parser.add_argument('--observe', type=float, default=0)
    try:
        opts = vars(parser.parse_args())
        if opts['app'] == 'all' and not (opts['retire_hidden'] or opts['save_and_retire']):
            raise ValueError('Use app="all" only with --retire-hidden or --save-and-retire')
        if opts['allow_active'] and (opts['strict'] or opts['project'] or opts['minimize_once'] or opts['observe'] or opts['inspect'] or opts['desktop_check'] or opts['retire_hidden'] or opts['save_and_retire']):
            raise ValueError('Use --allow-active only for an explicit single app launch')
        targets=opts.pop('save_target')
        manual=opts.pop('manual_confirm')
        if (targets or manual) and not opts['save_and_retire']:
            raise ValueError('Save targets are valid only for --save-and-retire')
        if opts.pop('save_and_retire'):
            r=save_and_retire_hidden(opts['app'], opts.get('version'), targets, manual)
            print(json.dumps(r))
            sys.exit(0 if r['status']=='success' else 2)
        elif opts.pop('retire_hidden'):
            r=retire_hidden(opts['app'], opts.get('version'))
            print(json.dumps(r))
            sys.exit(0 if r['status']=='success' else 2)
        elif opts.pop('desktop_check'):
            exp_pid = opts.get('expected_pid')
            if exp_pid and hidden_desktop_view(exp_pid) is not None:
                print(json.dumps(dict(status='clear', code=None, dispatched=False, isolatedDesktop=HIDDEN_DESKTOP)))
            else:
                code = checked_desktop()
                print(json.dumps(dict(status='deferred' if code else 'clear',code=code,dispatched=False)))
        elif opts.pop('inspect') or opts['minimize_once'] or opts['observe']:
            opts.pop('background_desktop', None)
            print(json.dumps(window_mode(**opts)))
        else:
            if opts.pop('expected_pid') is not None:
                raise ValueError('Choose --inspect or --minimize-once')
            opts.pop('minimize_once')
            opts.pop('observe')
            print(json.dumps(start(**opts)))
    except Exception as exc:
        print(json.dumps(dict(status='error', code='QUIET_LAUNCH_FAILED', reason=str(exc)[:300])))
        sys.exit(1)
