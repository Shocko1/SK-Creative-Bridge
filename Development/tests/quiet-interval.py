"""Allow the operator to finish typing before a disposable Adobe fixture changes documents."""
import sys
import time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'The bridge/shared'))
from quiet_launch import input_stamp

def pause(maximum=50, quiet=2.4):
    start = last = time.monotonic()
    key = input_stamp()
    while time.monotonic()-start < maximum:
        time.sleep(.125)
        update = input_stamp()
        if update is None:
            return False
        if update != key:
            key, last = update, time.monotonic()
        if time.monotonic()-last >= quiet:
            return True
    return False

if __name__ == '__main__':
    sys.exit(0 if pause() else 1)
