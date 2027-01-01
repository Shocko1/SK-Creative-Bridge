"""No interactive host is needed for the startup policy tests."""
from unittest import TestCase, mock, main
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'The bridge/shared'))
import quiet_launch as q


class Policy(TestCase):
    def test_skip_non_main_windows(self):
        good = ('Premiere Pro', q.WS_MINIMIZEBOX, 0, 0, True)
        self.assertTrue(q.main_window(*good))
        for i, value in ((0, '#32770'), (0, 'Dialog'), (0, 'Splash'), (1, 0),
                         (1, q.WS_CHILD | q.WS_MINIMIZEBOX), (2, q.WS_EX_TOOLWINDOW),
                         (3, 500), (4, False)):
            case = list(good)
            case[i] = value
            self.assertFalse(q.main_window(*case))

    def test_premiere_home_waits_for_both_transports(self):
        host = {'connected': True, 'readiness': 'NO_ACTIVE_SEQUENCE'}
        self.assertFalse(q.host_ready('pr', host))
        self.assertTrue(q.host_ready('ae', host))
        self.assertTrue(q.host_ready('pr', dict(host, uxpReady=True)))
        self.assertFalse(q.host_ready('pr', dict(host, uxpReady=True, readiness='busy')))

    def test_strict_attach_requires_complete_live_window_evidence(self):
        choice = {'pid': 32, 'version': '27.0.1.7'}
        view = dict(choice, app='pr', status='success', minimized=True, foreground=False,
                    blockingDialog=False, hooksReleased=True)
        with mock.patch.object(q, 'discover', return_value=choice), mock.patch.object(q.subprocess, 'Popen') as run:
            with mock.patch.object(q, 'window_mode', return_value=dict(view)):
                self.assertTrue(q.start('pr', strict=True)['alreadyRunning'])
            for key in view:
                partial = dict(view)
                del partial[key]
                with mock.patch.object(q, 'window_mode', return_value=partial):
                    result = q.start('pr', strict=True)
                    self.assertEqual(result['code'], 'QUIET_WINDOW_REQUIRED', key)
                    self.assertIs(result['dispatched'], False)
            run.assert_not_called()

    def test_warm_attach(self):
        with mock.patch.object(q, 'discover', return_value={'pid': 32}), mock.patch.object(q.subprocess, 'Popen') as run, \
             mock.patch.object(q, 'window_mode', return_value={'status': 'success', 'minimized': True}):
            self.assertTrue(q.start('pr')['alreadyRunning'])
            run.assert_not_called()

    def test_connected_host_with_a_dialog_cannot_claim_quiet_success(self):
        with mock.patch.object(q, 'discover', return_value={'pid': 20}), mock.patch.object(q, 'window_mode',
            return_value={'status': 'success', 'blockingDialog': True, 'minimized': False}):
            self.assertEqual(q.start('ae')['code'], 'EDITOR_DIALOG_REQUIRES_REVIEW')
            self.assertEqual(q.start('ae', strict=True)['code'], 'QUIET_WINDOW_REQUIRED')

    def test_never_minimize_another_pid_or_a_restored_window(self):
        with mock.patch.object(q, 'USER') as u, mock.patch.object(q, 'window_class', return_value='Premiere Pro'), \
             mock.patch.object(q, 'owner', side_effect=lambda w: 100 if w != 7 else 101):
            u.GetWindowLongW.return_value = q.WS_MINIMIZEBOX
            u.IsWindowEnabled.return_value = u.IsWindowVisible.return_value = True
            u.IsIconic.return_value = u.GetWindow.return_value = 0
            g = q.Guard()
            g.pid = 100
            g.inspect(7, 0)
            u.ShowWindowAsync.assert_not_called()
            g.inspect(8, 0)
            g.inspect(8, 0)
            u.IsIconic.return_value = 1
            g.inspect(8, 0)
            u.IsIconic.return_value = 0
            g.event(0, q.RESTORED, 8, 0, 0, 0, 0)
            g.inspect(9, 0)
            self.assertTrue(g.stopped)
            u.ShowWindowAsync.assert_called_once_with(8, 7)

    def test_strict_never_launches_a_closed_editor(self):
        with mock.patch.object(q, 'discover', return_value={}), mock.patch.object(q.subprocess, 'Popen') as run:
            result = q.start('pr', strict=True)
            self.assertEqual(result['code'], 'QUIET_START_REQUIRES_RUNNING_EDITOR')
            self.assertEqual(result['status'], 'partial')
            self.assertIs(result['dispatched'], False)
            run.assert_not_called()

    def test_no_late_minimization_after_user_input(self):
        for initial, latest, should_act in ((10, 11, False), (10, 9, False), (None, None, False), (10, 10, True)):
            with mock.patch.object(q, 'USER') as u, mock.patch.object(q, 'window_class', return_value='Premiere Pro'), \
                 mock.patch.object(q, 'owner', return_value=88), mock.patch.object(q, 'input_stamp', side_effect=[initial, latest]):
                g = q.Guard()
                g.pid = 88
                g.candidates = {4: ('Premiere Pro', True)}
                g.seen_minimized.add(4)
                g.arm_settle()
                g.candidates[4] = ('Premiere Pro', False)
                u.ShowWindowAsync.return_value = u.IsIconic.return_value = True
                u.PeekMessageW.return_value = False
                self.assertEqual(g.settle(), should_act)
                self.assertFalse(g.settle())
                self.assertEqual(u.ShowWindowAsync.call_count, int(should_act))

    def test_waits_for_a_busy_editor_but_never_retries_on_restore(self):
        with mock.patch.object(q, 'USER') as u, mock.patch.object(q, 'window_class', return_value='Premiere Pro'), \
             mock.patch.object(q, 'owner', return_value=44), mock.patch.object(q.time, 'sleep'):
            u.IsWindowVisible.return_value = u.IsWindowEnabled.return_value = 1
            u.IsIconic.side_effect = [0]*45+[1]*8
            self.assertEqual(q.wait_for_minimize(33, 44, 'Premiere Pro'), 'minimized')
            u.IsIconic.side_effect = [0, 1, 0]
            self.assertEqual(q.wait_for_minimize(33, 44, 'Premiere Pro'), 'restored')
            self.assertEqual(q.wait_for_minimize(33, 55, 'Premiere Pro'), 'window-changed')
            u.IsIconic.side_effect = [0]*8
            self.assertEqual(q.wait_for_minimize(33, 44, 'Premiere Pro', 8), 'pending')
            u.ShowWindowAsync.assert_not_called()

    def test_minimize_only_verified_main_and_preserve_user_restore(self):
        for intervention in ('none', 'user', 'dialog', 'inactive', 'pid', 'busy', 'unavailable'):
            with mock.patch.object(q,'USER') as u, mock.patch.object(q,'owner',return_value=88) as who, \
                 mock.patch.object(q,'window_class',return_value='Premiere Pro'), \
                 mock.patch.object(q,'input_stamp',return_value=55) as current:
                g=q.Guard()
                g.pid, g.read_only = 88, True
                g.candidates={7:('Premiere Pro',True)}
                g.scan=mock.Mock()
                u.GetForegroundWindow.return_value=7 if intervention!='inactive' else 30
                u.IsIconic.return_value=True
                u.IsWindowVisible.return_value=u.IsWindowEnabled.return_value=True
                b=q.Boundary(g,7)
                current.return_value=60
                b.tick()
                self.assertEqual(b.stamp,60)
                g.candidates[7]=('Premiere Pro',False)
                u.IsIconic.return_value=False
                if intervention=='user':
                    current.return_value=63
                if intervention=='dialog':
                    g.dialogs.add(8)
                if intervention=='pid':
                    who.return_value=89
                if intervention=='busy':
                    u.IsWindowEnabled.return_value=False
                if intervention=='unavailable':
                    current.return_value=None
                g.event(0,q.RESTORED,7,0,0,0,0)
                b.tick()
                if intervention in ('none','inactive'):
                    u.ShowWindowAsync.assert_called_once_with(7,6 if intervention=='none' else 7)
                    self.assertTrue(b.pending)
                    u.IsIconic.return_value=True
                    b.tick()
                    for _ in range(2):
                        u.IsIconic.return_value=False
                        b.tick()
                        u.IsIconic.return_value=True
                        b.tick()
                    self.assertEqual(u.ShowWindowAsync.call_count,2)
                    self.assertEqual(b.finish()['mainRestores'],3)
                else:
                    u.ShowWindowAsync.assert_not_called()
                    if intervention=='user':
                        self.assertTrue(b.finish()['restoredDuringInput'])
                    if intervention=='pid':
                        self.assertTrue(g.failed)

    def test_target_activation_precedes_visible_restore_and_recent_input_cancels(self):
        for stamp, age, count in ((7, 0.4, 1), (8, .4, 0), (7, .01, 0)):
            with mock.patch.object(q, 'USER') as u, mock.patch.object(q, 'window_class', return_value='Premiere Pro'), \
                 mock.patch.object(q, 'owner', return_value=10), mock.patch.object(q, 'input_stamp', return_value=7) as current:
                g=q.Guard()
                g.pid,g.read_only=10,True
                g.candidates={22:('Premiere Pro', True)}
                g.seen_minimized.add(22)
                u.GetForegroundWindow.return_value=22
                u.IsIconic.return_value=u.IsWindowVisible.return_value=u.IsWindowEnabled.return_value=True
                u.GetWindowLongW.return_value=q.WS_MINIMIZEBOX
                u.GetWindow.return_value=0
                with mock.patch.object(q, 'KERNEL') as k:
                    k.GetTickCount64.return_value=7+int(age*1000)
                    b=q.Boundary(g,22)
                current.return_value=stamp
                g.event(0,q.FOREGROUND,22,0,0,0,0)
                b.tick()
                b.finish()
                self.assertEqual(u.ShowWindowAsync.call_count,count)
                if count:
                    u.ShowWindowAsync.assert_called_with(22,6)
                else:
                    self.assertTrue(b.manual)

    def test_iconic_request_followed_by_restore_rechecks_one_frame_later(self):
        for change in ('none','input','dialog','owner','disabled'):
            with mock.patch.object(q,'USER') as u, mock.patch.object(q,'owner',return_value=88) as who, \
                 mock.patch.object(q,'window_class',return_value='Premiere Pro'), \
                 mock.patch.object(q,'input_stamp',return_value=56) as stamp, \
                 mock.patch.object(q,'input_age_ms',return_value=4000):
                g=q.Guard()
                g.read_only,g.pid=True,88
                g.candidates={7:('Premiere Pro',True)}
                g.scan=mock.Mock()
                u.GetForegroundWindow.return_value=7
                u.IsIconic.return_value=u.IsWindowVisible.return_value=u.IsWindowEnabled.return_value=True
                b=q.Boundary(g,7)
                b.on_activation()
                self.assertEqual(u.ShowWindowAsync.call_count,1)
                u.IsIconic.return_value=False
                g.candidates[7]=('Premiere Pro',False)
                b.tick()
                self.assertEqual(u.ShowWindowAsync.call_count,1)
                b.start-=q.BUSY_MAIN_DELAY+.01
                if change=='input':
                    stamp.return_value=57
                if change=='owner':
                    who.return_value=89
                if change=='dialog':
                    g.dialogs.add(9)
                if change=='disabled':
                    u.IsWindowEnabled.return_value=False
                for _ in range(3):
                    b.tick()
                self.assertEqual(u.ShowWindowAsync.call_count,2 if change=='none' else 1)
                u.ShowWindow.assert_not_called()

    def test_late_first_restore_can_be_bounded_after_an_iconic_post_but_never_after_input(self):
        for case in ('quiet','input','dialog','owner','second','disabled'):
            with mock.patch.object(q,'USER') as u, mock.patch.object(q,'owner',return_value=88) as who, \
                 mock.patch.object(q,'window_class',return_value='Premiere Pro'), \
                 mock.patch.object(q,'input_stamp',return_value=56) as stamp, \
                 mock.patch.object(q,'input_age_ms',return_value=4000):
                g=q.Guard()
                g.read_only,g.pid,g.busy_allowed=True,88,True
                g.candidates={7:('Premiere Pro',True)}
                g.scan=mock.Mock()
                u.GetForegroundWindow.return_value=7
                u.GetWindow.return_value=0
                u.GetWindowLongW.side_effect=lambda w,x: q.WS_MINIMIZEBOX if x==-16 else 0
                u.IsIconic.return_value=u.IsWindowVisible.return_value=u.IsWindowEnabled.return_value=True
                b=q.Boundary(g,7)
                b.on_activation()
                b.early-=.95
                b.tick()
                self.assertFalse(b.pending)
                g.candidates[7]=('Premiere Pro',False)
                u.IsIconic.return_value=False
                b.tick()
                self.assertEqual(u.ShowWindowAsync.call_count,2)
                b.start-=q.BUSY_MAIN_DELAY+.01
                if case=='input':stamp.return_value=57
                if case=='owner':who.return_value=89
                if case=='dialog':g.dialogs.add(9)
                if case=='disabled':u.IsWindowEnabled.return_value=False
                if case=='second':b.promotions=2
                for _ in range(4):b.tick()
                self.assertEqual(u.ShowWindow.call_count, int(case=='quiet'))
                u.SetForegroundWindow.assert_not_called()

    def test_recent_input_defers_transitions_and_missing_monitor_never_grants_permission(self):
        for timepoint, eligible in [(None,False),(9019,False),(5000,True),(10333,False)]:
            with mock.patch.object(q,'input_stamp',return_value=timepoint), mock.patch.object(q,'KERNEL') as k:
                k.GetTickCount64.return_value=10000
                self.assertEqual(q.wait_quiet(limit=0),eligible)

    def test_boundary_never_arms_on_an_unminimized_editor(self):
        g=q.Guard()
        g.read_only=True
        g.candidates={7:('Premiere Pro',False)}
        with self.assertRaises(AssertionError):
            q.Boundary(g,7)

    def test_behind_request_only_uses_current_editor_and_preserves_size_position_topmost_and_owner(self):
        with mock.patch.object(q, 'USER') as u, mock.patch.object(q,'owner',return_value=10) as pid, \
             mock.patch.object(q,'window_class',return_value='Premiere Pro'), mock.patch.object(q,'input_stamp',return_value=5):
            g=q.Guard()
            g.pid=10
            u.GetWindow.return_value=0
            u.GetWindowLongW.return_value=0
            u.IsWindowEnabled.return_value=u.IsWindowVisible.return_value=True
            self.assertTrue(g.keep_behind(17,'Premiere Pro',5))
            u.SetWindowPos.assert_called_once_with(17,1,0,0,0,0,0x4213)
            for ownership,style,stamp,actual in [(99,0,5,10),(0,8,5,10),(0,0,6,10),(0,0,5,20)]:
                u.GetWindow.return_value=ownership
                u.GetWindowLongW.return_value=style
                pid.return_value=actual
                self.assertFalse(g.keep_behind(17,'Premiere Pro',stamp))
            u.SetWindowPos.assert_called_once()

    def test_minimize_mode_never_explicitly_activates_an_editor(self):
        with mock.patch.object(q, 'USER') as u:
            for front, mode in ((104, q.SW_SHOWMINNOACTIVE), (12, q.SW_MINIMIZE), (None, q.SW_SHOWMINNOACTIVE)):
                u.GetForegroundWindow.return_value = front
                self.assertEqual(q.minimize_mode(12), mode)
            u.SetForegroundWindow.assert_not_called()

    def test_focus_state_reports_hidden_and_minimized_as_editor_focus(self):
        with mock.patch.object(q, 'USER') as u, mock.patch.object(q, 'owner', return_value=20) as who, \
                mock.patch.object(q, 'window_class') as label:
            who.return_value = 33
            self.assertEqual(q.foreground_kind(20, 100), 'outside-editor')
            label.assert_not_called()
            u.IsWindowVisible.assert_not_called()
            who.return_value = 20
            for visible, iconic, cls, kind in ((False,False,'UUID','hidden'), (True,True,'Main','iconic'),
                                               (True,False,'#32770','dialog'),(True,False,'Main','visible')):
                u.IsWindowVisible.return_value, u.IsIconic.return_value, label.return_value = visible, iconic, cls
                self.assertEqual(q.foreground_kind(20, 100), kind)

    def test_hidden_owned_bar_never_waives_foreground_or_dialog_checks(self):
        with mock.patch.object(q, 'USER') as u, mock.patch.object(q, 'owner', return_value=20), \
                mock.patch.object(q, 'window_class', side_effect=lambda w:'Premiere Pro' if w==44 else 'DroverLord - Window Class'):
            u.GetWindow.return_value=44
            u.IsIconic.side_effect=lambda w:w==44
            u.IsWindowVisible.return_value=u.IsWindowEnabled.return_value=True
            u.GetWindowLongW.return_value=q.WS_EX_TOOLWINDOW
            def rect(w,r):
                r._obj.left,r._obj.right=-32000,-31840
                r._obj.top,r._obj.bottom=-32000,-31961
                return True
            u.GetWindowRect.side_effect=rect
            u.MonitorFromRect.return_value=0
            self.assertEqual(q.foreground_kind(20,100),'offscreen-owned')
            with mock.patch.object(q,'window_class',side_effect=lambda w:'AE_CApplication_27.0' if w==44 else 'DroverLord - Window Class'):
                self.assertEqual(q.foreground_kind(20,100),'offscreen-owned')
                u.MonitorFromRect.return_value=1
                self.assertEqual(q.foreground_kind(20,100),'visible')
            self.assertEqual(q.foreground_kind(20,100),'visible')
            u.MonitorFromRect.return_value=0
            u.IsWindowEnabled.return_value=False
            self.assertEqual(q.foreground_kind(20,100),'visible')
            u.IsWindowEnabled.return_value=True
            u.GetWindowLongW.return_value=0
            self.assertEqual(q.foreground_kind(20,100),'visible')
            u.ShowWindow.assert_not_called()
            u.ShowWindowAsync.assert_not_called()

    def test_allowed_active_launch_still_checks_for_presentations(self):
        with mock.patch.object(q,'desktop_block',return_value='DESKTOP_FULLSCREEN_OR_PRESENTING'), \
             mock.patch.object(q,'discover',return_value={}), mock.patch.object(q,'validate_exe',return_value='test'), \
             mock.patch.object(q,'wait_quiet') as wait,mock.patch.object(q.subprocess,'Popen') as start:
            self.assertFalse(q.start('me',allow_active=True)['dispatched'])
            wait.assert_not_called()
            start.assert_not_called()

    def test_games_and_presentations_block_even_with_no_recent_input(self):
        for state,expected in [(2,'DESKTOP_FULLSCREEN_OR_PRESENTING'),(3,'DESKTOP_FULLSCREEN_OR_PRESENTING'),
                               (4,'DESKTOP_FULLSCREEN_OR_PRESENTING'),(None,'DESKTOP_UNVERIFIED')]:
            with mock.patch.object(q,'shell_status',return_value=state), mock.patch.object(q,'wait_quiet') as wait, \
                    mock.patch.object(q,'discover',return_value={}), mock.patch.object(q,'validate_exe',return_value='test'), \
                    mock.patch.object(q.subprocess,'Popen') as run:
                response=q.start('pr')
                self.assertEqual((response['code'],response['dispatched']),(expected,False))
                run.assert_not_called()
                wait.assert_not_called()

    def test_borderless_on_negative_coordinate_monitor_and_normal_window(self):
        with mock.patch.object(q,'shell_status',return_value=5), mock.patch.object(q,'USER') as u:
            u.GetForegroundWindow.return_value=27
            u.IsWindowVisible.return_value=True
            u.IsIconic.return_value=False
            u.GetWindowLongW.return_value=0
            def monitor(hwnd,data):
                data._obj.rcMonitor=q.W.RECT(-1920,0,0,1080)
                return True
            def window(hwnd,rect):
                rect._obj.left,rect._obj.top,rect._obj.right,rect._obj.bottom=-1920,0,0,height
                return True
            u.GetMonitorInfoW.side_effect=monitor
            u.GetWindowRect.side_effect=window
            height=1080
            self.assertEqual(q.desktop_block(),'DESKTOP_FULLSCREEN_OR_PRESENTING')
            height=1010
            self.assertIsNone(q.desktop_block())
            height=1080
            u.GetWindowLongW.return_value=0x00C00000
            self.assertIsNone(q.desktop_block())
            u.GetWindowLongW.return_value=0
            u.GetForegroundWindow.side_effect=[27,35]
            self.assertEqual(q.desktop_block(),'DESKTOP_UNVERIFIED')
            u.GetWindowTextW.assert_not_called()
            u.ShowWindowAsync.assert_not_called()

    def test_no_foreground_during_switch_is_inconclusive(self):
        with mock.patch.object(q,'USER') as user, mock.patch.object(q,'shell_status',return_value=5):
            user.GetForegroundWindow.return_value=None
            self.assertEqual(q.desktop_block(),'DESKTOP_UNVERIFIED')
            user.GetWindowTextW.assert_not_called()

    def test_foreground_handoff_checks_again_before_and_after_quiet_gap(self):
        phases=['DESKTOP_UNVERIFIED', None, 'DESKTOP_UNVERIFIED', None]
        with mock.patch.object(q,'desktop_block',side_effect=phases) as check, \
             mock.patch.object(q.time,'sleep') as pause, mock.patch.object(q,'wait_quiet',return_value=True) as wait:
            self.assertIsNone(q.ready_for_change(limit=1,gap_ms=600))
            self.assertEqual(check.call_count,4)
            self.assertEqual(pause.call_count,2)
            wait.assert_called_once_with(1,600)

    def test_no_more_checks_when_a_game_takes_the_foreground(self):
        phases=['DESKTOP_UNVERIFIED','DESKTOP_FULLSCREEN_OR_PRESENTING']
        with mock.patch.object(q,'desktop_block',side_effect=phases) as check, \
             mock.patch.object(q.time,'sleep') as pause, mock.patch.object(q,'wait_quiet') as wait:
            self.assertEqual(q.ready_for_change(),'DESKTOP_FULLSCREEN_OR_PRESENTING')
            self.assertEqual(check.call_count,2)
            pause.assert_called_once()
            wait.assert_not_called()

    def test_foreground_that_stays_unknown_defers_even_one_authorized_launch(self):
        with mock.patch.object(q,'desktop_block',return_value='DESKTOP_UNVERIFIED') as check, \
             mock.patch.object(q.time,'sleep') as pause, mock.patch.object(q,'discover',return_value={}), \
             mock.patch.object(q,'validate_exe',return_value='test'), mock.patch.object(q.subprocess,'Popen') as start:
            result=q.start('pr',allow_active=True)
            self.assertEqual((result['code'],result['dispatched']),('DESKTOP_UNVERIFIED',False))
            self.assertEqual(check.call_count,5)
            self.assertAlmostEqual(sum(x.args[0] for x in pause.call_args_list),1.2)
            start.assert_not_called()

    def test_game_starting_during_quiet_wait_is_caught(self):
        with mock.patch.object(q,'desktop_block',side_effect=[None,'DESKTOP_FULLSCREEN_OR_PRESENTING']), \
                mock.patch.object(q,'wait_quiet',return_value=True):
            self.assertEqual(q.ready_for_change(),'DESKTOP_FULLSCREEN_OR_PRESENTING')

    @mock.patch.object(q,'desktop_block',return_value=None)
    def test_busy_workstation_never_starts_a_splash(self,unused):
        with mock.patch.object(q,'discover',return_value={}), mock.patch.object(q,'validate_exe',return_value='test'), \
             mock.patch.object(q,'wait_quiet',return_value=False),mock.patch.object(q.subprocess,'Popen') as start:
            result=q.start('pr')
            self.assertEqual((result['code'],result['status'],result['dispatched']),('DESKTOP_IN_USE','partial',False))
            start.assert_not_called()

    def test_busy_main_minimize_is_limited_to_an_authorized_restored_window(self):
        for reason in ('busy','user','dialog','owner','top','self','disabled','unknown','replaced','settled','unqualified'):
            with mock.patch.object(q,'USER') as u, mock.patch.object(q,'owner',return_value=88) as who, \
                    mock.patch.object(q,'window_class',return_value='Premiere Pro'), \
                    mock.patch.object(q,'input_stamp',return_value=10) as stamp:
                g=q.Guard()
                g.pid,g.read_only=88,True
                g.busy_allowed=reason!='unqualified'
                g.candidates={14:('Premiere Pro',True)}
                g.scan=mock.Mock()
                u.GetForegroundWindow.return_value=4
                u.IsIconic.return_value=False
                u.IsWindowVisible.return_value=u.IsWindowEnabled.return_value=True
                u.GetWindowLongW.side_effect=lambda window,attribute: q.WS_MINIMIZEBOX if attribute == -16 else (8 if reason=='top' else 0)
                u.GetWindow.return_value=8 if reason=='owner' else 0
                b=q.Boundary(g,14)
                g.candidates[14]=('Premiere Pro',False)
                b.tick()
                u.ShowWindowAsync.assert_called_once()
                u.ShowWindow.assert_not_called()
                b.start-=q.BUSY_MAIN_DELAY+.01
                if reason=='user':stamp.return_value=15
                if reason=='dialog':g.dialogs.add(140)
                if reason=='disabled':u.IsWindowEnabled.return_value=False
                if reason=='unknown':stamp.return_value=None
                if reason=='replaced':who.return_value=99
                if reason=='self':g.pid=q.os.getpid()
                if reason=='settled':u.IsIconic.return_value=True
                b.tick()
                b.tick()
                if reason=='busy':
                    u.ShowWindow.assert_called_once_with(14,11)
                    self.assertTrue(b.finish()['busyMainRequested'])
                else:
                    u.ShowWindow.assert_not_called()
                u.SetForegroundWindow.assert_not_called()

    def test_busy_launch_retry_never_touches_a_warm_or_manually_restored_window(self):
        for state in ('eligible','warm','user','already-minimized','restored','unrelated'):
            g=q.Guard()
            g.busy_allowed=True
            g.candidates={15:('Premiere Pro',state=='already-minimized')}
            g.launch_requests={15:100.0}
            g.repair_stamp=55
            g.minimize_busy_main=mock.Mock(return_value=True)
            if state=='warm':g.read_only=True
            if state=='user':g.stopped=True
            if state=='restored':g.seen_minimized.add(15)
            if state=='unrelated':g.candidates[30]=('Other',False)
            g.check_launch_request(100.0+q.COLD_MAIN_DELAY/2)
            g.minimize_busy_main.assert_not_called()
            g.check_launch_request(100.23)
            g.check_launch_request(100.52)
            self.assertEqual(g.minimize_busy_main.call_count, int(state=='eligible'))

    def test_expected_process_includes_start_time_even_after_pid_reuse(self):
        import quiet_boundary as guard
        active = dict(pid=44, startedAtMs=145, helper=False)
        probe = dict(pid=44, version='27.0.1.7', sessions=[active])
        expected = (44, '27.0.1.7', 145)
        self.assertTrue(guard.session_matches(probe, expected))
        for bad in [dict(pid=45), dict(version='27.0.1.8'), dict(sessions=[]),
                    dict(sessions=[dict(active, startedAtMs=222)]), dict(sessions=[dict(active, helper=True)]),
                    dict(sessions=[active, active])]:
            choice = dict(probe, **bad)
            self.assertFalse(guard.session_matches(choice, expected))
            with mock.patch.object(q, 'discover', return_value=choice), mock.patch.object(q, 'Guard') as g:
                response = guard.watch('pr', expected)
                self.assertFalse(response['dispatched'])
                self.assertEqual(response['code'], 'EDITOR_IDENTITY_MISMATCH')
                g.assert_not_called()

    def test_closed_encoder_cannot_be_started_by_an_export_guard(self):
        import quiet_boundary as guard
        with mock.patch.object(q, 'discover', return_value={'app':'me'}), mock.patch.object(q, 'start') as launch:
            self.assertEqual(guard.watch('me')['code'], 'EDITOR_REQUIRED')
            launch.assert_not_called()

    def test_launch_only_waits_for_minimized_stability_and_skips_connection(self):
        g=q.Guard()
        self.assertEqual(q.main_settled(g,1,None),(None,False))
        g.candidates={5:('Premiere Pro',False)}
        self.assertEqual(q.main_settled(g,4,1),(None,False))
        g.candidates[5]=('Premiere Pro',True)
        self.assertEqual(q.main_settled(g,5,None),(5,False))
        self.assertEqual(q.main_settled(g,6.1,5),(5,False))
        self.assertEqual(q.main_settled(g,6.4,5),(5,True))
        g.pid,g.dialogs=40,{6}
        with mock.patch.object(q,'owner',return_value=40), mock.patch.object(q,'USER') as u:
            u.IsWindowVisible.return_value=True
            self.assertEqual(q.main_settled(g,7,5),(None,False))
        g.dialogs.clear()
        g.candidates[8]=('Another',True)
        self.assertEqual(q.main_settled(g,9,5),(None,False))

    def test_first_unattended_restore_is_settled_before_connection_only(self):
        for state in ('ready','manual','already','two','failed','warm','missing','iconic','unobserved'):
            g=q.Guard()
            g.pid=40
            g.repair_stamp=None if state=='missing' else 34
            g.seen_minimized=set() if state=='unobserved' else {7}
            g.candidates={7:('Premiere Pro',state=='iconic')}
            if state=='two':g.candidates[8]=('Another',True)
            g.read_only=state=='warm'
            g.failed=state=='failed'
            g.settled_once=state=='already'
            g.settle=mock.Mock(return_value=True)
            with mock.patch.object(q,'input_stamp',return_value=35 if state=='manual' else 34):
                self.assertEqual(g.settle_during_launch(),state=='ready')
            self.assertEqual(g.settle.call_count,int(state=='ready'))
            if state=='manual':self.assertTrue(g.stopped and g.settled_once)

    def test_only_one_more_immediate_automatic_restore_before_any_user_input(self):
        for case in ('ok','typed','earlier-input','dialog','owner','late','duplicate','disabled','third','unverified','hidden'):
            with mock.patch.object(q,'USER') as u, mock.patch.object(q,'owner',return_value=88) as who, \
                 mock.patch.object(q,'window_class',return_value='Premiere Pro'), \
                 mock.patch.object(q,'input_stamp',return_value=56) as stamp:
                g=q.Guard()
                g.read_only,g.pid,g.busy_allowed=True,88,case!='unverified'
                g.candidates={7:('Premiere Pro',True)}
                g.scan=mock.Mock()
                u.GetForegroundWindow.return_value=7
                u.IsIconic.return_value=u.IsWindowVisible.return_value=u.IsWindowEnabled.return_value=True
                b=q.Boundary(g,7)
                if case=='earlier-input':
                    stamp.return_value=60
                    b.tick()
                u.IsIconic.return_value=False
                g.candidates[7]=('Premiere Pro',False)
                b.tick()
                self.assertEqual(u.ShowWindowAsync.call_count,1)
                # The first restore has used the normal post and fast request.
                # Neither gives permission outside the second restore boundary.
                b.count=2
                g.busy_attempted=True
                if case=='hidden':u.IsWindowVisible.return_value=False
                else:u.IsIconic.return_value=True
                b.tick()
                if case=='typed':stamp.return_value=59
                if case=='owner':who.return_value=42
                if case=='dialog':g.dialogs.add(45)
                if case=='late':b.first_minimized-=3.01
                if case=='third':b.promotions+=1
                if case=='disabled':u.IsWindowEnabled.return_value=False
                if case=='duplicate':g.candidates[8]=('extra',False)
                u.IsIconic.return_value=False
                u.IsWindowVisible.return_value=True
                g.minimize_busy_main=mock.Mock(return_value=True)
                b.tick()
                if b.second_post:b.second_post-=.05
                for _ in range(4):b.tick()
                self.assertEqual(u.ShowWindowAsync.call_count,2 if case=='ok' else 1,case)
                self.assertEqual(g.minimize_busy_main.call_count,int(case=='ok'),case)
                u.IsIconic.return_value=True
                b.tick()
                u.IsIconic.return_value=False
                b.tick()
                self.assertEqual(u.ShowWindowAsync.call_count,2 if case=='ok' else 1,case)
                u.SetForegroundWindow.assert_not_called()

    def test_dynamic_premiere_build_families_get_one_cold_busy_correction(self):
        for app in ('pr','ae','me',None):
            for build in ('26.5.4.3','27.0.1.7','27.0.1.8','27.2.0.1','25.4.0.1','27.0.1.7 beta',None):
                expected = app=='pr' and build in ('26.5.4.3','27.0.1.7','27.0.1.8','27.2.0.1')
                self.assertEqual(q.cold_correction_supported(app,build), expected, (app, build))

    def test_fast_main_correction_uses_dynamic_premiere_build_families(self):
        import quiet_boundary as guard
        self.assertFalse(q.Guard().busy_allowed)
        for app in ('pr','ae','me'):
            for version in ('26.5.4.3','27.0.1.7','27.0.1.8','27.1.0.5','25.1.0.0','99.9'):
                expected = app=='pr' and version in ('26.5.4.3','27.0.1.7','27.0.1.8','27.1.0.5')
                for inside in (False,True):
                    self.assertEqual(guard.fast_allowed(app,dict(version=version),inside), expected, (app, version))

    def test_late_progress_does_not_turn_a_verified_export_into_a_duplicate(self):
        import quiet_boundary as guard
        g = q.Guard()
        g.pid,g.dialogs,g.focused = 7,{12},True
        with mock.patch.object(q,'owner',return_value=7),mock.patch.object(q,'USER') as u:
            u.IsWindowVisible.return_value=True
            self.assertFalse(guard.settled(g,11,1.32,False,False))
            self.assertTrue(guard.settled(g,11,6.2,False,False))
            u.IsWindowVisible.return_value=False
            u.IsWindowEnabled.return_value=False
            self.assertFalse(guard.settled(g,11,1.8,False,False))
            u.IsWindowEnabled.return_value=True
            self.assertTrue(guard.settled(g,11,2.1,False,False))
            self.assertFalse(guard.settled(g,11,.24,True,False))
            g.focused=False
            self.assertTrue(guard.settled(g,11,.24,True,False))
            u.ShowWindow.assert_not_called()
            u.ShowWindowAsync.assert_not_called()

    def test_no_other_window_names_logged(self):
        with mock.patch.object(q, 'USER') as u, mock.patch.object(q, 'owner', return_value=999), \
             mock.patch.object(q, 'window_class') as label:
            g = q.Guard()
            g.pid = 300
            g.event(0, q.FOREGROUND, 42, 0, 0, 0, 0)
            self.assertFalse(g.events)
            label.assert_not_called()
            g.install()
            self.assertTrue(g.release())
            self.assertEqual(u.UnhookWinEvent.call_count, 3)

    def test_hidden_desktop_isolation_skips_visible_hooks_and_blocks_on_hidden_dialog(self):
        import quiet_boundary as guard
        clean_view = dict(
            isolatedDesktop='SK_Background', hasMain=True, mainHandles=[91],
            mainWindows=[dict(windowClass='Premiere Pro', minimized=True, isolated=True)],
            minimized=True, foreground=False, foregroundKind='isolated-desktop', blockingDialog=False
        )
        with mock.patch.object(q, 'discover', return_value=dict(pid=77, version='27.0.1.7', sessions=[dict(pid=77, startedAtMs=10, helper=False)])), \
             mock.patch.object(q, 'hidden_desktop_view', return_value=clean_view), \
             mock.patch.object(q, 'Guard') as g_cls:
            wm = q.window_mode('pr', expected_pid=77)
            self.assertEqual(wm['status'], 'success')
            self.assertEqual(wm['isolatedDesktop'], 'SK_Background')
            self.assertTrue(wm['minimized'])
            self.assertFalse(wm['foreground'])
            g_cls.assert_not_called()
            with mock.patch.object(guard.os, 'read', return_value=b'1'):
                w = guard.watch('pr', (77, '27.0.1.7', 10))
                self.assertEqual(w['status'], 'success')
                self.assertIsNone(w['focusFree'])
                self.assertIsNone(w['visibleMs'])
                self.assertIsNone(w['foregroundMs'])
                self.assertEqual(w['observationMode'],'endpoint-desktop-snapshot')
                with mock.patch.object(q,'hidden_desktop_view',side_effect=[clean_view,None]):
                    missing=guard.watch('pr',(77,'27.0.1.7',10))
                    self.assertEqual(missing['code'],'PROJECT_WINDOW_UNVERIFIED')
                    self.assertIsNone(missing['visibleMs'])
                self.assertEqual(w['isolatedDesktop'], 'SK_Background')
        dialog_view = dict(clean_view, blockingDialog=True)
        with mock.patch.object(q, 'discover', return_value=dict(pid=77, version='27.0.1.7', sessions=[dict(pid=77, startedAtMs=10, helper=False)])), \
             mock.patch.object(q, 'hidden_desktop_view', return_value=dialog_view):
            w_blocked = guard.watch('pr', (77, '27.0.1.7', 10))
            self.assertEqual(w_blocked['code'], 'EDITOR_NOT_MINIMIZED_OR_BLOCKED')
            self.assertFalse(w_blocked['dispatched'])


if __name__ == '__main__':
    main()
