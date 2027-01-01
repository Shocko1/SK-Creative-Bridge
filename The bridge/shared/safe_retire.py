"""Cooperative shutdown of isolated, proved-idle hosts. No force, switch or close-message fallback."""
import json
import ctypes
import ctypes.wintypes as W
import msvcrt
import os
from pathlib import Path
from contextlib import contextmanager, ExitStack
import subprocess
import sys
import time
import uuid
from adobe_activity import ActivityBlocked, activity_guard

ORDER=('me','ae','pr')

class Blocked(Exception):
    pass

def check(condition, reason):
    if not condition:
        raise Blocked(reason)

@contextmanager
def bind_editor(identity):
    """Observe one process object, even after its numeric PID becomes stale."""
    kernel=ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.argtypes=[W.DWORD,W.BOOL,W.DWORD]
    kernel.OpenProcess.restype=W.HANDLE
    kernel.GetProcessTimes.argtypes=[W.HANDLE]+[ctypes.POINTER(W.FILETIME)]*4
    kernel.GetProcessTimes.restype=W.BOOL
    kernel.WaitForSingleObject.argtypes=[W.HANDLE,W.DWORD]
    kernel.WaitForSingleObject.restype=W.DWORD
    kernel.CloseHandle.argtypes=[W.HANDLE]
    # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION. No termination access.
    handle=kernel.OpenProcess(0x00101000, False, identity['pid'])
    check(handle,'EDITOR_IDENTITY_UNVERIFIED')
    try:
        started=W.FILETIME()
        check(kernel.GetProcessTimes(handle,started,W.FILETIME(),W.FILETIME(),W.FILETIME()),
              'EDITOR_IDENTITY_UNVERIFIED')
        epoch_ms=((started.dwHighDateTime<<32)+started.dwLowDateTime)//10000-11644473600000
        check(epoch_ms==identity['startedAtMs'],'RETIRE_SESSION_CHANGED')
        def exited(timeout_ms):
            status=kernel.WaitForSingleObject(handle,timeout_ms)
            if status not in (0,258):
                raise OSError('EXIT_OBSERVER_UNAVAILABLE')
            return status==0
        check(not exited(0),'RETIRE_SESSION_CHANGED')
        yield exited
    finally:
        kernel.CloseHandle(handle)

@contextmanager
def hold_transfers(locks):
    """Use exactly the Dynamic Link OS lock. Don't create or remove markers."""
    with ExitStack() as stack:
        for name in locks:
            file=Path(name)
            try:
                check(file.is_absolute() and file.name=='receipt.lock' and file.resolve(strict=True)==file,
                      'UNVERIFIED_TRANSFER_PATH')
                before=file.stat()
                owner=stack.enter_context(file.open('rb'))
                check(before.st_nlink==1 and os.path.samestat(before,os.fstat(owner.fileno())),
                      'UNVERIFIED_TRANSFER_PATH')
                msvcrt.locking(owner.fileno(),msvcrt.LK_NBLCK,1)
            except OSError:
                raise Blocked('DYNAMIC_LINK_BUSY_OR_UNREADABLE') from None
        yield

def run_node(q, args, data=None):
    r=subprocess.run([q.NODE,*args],cwd=str(q.ROOT),timeout=100 if data and data.get('action')=='save-close' else 35,
                     input=json.dumps(data) if data else None,encoding='utf8',capture_output=True,
                     creationflags=subprocess.CREATE_NO_WINDOW)
    if r.returncode and data and data.get('action') in ('retire','save-close'):
        raise OSError('CLOSE_RESPONSE_UNVERIFIED')
    check(r.returncode==0,'RETIRE_HELPER_UNAVAILABLE')
    return json.loads(r.stdout)

