"""Syntetisk sysfs og simulerede læsekald. Kræver hverken Linux eller en session."""

import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


_FILE = Path(__file__).parents[1] / "ansible/roles/kiosk/files/hardware_status.py"
_SPEC = importlib.util.spec_from_file_location("hardware_status", _FILE)
hw = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(hw)
_PRIVATE = "fiktiv-lokal-enhed-928475"


class HardwareStatusTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.sys = Path(temp.name)
        self.start(patch.object(hw, "_SYS", self.sys))
        self.start(patch.dict(hw.os.environ, {}, clear=True))
        self.run = self.start(patch.object(hw.subprocess, "run", side_effect=FileNotFoundError))

    def start(self, patcher):
        self.addCleanup(patcher.stop)
        return patcher.start()

    def write(self, name, value):
        file = self.sys / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(value + "\n", encoding="utf-8")

    def test_driver_connected_and_active_are_independent(self):
        self.write("class/drm/card1/device/uevent", "DRIVER=i915\nPCI_SLOT_NAME=" + _PRIVATE)
        for port, state, enabled in (("HDMI-A-1", "connected", "disabled"),
                                     ("eDP-1", "connected", "enabled"),
                                     ("DP-1", "disconnected", "disabled")):
            self.write(f"class/drm/card1-{port}/status", state)
            self.write(f"class/drm/card1-{port}/enabled", enabled)
        hw.os.environ["DISPLAY"] = ":0"
        self.run.side_effect = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0,
            "eDP-1 connected primary 1920x1080+0+0 (normal)\n"
            "HDMI-1 connected (normal)\n   1920x1080  60.00 +\nDP-1 disconnected\n")
        status = hw.report()
        self.assertEqual(status["drm"][0]["driver"], "i915")
        self.assertIn({"port": "HDMI-A-1", "connected": True, "enabled": False},
                      status["drm"][0]["connectors"])
        self.assertEqual(status["x11"], [
            {"port": "eDP-1", "connected": True, "mode": "1920x1080"},
            {"port": "HDMI-1", "connected": True, "mode": None},
            {"port": "DP-1", "connected": False, "mode": None},
        ])
        self.assertNotIn(_PRIVATE, json.dumps(status))

    def test_ssh_does_not_read_forwarded_session_or_confuse_unknown_with_absent(self):
        hw.os.environ.update(DISPLAY="localhost:10.0", XDG_RUNTIME_DIR="/run/user/1000")
        self.write("class/drm/card0/device/uevent", "DRIVER=simple-framebuffer")
        self.write("class/sound/pcmC0D3p/dev", "116:1")
        status = hw.report()
        self.assertEqual(status["drm"][0]["connectors"], [])
        self.assertEqual(status["audio"]["capture_pcm"], 0)
        self.assertEqual(status["audio"]["playback_pcm"], 1)
        self.assertIsNone(status["audio"]["default_source"])
        self.assertIsNone(status["x11"])
        self.assertIsNone(status["input"]["usb_mouse"])
        self.assertIsNone(status["power"]["lid_switch"])
        for args, kwargs in self.run.call_args_list:
            self.assertEqual(args[0][0], "/usr/bin/busctl")
            self.assertIn("--auto-start=no", args[0])
            self.assertGreater(kwargs["timeout"], 0)

    def test_unknown_driver_port_and_command_errors_do_not_leak_names(self):
        self.write("class/drm/card0/device/uevent", "DRIVER=" + _PRIVATE)
        self.write(f"class/drm/card0-HDMI-{_PRIVATE}/status", _PRIVATE)
        self.write("class/drm/card0-HDMI-A-1/status", "unknown")
        self.write("class/drm/card2/device/uevent", "PCI_ID=" + _PRIVATE)
        hw.os.environ["DISPLAY"] = ":1.0"
        self.run.side_effect = lambda cmd, **kw: subprocess.CompletedProcess(
            cmd, 0, f"{_PRIVATE} connected 1280x720-1280+0 (normal)\n")
        status = hw.report()
        self.assertEqual(status["drm"][0]["driver"], "other")
        self.assertIsNone(status["drm"][0]["connectors"][0]["connected"])
        self.assertEqual(status["drm"][1]["driver"], "unbound")
        self.assertEqual(status["x11"][0]["mode"], "1280x720")
        self.assertNotIn(_PRIVATE, json.dumps(status))
        self.run.side_effect = subprocess.TimeoutExpired(_PRIVATE, 1)
        self.assertIsNone(hw.report()["x11"])

    def test_usb_mouse_not_inferred_from_usb_keyboard_or_internal_pointing_device(self):
        for event, bus, switches in ((1, "0011", "0"), (2, "0003", "0"), (3, "0019", "1")):
            self.write(f"class/input/event{event}/device/id/bustype", bus)
            self.write(f"class/input/event{event}/device/capabilities/sw", switches)
        self.write("bus/usb/devices/interface0/bInterfaceClass", "03")
        self.write("bus/usb/devices/interface1/bInterfaceClass", "01")
        usb_mouse = False

        def fake(cmd, **kw):
            self.assertEqual(cmd[:3], ["/usr/bin/udevadm", "info", "--query=property"])
            self.assertTrue(cmd[3].startswith("--property=ID_INPUT"))
            lines = []
            for path in cmd[4:]:
                lines.append("ID_INPUT=1")
                if path.endswith("event1") or (path.endswith("event2") and usb_mouse):
                    lines.append("ID_INPUT_MOUSE=1")
                if path.endswith("event2"):
                    lines.append("ID_INPUT_KEYBOARD=1")
            return subprocess.CompletedProcess(cmd, 0, "\n".join(lines))

        self.run.side_effect = fake
        self.assertEqual(hw._input()["usb_mouse"], 0)
        usb_mouse = True
        self.assertEqual(hw._input()["usb_mouse"], 1)
        self.assertEqual(hw._input()["keyboard"], 1)
        self.assertEqual(hw._usb_interfaces()["hid"], 1)
        self.assertEqual(hw._usb_interfaces()["audio"], 1)

    def test_lid_and_sleep_support_are_not_proof_of_suspend(self):
        self.write("class/input/event4/device/capabilities/sw", "00000001")
        self.write("power/state", "freeze mem disk")
        self.write("power/mem_sleep", "[s2idle] deep")

        def read_action(cmd, **kw):
            self.assertIn("org.freedesktop.DBus.Properties", cmd)
            self.assertIn("Get", cmd)
            action = "ignore" if cmd[-1] == "HandleLidSwitchDocked" else "suspend"
            return subprocess.CompletedProcess(cmd, 0, f'v s "{action}"\n')

        self.run.side_effect = read_action
        self.assertEqual(hw._power(), {"lid_switch": True, "mem": True, "mem_sleep": "s2idle",
                         "lid_action": "suspend", "lid_action_on_ac": "suspend",
                         "lid_action_docked": "ignore"})

    def test_incomplete_event_during_hotplug_is_unknown(self):
        self.write("class/input/event1/device/id/bustype", "0003")
        self.write("class/input/event1/device/capabilities/sw", "0")
        self.write("class/input/event2/device/capabilities/sw", "invalid")
        self.run.side_effect = lambda cmd, **kw: subprocess.CompletedProcess(
            cmd, 0, "ID_INPUT=1\nID_INPUT_KEYBOARD=1\n")
        self.assertIsNone(hw._input()["usb_mouse"])
        self.assertIsNone(hw._input()["keyboard"])
        self.assertIsNone(hw._power()["lid_switch"])

    def test_inactive_audio_session_is_not_started(self):
        hw.os.environ.update(DISPLAY=":0", XDG_RUNTIME_DIR="/run/user/1000")
        self.start(patch.object(hw.os, "getuid", create=True, return_value=1000))
        self.run.side_effect = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 3, "inactive")
        audio = hw._audio()
        self.assertIsNone(audio["default_source"])
        self.assertIsNone(audio["default_sink"])
        self.run.assert_called_once()
        self.assertEqual(self.run.call_args.args[0],
                         ["/usr/bin/systemctl", "--user", "is-active", "pipewire.service"])

    def test_capture_pcm_does_not_guarantee_an_unmuted_default_source(self):
        self.write("class/sound/pcmC1D0c/dev", "116:1")
        self.write("class/sound/pcmC1D0p/dev", "116:2")
        self.write("class/sound/pcmC1D1c/dev", "116:3")
        hw.os.environ.update(DISPLAY=":0", XDG_RUNTIME_DIR="/run/user/1000")
        self.start(patch.object(hw.os, "getuid", create=True, return_value=1000))

        def get_volume(cmd, **kw):
            if cmd[0] == "/usr/bin/systemctl":
                return subprocess.CompletedProcess(cmd, 0, "active\n")
            if cmd[:2] == ["/usr/bin/wpctl", "inspect"]:
                node, kind = ("45", "Source") if "SOURCE" in cmd[-1] else ("46", "Sink")
                output = (f'id {node}, type PipeWire:Interface:Node\n  * media.class = "Audio/{kind}"\n'
                          f'  * node.name = "{_PRIVATE}"\n    device.serial = "{_PRIVATE}"\n')
                return subprocess.CompletedProcess(cmd, 0, output)
            self.assertEqual(cmd[:2], ["/usr/bin/wpctl", "get-volume"])
            self.assertIn(cmd[-1], ("45", "46"))
            output = "Volume: 0.80 [MUTED]" if cmd[-1] == "45" else "Volume: 0.00"
            return subprocess.CompletedProcess(cmd, 0, output)

        self.run.side_effect = get_volume
        self.assertEqual(hw._audio(), {"capture_pcm": 2, "playback_pcm": 1,
                                       "default_source": "muted", "default_sink": "zero"})

    def test_auto_null_and_output_monitor_are_not_microphones(self):
        stub = ('id 34, type PipeWire:Interface:Node\n    factory.name = "support.null-audio-sink"\n'
                '  * media.class = "Audio/Sink"\n  * node.name = "auto_null"\n    node.virtual = "true"')
        for alias, details in (("SOURCE", stub), ("SINK", stub),
                               ("SOURCE", stub.replace("auto_null", _PRIVATE))):
            with self.subTest(alias=alias, monitor=_PRIVATE in details):
                self.run.reset_mock()
                self.run.side_effect = lambda cmd, **kw: subprocess.CompletedProcess(
                    cmd, 0, details if cmd[1] == "inspect" else "Volume: 1.00")
                value = hw._volume(f"@DEFAULT_AUDIO_{alias}@", "/run/user/1000")
                self.assertEqual(value, "unavailable")
                self.run.assert_called_once()

    def test_duplex_virtual_input_and_incomplete_inspection(self):
        for alias, kind, expected in (("SOURCE", "Audio/Duplex", "available"),
                                      ("SINK", "Audio/Duplex", "available"),
                                      ("SOURCE", "Audio/Source/Virtual", "available"),
                                      ("SINK", "Audio/Source", "unavailable"),
                                      ("SOURCE", "unknown", None)):
            with self.subTest(alias=alias, kind=kind):
                details = (f'id 49, type PipeWire:Interface:Node\n  * media.class = "{kind}"\n'
                           f'  * node.name = "{_PRIVATE}"\n')
                self.run.side_effect = lambda cmd, **kw: subprocess.CompletedProcess(
                    cmd, 0, details if cmd[1] == "inspect" else "Volume: 1.00")
                self.assertEqual(hw._volume(f"@DEFAULT_AUDIO_{alias}@", "/run/user/1000"), expected)

    def test_hotplug_does_not_report_another_nodes_volume_or_private_output(self):
        details = ('id 50, type PipeWire:Interface:Node\n  * media.class = "Audio/Source"\n'
                   f'  * node.name = "{_PRIVATE}"\n')
        self.run.side_effect = [subprocess.CompletedProcess([], 0, details),
                                subprocess.CompletedProcess([], 3, _PRIVATE)]
        self.assertIsNone(hw._volume("@DEFAULT_AUDIO_SOURCE@", "/run/user/1000"))
        self.assertEqual(self.run.call_args.args[0], ["/usr/bin/wpctl", "get-volume", "50"])
        for invalid in (details.replace("50", _PRIVATE), details + '  * media.class = "Audio/Sink"\n',
                        details.split("node.name")[0], _PRIVATE):
            self.run.side_effect = [subprocess.CompletedProcess([], 0, invalid)]
            self.assertIsNone(hw._volume("@DEFAULT_AUDIO_SOURCE@", "/run/user/1000"))


if __name__ == "__main__":
    unittest.main()
