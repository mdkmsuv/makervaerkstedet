#!/usr/bin/env python3
"""Lokal, læsende hardwarestatus. Kør i kiosken for også at måle X11 og PipeWire.

null er en ukendt måling. En registreret udgang eller lydkanal beviser hverken
synligt billede eller lyd. Der åbnes ingen input-, lyd- eller kameraenheder.
"""

import json
import os
from pathlib import Path
import re
import subprocess


_SYS = Path("/sys")
_DRIVERS = {"i915", "xe", "amdgpu", "radeon", "nouveau", "nvidia", "simple-framebuffer",
            "virtio_gpu", "vmwgfx", "qxl", "bochs-drm", "evdi", "udl"}
_CONNECTED = {"connected": True, "disconnected": False}


def _read(path):
    try:
        with path.open(encoding="ascii", errors="replace") as stream:
            return stream.read(4096).strip()
    except OSError:
        return None


def _entries(path):
    try:
        return sorted(path.iterdir())
    except OSError:
        return None


def _query(*args, **env):
    try:
        result = subprocess.run(list(args), env={"LC_ALL": "C", **env}, timeout=2,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, encoding="ascii", errors="replace")
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout.strip() if result.returncode == 0 else None


def _port(name):
    # Kun standardbetegnelser. Et ukendt RandR-navn kan være enhedsspecifikt.
    if re.fullmatch(r"(?:HDMI(?:-[AB])?|DisplayPort|DP|eDP|LVDS|DVI(?:-[ADI])?|VGA|Virtual)"
                    r"-?[0-9]{1,3}(?:-[0-9]{1,3}){0,3}", name):
        return name
    return "other"


def _drm():
    entries = _entries(_SYS / "class/drm")
    if entries is None:
        return None
    cards = []
    for card in entries:
        if not re.fullmatch(r"card[0-9]{1,3}", card.name):
            continue
        info = _read(card / "device/uevent")
        driver = None
        if info is not None:
            driver = next((s[7:] for s in info.splitlines() if s.startswith("DRIVER=")), "unbound")
            if driver not in _DRIVERS and driver != "unbound":
                driver = "other"
        ports = []
        for path in entries:
            if path.name.startswith(card.name + "-"):
                ports.append({
                    "port": _port(path.name[len(card.name) + 1:]),
                    "connected": _CONNECTED.get(_read(path / "status")),
                    "enabled": {"enabled": True, "disabled": False}.get(_read(path / "enabled")),
                })
        cards.append({"card": card.name, "driver": driver, "connectors": ports})
    return cards


def _local_display():
    # Et videresendt display beskriver SSH-klientens skærm.
    return re.fullmatch(r":[0-9]+(?:\.[0-9]+)?", os.environ.get("DISPLAY", "")) is not None


def _x11():
    if not _local_display():
        return None
    env = {key: os.environ[key] for key in ("HOME", "DISPLAY", "XAUTHORITY") if key in os.environ}
    text = _query("/usr/bin/xrandr", "--current", **env)
    if text is None:
        return None
    ports = []
    for line in text.splitlines():
        # Kun den aktuelle geometri på udgangslinjen, aldrig listen over mulige tilstande.
        match = re.match(r"^(\S+) (connected|disconnected|unknown connection)(?: primary)?"
                         r"(?: ([0-9]{1,5}x[0-9]{1,5})[+-][0-9]+[+-][0-9]+)?(?:\s|$)", line)
        if match:
            name, state, mode = match.groups()
            ports.append({"port": _port(name), "connected": _CONNECTED.get(state), "mode": mode})
    return ports


def audio_node(endpoint, runtime):
    # WirePlumber kan vælge en udgangs monitor som standardkilde. Selv den
    # automatiske nødløsning auto_null svarer med en helt normal lydstyrke.
    details = _query("/usr/bin/wpctl", "inspect", endpoint, XDG_RUNTIME_DIR=runtime) or ""
    node = re.match(r"id ([0-9]{1,10}), type PipeWire:Interface:Node\n", details)
    kinds = re.findall(r'^ *\*? *media\.class = "([^"\n]+)"$', details, re.MULTILINE)
    names = re.findall(r'^ *\*? *node\.name = "([^"\n]+)"$', details, re.MULTILINE)
    if not node or len(kinds) != 1 or len(names) != 1:
        return None
    sources = {"Audio/Source", "Audio/Source/Virtual", "Audio/Duplex"}
    sinks = {"Audio/Sink", "Audio/Duplex"}
    if kinds[0] not in sources | sinks:
        return None
    allowed = sources if endpoint == "@DEFAULT_AUDIO_SOURCE@" else sinks
    if names[0] == "auto_null" or kinds[0] not in allowed:
        return "unavailable"
    return node[1]


