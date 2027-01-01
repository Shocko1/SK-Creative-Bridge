"""Read Windows memory counters without listing any applications or changing settings."""
import ctypes as C
from ctypes import wintypes as W
import json
mb=1024**2
class Performance(C.Structure):
    _fields_=[("cb",W.DWORD)]+[(k,C.c_size_t) for k in "CommitTotal CommitLimit CommitPeak PhysicalTotal PhysicalAvailable SystemCache KernelTotal KernelPaged KernelNonpaged PageSize".split()]+[(k,W.DWORD) for k in "HandleCount ProcessCount ThreadCount".split()]
lib=C.WinDLL('psapi',use_last_error=True)
get=lib.GetPerformanceInfo
get.argtypes=(C.POINTER(Performance),W.DWORD)
get.restype=W.BOOL
def memory():
    p=Performance()
    if not get(C.byref(p),C.sizeof(p)):raise C.WinError(C.get_last_error())
    fields={key:round(getattr(p,key)*p.PageSize/mb) for key in ("CommitTotal","CommitLimit","CommitPeak","PhysicalTotal","PhysicalAvailable")}
    fields["CommitAvailable"]=fields["CommitLimit"]-fields["CommitTotal"]
    return fields

def advise(fields):
    # Scheduling hints, never an application launch ban. Peak is since boot.
    low_ram = fields["PhysicalAvailable"] < max(2048, fields["PhysicalTotal"] // 10)
    low_commit = fields["CommitAvailable"] < max(3072, fields["CommitLimit"] // 10)
    return dict(status='success', units='MiB', **fields,
                pressure={'ram':low_ram,'commit':low_commit},
                scheduling='serialize-heavy-tasks' if low_ram or low_commit else 'measure-before-parallel-work',
                peakScope='Windows since startup')

if __name__=='__main__':
    print(json.dumps(advise(memory())))
