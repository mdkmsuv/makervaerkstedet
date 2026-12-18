"""Use a private X server and substitute all audio operations in this suite."""
import os
from pathlib import Path
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

FILES = Path(__file__).parents[1] / "ansible/roles/kiosk/files"
sys.path.insert(0, str(FILES))
import audio_keys as audio


class AudioCommands(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, XDG_RUNTIME_DIR="/run/user/14005"))
        self.enterContext(patch.object(os, "getuid", create=True, return_value=14005))
        self.node = self.enterContext(patch.object(audio, "audio_node", return_value="42"))
        self.wp = self.enterContext(patch.object(subprocess, "check_output"))

    def test_change_only_the_inspected_endpoint_and_report_actual_state(self):
        for action, command, reading, message in (
            ("up", ["set-volume", "42", "5%+", "--limit", "1.0"], "1.00", "Lyd 100 %"),
            ("down", ["set-volume", "42", "5%-"], "0.65 [MUTED]", "Lyd fra (65 %)"),
            ("mute", ["set-mute", "42", "toggle"], "0.65", "Lyd 65 %"),
            ("mic", ["set-mute", "42", "toggle"], "0.50 [MUTED]", "Mikrofon fra"),
            ("mic", ["set-mute", "42", "toggle"], "0.50", "Mikrofon klar"),
            ("mic", ["set-mute", "42", "toggle"], "0.00", "Mikrofon 0 %"),
        ):
            with self.subTest(action=action, reading=reading):
                self.wp.reset_mock()
                self.wp.side_effect = ["", "Volume: " + reading + "\n"]
                self.assertEqual(audio._adjust(action, lambda: False), message)
                self.node.assert_called_with(
                    "@DEFAULT_AUDIO_SOURCE@" if action == "mic" else "@DEFAULT_AUDIO_SINK@",
                    "/run/user/14005")
                self.assertEqual([c.args[0] for c in self.wp.call_args_list], [
                    ["/usr/bin/wpctl", *command], ["/usr/bin/wpctl", "get-volume", "42"]])
                self.assertEqual(self.wp.call_args.kwargs["env"],
                                 {"LC_ALL": "C", "XDG_RUNTIME_DIR": "/run/user/14005"})

    def test_no_control_without_a_local_session_or_a_valid_device(self):
        with patch.dict(os.environ, XDG_RUNTIME_DIR="/run/user/999"):
            self.assertEqual(audio._adjust("up", lambda: False), "Kan ikke ændre lyden")
        self.node.assert_not_called()
        for device, action, result in (
            (None, "mic", "Kan ikke ændre mikrofonen"),
            ("unavailable", "mic", "Ingen mikrofon fundet"),
            ("unavailable", "mute", "Ingen lydudgang fundet"),
            ("invalid", "up", "Kan ikke ændre lyden"),
        ):
            self.node.return_value = device
            self.assertEqual(audio._adjust(action, lambda: False), result)
        self.wp.assert_not_called()

    def test_pause_between_inspection_and_change_prevents_unmuting(self):
        states = iter((False, True))
        self.assertIsNone(audio._adjust("mic", lambda: next(states)))
        self.node.assert_called_once()
        self.wp.assert_not_called()

    def test_disconnected_device_or_missing_command_never_retries_a_toggle(self):
        for failure in (FileNotFoundError(), subprocess.TimeoutExpired("wpctl", 1),
                        subprocess.CalledProcessError(1, ["wpctl"])):
            self.wp.reset_mock()
            self.wp.side_effect = failure
            self.assertEqual(audio._adjust("mic", lambda: False), "Kan ikke ændre mikrofonen")
            self.wp.assert_called_once()


