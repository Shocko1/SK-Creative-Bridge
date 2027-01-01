"""No real app or Windows input. Exercise the actual retirement orchestration."""
import sys
import subprocess
import ctypes
import ctypes.wintypes as W
import msvcrt
import os
import json
import importlib.util
from contextlib import nullcontext
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest import TestCase, mock, main
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'The bridge/shared'))
import quiet_launch as q
import safe_retire as r
import visible_observer as monitor
from adobe_activity import ActivityBlocked, activity_guard

WORKFLOW=Path(__file__).resolve().parents[2]/'The bridge/Workflows/Dynamic Link/dynamic-link.py'
spec=importlib.util.spec_from_file_location('retirement_workflow',WORKFLOW)
dl=importlib.util.module_from_spec(spec)
spec.loader.exec_module(dl)

class IsolatedLocalData(TestCase):
    def setUp(self):
        temp=TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(temp.cleanup)
        self.local=Path(temp.name).resolve()
        environment=mock.patch.dict(os.environ,LOCALAPPDATA=str(self.local))
        environment.start()
        self.addCleanup(environment.stop)

class AdmissionChecks(IsolatedLocalData):
    def test_shared_and_exclusive_contention_and_abrupt_child_release(self):
        script="""
import os,sys
sys.path.insert(0,sys.argv[1])
from adobe_activity import activity_guard
with activity_guard(retire=sys.argv[2]=='retire'):
    print('ready',flush=True)
    sys.stdin.readline()
    os._exit(0)
"""
        for role in ('transfer','retire'):
            with subprocess.Popen([sys.executable,'-B','-c',script,str(q.HERE),role],stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE,creationflags=subprocess.CREATE_NO_WINDOW) as child:
                try:
                    self.assertEqual(child.stdout.readline().strip(),b'ready')
                    with self.assertRaisesRegex(ActivityBlocked,'DYNAMIC_LINK_OR_RETIREMENT_BUSY'):
                        with activity_guard(retire=True):self.fail('second owner admitted')
                    if role=='transfer':
                        with activity_guard(retire=False):pass
                    else:
                        with self.assertRaisesRegex(ActivityBlocked,'DYNAMIC_LINK_OR_RETIREMENT_BUSY'):
                            with activity_guard(retire=False):self.fail('writer during retirement')
                finally:
                    child.stdin.close()
                self.assertEqual(child.wait(timeout=5),0)
            with activity_guard(retire=True):pass
        files=list((self.local/'EditWithAI').iterdir())
        self.assertEqual([p.name for p in files],['dynamic-link-retirement.lock'])
        self.assertEqual(files[0].stat().st_size,0)

    def test_all_mutating_entry_points_block_before_discovery_until_exit(self):
        with activity_guard(retire=True), mock.patch.object(q,'discover') as probe, \
             mock.patch.object(dl,'record_path') as locate, mock.patch.object(dl,'load_client') as load:
            for action in ['apply','resume','repair-links']:
                with self.assertRaisesRegex(ActivityBlocked,'DYNAMIC_LINK_OR_RETIREMENT_BUSY'):
                    dl.dispatch(action,{})
            with self.assertRaisesRegex(ActivityBlocked,'DYNAMIC_LINK_OR_RETIREMENT_BUSY'):
                dl.apply({},None,None)
            with self.assertRaisesRegex(ActivityBlocked,'DYNAMIC_LINK_OR_RETIREMENT_BUSY'):
                dl.review_links({},None,None,True)
            probe.assert_not_called()
            locate.assert_not_called()
            load.assert_not_called()
            with mock.patch.object(dl,'prepare',return_value='preview'), \
                 mock.patch.object(dl,'_review_links',return_value='review'), \
                 mock.patch.object(dl,'recovery',return_value='diagnostic'):
                self.assertEqual(dl.dispatch('status',{}),'diagnostic')
                self.assertEqual(dl.dispatch('prepare',{}),'preview')
                self.assertEqual(dl.dispatch('review-links',{}),'review')
                self.assertEqual(dl.review_links({},None,None),'review')

    def test_mutating_cli_returns_explicit_no_dispatch_reason(self):
        request=self.local/'request.json'
        request.write_text('{}',encoding='utf8')
        script="""
import sys,runpy,types
sys.modules['quiet_launch']=types.SimpleNamespace()
sys.argv=sys.argv[1:]
runpy.run_path(sys.argv[0],run_name='__main__')
"""
        with activity_guard(retire=True):
            for action in ['apply','resume','repair-links']:
                result=subprocess.run([sys.executable,'-B','-c',script,WORKFLOW,action,request],
                                      capture_output=True,timeout=6,creationflags=subprocess.CREATE_NO_WINDOW)
                self.assertEqual(result.returncode,1)
                self.assertEqual(json.loads(result.stdout),dict(status='blocked',code='DYNAMIC_LINK_OR_RETIREMENT_BUSY',
                                                               dispatched=False))

    def test_dispatch_holds_shared_lock_during_work_and_releases_on_failure(self):
        def fault(*args):
            with self.assertRaisesRegex(ActivityBlocked,'DYNAMIC_LINK_OR_RETIREMENT_BUSY'):
                with activity_guard(retire=True):self.fail('retirement admitted mid-transfer')
            raise ValueError('FIXTURE_FAULT')
        record=self.local/'receipt.json'
        record.write_text('{"snapshot":{}}',encoding='utf8')
        with mock.patch.object(q,'discover',return_value={}), mock.patch.object(dl,'load_client'), \
             mock.patch.object(dl,'record_path',return_value=record), \
             mock.patch.object(dl,'_apply',side_effect=fault), mock.patch.object(dl,'_review_links',side_effect=fault):
            for action in ['apply','resume','repair-links']:
                with self.assertRaisesRegex(ValueError,'FIXTURE_FAULT'):
                    dl.dispatch(action,{})
                with activity_guard(retire=True):pass

    def test_missing_or_unwritable_admission_blocks_without_dispatch(self):
        with mock.patch.dict(os.environ,LOCALAPPDATA=str(self.local/'missing')), mock.patch.object(r,'inspect') as inspect:
            result=q.retire_hidden('pr')
            self.assertEqual(result['status'],'blocked')
            self.assertEqual(result['code'],'ACTIVITY_GUARD_UNVERIFIED')
            inspect.assert_not_called()
            with self.assertRaisesRegex(ActivityBlocked,'ACTIVITY_GUARD_UNVERIFIED'):
                dl.dispatch('apply',{})

    def test_transfer_blocks_retirement_before_any_host_probe(self):
        with activity_guard(retire=False), mock.patch.object(r,'inspect') as inspect:
            result=q.retire_hidden('pr')
            self.assertEqual(result['status'],'blocked')
            self.assertEqual(result['code'],'DYNAMIC_LINK_OR_RETIREMENT_BUSY')
            self.assertFalse(result['dispatched'])
            inspect.assert_not_called()

