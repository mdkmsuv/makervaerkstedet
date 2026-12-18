"""Handle only the four XF86 audio keys on the pupil's X11 display."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import os
import re
import subprocess

from hardware_status import audio_node


def _adjust(action, blocked):
    """Run off the Tk thread. Never unmute as a side effect of a volume key."""
    mic = action == "mic"
    failure = "Kan ikke ændre mikrofonen" if mic else "Kan ikke ændre lyden"
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if not runtime or runtime != f"/run/user/{os.getuid()}":
        return failure
    if blocked():
        return None
    node = audio_node("@DEFAULT_AUDIO_SOURCE@" if mic else "@DEFAULT_AUDIO_SINK@", runtime)
    if node == "unavailable":
        return "Ingen mikrofon fundet" if mic else "Ingen lydudgang fundet"
    if not node or not node.isdecimal():
        return failure
    commands = {
        "up": ("set-volume", node, "5%+", "--limit", "1.0"),
        "down": ("set-volume", node, "5%-"),
        "mute": ("set-mute", node, "toggle"),
        "mic": ("set-mute", node, "toggle"),
    }

    def wpctl(*args):
        return subprocess.check_output(
            ["/usr/bin/wpctl", *args], env={"LC_ALL": "C", "XDG_RUNTIME_DIR": runtime},
            stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=1, text=True).strip()

    if blocked():
        return None
    try:
        wpctl(*commands[action])
        value = wpctl("get-volume", node)
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return failure
    level = re.fullmatch(r"Volume: ([0-9]+\.[0-9]+)( \[MUTED\])?", value)
    if not level:
        return failure
    percent = round(float(level[1]) * 100)
    if mic:
        if level[2]:
            return "Mikrofon fra"
        return "Mikrofon klar" if percent else "Mikrofon 0 %"
    return f"Lyd fra ({percent} %)" if level[2] else f"Lyd {percent} %"


class AudioKeys:
    def __init__(self, root, *, paused, notify):
        import tkinter as tk
        from Xlib import X, XK, display, error
        from Xlib.keysymdef import xf86
        self.root, self.paused, self.notify = root, paused, notify
        self.connection = display.Display(root.winfo_screen())
        window = self.connection.screen().root
        num = self.connection.keysym_to_keycode(XK.string_to_keysym("Num_Lock"))
        mask = sum(1 << i for i, codes in enumerate(self.connection.get_modifier_mapping())
                   if num and num in codes)
        grabs = []
        for symbol, action in ((xf86.XK_XF86_AudioLowerVolume, "down"),
                               (xf86.XK_XF86_AudioRaiseVolume, "up"),
                               (xf86.XK_XF86_AudioMute, "mute"),
                               (xf86.XK_XF86_AudioMicMute, "mic")):
            code = self.connection.keysym_to_keycode(symbol)
            # Zero means AnyKey to XGrabKey. Also reject alternate symbols
            # that would steal a plain F-key on a different keyboard layout.
            if not code or self.connection.keycode_to_keysym(code, 0) != symbol:
                continue
            for locks in {0, X.LockMask, mask, X.LockMask | mask}:
                conflict = error.CatchError(error.BadAccess)
                window.grab_key(code, locks, False, X.GrabModeAsync, X.GrabModeAsync,
                                onerror=conflict)
                grabs.append((code, action, conflict))
        self.connection.sync()
        self.keys = {code: action for code, action, err in grabs if err.get_error() is None}
        if not self.keys:
            self.connection.close()
            raise RuntimeError("Ingen ledige lydtaster.")
        self.closed = False
        self.released = {}
        self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="audio-keys")
        self.pending = deque()
        self.timer = None
        root.createfilehandler(self.connection.fileno(), tk.READABLE, self._events)
        root.bind("<Destroy>", self._destroyed, add="+")
        self._events()  # sync() may have buffered input before the handler was attached.

    def _blocked(self):
        return self.closed or self.paused()

    def _results(self):
        while self.pending and self.pending[0].done():
            message = self.pending.popleft().result()
            if message and not self._blocked():
                self.notify(message)
        self.timer = self.root.after(30, self._results) if self.pending else None

    def _events(self, *_):
        from Xlib import X
        while self.connection.pending_events():
            event = self.connection.next_event()
            if event.type not in (X.KeyPress, X.KeyRelease) or event.send_event:
                continue
            key = event.detail
            action = self.keys.get(key)
            if not action:
                continue
            if event.type == X.KeyRelease:
                self.released[key] = event.time
                continue
            # End just the active grab now. Waiting for release would also
            # divert ordinary typing while the volume key is held down.
            self.connection.ungrab_keyboard(event.time)
            self.connection.flush()
            # X11 can repeat a held key by emitting a release and a press
            # with the same timestamp. A held mute key must never toggle back.
            repeat = self.released.pop(key, None) == event.time
            if repeat and (action in ("mute", "mic") or self.pending):
                continue
            if not self._blocked() and len(self.pending) < 4:
                self.pending.append(self.worker.submit(_adjust, action, self._blocked))
        if self.pending and self.timer is None:
            self.timer = self.root.after(30, self._results)

    def _destroyed(self, event):
        if event.widget is self.root:
            self.close()

    def close(self):
        if not self.closed:
            self.closed = True
            if self.timer is not None:
                self.root.after_cancel(self.timer)
            self.root.deletefilehandler(self.connection.fileno())
            self.worker.shutdown(wait=False, cancel_futures=True)
            self.connection.close()
