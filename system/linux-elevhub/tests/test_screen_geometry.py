"""Use a private X server. Tk's initial width can outlive a projector change."""
from contextlib import ExitStack
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch


@unittest.skipUnless(sys.platform.startswith("linux") and shutil.which("Xvfb"),
                     "requires private Xvfb")
class ScreenGeometry(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from test_pause_overlay_x11 import _Xvfb
        cls.server = cls.enterClassContext(_Xvfb.tk_session())

    def test_pause_discards_unconfirmed_restart_before_student_chooses_power_off(self):
        import elevbjaelke
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            stack.enter_context(patch("workshop_launcher.attach"))
            stack.enter_context(patch("admin_shortcuts.GlobalShortcut"))
            stack.enter_context(patch.object(elevbjaelke.Bjaelke, "meld"))
            stack.enter_context(patch("power_controls.read_status", return_value=None))
            dispatch = stack.enter_context(patch("power_controls.request_power"))
            bar = elevbjaelke.Bjaelke({"computer_visning": "Test"}, config_path=Path(tmp)/"kiosk.json")
            stack.callback(self.server.close_toolbar, bar.rod)
            overlay = bar.pause_overlay
            overlay._safety = Mock()
            overlay._safety.arm.side_effect = lambda _key, deadline: deadline
            bar.rod.update()
            bar.power.ask("reboot")
            self.assertIsNotNone(bar.power.dialog)
            overlay.update_pause({"version": 1, "paused": True, "remaining": 60, "until": 100})
            bar.rod.update()
            self.assertIsNone(bar.power.dialog)
            self.assertEqual(overlay.window.grab_status(), "global")
            overlay.update_pause({"version": 2, "paused": False})
            bar.power.ask("poweroff")
            self.assertEqual(bar.power.dialog.title(), "Sluk computeren")
            bar.power.cancel(restore_focus=False)
            dispatch.assert_not_called()

    def test_toolbar_and_subscribers_follow_screen_size_without_stealing_focus(self):
        import elevbjaelke
        from screen_geometry import screen_size, watch_screen
        from Xlib import X, display
        from Xlib.protocol import event

        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            stack.enter_context(patch("workshop_launcher.attach"))
            stack.enter_context(patch("admin_shortcuts.GlobalShortcut"))
            stack.enter_context(patch.object(elevbjaelke.Bjaelke, "meld"))
            bar = elevbjaelke.Bjaelke({"computer_visning": "Test"}, config_path=Path(tmp)/"kiosk.json")
            host = bar.rod
            stack.callback(self.server.close_toolbar, host)
            host.update()
            connection = display.Display()
            stack.callback(connection.close)
            root = connection.screen().root
            sizes = []
            watch_screen(host, lambda width, height: sizes.append((width, height)))
            original = screen_size(host)
            self.assertEqual(host.winfo_width(), original[0])

            def notify(width, height):
                root.send_event(event.ConfigureNotify(
                    event=root, window=root, above_sibling=X.NONE, x=0, y=0,
                    width=width, height=height, border_width=0, override=0),
                    event_mask=X.StructureNotifyMask)
                connection.sync()
                host.update()

            focus = connection.get_input_focus().focus
            notify(1024, 768)
            notify(1024, 768)
            self.assertEqual(screen_size(host), (1024, 768))
            self.assertEqual(host.winfo_width(), 1024)
            notify(*original)
            self.assertEqual(sizes, [(1024, 768), original])
            self.assertEqual(host.winfo_width(), original[0])
            self.assertEqual(connection.get_input_focus().focus, focus)