class KernelChecks(TestCase):
    def test_lock_uses_same_byte_as_workflow_and_releases_it(self):
        with TemporaryDirectory(dir=Path(__file__).parent) as temp:
            lock=Path(temp).resolve()/'receipt.lock'
            with lock.open('a+b') as owner:
                owner.seek(0)
                msvcrt.locking(owner.fileno(),msvcrt.LK_NBLCK,1)
                with self.assertRaisesRegex(r.Blocked,'DYNAMIC_LINK_BUSY'):
                    with r.hold_transfers([str(lock)]):self.fail('owned lock accepted')
            with r.hold_transfers([str(lock)]):
                with self.assertRaises(OSError):
                    with lock.open('a+b') as other:msvcrt.locking(other.fileno(),msvcrt.LK_NBLCK,1)
            self.assertEqual(lock.read_bytes(),b'')
            with r.hold_transfers([str(lock)]):pass
            lock.unlink()
            with self.assertRaisesRegex(r.Blocked,'DYNAMIC_LINK_BUSY'):
                with r.hold_transfers([str(lock)]):self.fail('missing lock recreated')
            self.assertFalse(lock.exists())

    def test_original_process_handle_observes_clean_exit_and_refuses_reused_pid(self):
        with subprocess.Popen([sys.executable,'-B','-c','import sys;sys.stdin.readline()'],
                              creationflags=subprocess.CREATE_NO_WINDOW,stdin=subprocess.PIPE) as child:
            try:
                kernel=ctypes.WinDLL('kernel32')
                kernel.GetProcessTimes.argtypes=[W.HANDLE]+[ctypes.POINTER(W.FILETIME)]*4
                created=W.FILETIME()
                self.assertTrue(kernel.GetProcessTimes(int(child._handle),created,W.FILETIME(),W.FILETIME(),W.FILETIME()))
                started=((created.dwHighDateTime<<32)+created.dwLowDateTime)//10000-11644473600000
                with self.assertRaisesRegex(r.Blocked,'RETIRE_SESSION_CHANGED'):
                    with r.bind_editor(dict(pid=child.pid,startedAtMs=started-1)):self.fail('stale identity')
                with r.bind_editor(dict(pid=child.pid,startedAtMs=started)) as exited:
                    self.assertFalse(exited(0))
                    child.stdin.close()
                    self.assertTrue(exited(5000))
            finally:
                if not child.stdin.closed:child.stdin.close()

