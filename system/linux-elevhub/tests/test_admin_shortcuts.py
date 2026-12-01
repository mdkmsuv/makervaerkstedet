"""Native admin shortcuts on a private X server; never switch a real console."""
import os
import json
import importlib.util
from functools import wraps
from pathlib import Path
import sys
import subprocess
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

FILES = Path(__file__).parents[1] / 'ansible/roles/kiosk/files'
sys.path.insert(0, str(FILES))
from admin_shortcuts import GlobalShortcut


def private_x_session(test):
    # Tk keeps display state after destroy(). Each disposable X server needs
    # its own interpreter, also when a test runner imports several suites.
    @wraps(test)
    def run(case):
        if os.environ.get('ELEVHUB_TOOLBAR_PROBE') == test.__name__:
            return test(case)
        subprocess.run([sys.executable, __file__, test.__qualname__],
                       env={**os.environ, 'ELEVHUB_TOOLBAR_PROBE': test.__name__}, check=True)
    return run


class ShortcutTests(unittest.TestCase):
    @private_x_session
    def test_authenticated_admin_gui_b_exits_from_another_app_focus(self):
        from Xlib import X, XK, display
        from Xlib.ext import xtest
        from test_pause_overlay_x11 import _Xvfb
        source = FILES.parents[1] / 'adminkonto/files/elevhub-local-update-gui.py'
        spec = importlib.util.spec_from_file_location('admin_gui_shortcut_probe', source)
        gui = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(gui)
        with _Xvfb() as server, patch.dict(os.environ, {'DISPLAY': server.display}):
            connection = display.Display(server.display)
            original_tk = gui.tk.Tk
            ended = []
            def create_root():
                root = original_tk()
                root.bind('<Destroy>', lambda event: ended.append(True) if event.widget is root else None)
                def press_return():
                    other = connection.screen().root.create_window(0, 0, 400, 300, 0,
                        connection.screen().root_depth, event_mask=X.KeyPressMask)
                    other.map()
                    other.set_input_focus(X.RevertToParent, X.CurrentTime)
                    connection.sync()
                    codes = [connection.keysym_to_keycode(XK.string_to_keysym(k))
                             for k in ('Control_L', 'Alt_L', 'b')]
                    for code in codes:
                        xtest.fake_input(connection, X.KeyPress, code)
                    for code in reversed(codes):
                        xtest.fake_input(connection, X.KeyRelease, code)
                    connection.sync()
                root.after(300, press_return)
                root.after(3000, root.quit)
                return root
            try:
                with patch.object(gui.tk, 'Tk', side_effect=create_root), \
                        patch.object(gui.subprocess, 'run', return_value=subprocess.CompletedProcess(
                            [], 0, '{"installed_version":"test","available":null}', '')):
                    gui.main()
                self.assertEqual(ended, [True], 'Ctrl+Alt+B must finish the authenticated graphical session')
            finally:
                connection.close()

    @private_x_session
    def test_rendered_toolbar_hides_admin_and_both_global_shortcuts_use_existing_actions(self):
        import tkinter as tk
        import elevbjaelke
        from Xlib import X, XK, display
        from Xlib.ext import xtest
        from test_pause_overlay_x11 import _Xvfb
        with _Xvfb() as server, tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'kiosk.json'
            config.write_text(json.dumps({'computer_visning': 'Testcomputer'}))
            config.with_name('admin-login.json').write_text('{"username":"makeradmin"}')
            with patch.dict(os.environ, {'DISPLAY': server.display}), \
                    patch('workshop_launcher.attach'), patch.multiple(elevbjaelke.Bjaelke,
                        meld=Mock(), tjek_usb=Mock(), tjek_batteri=Mock(), tjek_opdatering=Mock(),
                        tjek_vinduer=Mock(), tjek_tema=Mock(), til_start=Mock(), admin_login=Mock()):
                toolbar = elevbjaelke.Bjaelke({'computer_visning': 'Testcomputer'}, config_path=config)
                connection = display.Display(server.display)
                try:
                    toolbar.rod.update()
                    buttons = []
                    def collect(widget):
                        if widget.winfo_class() in ('Button', 'TButton'):
                            buttons.append(widget.cget('text'))
                        for child in widget.winfo_children():
                            collect(child)
                    collect(toolbar.rod)
                    self.assertNotIn('Admin', buttons)
                    self.assertIn('  Til start', buttons)
                    if os.environ.get('ELEVHUB_SHORTCUT_RENDER'):
                        from PIL import ImageGrab
                        target = Path(os.environ['ELEVHUB_SHORTCUT_RENDER'])
                        target.parent.mkdir(parents=True, exist_ok=True)
                        ImageGrab.grab(xdisplay=server.display).save(target)
                    other = connection.screen().root.create_window(0, 100, 400, 300, 0,
                        connection.screen().root_depth, event_mask=X.KeyPressMask)
                    other.map()
                    other.set_input_focus(X.RevertToParent, X.CurrentTime)
                    connection.sync()
                    for key, action in (('a', toolbar.admin_login), ('b', toolbar.til_start)):
                        codes = [connection.keysym_to_keycode(XK.string_to_keysym(k))
                                 for k in ('Control_L', 'Alt_L', key)]
                        for code in codes:
                            xtest.fake_input(connection, X.KeyPress, code)
                        for code in reversed(codes):
                            xtest.fake_input(connection, X.KeyRelease, code)
                        connection.sync()
                        end = time.monotonic() + .15
                        while time.monotonic() < end:
                            toolbar.rod.update()
                            time.sleep(.005)
                        action.assert_called_once()
                finally:
                    toolbar.rod.destroy()
                    connection.close()

    def test_admin_entry_uses_existing_pause_and_busy_guards(self):
        import elevbjaelke
        toolbar = Mock()
        toolbar.pause_overlay.paused = True
        toolbar.admin_login_busy = False
        with patch.object(elevbjaelke.threading, 'Thread') as thread:
            elevbjaelke.Bjaelke.admin_login(toolbar)
            thread.assert_not_called()
            toolbar.pause_overlay.paused = False
            toolbar.admin_login_busy = True
            elevbjaelke.Bjaelke.admin_login(toolbar)
            thread.assert_not_called()

    @private_x_session
    def test_grabs_from_another_app_and_suppresses_repeat_with_locks(self):
        import tkinter as tk
        from Xlib import X, XK, display
        from Xlib.ext import xtest
        from test_pause_overlay_x11 import _Xvfb
        with _Xvfb() as server:
            old = os.environ.get('DISPLAY')
            os.environ['DISPLAY'] = server.display
            root = tk.Tk()
            connection = display.Display(server.display)
            try:
                calls = []
                shortcut = GlobalShortcut(root, 'a', lambda: calls.append('admin'))
                root.update()
                screen = connection.screen()
                other = screen.root.create_window(0, 0, 400, 300, 0, screen.root_depth,
                                                   event_mask=X.KeyPressMask)
                other.set_wm_class('workshop', 'Workshop')
                other.map()
                other.set_input_focus(X.RevertToParent, X.CurrentTime)
                connection.sync()
                def pump(seconds=.12):
                    end = time.monotonic() + seconds
                    while time.monotonic() < end:
                        root.update()
                        time.sleep(.005)
                codes = [connection.keysym_to_keycode(XK.string_to_keysym(k))
                         for k in ('Control_L', 'Alt_L', 'a')]
                for code in codes:
                    xtest.fake_input(connection, X.KeyPress, code)
                connection.sync()
                pump()
                self.assertEqual(calls, ['admin'])
                pump(.8)
                self.assertEqual(calls, ['admin'], 'Holding the key must not reopen login')
                # Traditional X autorepeat is release+press with identical time.
                for _ in range(4):
                    xtest.fake_input(connection, X.KeyRelease, codes[-1])
                    xtest.fake_input(connection, X.KeyPress, codes[-1])
                connection.sync()
                pump()
                self.assertEqual(calls, ['admin'])
                for code in reversed(codes):
                    xtest.fake_input(connection, X.KeyRelease, code)
                connection.sync()
                pump()
                for code in codes:
                    xtest.fake_input(connection, X.KeyPress, code)
                for code in reversed(codes):
                    xtest.fake_input(connection, X.KeyRelease, code)
                connection.sync()
                pump()
                self.assertEqual(calls, ['admin', 'admin'])
                shortcut.close()
                # Caps Lock must not disable the separate admin desktop key.
                caps = connection.keysym_to_keycode(XK.string_to_keysym('Caps_Lock'))
                xtest.fake_input(connection, X.KeyPress, caps)
                xtest.fake_input(connection, X.KeyRelease, caps)
                shortcut = GlobalShortcut(root, 'b', lambda: calls.append('return'))
                codes[-1] = connection.keysym_to_keycode(XK.string_to_keysym('b'))
                for code in codes:
                    xtest.fake_input(connection, X.KeyPress, code)
                for code in reversed(codes):
                    xtest.fake_input(connection, X.KeyRelease, code)
                connection.sync()
                pump()
                self.assertEqual(calls[-1], 'return')
                shortcut.close()
            finally:
                connection.close()
                root.destroy()
                if old is None:
                    os.environ.pop('DISPLAY', None)
                else:
                    os.environ['DISPLAY'] = old


if __name__ == '__main__':
    unittest.main()
