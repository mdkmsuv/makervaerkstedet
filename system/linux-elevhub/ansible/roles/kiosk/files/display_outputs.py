#!/usr/bin/env python3
"""Mirror the kiosk's X11 desktop on hotplug, including across suspend."""
from __future__ import annotations

from dataclasses import dataclass
import re
import select
import subprocess
import sys
import time

from pause_safety import safety_clock


Size = tuple[int, int]


@dataclass(frozen=True)
class Output:
    name: str
    connected: bool
    primary: bool
    modes: dict[Size, int]  # First advertised RandR mode ID per resolution.
    position: Size | None = None
    source: Size | None = None  # Framebuffer area sampled after scaling.
    can_scale: bool = True

    @property
    def internal(self):
        return bool(re.fullmatch(r'(?:eDP|LVDS|DSI)[-0-9]*', self.name, re.I))


def read_outputs(display, *, probe=False):
    """Use cached RandR state for periodic checks on an idle machine."""
    root = display.screen().root
    resources = (root.xrandr_get_screen_resources() if probe
                 else root.xrandr_get_screen_resources_current())
    sizes = {m.id: (m.width, m.height) for m in resources.modes}
    transforms = {c: display.xrandr_get_crtc_transform(c) for c in resources.crtcs}
    primary = root.xrandr_get_output_primary().output
    outputs = []
    for xid in resources.outputs:
        info = display.xrandr_get_output_info(xid, resources.config_timestamp)
        if info.status or (info.crtc and info.crtc not in transforms):
            raise RuntimeError('output changed during query')
        if info.connection not in (0, 1):  # Unknown connection.
            continue
        modes = {}
        for mode in info.modes:
            if mode in sizes:
                modes.setdefault(sizes[mode], mode)
        position = source = None
        if info.crtc:
            crtc = display.xrandr_get_crtc_info(info.crtc, resources.config_timestamp)
            if crtc.status:
                raise RuntimeError('controller changed during query')
            if crtc.mode:
                position = (crtc.x, crtc.y)
                matrix = transforms[info.crtc].current_transform
                # RandR uses 16.16 fixed-point scale factors.
                if (crtc.rotation == 1 and not (matrix.matrix12 or matrix.matrix13
                        or matrix.matrix21 or matrix.matrix23 or matrix.matrix31 or matrix.matrix32)
                        and matrix.matrix33 == 65536):
                    source = (round(crtc.width * matrix.matrix11 / 65536),
                              round(crtc.height * matrix.matrix22 / 65536))
        can_scale = any(transforms[c].has_transforms for c in info.crtcs if c in transforms)
        outputs.append(Output(info.name, info.connection == 0, xid == primary,
                              modes, position, source, can_scale))
    geometry = root.get_geometry()
    return (geometry.width, geometry.height), outputs


