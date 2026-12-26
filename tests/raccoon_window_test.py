"""Isolated tray activation and shutdown checks. Never open a real desktop."""
import ctypes
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import threading
import unittest
from unittest.mock import Mock, call, patch


source = Path(__file__).resolve().parents[1] / 'packages' / 'raccoon' / 'native-window.py'
spec = importlib.util.spec_from_file_location('raccoon_window', source)
window = importlib.util.module_from_spec(spec)
with patch.dict(os.environ, ProgramFiles='fixture', SystemRoot='fixture', TEMP='fixture'), \
        patch.object(shutil, 'which', return_value='node.exe'):
    spec.loader.exec_module(window)

HIDDEN = dict(pid=42, ticks='777', visible=False, hwnd='0')
VISIBLE = dict(HIDDEN, visible=True, hwnd='123')


class TrayTests(unittest.TestCase):
    def setUp(self):
        self.stopping = threading.Event()
        self.secondary = Mock()
        self.secondary.wait.return_value = 0
        self.actions = Mock(return_value=VISIBLE)
        self.launch = Mock(return_value=self.secondary)
        self.idle = Mock(return_value=True)
        self.running = Mock(side_effect=[True, True, False])
        self.windows = Mock()
        self.ticket = Mock(return_value=False)
        guard = Mock(side_effect=AssertionError('Unexpected subprocess'))
        fakes = patch.multiple(
            window, launch=self.launch, command=guard, desktop=guard, ordinary=self.actions,
            idle=self.idle, running=self.running, check_regular_windows=self.windows,
            time=Mock(monotonic=Mock(side_effect=[0, 12, 23])),
            os=Mock(path=Mock(lexists=self.ticket)),
        )
        fakes.start()
        self.addCleanup(fakes.stop)
        self.addCleanup(self.secondary.kill.assert_not_called)
        self.addCleanup(self.secondary.terminate.assert_not_called)

    def refused(self, *expected):
        with self.assertRaises(RuntimeError):
            window.stop_regular(HIDDEN, self.stopping)
        self.assertEqual(self.actions.call_args_list, list(expected))

    def test_reveal_same_client_before_closing(self):
        window.stop_regular(HIDDEN, self.stopping)
        self.launch.assert_called_once_with()
        self.assertEqual(self.actions.call_args_list, [call(), call('close', VISIBLE), call('tray', VISIBLE)])
        self.assertEqual(self.windows.call_args_list, [call(HIDDEN, False), call(VISIBLE, True), call(VISIBLE, False)])
        self.assertEqual(self.idle.call_count, 3)

    def test_existing_visible_client_does_not_launch_again(self):
        window.stop_regular(VISIBLE, self.stopping)
        self.launch.assert_not_called()
        self.assertEqual(self.actions.call_args_list, [call('close', VISIBLE), call('tray', VISIBLE)])

    def test_normal_exit_never_terminates_tray(self):
        self.running.side_effect = [False, False]
        window.stop_regular(HIDDEN, self.stopping)
        self.assertEqual(self.actions.call_args_list, [call(), call('close', VISIBLE)])

    def test_reject_replacement_pid(self):
        self.actions.return_value = dict(VISIBLE, pid=43)
        self.refused(call())

    def test_reject_reused_pid(self):
        self.actions.return_value = dict(VISIBLE, ticks='888')
        self.refused(call())

    def test_reveal_timeout_never_kills_hidden_client(self):
        self.actions.return_value = HIDDEN
        self.refused(call())

    def test_reject_hanging_secondary(self):
        self.secondary.wait.side_effect = subprocess.TimeoutExpired('fixture', 12)
        self.refused()

    def test_reject_failed_secondary(self):
        self.secondary.wait.return_value = 1
        self.refused()

    def test_busy_before_activation(self):
        self.idle.return_value = False
        self.refused()
        self.launch.assert_not_called()

    def test_busy_after_activation(self):
        self.idle.side_effect = [True, False]
        self.refused(call())

    def test_busy_after_close_to_tray(self):
        self.idle.side_effect = [True, True, False]
        self.refused(call(), call('close', VISIBLE))

    def test_modal_after_activation(self):
        self.windows.side_effect = [None, RuntimeError('modal')]
        self.refused(call())

    def test_competing_ticket_after_activation(self):
        self.secondary.wait.side_effect = lambda timeout: setattr(self.ticket, 'return_value', True) or 0
        self.refused()

    def test_withdrawn_restart(self):
        self.stopping.set()
        self.refused()
        self.launch.assert_not_called()


class WindowsTests(unittest.TestCase):
    def check(self, handles, visible, enabled=True):
        user = Mock()
        user.IsWindowVisible.return_value = True
        user.IsWindowEnabled.return_value = enabled

        def owner(hwnd, pointer):
            ctypes.cast(pointer, ctypes.POINTER(ctypes.c_ulong))[0] = HIDDEN['pid']
            return 1

        user.GetWindowThreadProcessId.side_effect = owner
        user.EnumWindows.side_effect = lambda callback, arg: all(callback(h, arg) for h in handles)
        with patch.object(ctypes, 'WinDLL', create=True, return_value=user), \
                patch.object(ctypes, 'WINFUNCTYPE', ctypes.CFUNCTYPE, create=True):
            window.check_regular_windows(VISIBLE if visible else HIDDEN, visible)

    def test_unobstructed_window(self):
        self.check([123], True)

    def test_hidden_desktop(self):
        self.check([], False)

    def test_visible_popup(self):
        with self.assertRaises(RuntimeError):
            self.check([123, 456], True)

    def test_disabled_owner(self):
        with self.assertRaises(RuntimeError):
            self.check([123], True, enabled=False)

    def test_dialog_without_main_window(self):
        with self.assertRaises(RuntimeError):
            self.check([456], False)


if __name__ == '__main__':
    unittest.main()