@unittest.skipUnless(sys.platform == "linux", "Private Xvfb test requires Linux")
class PhysicalKeys(unittest.TestCase):
    def test_only_media_keys_while_another_window_has_focus(self):
        # Tk retains display state. Keep this disposable display in its own process.
        if not os.environ.get("MKV_AUDIO_KEY_TEST"):
            subprocess.run([sys.executable, "-B", __file__, self.__class__.__name__],
                           env={**os.environ, "MKV_AUDIO_KEY_TEST": "1"}, check=True, timeout=25)
            return
        import tkinter as tk
        from Xlib import X, XK, display
        from Xlib.ext import xtest
        from Xlib.keysymdef import xf86
        from test_pause_overlay_x11 import _Xvfb
        server = self.enterContext(_Xvfb())
        display_client = display.Display(server.display)
        self.addCleanup(display_client.close)
        root = tk.Tk()
        self.addCleanup(root.destroy)
        root.withdraw()
        screen = display_client.screen()
        window = screen.root.create_window(0, 0, 240, 160, 0, screen.root_depth,
                                           event_mask=X.KeyPressMask)
        window.map()
        window.set_input_focus(X.RevertToParent, X.CurrentTime)
        code = display_client.keysym_to_keycode
        # A conflicting shortcut remains with its existing owner.
        owned = code(xf86.XK_XF86_AudioMute)
        self.assertNotEqual(owned, 0)
        screen.root.grab_key(owned, X.AnyModifier, False, X.GrabModeAsync, X.GrabModeAsync)
        display_client.sync()
        calls, messages = [], []
        paused = False

        def fake_action(action, _blocked):
            calls.append(action)
            return action

        def pump(seconds):
            until = time.monotonic() + seconds
            while time.monotonic() < until:
                root.update()
                time.sleep(0.005)

        def press(symbol, hold=0):
            key = code(symbol)
            self.assertNotEqual(key, 0)
            xtest.fake_input(display_client, X.KeyPress, key)
            display_client.sync()
            if hold:
                pump(hold)
            xtest.fake_input(display_client, X.KeyRelease, key)
            display_client.sync()
            pump(0.12)

        with patch.object(audio, "_adjust", side_effect=fake_action):
            keys = audio.AudioKeys(root, paused=lambda: paused, notify=messages.append)
            self.assertNotIn(owned, keys.keys)
            self.assertNotIn(0, keys.keys)
            self.assertIsNone(keys.timer)
            press(XK.string_to_keysym("k"))
            press(xf86.XK_XF86_AudioMute)
            self.assertEqual(calls, [])
            events = [display_client.next_event() for _ in range(display_client.pending_events())]
            self.assertTrue(any(e.type == X.KeyPress and e.detail == code(XK.string_to_keysym("k"))
                                for e in events))
            # While a volume key is held, regular typing must still reach
            # the focused workshop. Force autorepeat on the synthetic mic key.
            up = code(xf86.XK_XF86_AudioRaiseVolume)
            self.assertNotEqual(up, 0)
            xtest.fake_input(display_client, X.KeyPress, up)
            display_client.sync()
            pump(0.1)
            press(XK.string_to_keysym("k"))
            xtest.fake_input(display_client, X.KeyRelease, up)
            display_client.sync()
            events = [display_client.next_event() for _ in range(display_client.pending_events())]
            self.assertTrue(any(e.type == X.KeyPress and e.detail == code(XK.string_to_keysym("k"))
                                for e in events))
            press(xf86.XK_XF86_AudioLowerVolume)
            display_client.change_keyboard_control(key=code(xf86.XK_XF86_AudioMicMute),
                                                   auto_repeat_mode=X.AutoRepeatModeOn)
            press(xf86.XK_XF86_AudioMicMute, hold=1.1)
            paused = True
            press(xf86.XK_XF86_AudioMicMute)
            self.assertEqual(calls, ["up", "down", "mic"])
            self.assertEqual(messages, calls)
            self.assertIsNone(keys.timer)
            keys.close()
            paused = False
            press(xf86.XK_XF86_AudioMicMute)
            self.assertEqual(calls, ["up", "down", "mic"])


if __name__ == "__main__":
    unittest.main()
