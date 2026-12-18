"""Synthetic RandR layouts and an optional private Xvfb. Never use the host display."""
from __future__ import annotations

from dataclasses import replace
import importlib.util
from pathlib import Path
import shutil
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


sys.path.insert(0, str(Path(__file__).parents[1] / 'ansible' / 'roles' / 'kiosk' / 'files'))
import display_outputs as screens


FULL = (1920, 1080)
PANEL = screens.Output('eDP-1', True, True, {FULL: 44}, (0, 0), FULL)
HDMI = screens.Output('HDMI-1', True, False, {(3840, 2160): 57, FULL: 58})


class MirrorTests(unittest.TestCase):
    def test_hotplug_prefers_exact_mode_and_leaves_panel_running(self):
        offline = replace(HDMI, connected=False)
        self.assertEqual(screens.Mirror().command(FULL, [PANEL, offline]), [])
        self.assertEqual(screens.Mirror().command(FULL, [PANEL, HDMI]), [
            '--fb', '1920x1080', '--output', 'HDMI-1', '--mode', '0x3a',
            '--pos', '0x0', '--transform', 'none'])
        live = replace(HDMI, position=(0, 0), source=FULL)
        self.assertEqual(screens.Mirror().command(FULL, [PANEL, live]), [])
        self.assertEqual(screens.Mirror().command(FULL, [PANEL, replace(live, connected=False)]),
                         ['--fb', '1920x1080', '--output', 'HDMI-1', '--off'])
        self.assertEqual(screens.Mirror().command(FULL, [PANEL, offline]), [])

    def test_other_resolution_samples_only_the_existing_pause_area(self):
        for name, mode in [('DP-2', (3840, 2160)), ('VGA-1', (1024, 768))]:
            with self.subTest(name=name):
                external = replace(HDMI, name=name, modes={mode: 46})
                self.assertEqual(screens.Mirror().command(FULL, [external, PANEL]), [
                    '--fb', '1920x1080', '--output', name, '--mode', '0x2e',
                    '--pos', '0x0', '--scale-from', '1920x1080'])
                scaled = replace(external, position=(0, 0), source=FULL)
                self.assertEqual(screens.Mirror().command(FULL, [scaled, PANEL]), [])

    def test_already_extended_desktop_is_shrunk_to_the_laptop(self):
        external = replace(HDMI, primary=True, position=(0, 0), source=(3840, 2160))
        for panel in ['eDP1', 'eDP-1-1', 'LVDS-1', 'DSI-1']:
            with self.subTest(panel=panel):
                internal = replace(PANEL, name=panel, primary=False, position=(3840, 0))
                args = screens.Mirror().command((5760, 2160), [external, internal])
                self.assertEqual(args[:2], ['--fb', '1920x1080'])
                self.assertIn(panel, args)
                self.assertIn('HDMI-1', args)
                self.assertIn('--primary', args)
                self.assertNotIn('--off', args)

    def test_desktop_uses_the_active_primary_and_can_restore_an_inactive_panel(self):
        monitor = replace(PANEL, name='DP-1')
        args = screens.Mirror().command(FULL, [HDMI, monitor])
        self.assertIn('HDMI-1', args)
        self.assertNotIn('DP-1', args)
        sleeping = replace(PANEL, primary=False, position=None, source=None)
        args = screens.Mirror().command(FULL, [monitor, sleeping])
        self.assertIn('eDP-1', args)
        self.assertNotIn('--off', args)

    def test_disconnect_also_clears_an_oversized_desktop_after_driver_deactivation(self):
        offline = replace(HDMI, connected=False)
        self.assertEqual(screens.Mirror().command((3840, 1080), [PANEL, offline]),
                         ['--fb', '1920x1080'])

    def test_driver_without_transforms_uses_largest_common_mode_then_restores_original(self):
        mirror = screens.Mirror()
        common = (1024, 768)
        panel = replace(PANEL, modes={(2560, 1440): 70, FULL: 44, common: 55, (800, 600): 60})
        projector = replace(HDMI, modes={(800, 600): 90, common: 91}, can_scale=False)
        args = mirror.command(FULL, [panel, projector])
        self.assertEqual(args[:2], ['--fb', '1024x768'])
        self.assertIn(hex(55), args)
        self.assertIn(hex(91), args)
        self.assertNotIn('--scale-from', args)
        small = replace(panel, source=common)
        live = replace(projector, position=(0, 0), source=common)
        self.assertEqual(mirror.command(common, [small, live]), [])
        args = mirror.command(common, [small, replace(live, connected=False)])
        self.assertEqual(args[:2], ['--fb', '1920x1080'])
        self.assertIn(hex(44), args)
        self.assertEqual(args[-3:], ['--output', 'HDMI-1', '--off'])
        self.assertEqual(mirror.command(FULL, [panel]), [])

    def test_refused_transform_retries_with_real_modes_and_restores_after_unplug(self):
        mirror = screens.Mirror()
        small = (1024, 768)
        panel = replace(PANEL, modes={FULL: 44, small: 55})
        projector = replace(HDMI, modes={small: 91})
        cropped = replace(projector, position=(0, 0), source=small)
        low_panel = replace(panel, source=small)
        with patch.object(screens, 'read_outputs', side_effect=[
                (FULL, [panel, projector]), (FULL, [panel, cropped]), (small, [low_panel, cropped]),
                (small, [low_panel]), (FULL, [panel])]), \
                patch.object(screens, 'apply', side_effect=[False, True, True]) as apply:
            mirror.update(Mock(), probe=True)
            mirror.update(Mock(), probe=True)
        scale, fallback, restore = [call.args[0] for call in apply.call_args_list]
        self.assertIn('--scale-from', scale)
        self.assertEqual(fallback[:2], ['--fb', '1024x768'])
        self.assertNotIn('--scale-from', fallback)
        self.assertEqual(restore[:2], ['--fb', '1920x1080'])
        self.assertIn(hex(44), restore)

    def test_no_shared_mode_only_rolls_back_a_newly_activated_cropped_output(self):
        projector = replace(HDMI, modes={(1024, 768): 91})
        cropped = replace(projector, position=(0, 0), source=(1024, 768))
        with patch.object(screens, 'read_outputs', side_effect=[
                (FULL, [PANEL, projector]), (FULL, [PANEL, cropped]), (FULL, [PANEL, projector])]), \
                patch.object(screens, 'apply', side_effect=[False, True]) as apply:
            screens.Mirror().update(Mock(), probe=True)
        self.assertEqual(apply.call_args.args[0], ['--fb', '1920x1080', '--output', 'HDMI-1', '--off'])
        self.assertEqual(screens.Mirror().command(FULL, [PANEL, replace(projector, can_scale=False)]), [])

    def test_driver_reporting_success_but_ignoring_the_transform_also_uses_common_mode(self):
        small = (1024, 768)
        panel = replace(PANEL, modes={FULL: 44, small: 55})
        projector = replace(HDMI, modes={small: 91})
        cropped = replace(projector, position=(0, 0), source=small)
        with patch.object(screens, 'read_outputs', side_effect=[
                (FULL, [panel, projector]), (FULL, [panel, cropped]), (FULL, [panel, cropped]),
                (small, [replace(panel, source=small), cropped])]), \
                patch.object(screens, 'apply', return_value=True) as apply:
            screens.Mirror().update(Mock(), probe=True)
        self.assertEqual(apply.call_count, 2)
        self.assertEqual(apply.call_args.args[0][:2], ['--fb', '1024x768'])

    def test_missing_data_or_unsafe_geometry_never_blanks_the_last_screen(self):
        stale = replace(HDMI, connected=False, position=(0, 0), source=FULL)
        for outputs in [[], [stale], [PANEL, replace(HDMI, modes={})],
                        [replace(PANEL, source=None), HDMI],
                        [replace(PANEL, source=(3840, 2160)), HDMI],
                        [replace(PANEL, connected=False), replace(HDMI, position=(0, 0), source=FULL)]]:
            with self.subTest(outputs=outputs):
                self.assertEqual(screens.Mirror().command(FULL, outputs), [])

    def test_rejection_and_timeout_do_not_trigger_power_or_panel_commands(self):
        args = screens.Mirror().command(FULL, [PANEL, HDMI])
        for failure in [subprocess.CalledProcessError(1, 'xrandr'),
                        subprocess.TimeoutExpired('xrandr', 5), FileNotFoundError()]:
            with self.subTest(failure=failure), patch.object(screens.subprocess, 'run',
                    side_effect=failure) as run, patch('sys.stderr'):
                self.assertFalse(screens.apply(args))
                run.assert_called_once_with(['xrandr', *args], check=True, timeout=5)

    def test_randr_reads_scale_and_keeps_first_mode_id_per_resolution(self):
        display = Mock()
        root = display.screen.return_value.root
        root.get_geometry.return_value = SimpleNamespace(width=1920, height=1080)
        root.xrandr_get_screen_resources_current.return_value = SimpleNamespace(
            config_timestamp=123, outputs=[88], crtcs=[10], modes=[
                SimpleNamespace(id=mode, width=1280, height=720) for mode in [70, 71]])
        display.xrandr_get_output_info.return_value = SimpleNamespace(
            status=0, connection=0, crtc=10, crtcs=[10], name='HDMI-1', modes=[71, 70])
        display.xrandr_get_crtc_info.return_value = SimpleNamespace(
            status=0, mode=71, x=0, y=0, width=1280, height=720, rotation=1)
        display.xrandr_get_crtc_transform.return_value.current_transform = SimpleNamespace(
            matrix11=98304, matrix12=0, matrix13=0, matrix21=0, matrix22=98304,
            matrix23=0, matrix31=0, matrix32=0, matrix33=65536)
        frame, outputs = screens.read_outputs(display)
        self.assertEqual(frame, FULL)
        self.assertEqual(outputs[0].source, FULL)
        self.assertEqual(outputs[0].modes, {(1280, 720): 71})
        self.assertEqual(screens.Mirror().command(frame, [PANEL, *outputs]), [])
        root.xrandr_get_screen_resources.assert_not_called()


