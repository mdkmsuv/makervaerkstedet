"""The Ansible installer and the Debian upgrade must deliver the same hardware support."""
import json
from pathlib import Path
import unittest

import yaml


ROOT = Path(__file__).resolve().parents[1]
KIOSK = ROOT / "ansible/roles/kiosk"


class HardwareRole(unittest.TestCase):
    def test_role_stages_the_shared_selection_and_respects_the_sound_server(self):
        manifest = "installation/debian/hardware-packages.json"
        self.assertIn("linux-elevhub/" + manifest, (ROOT / "installation/build.py").read_text(encoding="utf-8"))
        groups = json.loads((ROOT / manifest).read_bytes())
        self.assertIn("pipewire-pulse", groups["main"])
        self.assertIn("firmware-intel-graphics", groups["non-free-firmware"])
        tasks = yaml.safe_load((KIOSK / "tasks/main.yml").read_text(encoding="utf-8"))
        self.assertTrue(any(t.get("ansible.builtin.import_tasks") == "hardware.yml" for t in tasks))
        tasks = yaml.safe_load((KIOSK / "tasks/hardware.yml").read_text(encoding="utf-8"))
        install = next(t for t in tasks if "ansible.builtin.apt" in t)
        self.assertTrue(install["ansible.builtin.apt"]["fail_on_autoremove"])
        self.assertIn(manifest, install["vars"]["hardware"])
        self.assertIn("pulseaudio", install["vars"]["sound"])
        self.assertIn("intersect", install["vars"]["firmware"])
        copies = [t for t in tasks if "ansible.builtin.copy" in t]
        lid = next(t for t in copies if t["ansible.builtin.copy"]["src"] == "40-elevhub-lid.conf")
        self.assertEqual(lid["ansible.builtin.copy"]["dest"], "/usr/lib/systemd/logind.conf.d/40-elevhub-lid.conf")
        self.assertNotIn("notify", lid)
        tools = next(t for t in copies if "loop" in t)
        for name in ("audio_keys.py", "hardware_status.py", "display_outputs.py", "screen_geometry.py"):
            self.assertIn(name, tools["loop"])
            self.assertTrue((KIOSK / "files" / name).is_file())
        self.assertFalse(any("ansible.builtin.systemd_service" in t for t in tasks))