class Checks(IsolatedLocalData):
    def setUp(self):
        super().setUp()
        self.live={'pr':dict(pid=74,startedAtMs=1234,build='27.0.1.7')}
        self.views={'pr':dict(id='xyz',documents=[])}
        self.commands=[]
        self.request_ids=[]
        self.locks=[]
        self.exited=mock.Mock(return_value=True)
        self.ticket=dict(status='pending',ticketAccepted=True)
        for patch in (mock.patch.object(r,'discover',side_effect=lambda *_:self.live.copy()),
                      mock.patch.object(r,'bind_editor',side_effect=lambda *_:nullcontext(self.exited)),
                      mock.patch.object(q,'hidden_desktop_view',return_value=dict(isolatedDesktop=q.HIDDEN_DESKTOP,
                                 minimized=True,foreground=False,blockingDialog=False)),
                      mock.patch.object(r,'run_node',side_effect=self.node),
                      mock.patch.object(q,'discover',return_value=dict(pid=None))):
            patch.start()
            self.addCleanup(patch.stop)

    def node(self,host,args,data):
        if data['action']=='inspect':
            return dict(status='success',views=self.views,locks=self.locks)
        self.commands.append(data['action'])
        self.request_ids.append(data['operationId'])
        self.assertEqual(data['expected'],self.views)
        self.assertEqual(data['locks'],self.locks)
        if isinstance(self.ticket,Exception):raise self.ticket
        return {'operationId':data['operationId'],**self.ticket}

    def test_verified_single_request_and_exit(self):
        result=q.retire_hidden('all')
        self.assertEqual(result['status'],'success')
        self.assertTrue(result['retired'])
        self.assertEqual(self.commands,['retire'])

    def test_new_transfer_denied_through_last_exit_check(self):
        def denied():
            with self.assertRaisesRegex(ActivityBlocked,'DYNAMIC_LINK_OR_RETIREMENT_BUSY'):
                with activity_guard(retire=False):self.fail('new transfer admitted mid-retirement')
        def probe(*args):
            denied()
            return self.node(*args)
        def exited(*args):
            denied()
            return True
        self.exited.side_effect=exited
        with mock.patch.object(r,'run_node',side_effect=probe):
            result=q.retire_hidden('pr')
        self.assertEqual(result['status'],'success')
        self.assertEqual(self.commands,['retire'])
        with activity_guard(retire=False):pass

    def test_timeout_unknown_no_dispatch(self):
        with mock.patch.object(r,'run_node',side_effect=subprocess.TimeoutExpired('state',5)) as probe:
            self.assertEqual(q.retire_hidden('pr')['status'],'blocked')
            self.assertEqual(probe.call_count,2)
            self.assertTrue(all(c.args[2]['action']=='inspect' for c in probe.call_args_list))

    def test_dependency_offline_at_preflight(self):
        self.live['ae']=dict(pid=3,startedAtMs=1,build='27.0.1.10')
        self.assertEqual(q.retire_hidden('all')['status'],'blocked')
        self.assertFalse(self.commands)

    def test_identity_change_before_action(self):
        changed={'pr':dict(self.live['pr'],startedAtMs=2345)}
        with mock.patch.object(r,'discover',side_effect=[self.live,changed]):
            self.assertEqual(q.retire_hidden('pr')['code'],'RETIRE_SESSION_CHANGED')
        self.assertFalse(self.commands)

    def test_rejected_or_lost_ticket_never_retried(self):
        self.exited.return_value=False
        for reply,status in [(dict(status='blocked',code='STALE_TEST_TICKET'),'blocked'),
                             (dict(status='pending',code='TRANSPORT_LOST_AFTER_SEND'),'pending'),
                             (dict(status='blocked',code='TRANSPORT_LOST_AFTER_SEND'),'pending'),
                             (subprocess.TimeoutExpired('quit',5),'pending')]:
            self.commands.clear()
            self.ticket=reply
            self.assertEqual(q.retire_hidden('pr')['status'],status)
            self.assertEqual(self.commands,['retire'])

    def test_lost_ack_observes_exact_empty_exit_once(self):
        self.ticket=dict(status='pending',code='TRANSPORT_LOST_AFTER_SEND')
        result=q.retire_hidden('pr')
        self.assertEqual(result['status'],'success')
        self.assertTrue(result['apps'][0]['exitVerified'])
        self.assertFalse(result['apps'][0]['ticketAccepted'])
        self.assertEqual(self.commands,['retire'])
        self.exited.assert_called_once()

    def test_accepted_ticket_needs_exact_process_exit(self):
        self.exited.return_value=False
        result=q.retire_hidden('pr')
        self.assertEqual(result['status'],'pending')
        self.assertEqual(result['code'],'CLOSE_STILL_SETTLING')
        self.assertEqual(result['operationId'],self.request_ids[0])
        self.assertEqual(self.commands,['retire'])

    def test_wrong_ticket_identity_never_confirms_even_if_the_process_exits(self):
        self.ticket=dict(status='pending',ticketAccepted=True,operationId='other')
        result=q.retire_hidden('pr')
        self.assertEqual(result['status'],'pending')
        self.assertTrue(result['exitVerified'])
        self.assertFalse(result['retired'])
        self.assertEqual(self.commands,['retire'])

    def test_unconfirmed_save_preserves_original_operation_id_even_if_process_gone(self):
        self.views['pr']['documents']=[dict(projectPath='X:/test.prproj',documentId='doc')]
        for ticket in [dict(status='pending',code='TRANSPORT_LOST_AFTER_SEND'),
                       dict(status='success',operationId='other'),subprocess.TimeoutExpired('save',5)]:
            self.ticket=ticket
            self.commands.clear()
            result=q.save_and_retire_hidden('pr',paths=['X:/test.prproj'])
            self.assertEqual(result['status'],'pending')
            self.assertTrue(result['exitVerified'])
            self.assertFalse(result['retired'])
            self.assertEqual(result['operationId'],self.request_ids[-1])
            self.assertEqual(result['attempted']['operationId'],self.request_ids[-1])
            self.assertEqual(self.commands,['save-close'])

    def test_verified_save_and_separate_quit_preserve_both_ids(self):
        self.views['pr']['documents']=[dict(projectPath='X:/test.prproj',documentId='doc')]
        def response(host,args,data):
            if data['action']=='save-close':
                self.ticket=dict(status='success')
                reply=self.node(host,args,data)
                self.views={'pr':dict(id='xyz',documents=[])}
                self.ticket=dict(status='pending',ticketAccepted=True)
                return reply
            return self.node(host,args,data)
        with mock.patch.object(r,'run_node',side_effect=response):
            result=q.save_and_retire_hidden('pr',paths=['X:/test.prproj'])
        self.assertEqual(result['status'],'success')
        self.assertEqual(result['saved']['pr'],self.request_ids[0])
        self.assertEqual(result['apps'][0]['operationId'],self.request_ids[1])
        self.assertEqual(self.commands,['save-close','retire'])
        self.assertNotEqual(*self.request_ids)

    def test_active_or_disappeared_transfer_lock_blocks_before_dispatch(self):
        with TemporaryDirectory(dir=Path(__file__).parent) as temp:
            lock=Path(temp).resolve()/'receipt.lock'
            self.locks=[str(lock)]
            with lock.open('a+b') as owner:
                msvcrt.locking(owner.fileno(),msvcrt.LK_NBLCK,1)
                self.assertEqual(q.retire_hidden('pr')['status'],'blocked')
                self.assertFalse(self.commands)
            lock.unlink()
            self.assertEqual(q.retire_hidden('pr')['status'],'blocked')
            self.assertFalse(self.commands)

    def test_hidden_dialog(self):
        with mock.patch.object(q,'hidden_desktop_view',return_value={'isolatedDesktop':q.HIDDEN_DESKTOP,'blockingDialog':True}):
            self.assertEqual(q.retire_hidden('pr')['status'],'blocked')
        self.assertFalse(self.commands)

    def test_missing_observer(self):
        with mock.patch.object(monitor,'on_default',return_value=False):
            v=monitor.observe(10,.1)
        self.assertEqual(v['coverage'],'unknown')
        self.assertIsNone(v['visibleLeaks'])
        self.assertTrue(v['hooksReleased'])

if __name__=='__main__':main()
