"""Share the live X11 desktop size across the Tk toolbar and classroom pause."""


class _Screen:
    def __init__(self, host):
        self.size = host.winfo_screenwidth(), host.winfo_screenheight()
        self.callbacks = []
        if not hasattr(host, "createfilehandler"):
            return
        import tkinter as tk
        try:
            from Xlib import X, display, error
        except ImportError:
            return  # Keep the initial Tk size on a partially upgraded system.
        try:
            connection = display.Display(host.winfo_screen())
        except (OSError, error.DisplayError, error.ConnectionClosedError):
            return
        self.host, self.connection = host, connection
        root = connection.screen().root
        root.change_attributes(event_mask=X.StructureNotifyMask)
        geometry = root.get_geometry()
        self.size = geometry.width, geometry.height
        # get_geometry can already have buffered events on the Xlib connection.
        self._changed()
        host.createfilehandler(connection.fileno(), tk.READABLE, self._changed)
        host.bind("<Destroy>", self._close, add="+")

    def _changed(self, *_):
        from Xlib import X
        size = self.size
        while self.connection.pending_events():
            event = self.connection.next_event()
            if event.type == X.ConfigureNotify and event.width and event.height:
                size = event.width, event.height
        if size != self.size:
            self.size = size
            for callback in self.callbacks:
                callback(*size)

    def _close(self, event):
        if event.widget is self.host:
            self.host.deletefilehandler(self.connection.fileno())
            self.connection.close()
            self.callbacks.clear()
            self.host = None


def _screen(host):
    if not hasattr(host, "_elevhub_screen"):
        host._elevhub_screen = _Screen(host)
    return host._elevhub_screen


def screen_size(host):
    return _screen(host).size


def watch_screen(host, callback):
    _screen(host).callbacks.append(callback)
