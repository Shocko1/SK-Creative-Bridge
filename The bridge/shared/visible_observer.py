"""Opt-in, read-only qualification observer. Only counts are returned, never titles or input."""
import ctypes as C
from ctypes import wintypes as W
import time
import quiet_launch as q

class Entry(C.Structure):
    _fields_=[('size',W.DWORD),('usage',W.DWORD),('pid',W.DWORD),('heap',C.c_size_t),
              ('module',W.DWORD),('threads',W.DWORD),('parent',W.DWORD),('priority',W.LONG),
              ('flags',W.DWORD),('exe',W.WCHAR*260)]

def tree(root):
    k=q.KERNEL
    h=k.CreateToolhelp32Snapshot(2,0)
    if h in (None,C.c_void_p(-1).value):
        raise OSError('PROCESS_LIST_UNAVAILABLE')
    parents={}
    try:
        ent=Entry()
        ent.size=C.sizeof(Entry)
        for func in (k.Process32FirstW,k.Process32NextW):
            func.argtypes=[W.HANDLE,C.POINTER(Entry)]
            func.restype=W.BOOL
        if not k.Process32FirstW(h,C.byref(ent)):
            raise OSError('PROCESS_LIST_UNAVAILABLE')
        while True:
            parents[ent.pid]=ent.parent
            if not k.Process32NextW(h,C.byref(ent)):
                if C.get_last_error()!=18:
                    raise OSError('PROCESS_LIST_INCOMPLETE')
                break
    finally:
        k.CloseHandle(h)
    if root not in parents:
        raise OSError('EDITOR_EXITED')
    pids={root}
    while True:
        new={pid for pid,parent in parents.items() if parent in pids}-pids
        if not new:
            return pids
        pids.update(new)

def on_default():
    u=q.USER
    u.GetThreadDesktop.argtypes=[W.DWORD]
    u.GetThreadDesktop.restype=W.HANDLE
    u.GetUserObjectInformationW.argtypes=[W.HANDLE,C.c_int,C.c_void_p,W.DWORD,C.POINTER(W.DWORD)]
    buf=C.create_unicode_buffer(128)
    needed=W.DWORD()
    desk=u.GetThreadDesktop(q.KERNEL.GetCurrentThreadId())
    return bool(desk and u.GetUserObjectInformationW(desk,2,buf,C.sizeof(buf),C.byref(needed))
                and buf.value.casefold()=='default')

def observe(pid,seconds):
    u=q.USER
    hooks=[]
    visible=set()
    focused=set()
    events=[]
    known=set()
    desk=None
    failed=False
    start=None
    snapshots=0
    released=True
    last=None

    @q.EVENT
    def event(_hook,code,hwnd,obj,child,_thread,_stamp):
        nonlocal failed
        if not hwnd or (code!=q.FOREGROUND and (obj or child)):
            return
        try:
            target=q.owner(hwnd)
            if len(events)>=4096:
                failed=True
            elif target:
                events.append((target,code,hwnd))
        except Exception:
            failed=True

    @q.ENUM
    def sample(hwnd,_):
        nonlocal failed
        try:
            if q.owner(hwnd) in known and u.IsWindowVisible(hwnd):
                visible.add(hwnd)
        except Exception:
            failed=True
        return True

    def pump():
        msg=W.MSG()
        while u.PeekMessageW(C.byref(msg),None,0,0,1):
            if msg.message==0x12:
                raise OSError('OBSERVER_STOPPED')
            u.TranslateMessage(C.byref(msg))
            u.DispatchMessageW(C.byref(msg))

    try:
        if not on_default():
            raise OSError('DEFAULT_DESKTOP_REQUIRED')
        desk=u.OpenDesktopW('Default',0,False,q.DESKTOP_READ_ENUM)
        if not desk:
            raise OSError('DESKTOP_UNAVAILABLE')
        for code in (q.FOREGROUND,q.SHOW,q.RESTORED):
            hook=u.SetWinEventHook(code,code,None,event,0,0,q.WINEVENT_SKIPOWNPROCESS)
            if not hook:
                raise OSError('OBSERVER_INSTALL_FAILED')
            hooks.append(hook)
        start=time.monotonic()
        next_scan=start
        while True:
            pump()
            now=time.monotonic()
            if last is not None and now-last>.5:
                failed=True
            last=now
            if now>=next_scan or now-start>=seconds:
                known=tree(pid)
                if not u.EnumDesktopWindows(desk,sample,0):
                    raise OSError('DESKTOP_UNAVAILABLE')
                snapshots+=1
                next_scan=now+.1
                pump()
                for target,code,window in events:
                    if target in known:
                        (focused if code==q.FOREGROUND else visible).add(window)
                events.clear()
            fg=u.GetForegroundWindow()
            if fg and q.owner(fg) in known:
                focused.add(fg)
            if failed or now-start>=seconds:
                break
            time.sleep(.012)
    except Exception:
        failed=True
    finally:
        for hook in hooks:
            if not u.UnhookWinEvent(hook):
                released=False
        if desk and not u.CloseDesktop(desk):
            released=False
    reliable=not failed and released and snapshots>=2
    return dict(pid=pid,observationMode='default-events-and-snapshots',hooksReleased=released,
                coverage='main-and-observed-descendants' if reliable else 'unknown',
                monitoredIntervalMs=round((time.monotonic()-start)*1000) if start else 0,
                snapshots=snapshots,focusEvents=len(focused) if reliable or focused else None,
                visibleLeaks=len(visible) if reliable or visible else None,
                visibleMs=None,foregroundMs=None,focusFree=False if focused else True if reliable else None,
                status='success' if reliable and not focused and not visible else 'unverified')