@unittest.skipUnless(importlib.util.find_spec('Xlib'), 'requires python3-xlib')
class WatchTests(unittest.TestCase):
    def test_idle_uses_only_clocks_and_resume_reprobes_without_an_event(self):
        display = Mock()
        display.pending_events.return_value = 0
        with patch.object(screens, 'safety_clock', side_effect=[10, 10, 12, 164]), \
                patch.object(screens.time, 'monotonic', side_effect=[10, 10, 12, 14]), \
                patch.object(screens.time, 'sleep'), \
                patch.object(screens.select, 'select', side_effect=[None, None, StopIteration]), \
                patch.object(screens, 'read_outputs', side_effect=[
                    (FULL, [PANEL]), (FULL, [PANEL, HDMI]),
                    (FULL, [PANEL, replace(HDMI, position=(0, 0), source=FULL)])]) as read, \
                patch.object(screens, 'apply') as apply:
            with self.assertRaises(StopIteration):
                screens.watch(display)
        self.assertEqual([item.kwargs.get('probe', False) for item in read.call_args_list],
                         [True, True, False])
        apply.assert_called_once_with(screens.Mirror().command(FULL, [PANEL, HDMI]))

    def test_loss_before_the_previous_event_is_consumed_reactivates_immediately(self):
        display = Mock()
        display.pending_events.side_effect = [0, 1, 1, 1, 0]
        waiting = (FULL, [PANEL, HDMI])
        mirrored = (FULL, [PANEL, replace(HDMI, position=(0, 0), source=FULL)])
        with patch.object(screens.time, 'sleep'), \
                patch.object(screens.select, 'select', side_effect=StopIteration), \
                patch.object(screens, 'read_outputs', side_effect=[waiting, mirrored] * 2), \
                patch.object(screens, 'apply', return_value=True) as apply:
            with self.assertRaises(StopIteration):
                screens.watch(display)
        self.assertEqual(apply.call_count, 2)

    def test_connector_events_are_reprobed_but_rejection_cannot_feed_back(self):
        display = Mock()
        queued = []
        display.pending_events.side_effect = lambda: len(queued)
        display.next_event.side_effect = queued.pop

        def wait(*_args):
            if read.call_count >= 4:
                raise StopIteration
            queued.extend([1, 2, 3])

        with patch.object(screens.time, 'sleep'), patch.object(screens.select, 'select', wait), \
                patch.object(screens, 'read_outputs', side_effect=[
                    (FULL, [PANEL]), (FULL, [PANEL, HDMI]), (FULL, [PANEL, HDMI]),
                    (FULL, [PANEL])]) as read, patch.object(screens, 'apply', return_value=False) as apply:
            with self.assertRaises(StopIteration):
                screens.watch(display)
        self.assertEqual(display.next_event.call_count, 9)
        self.assertTrue(all(item.kwargs['probe'] for item in read.call_args_list))
        apply.assert_called_once_with(screens.Mirror().command(FULL, [PANEL, HDMI]))

    @unittest.skipUnless(shutil.which('xrandr'), 'requires xrandr')
    def test_real_randr_command_and_no_reapply_on_private_xvfb(self):
        from Xlib import display
        sys.path.insert(0, str(Path(__file__).parent))
        from test_pause_overlay_x11 import _Xvfb

        with _Xvfb():
            conn = display.Display()
            try:
                frame, outputs = screens.read_outputs(conn, probe=True)
                self.assertEqual(len(outputs), 1)
                self.assertEqual(outputs[0].source, frame)
                off = replace(outputs[0], position=None, source=None)
                self.assertTrue(screens.apply(screens.Mirror().command(frame, [off])))
                self.assertEqual(screens.Mirror().command(*screens.read_outputs(conn)), [])
            finally:
                conn.close()


if __name__ == '__main__':
    unittest.main()
