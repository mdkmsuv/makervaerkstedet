"""Actual dpkg-deb archive checks; no installation or service changes."""
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import sys
import unittest

SOURCE = Path(__file__).parents[1] / "packaging/build_debian.py"
SPEC = importlib.util.spec_from_file_location("debian_builder", SOURCE)
M = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)

class DebianPackages(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "hello.py"
        self.source.write_bytes(b"print('public program')\n")
        self.spec = {"schema":"makervaerkstedet.debian-inputs.v1", "package":"makervaerkstedet-elev",
            "version":"2.0.0~test1", "architecture":"all", "depends":["python3 (>= 3.11)"],
            "provenance":{"source":"synthetic fixture"}, "files":[{"source":str(self.source),
                "path":"usr/local/lib/elevhub/hello.py", "sha256":M.sha(self.source), "mode":420}]}

    def test_active_release_rejects_retired_component_and_keeps_shared_window_manager(self):
        sys.path.insert(0, str(SOURCE.parent))
        import prepare_inputs, check_install
        expected = {"makervaerkstedet-elev", "makervaerkstedet-scratch",
                    "makervaerkstedet-matchbox", "makervaerkstedet-updater"}
        self.assertEqual(M.PACKAGES, expected)
        self.assertEqual(check_install.PACKAGES, expected)
        self.assertEqual({spec[0] for spec in prepare_inputs.SPECS.values()}, expected)
        self.spec["package"] = "makervaerkstedet-datatraener"
        with self.assertRaisesRegex(ValueError, "invalid_package_identity"):
            M.build(self.spec, self.root / "retired.deb")
        self.assertFalse((self.root / "retired.deb").exists())

    def test_matchbox_documents_reproduce_pinned_linux_bytes_from_lf_and_crlf_sources(self):
        sys.path.insert(0,str(SOURCE.parent));import prepare_inputs
        original=SOURCE.parents[1]/'kiosk-window-guard'
        expected={'COPYING':'edaef632cbb643e4e7a221717a6c441a4c1a7c918e6e4d56debc3d8739b233f6',
                  'README.md':'c83a96f90cabcca1939e9b210abd6f6403ad4a8f092fca0517ee87cc1e942a43',
                  'build.sh':'d2ce680d87d76a06acfa5dd07f44061cbe278115a6ca0ae5c2f1e66fe226ea2b',
                  'debian-copyright':'ec33ae32f7a0155993394b9f4ed5a27511d64f702bcb03a99b73679c80316b0c',
                  'matchbox-close-guard.patch':'0bd8840ce2624b85f07d4332c64b7ea506aa1be7158bdc972bb4f9a6bdf6a230'}
        for variant in ('lf','crlf'):
            source=self.root/variant;source.mkdir()
            for name in expected:
                data=(original/name).read_bytes().replace(b'\r\n',b'\n')
                if variant=='crlf':data=data.replace(b'\n',b'\r\n')
                (source/name).write_bytes(data)
            before={p.name:p.read_bytes() for p in source.iterdir()}
            documents=prepare_inputs.matchbox_documents(source,self.root/(variant+'-staged'))
            self.assertEqual({name:M.sha(path) for name,path in documents},expected)
            self.assertEqual({p.name:p.read_bytes() for p in source.iterdir()},before)
            (source/'README.md').write_text('changed content')
            with self.assertRaisesRegex(ValueError,'matchbox_document_hash_mismatch'):
                prepare_inputs.matchbox_documents(source,self.root/(variant+'-changed'))

    def test_runtime_descriptor_binds_core_not_updater_and_cannot_be_silently_reused(self):
        sys.path.insert(0,str(SOURCE.parent))
        import prepare_inputs
        core=prepare_inputs.SPECS["core"][1]
        descriptor=prepare_inputs.runtime_descriptor(self.root,core)
        self.assertEqual(json.loads(descriptor.read_text()),{"schema":1,"release_id":core,"role":"student"})
        self.assertIn("makervaerkstedet-elev (>= 2.0.0~20261114.2)",prepare_inputs.SPECS["updater"][3])
        self.assertNotEqual(core,prepare_inputs.SPECS["updater"][1])
        with self.assertRaisesRegex(ValueError,"runtime_descriptor_exists"):
            prepare_inputs.runtime_descriptor(self.root,"9.9.9")

    def test_core_depends_cover_commands_in_real_session(self):
        sys.path.insert(0, str(SOURCE.parent))
        import prepare_inputs
        dependencies = prepare_inputs.SPECS["core"][3]
        names = {d.split(" ", 1)[0] for d in dependencies}
        session = (SOURCE.parents[1] / "ansible/roles/kiosk/templates/kiosk-session.j2").read_text()
        commands = {"setxkbmap": "x11-xkb-utils", "udiskie": "udiskie", "xsetroot": "x11-xserver-utils",
                    "xrandr": "x11-xserver-utils", "chromium": "chromium", "python3": "python3",
                    "/usr/local/lib/elevhub/matchbox-window-manager": "makervaerkstedet-matchbox"}
        for command, package in commands.items():
            with self.subTest(command=command):
                self.assertIn(command, session)
                self.assertIn(package, names)
        matchbox_version = prepare_inputs.SPECS["matchbox"][1]
        self.assertIn(f"makervaerkstedet-matchbox (= {matchbox_version})", dependencies)
        # The patched binary still loads Debian's theme, keyboard config and
        # icon at startup. Library-only dependencies let it exit immediately
        # on a clean machine, leaving Chromium covering the toolbar.
        self.assertIn("matchbox-window-manager (>= 1.2.2+git20200512-2)", dependencies)
        self.assertIn("libmatchbox1", prepare_inputs.SPECS["matchbox"][3])
        self.assertNotIn("libmb1", prepare_inputs.SPECS["matchbox"][3])
        self.assertTrue({"xserver-xorg-core", "xserver-xorg-input-libinput", "udisks2", "polkitd", "sudo"} <= names)

    def test_existing_machine_gets_lid_policy_display_and_audio_from_real_core_inputs(self):
        from unittest.mock import patch
        sys.path.insert(0,str(SOURCE.parent))
        import prepare_inputs
        hub = SOURCE.parents[1]
        repo = hub.parents[1]
        legacy = self.root / "legacy.json"
        legacy.write_text('{"files":{}}')
        output = self.root / "locks"
        args = ["prepare_inputs", "--components", "core", "--source-root", str(repo),
                "--fallback-root", str(repo), "--legacy-manifest", str(legacy),
                "--scratch", "unused", "--matchbox", "unused", "--output-dir", str(output)]
        with patch.object(sys, "argv", args):
            prepare_inputs.main()
        spec = json.loads((output / "makervaerkstedet-elev.json").read_text())
        files = {f["path"]: f for f in spec["files"]}
        for path in ("usr/lib/systemd/logind.conf.d/40-elevhub-lid.conf",
                     "usr/local/lib/elevhub/audio_keys.py",
                     "usr/local/lib/elevhub/screen_geometry.py",
                     "usr/local/lib/elevhub/display_outputs.py",
                     "usr/local/lib/elevhub/hardware_status.py"):
            self.assertEqual(files[path]["mode"], 0o644)
            self.assertEqual(files[path]["sha256"], M.sha(hub / "ansible/roles/kiosk/files" / Path(path).name))
        packages = json.loads((hub / "installation/debian/hardware-packages.json").read_bytes())
        names = {item.split()[0] for item in spec["depends"]}
        self.assertTrue(set(packages["main"]) <= names)
        # A school that already uses PulseAudio must not have to remove it
        # in order to update the kiosk. Firmware needs its own Debian component.
        self.assertIn("pipewire-pulse | pulseaudio", spec["depends"])
        self.assertFalse(set(packages["non-free-firmware"]) & names)
        self.assertIn("usr/share/makervaerkstedet/hardware-packages.json", files)

    def test_release_gate_failure_does_not_publish_success_marker(self):
        from unittest.mock import patch
        sys.path.insert(0,str(SOURCE.parent))
        import build_release,check_install
        output=self.root/"release";output.mkdir()
        (output/"release-build.json").write_text("stale success")
        locks=[]
        for name in sorted(check_install.PACKAGES):
            spec=dict(self.spec,package=name)
            lock=self.root/(name+".json");lock.write_text(json.dumps(spec));locks.append(str(lock))
        args=["build_release","--input-locks",*locks,"--output-dir",str(output),"--debian-keyring",str(self.source),"--report-dir",str(self.root/"reports")]
        with patch.object(sys,"argv",args),patch.object(build_release,"build") as builder,patch.object(build_release,"check",side_effect=RuntimeError("uninstallable dependency")) as gate:
            with self.assertRaisesRegex(RuntimeError,"uninstallable dependency"):build_release.main()
        self.assertEqual(builder.call_count,4)
        self.assertEqual(len(gate.call_args.args[0]),4)
        self.assertFalse((output/"release-build.json").exists())

    def test_changed_input_rejected_before_output(self):
        self.source.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "input_hash_mismatch"):
            M.build(self.spec, self.root / "bad.deb")
        self.assertFalse((self.root / "bad.deb").exists())

    def test_data_paths_and_retired_runtime_are_rejected(self):
        for name in ("home/elev/Projekter/a", "etc/elevhub/config", "var/lib/elevhub/state", "usr/../home/a", "usr/local/lib/cadoodle.py", "usr/lib/runtime/java", "usr/lib/app.jar", "usr/local/share/elevhub/apps/datatraener/index.html", "usr/local/share/elevhub/apps/kredsloeb/index.html"):
            with self.subTest(name=name):
                self.spec["files"][0]["path"] = name
                with self.assertRaises(ValueError):
                    M.build(self.spec, self.root / "bad.deb")
        self.assertFalse((self.root / "bad.deb").exists())

    @unittest.skipUnless(shutil.which("dpkg-deb"), "existing Linux dpkg-deb required")
    def test_reproducible_real_archive_has_only_program_files_and_no_scripts(self):
        first = M.build(self.spec, self.root / "first.deb")
        second = M.build(self.spec, self.root / "second.deb")
        self.assertEqual(first["sha256"], second["sha256"])
        unpacked = self.root / "unpacked"
        subprocess.run(["dpkg-deb", "--extract", str(self.root / "first.deb"), str(unpacked)], check=True)
        self.assertEqual((unpacked / self.spec["files"][0]["path"]).read_bytes(), self.source.read_bytes())
        control = self.root / "control"
        subprocess.run(["dpkg-deb", "--control", str(self.root / "first.deb"), str(control)], check=True)
        self.assertEqual({p.name for p in control.iterdir()}, {"control"})
        self.assertFalse(any((unpacked / p).exists() for p in ("etc", "var", "home")))
        metadata = subprocess.check_output(["dpkg-deb", "--field", str(self.root / "first.deb"), "Depends"], text=True)
        self.assertEqual(metadata.strip(), "python3 (>= 3.11)")
        installed_size=subprocess.check_output(['dpkg-deb','--field',str(self.root/'first.deb'),'Installed-Size'],text=True).strip()
        self.assertTrue(installed_size.isdigit(),'APT must know the native payload size together with OS dependencies')
        self.assertGreaterEqual(int(installed_size)*1024,len(self.source.read_bytes()))

if __name__ == "__main__":
    unittest.main()
