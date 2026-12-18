"""Exercise the kiosk lid policy without changing power state or signalling a process."""
import configparser
from pathlib import Path
import sys
import unittest
from unittest import mock


FILES = Path(__file__).resolve().parents[1] / 'ansible' / 'roles' / 'kiosk' / 'files'
sys.path.insert(0, str(FILES))
import pause_safety


class LidSuspendTest(unittest.TestCase):
    def test_suspend_on_battery_charger_and_dock_respects_sleep_inhibitors(self):
        config = configparser.ConfigParser()
        config.optionxform = str  # logind keys are case-sensitive.
        config.read_string((FILES / '40-elevhub-lid.conf').read_text(encoding='utf-8'))
        self.assertEqual(dict(config['Login']), {
            'HandleLidSwitch': 'suspend',
            'HandleLidSwitchExternalPower': 'suspend',
            'HandleLidSwitchDocked': 'suspend',
            'LidSwitchIgnoreInhibited': 'no',
        })

    def test_toolbar_waits_for_guard_ack_in_awake_seconds(self):
        safety = pause_safety.PauseSafety()
        safety.process = mock.Mock()
        safety.process.poll.return_value = None
        with mock.patch.object(pause_safety, 'time') as clock, mock.patch.object(pause_safety, 'os') as io:
            clock.monotonic.return_value = clock.clock_gettime.return_value = 10
            io.read.return_value = b'.'
            self.assertTrue(safety.heartbeat())
            io.read.side_effect = BlockingIOError
            clock.clock_gettime.return_value += 90  # lid closed, no heartbeat possible
            self.assertTrue(safety.heartbeat())
            clock.monotonic.return_value += 3
            self.assertFalse(safety.heartbeat())

    def test_guard_does_not_kill_toolbar_on_resume(self):
        for deadline in (30, 180):  # pause expired during standby, or still active
            with (
                self.subTest(deadline=deadline),
                mock.patch.object(pause_safety, 'time') as clock,
                mock.patch.object(pause_safety, 'os'),
                mock.patch.object(pause_safety, 'signal') as signals,
                mock.patch.object(pause_safety, 'select') as poll,
                mock.patch.object(pause_safety, '_write') as save,
            ):
                clock.monotonic.return_value = clock.clock_gettime.return_value = 10
                pidfd = 42

                def suspend_once(*_args):
                    if poll.select.call_count == 1:
                        clock.clock_gettime.return_value += 90
                        return [], [], []
                    return [pidfd], [], []  # normal toolbar exit after resuming

                poll.select.side_effect = suspend_once
                pause_safety._guard(pidfd, None, {'deadline': deadline}, heartbeat_timeout=15, grace=2)
                signals.pidfd_send_signal.assert_called_once_with(pidfd, 0)
                save.assert_not_called()


if __name__ == '__main__':
    unittest.main()