class Mirror:
    """Keep the original panel mode until an attached device needs a common mode."""

    def __init__(self):
        self.original = {}
        self.no_scale = set()
        self.rollback = set()
        self.rejected = None

    def command(self, frame: Size, outputs: list[Output]) -> list[str]:
        self.scaling = set()
        active = [o for o in outputs if o.connected and o.position is not None]
        available = [o for o in outputs if o.connected and o.modes]
        connected = {o.name for o in outputs if o.connected}
        self.no_scale.intersection_update(connected)
        self.rollback.intersection_update(connected)
        if not available:
            return []
        anchor = max(active or available, key=lambda o: (o.internal, o.primary))
        current = anchor.source if active else frame
        if not current or not (0 < current[0] <= frame[0] and 0 < current[1] <= frame[1]):
            return []

        # A driver without transforms (or one that refused a transform) needs
        # a real mode shared by the panel and all unscalable outputs.
        original = self.original.get(anchor.name, current)
        if original == current:
            self.original.pop(anchor.name, None)
        fixed = [o for o in available if not o.can_scale or o.name in self.no_scale]
        canvas = current
        if original in anchor.modes:
            common = set(anchor.modes).intersection(*(o.modes for o in fixed))
            fitting = [s for s in common if s[0] <= original[0] and s[1] <= original[1]]
            canvas = max(fitting, key=lambda s: (s[0] * s[1], s), default=original)
            if canvas != original:
                self.original[anchor.name] = original

        size = f'{canvas[0]}x{canvas[1]}'
        changes = []
        for output in outputs:
            incompatible = output in fixed and canvas not in output.modes
            if not output.connected or incompatible:
                # Never turn off a live panel. A failed scale can leave a
                # previously dark connector showing only a cropped corner.
                if (active and output is not anchor and not output.internal
                        and output.position is not None
                        and (not output.connected or output.name in self.rollback)):
                    changes.extend(['--output', output.name, '--off'])
                continue
            if output.position == (0, 0) and output.source == canvas:
                continue
            if output is anchor and active and canvas == current:
                changes.extend(['--output', anchor.name, '--pos', '0x0'])
                continue
            if not output.modes:
                continue
            mode = output.modes.get(canvas, next(iter(output.modes.values())))
            changes.extend(['--output', output.name, '--mode', hex(mode), '--pos', '0x0'])
            if canvas in output.modes:
                changes.extend(['--transform', 'none'])
            else:
                changes.extend(['--scale-from', size])
                self.scaling.add(output.name)
        if not changes and canvas == frame:
            return []
        if not anchor.primary:
            changes.extend(['--output', anchor.name, '--primary'])
        return ['--fb', size, *changes]

    def _try(self, display, args):
        # A working mirror can be lost again before its own event arrives.
        # Suppress only failed or silently ignored requests.
        if not args or (apply(args) and self.command(*read_outputs(display)) != args):
            self.rejected = None
            return True
        self.rejected = args
        return False

    def update(self, display, *, probe):
        frame, outputs = read_outputs(display, probe=probe)
        args = self.command(frame, outputs)
        if args == self.rejected:
            return
        scaling = self.scaling
        if not self._try(display, args) and scaling:
            self.no_scale.update(scaling)
            self.rollback.update(o.name for o in outputs
                                 if o.name in scaling and o.position is None)
            self._try(display, self.command(*read_outputs(display)))


def apply(args):
    try:
        subprocess.run(['xrandr', *args], check=True, timeout=5)
        return True
    except (OSError, subprocess.SubprocessError) as exc:
        print(f'Elevhub: xrandr failed: {exc}', file=sys.stderr)
        return False


def watch(display):
    from Xlib import error
    from Xlib.ext import randr

    root = display.screen().root
    root.xrandr_select_input(randr.RROutputChangeNotifyMask | randr.RRCrtcChangeNotifyMask
                             | randr.RRScreenChangeNotifyMask)
    display.flush()
    last_sleep = safety_clock() - time.monotonic()
    next_check = 0
    mirror = Mirror()
    while True:
        now = time.monotonic()
        slept = safety_clock() - now
        resumed = slept - last_sleep > 0.5
        last_sleep = slept
        changed = bool(display.pending_events())
        if changed or resumed or now >= next_check:
            if changed or resumed:
                time.sleep(0.25)  # Let the connector and its mode list settle.
                for _ in range(display.pending_events()):
                    display.next_event()
            if resumed or now >= next_check:
                mirror.rejected = None
            try:
                # Cached state can still say disconnected at the first event.
                probe = changed or resumed or next_check == 0
                mirror.update(display, probe=probe)
            except (RuntimeError, error.XError):
                next_check = now + 2
            else:
                if now >= next_check or resumed:
                    next_check = now + 30
        # A suspend can lose RandR events. Check only the clocks while idle.
        if not display.pending_events():
            select.select([display], [], [], 2)


if __name__ == '__main__':
    from Xlib import display, error

    try:
        watch(display.Display())
    except (error.ConnectionClosedError, error.DisplayConnectionError):
        pass  # The X11 session has ended.
