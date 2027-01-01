"""A new encoder only. Isolate on SK_Background desktop so the user is never interrupted."""
import sys, json
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'shared'))
import quiet_launch as q


def main():
    if len(sys.argv) > 1:
        pid = int(sys.argv[1])
        live = q.discover('me').get('pid') == pid
        if not live:
            return dict(ok=False)
        if q.hidden_desktop_view(pid) is not None:
            return dict(ok=True)
        return dict(ok=(str(q.input_stamp()) == sys.argv[2]))
    first = q.input_stamp()
    if first is None or q.discover('me').get('pid'):
        return dict(ok=False, code="AME_DEDICATED_SESSION_REQUIRED")
    result = q.start('me', timeout=75, background_desktop=True)
    ok = (result.get('hooksReleased') is True and result.get('minimized') and not result.get('alreadyRunning')
          and result.get('pid') and not result.get('blockingDialog') and not result.get('exited'))
    if not ok:
        return dict(ok=False, code=result.get('code') or "AME_EXCLUSIVE_START_UNVERIFIED")
    return dict(ok=True, pid=result['pid'], stamp=str(first), version=result['version'],
                isolatedDesktop=result.get('isolatedDesktop'))


if __name__ == '__main__':
    print(json.dumps(main()))