def discover(q,app,version):
    rows=run_node(q,['-e',"""const d=require('./The bridge/shared/adobe-discovery.cjs'),rows=d.discover();
const {execFileSync}=require('child_process');
const {sampledHost}=require('./The bridge/shared/retirement.cjs');
const sample=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
  "$ErrorActionPreference='Stop';$p=@(Get-Process);@{render=@($p|Where-Object {$_.ProcessName -in 'aerender','aerendercore'}).Count;"+
  "pr=@(($p|Where-Object ProcessName -eq 'Adobe Premiere Pro').Id|Where-Object {$_});"+
  "ae=@(($p|Where-Object ProcessName -eq 'AfterFX').Id|Where-Object {$_});"+
  "me=@(($p|Where-Object ProcessName -eq 'Adobe Media Encoder').Id|Where-Object {$_})}|ConvertTo-Json -Compress"],
  {windowsHide:true,encoding:'utf8',timeout:6000}).trim());
const render=String(sample.render);
const found={};for(const a of ['me','ae','pr']){
  const candidates=rows.filter(r=>r.app===a);
  if(!sampledHost(rows,a,sample[a]))continue;
  if(candidates.some(r=>r.sessions?.some(p=>p.helper)))found.helper=true;
  const item=d.select(rows,a);
  if(!item.pid)continue;
  const session=item.sessions.find(r=>!r.helper&&r.pid===item.pid);
  found[a]={pid:item.pid,startedAtMs:session.startedAtMs,build:item.version};
}
console.log(JSON.stringify({found,render}));"""])
    live=rows['found']
    check(rows['render']=='0' and not live.pop('helper',False),'RENDER_IN_PROGRESS')
    for key,v in live.items():
        check(key in ORDER and v['pid']>0 and v['startedAtMs']>0 and v['build'],'EDITOR_IDENTITY_MISMATCH')
        if version and app==key:
            check(int(v['build'].split('.')[0])==int(version)%2000,'EDITOR_VERSION_MISMATCH')
    return live

def inspect(q,app,version,save,paths,manual):
    live=discover(q,app,version)
    for key,identity in live.items():
        view=q.hidden_desktop_view(identity['pid'])
        check(view is not None and view.get('isolatedDesktop')==q.HIDDEN_DESKTOP,'VISIBLE_OR_UNVERIFIED_DESKTOP')
        check(view.get('blockingDialog') is False and view.get('foreground') is False
              and view.get('minimized') is True,'EDITOR_DIALOG_REQUIRES_REVIEW')
    if not live:
        return {},{},[]
    params=dict(live=live,save=save,paths=list(paths),manual=manual)
    for attempt in range(2):
        try:
            r=run_node(q,[q.HERE/'retirement.cjs'],dict(params,action='inspect'))
        except (OSError,ValueError,subprocess.TimeoutExpired):
            if attempt:raise
            continue
        if r.get('status')=='success':
            check(set(r['views'])==set(live),'HOST_STATE_INCOMPLETE')
            check(isinstance(r.get('locks'),list),'DYNAMIC_LINK_STATE_UNKNOWN')
            return live,r['views'],r['locks']
        if attempt or r.get('code') not in ('HOST_UNREACHABLE','HOST_OFFLINE','EDITOR_NOT_READY','AME_LIVE_STATUS_UNAVAILABLE'):
            raise Blocked(r.get('code') or 'RETIRE_STATE_UNVERIFIED')
        time.sleep(.25)
    raise Blocked('RETIRE_STATE_UNVERIFIED')

def same_document(first,now):
    return (first['id']==now['id'] and first['documents']==now['documents']
            and first.get('documentInstance')==now.get('documentInstance')
            and first.get('revision')==now.get('revision'))

def run(q,app,version=None,save=False,paths=(),manual=False):
    # Hold admission across inspection, save, cooperative quit and exit proof.
    # Transfers created after our original receipt scan cannot slip through.
    try:
        with activity_guard(retire=True):
            return _retire(q,app,version,save,paths,manual)
    except ActivityBlocked as exc:
        return dict(status='blocked',app=app,code=str(exc),apps=[],attempted=None,retired=False,dispatched=False)

