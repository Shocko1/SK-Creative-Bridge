"""A bounded guard for one explicit project operation. No keyboard, mouse or focus injection."""
import json
import os
import sys
import time
import threading
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import quiet_launch as q


def session_matches(choice, expected):
    if expected is None:
        return True
    pid, build, started = expected
    active = [s for s in choice.get('sessions', []) if not s.get('helper') and s.get('pid') == pid]
    return (pid > 0 and started > 0 and choice.get('pid') == pid and choice.get('version') == build
            and len(active) == 1 and active[0].get('startedAtMs') == started)


def fast_allowed(app, choice, inside_project):
    return q.cold_correction_supported(app, choice.get('version'))


def settled(g, panel, elapsed, short, pending):
    if elapsed < (.18 if short and not g.focused and not pending else 1.3):
        return False
    # An asynchronous export may still be showing a short native progress dialog.
    # Observe a bounded grace interval only. Never select or dismiss the dialog.
    if elapsed >= 6 or g.failed:
        return True
    if any(q.owner(handle) == g.pid and q.USER.IsWindowVisible(handle) for handle in g.dialogs):
        return False
    return bool(q.owner(panel) == g.pid and q.USER.IsWindowEnabled(panel))


def watch(app, expected=None, short=False, inside_project=False):
    if app not in ('pr', 'ae', 'me'):
        raise ValueError('UNSUPPORTED_HOST')
    choice = q.discover(app)
    if not choice.get('pid') or not session_matches(choice, expected):
        return dict(status='unverified', app=app, code='EDITOR_IDENTITY_MISMATCH' if choice.get('pid') else 'EDITOR_REQUIRED',
                    hooksReleased=True, dispatched=False)
    hidden = q.hidden_desktop_view(choice['pid'])
    if hidden is not None:
        if hidden['blockingDialog'] or not hidden['minimized']:
            return dict(status='unverified', app=app, pid=choice['pid'], code='EDITOR_NOT_MINIMIZED_OR_BLOCKED',
                        hooksReleased=True, dispatched=False, isolatedDesktop=hidden['isolatedDesktop'])
        print(json.dumps(dict(status='armed', pid=choice['pid'], version=choice.get('version'),
                              isolatedDesktop=hidden['isolatedDesktop'])), flush=True)
        try:
            os.read(sys.stdin.fileno(), 1)
        except OSError:
            pass
        after = q.hidden_desktop_view(choice['pid'])
        if after is None or after.get('isolatedDesktop') != hidden['isolatedDesktop']:
            return dict(status='unverified', code='PROJECT_WINDOW_UNVERIFIED', pid=choice['pid'], app=app,
                        observationMode='endpoint-desktop-snapshot', minimized=None, focusFree=None,
                        visibleMs=None, foregroundMs=None, hooksReleased=True, dispatched=True)
        blocked = after['blockingDialog']
        ok = bool(after['minimized'] and not blocked and not after['foreground'])
        out = dict(app=app, pid=choice['pid'], status='success' if ok else 'unverified',
                   isolatedDesktop=after['isolatedDesktop'], minimized=after['minimized'],
                   focusFree=False if after['foreground'] else None, blockingDialog=blocked,
                   visibleMs=None, foregroundMs=None, mainRestores=None, corrections=0,
                   observationMode='endpoint-desktop-snapshot',
                   foregroundAtStart='outside-editor', foregroundAtEnd='outside-editor',
                   focusEvents=None, scope='operation', corrected=False, hooksReleased=True)
        if not ok:
            out['code'] = 'PROJECT_WINDOW_UNVERIFIED'
        return out
    g = q.Guard()
    g.read_only, g.pid = True, choice['pid']
    g.busy_allowed = fast_allowed(app, choice, inside_project)
    stop = threading.Event()
    result = {'app': app, 'pid': g.pid, 'status': 'unverified'}
    try:
        g.install()
        g.scan()
        panel = next(iter(g.candidates)) if len(g.candidates) == 1 else None
        if not panel or not g.candidates[panel][1] or g.dialogs:
            result['code'] = 'EDITOR_NOT_MINIMIZED_OR_BLOCKED'
            return result
        blocked = q.ready_for_change()
        if blocked:
            result.update(code=blocked, dispatched=False)
            return result
        g.pump()
        g.scan()
        if g.failed or g.stopped or g.dialogs or len(g.candidates) != 1 or not g.candidates.get(panel, (None,False))[1]:
            result.update(code='EDITOR_NOT_MINIMIZED_OR_BLOCKED', dispatched=False)
            return result
        if q.foreground_kind(g.pid) not in ('outside-editor', 'hidden', 'iconic', 'offscreen-owned'):
            result.update(code='EDITOR_HAS_FOCUS', dispatched=False)
            return result
        boundary = q.Boundary(g, panel)

        def wait_for_done():
            try:
                os.read(sys.stdin.fileno(), 1)
            finally:
                stop.set()

        threading.Thread(target=wait_for_done, daemon=True).start()
        print(json.dumps(dict(status='armed', pid=g.pid, version=choice.get('version'))), flush=True)
        done_at = None
        while time.monotonic()-g.begin < 95:
            g.pump()
            boundary.tick()
            now = time.monotonic()
            if stop.is_set() and done_at is None:
                done_at = now
            if done_at and settled(g, panel, now-done_at, short, boundary.pending):
                break
            time.sleep(.008)
        result.update(boundary.finish())
        g.scan()
        blocked = any(q.owner(h) == g.pid and q.USER.IsWindowVisible(h) for h in g.dialogs)
        minimized = len(g.candidates) == 1 and panel in g.candidates and g.candidates[panel][1]
        ok = bool(done_at and minimized and not blocked and not g.failed)
        result.update(status='success' if ok else 'unverified', minimized=minimized,
                      focusFree=False if g.focused else (True if ok else None), blockingDialog=blocked,
                      scope='operation' if done_at else 'opening-only',
                      corrected=any(e['event'] in ('settled-minimize', 'early-minimize','second-restore-minimize') for e in g.events))
        if not ok:
            result['code'] = 'PROJECT_WINDOW_UNVERIFIED'
        return result
    finally:
        result['hooksReleased'] = g.release()


if __name__ == '__main__':
    try:
        args = sys.argv[2:]
        inside_project = bool(args and args[-1] == '--inside-project')
        if inside_project:
            args.pop()
        short = bool(args and args[-1] == '--short')
        if short:
            args.pop()
        if len(args) not in (0, 3):
            raise ValueError('INVALID_EDITOR_IDENTITY')
        expected = (int(args[0]), args[1], int(args[2])) if args else None
        print(json.dumps(watch(sys.argv[1], expected, short, inside_project)), flush=True)
    except Exception:
        print(json.dumps(dict(status='error', code='OPERATION_GUARD_FAILED')), flush=True)