def _volume(endpoint, runtime):
    node = audio_node(endpoint, runtime)
    if node is None or node == "unavailable":
        return node
    # Spørg den undersøgte kanal, også hvis standardvalget skifter undervejs.
    output = _query("/usr/bin/wpctl", "get-volume", node, XDG_RUNTIME_DIR=runtime)
    match = re.fullmatch(r"Volume: ([0-9]+\.[0-9]+)( \[MUTED\])?", output or "")
    if not match:
        return None
    if match[2]:
        return "muted"
    return "zero" if float(match[1]) == 0 else "available"


def _audio():
    devices = _entries(_SYS / "class/sound")

    def pcm(suffix):
        if devices is None:
            return None
        return sum(bool(re.fullmatch(r"pcmC[0-9]+D[0-9]+" + suffix, p.name)) for p in devices)

    audio = {"capture_pcm": pcm("c"), "playback_pcm": pcm("p"),
             "default_source": None, "default_sink": None}
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    # En systemd-socket kan være klar, selv når ingen lydtjeneste kører.
    if (_local_display() and runtime and runtime == f"/run/user/{os.getuid()}" and
            _query("/usr/bin/systemctl", "--user", "is-active", "pipewire.service",
                   XDG_RUNTIME_DIR=runtime) == "active"):
        audio["default_source"] = _volume("@DEFAULT_AUDIO_SOURCE@", runtime)
        audio["default_sink"] = _volume("@DEFAULT_AUDIO_SINK@", runtime)
    return audio


def _events():
    entries = _entries(_SYS / "class/input")
    if entries is None:
        return None
    return [p for p in entries if re.fullmatch(r"event[0-9]+", p.name)]


def _input():
    kinds = ("mouse", "keyboard", "touchpad", "touchscreen", "tablet")
    properties = ["ID_INPUT_" + key.upper() for key in kinds]
    flags = "--property=ID_INPUT," + ",".join(properties)

    def ids(events):
        if not events:
            return []
        raw = _query("/usr/bin/udevadm", "info", "--query=property", flags, *map(str, events))
        lines = (raw or "").splitlines()
        return lines if lines.count("ID_INPUT=1") == len(events) else None

    events = _events()
    all_ids = ids(events) if events is not None else None
    counts = {key: all_ids.count(prop + "=1") if all_ids is not None else None
              for key, prop in zip(kinds, properties)}
    # BUS_USB er 0003. En intern TrackPoint kan også have ID_INPUT_MOUSE.
    buses = {p: _read(p / "device/id/bustype") for p in events or []}
    usb = None
    if all_ids is not None and all(re.fullmatch(r"[a-f0-9]{4}", bus or "") for bus in buses.values()):
        usb = ids([p for p, bus in buses.items() if bus == "0003"])
    counts["usb_mouse"] = usb.count("ID_INPUT_MOUSE=1") if usb is not None else None
    return counts


def _usb_interfaces():
    # Tæl grænseflader, ikke fysiske produkter. Et headset kan også have HID-knapper.
    kinds = {"01": "audio", "03": "hid", "07": "printer", "08": "storage", "0e": "video"}
    entries = _entries(_SYS / "bus/usb/devices")
    if entries is None:
        return None
    counts = dict.fromkeys(kinds.values(), 0)
    for path in entries:
        kind = kinds.get(_read(path / "bInterfaceClass"))
        if kind:
            counts[kind] += 1
    return counts


def _lid_action(key):
    value = _query("/usr/bin/busctl", "--system", "--auto-start=no", "call",
                   "org.freedesktop.login1", "/org/freedesktop/login1",
                   "org.freedesktop.DBus.Properties", "Get", "ss",
                   "org.freedesktop.login1.Manager", key)
    match = re.fullmatch(r'v s "(ignore|suspend|hibernate|hybrid-sleep|suspend-then-hibernate|'
                         r'poweroff|reboot|halt|lock|sleep)"', value or "")
    return match[1] if match else None


def _power():
    events = _events()
    switches = [_read(path / "device/capabilities/sw") for path in events or []]
    # SW_LID er bit nul i sidste ord, også på maskiner uden ACPI.
    valid = [s for s in switches if re.fullmatch(r"[a-f0-9]+(?: [a-f0-9]+)*", s or "")]
    lid = any(int(s[-1], 16) & 1 for s in valid)
    if not lid and (events is None or len(valid) != len(switches)):
        lid = None
    states = _read(_SYS / "power/state")
    selected = re.search(r"\[(s2idle|shallow|deep)\]", _read(_SYS / "power/mem_sleep") or "")
    return {"lid_switch": lid, "mem": "mem" in states.split() if states is not None else None,
            "mem_sleep": selected[1] if selected else None,
            "lid_action": _lid_action("HandleLidSwitch"),
            "lid_action_on_ac": _lid_action("HandleLidSwitchExternalPower"),
            "lid_action_docked": _lid_action("HandleLidSwitchDocked")}


def report():
    return {"drm": _drm(), "x11": _x11(), "audio": _audio(), "input": _input(),
            "usb_interfaces": _usb_interfaces(), "power": _power()}


if __name__ == "__main__":
    print(json.dumps(report(), indent=2))