def _retire(q,app,version,save,paths,manual):
    done=[]
    attempted=None
    saved={}
    try:
        check(app in (*ORDER,'all'),'INVALID_HOST')
        check(not manual or sys.stdin.isatty(),'INTERACTIVE_CONFIRMATION_REQUIRED')
        check(not manual or save,'INVALID_MANUAL_REQUEST')
        initial,views,_=inspect(q,app,version,save,paths,manual)
        targets=[a for a in ORDER if a in initial and app in ('all',a)]
        if manual and targets:
            for a in targets:
                print(a, [doc['projectPath'] for doc in views[a]['documents']] or ['Empty'])
            check(input('Save listed documents and exit listed isolated apps? Type CLOSE to confirm: ')=='CLOSE','CANCELED')
        expected=initial.copy()
        for a in targets:
            before=views[a]
            for action in (['save-close','retire'] if before['documents'] else ['retire']):
                live,current,locks=inspect(q,app,version,save,paths,manual)
                check(live==expected and a in current,'RETIRE_SESSION_CHANGED')
                for key,v in current.items():
                    if key!=a:
                        check(same_document(views[key],v),'DEPENDENCY_CHANGED')
                view=current[a]
                check(view['id']==before['id'],'RETIRE_SESSION_CHANGED')
                if action=='save-close' or not before['documents']:
                    check(same_document(before,view),'SAVE_TARGET_CHANGED')
                if action=='retire':
                    check(view['documents']==[],'CLOSE_OPEN_PROJECTS_BEFORE_RETIRE')
                with hold_transfers(locks), bind_editor(live[a]) as exited:
                    op='retire-'+uuid.uuid4().hex
                    attempted=dict(app=a,action=action,pid=live[a]['pid'],startedAtMs=live[a]['startedAtMs'],operationId=op)
                    try:
                        answer=run_node(q,[q.HERE/'retirement.cjs'],dict(action=action,app=a,live=live,save=save,
                                            paths=list(paths),manual=manual,expected=current,locks=locks,operationId=op))
                        if not isinstance(answer,dict):
                            raise ValueError('CLOSE_RESPONSE_UNVERIFIED')
                    except (OSError,ValueError,subprocess.SubprocessError):
                        answer=dict(status='pending',code='CLOSE_RESPONSE_UNVERIFIED')
                    code=answer.get('code')
                    if answer.get('status')=='blocked' and code!='TRANSPORT_LOST_AFTER_SEND':
                        raise Blocked(code or 'RETIRE_REQUEST_REJECTED')
                    if action=='save-close':
                        if answer.get('status')!='success' or answer.get('operationId')!=op:
                            return dict(status='pending',code=code or 'SAVE_CLOSE_UNVERIFIED',app=a,operationId=op,
                                        attempted=attempted,exitVerified=exited(0),retired=False,apps=done,saved=saved)
                        saved[a]=op
                        attempted=None
                        continue
                    accepted=(answer.get('status')=='pending' and answer.get('ticketAccepted') is True
                              and answer.get('operationId')==op)
                    # An acknowledgement can disappear after the editor consumes
                    # its ticket. Never issue a second one. Observe only this PID.
                    gone=exited(35000 if accepted else 2000)
                    lost=(code in ('TRANSPORT_LOST_AFTER_SEND','CLOSE_RESPONSE_UNVERIFIED')
                          and answer.get('operationId',op)==op)
                    if not gone or (not accepted and (a in saved or not lost)):
                        return dict(status='pending',code=code or ('CLOSE_STILL_SETTLING' if accepted else 'CLOSE_RESPONSE_UNVERIFIED'),
                                    app=a,operationId=op,attempted=attempted,exitVerified=gone,retired=False,apps=done,saved=saved)
                    done.append(dict(status='success',app=a,pid=live[a]['pid'],startedAtMs=live[a]['startedAtMs'],
                                     ticketAccepted=accepted,operationId=op,exitVerified=True,retired=True))
                expected.pop(a)
                attempted=None
        return dict(status='success',app=app,apps=done,saved=saved,retired=bool(done),**({} if done else {'reason':'NOT_RUNNING'}))
    except Blocked as exc:
        return dict(status='blocked',app=app,code=str(exc),apps=done,attempted=attempted,saved=saved,
                    operationId=attempted and attempted['operationId'],retired=False)
    except Exception:
        return dict(status='pending' if attempted else 'blocked',app=app,
                    code='CLOSE_RESPONSE_UNVERIFIED' if attempted else 'RETIRE_STATE_UNVERIFIED',
                    apps=done,attempted=attempted,saved=saved,operationId=attempted and attempted['operationId'],retired=False)
