"""Nonblocking Windows admission for Dynamic Link writes and editor retirement."""
import ctypes as C
from ctypes import wintypes as W
from contextlib import contextmanager
import msvcrt
import os
from pathlib import Path
import stat


class ActivityBlocked(ValueError):
    pass


class _Overlapped(C.Structure):
    _fields_ = [('internal', C.c_size_t), ('internal_high', C.c_size_t),
                ('offset', W.DWORD), ('offset_high', W.DWORD), ('event', W.HANDLE)]


def _acquire(retire):
    base = Path(os.environ['LOCALAPPDATA'])
    if not base.is_absolute() or not base.drive.endswith(':') or base.resolve(strict=True) != base:
        raise ActivityBlocked('ACTIVITY_GUARD_UNVERIFIED')
    home = base / 'EditWithAI'
    home.mkdir(exist_ok=True)
    file = home / 'dynamic-link-retirement.lock'
    if home.resolve(strict=True) != home or file.is_symlink():
        raise ActivityBlocked('ACTIVITY_GUARD_UNVERIFIED')
    # Never truncate or delete the marker. One byte beyond EOF is lockable on
    # Windows. A child process cannot accidentally inherit the owning handle.
    fd = os.open(file, os.O_RDWR | os.O_CREAT | os.O_BINARY | os.O_NOINHERIT, 0o600)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or file.resolve(strict=True) != file
                or not os.path.samestat(info, file.stat())):
            raise ActivityBlocked('ACTIVITY_GUARD_UNVERIFIED')
        kernel = C.WinDLL('kernel32', use_last_error=True)
        kernel.LockFileEx.argtypes = [W.HANDLE, W.DWORD, W.DWORD, W.DWORD, W.DWORD, C.POINTER(_Overlapped)]
        kernel.LockFileEx.restype = W.BOOL
        kernel.UnlockFileEx.argtypes = [W.HANDLE, W.DWORD, W.DWORD, W.DWORD, C.POINTER(_Overlapped)]
        kernel.UnlockFileEx.restype = W.BOOL
        handle, region = msvcrt.get_osfhandle(fd), _Overlapped()
        flags = 1 | (2 if retire else 0)  # FAIL_IMMEDIATELY, plus EXCLUSIVE_LOCK for retirement.
        if not kernel.LockFileEx(handle, flags, 0, 1, 0, region):
            if C.get_last_error() == 33:  # ERROR_LOCK_VIOLATION
                raise ActivityBlocked('DYNAMIC_LINK_OR_RETIREMENT_BUSY')
            raise ActivityBlocked('ACTIVITY_GUARD_UNVERIFIED')
        return fd, kernel, handle, region
    except BaseException:
        os.close(fd)
        raise


@contextmanager
def activity_guard(*, retire):
    """Allow concurrent transfers, or one exclusive retirement. Never wait."""
    try:
        fd, kernel, handle, region = _acquire(retire)
    except (KeyError, OSError, RuntimeError, OverflowError, C.ArgumentError):
        raise ActivityBlocked('ACTIVITY_GUARD_UNVERIFIED') from None
    try:
        yield
    finally:
        try:
            kernel.UnlockFileEx(handle, 0, 1, 0, region)
        finally:
            os.close(fd)
