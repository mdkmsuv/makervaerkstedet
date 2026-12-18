"""Synthetic extracted-package tests; never install, boot or contact a school."""
import importlib.util,json,os,sys,tempfile,unittest,subprocess,gzip,hashlib,shutil
from pathlib import Path
import secrets
from unittest.mock import patch
HERE=Path(__file__).parent
sys.path.insert(0,str(HERE));sys.path.insert(0,str(HERE.parent));sys.path.insert(0,str(HERE.parents[1]/"administration"))
import build_iso,install_payload,enroll_device
if not hasattr(os,"geteuid") or os.geteuid()!=0:raise RuntimeError("Linux root required for synthetic installation tests")

class Installation(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix="mkv-iso-test-",dir="/tmp");self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
    def validator(self):
        namespace={};exec(build_iso.pure_validator(HERE.parent/"firstboot.py"),namespace);return namespace["validate_profile"]
    def test_pupil_login_omits_console_banner_and_journals_kiosk_output(self):
        home = self.root / "home/elev"
        home.mkdir(parents=True)
        getty = self.root / "etc/systemd/system/getty@tty1.service.d/autologin.conf"
        install_payload.configure_kiosk_login(home, getty)
        self.assertTrue((home / ".hushlogin").is_file())
        self.assertIn("--autologin elev --noissue --skip-login", getty.read_text())
        profile = home / ".bash_profile"
        subprocess.run(["bash", "-n", str(profile)], check=True)
        self.assertIn("exec startx /usr/local/lib/elevhub/kiosk-session", profile.read_text())
        self.assertIn("systemd-cat --identifier=makervaerkstedet-kiosk", profile.read_text())
    def extract(self):
        for name in ("MKV_CORE_DEB","MKV_UPDATER_DEB"):
            if name not in os.environ:raise RuntimeError(name+" is required, not skipped")
            subprocess.run(["dpkg-deb","--extract",os.environ[name],str(self.root)],check=True)
    def profile(self,**extra):
        folder=self.root/"etc/elevhub-install";folder.mkdir(parents=True,mode=0o700)
        self.root_key=secrets.token_urlsafe(32)
        self.browser_key=secrets.token_urlsafe(32)
        values={
            "settings.json":json.dumps({"computer":"synthetic-01","server":"192.0.2.2","theme":"green","school_name":"Synthetic"}),
            "device.json":json.dumps({"computer":"synthetic-01","token":self.root_key,"ui_token":self.browser_key}),
            "ca.crt":"-----BEGIN CERTIFICATE-----\nSYNTHETIC\n-----END CERTIFICATE-----\n",
            "admin.pub":"ssh-ed25519 "+"A"*68,
        }
        if extra:values["settings.json"]=json.dumps({**json.loads(values["settings.json"]),**extra})
        for name,text in values.items():
            path=folder/name;path.write_text(text);path.chmod(0o600)
    def test_enrollment_activates_extracted_templates_without_root_token_in_browser(self):
        self.extract();self.profile();project=self.root/"home/elev/Projekter/old.projekt";project.parent.mkdir(parents=True);project.write_bytes(b"preserve existing bytes")
        with patch.object(enroll_device,"validator",self.validator):result=enroll_device.apply_profile(self.root)
        self.assertTrue(result["updater_configured"])
        self.assertEqual(project.read_bytes(),b"preserve existing bytes")
        self.assertEqual((self.root/"etc/elevhub/enhed.json").stat().st_mode&0o777,0o600)
        html=(self.root/"usr/local/share/elevhub/start.html").read_text()
        kiosk=(self.root/"etc/elevhub/kiosk.json").read_text()
        self.assertNotIn(self.root_key,html+kiosk);self.assertIn(self.browser_key,kiosk)
        self.assertIn("https://192.0.2.2:8773/apt/",(self.root/"etc/apt/sources.list.d/makervaerkstedet.sources").read_text())
    def test_enrollment_carries_school_colours_to_kiosk_config_and_start_page(self):
        self.extract();self.profile(brand="#1f5a8c",brand_dark="#143c5e")
        with patch.object(enroll_device,"validator",self.validator):enroll_device.apply_profile(self.root)
        kiosk=json.loads((self.root/"etc/elevhub/kiosk.json").read_text())
        self.assertEqual((kiosk["theme"],kiosk["brand"],kiosk["brand_dark"]),("green","#1f5a8c","#143c5e"))
        html=(self.root/"usr/local/share/elevhub/start.html").read_text()
        self.assertIn('data-theme="green" style="--brand:#1f5a8c;--deep:#143c5e;--brand-dark:#143c5e"',html)
    def test_profile_validator_accepts_both_or_no_school_colours(self):
        validate=self.validator();device=dict(zip(("computer","token","ui_token"),("synthetic-01","R"*43,"U"*43)))
        ca="-----BEGIN CERTIFICATE-----"+chr(10)+"SYNTHETIC"+chr(10)+"-----END CERTIFICATE-----"+chr(10);key="ssh-ed25519 "+"A"*68
        base={"computer":"synthetic-01","server":"192.0.2.2","theme":"green"}
        validate(base,device,ca,key);validate({**base,"brand":"#1f5a8c","brand_dark":"#143c5e"},device,ca,key)
        for bad in ({"brand":"#1f5a8c"},{"brand_dark":"#143c5e"},{"brand":"#1F5A8C","brand_dark":"#143c5e"},{"brand":"#1f5a8c","brand_dark":None}):
            with self.subTest(bad=bad),self.assertRaises(ValueError):validate({**base,**bad},device,ca,key)
    def test_iso_recipe_carries_the_teacher_rules_and_masks_the_distribution_proxy(self):
        self.assertLessEqual({"nftables","squid-openssl"},set(build_iso.recipe_dependencies("python3","base")))
        source=(HERE/"install_payload.py").read_text()
        self.assertLess(source.index('"mask","squid.service"'),source.index('"enable",*units'))
    def test_iso_installs_user_audio_and_display_firmware_even_for_older_cores(self):
        source = HERE.parents[1] / "testmiljoe/vm/preseed-usb.skabelon.cfg"
        hardware = json.loads((HERE / "hardware-packages.json").read_text())
        self.assertLessEqual({"pipewire", "pipewire-alsa", "pipewire-pulse", "wireplumber",
                              "dbus-user-session", "rtkit", "alsa-utils", "alsa-ucm-conf",
                              "alsa-topology-conf"}, set(hardware["main"]))
        self.assertLessEqual({"firmware-sof-signed", "firmware-intel-sound", "firmware-intel-graphics",
                              "firmware-amd-graphics"}, set(hardware["non-free-firmware"]))
        for release_set, dependencies in (
                ("base", "python3, xserver-xorg-input-libinput, pipewire, pipewire-alsa | pulseaudio"),
                ("legacy", "python3, xserver-xorg-input-libinput")):
            with self.subTest(release_set=release_set):
                packages = build_iso.recipe_dependencies(dependencies, release_set)
                self.assertEqual(len(packages), len(set(packages)))
                self.assertTrue(set(hardware["main"] + hardware["non-free-firmware"]) <= set(packages))
                self.assertFalse({"pipewire-system-services", "wireplumber-system-services",
                                  "pipewire-audio", "bluez", "pulseaudio"} & set(packages))
                text = build_iso.preseed(source, "a" * 64, packages)
                self.assertEqual(text.count("d-i apt-setup/non-free-firmware boolean true"), 1)
                self.assertIn("d-i pkgsel/include string " + " ".join(packages) + "\n", text)
    def test_hardware_package_names_cannot_change_apt_options_or_add_an_app(self):
        for package in ("--allow-unauthenticated", "python3-", "python3\nd-i", "makervaerkstedet-scratch"):
            with self.subTest(package=package), self.assertRaisesRegex(ValueError, "invalid_hardware_packages"):
                build_iso.hardware_packages({"main": [package], "non-free-firmware": ["firmware-sof-signed"]})
    def test_existing_different_identity_is_preserved(self):
        self.extract();self.profile();target=self.root/"etc/elevhub/enhed.json";target.parent.mkdir(parents=True);target.write_text('{"computer":"old","token":"KEEP"}');target.chmod(0o600)
        with patch.object(enroll_device,"validator",self.validator),self.assertRaisesRegex(ValueError,"existing_identity"):enroll_device.apply_profile(self.root)
        self.assertIn("KEEP",target.read_text());self.assertFalse((target.parent/"kiosk.json").exists())
    def test_preseed_keeps_guard_and_installs_ssh_without_an_identity(self):
        source=HERE.parents[1]/"testmiljoe/vm/preseed-usb.skabelon.cfg"
        text=build_iso.preseed(source,"a"*64,["python3",*build_iso.EXTRA_DEBIAN])
        self.assertIn("/dev/elevhub-unselected",text);self.assertIn("sha256sum -c -",text)
        self.assertIn("openssh-server",text);self.assertNotIn("NOPASSWD: ALL",text);self.assertNotIn("@@",text)
        self.assertIn("d-i passwd/user-password-crypted password !",text)
        validator=build_iso.pure_validator(HERE.parent/"firstboot.py")
        self.assertNotIn("ansible",validator.lower());self.assertNotIn("def main",validator)

    def test_enrollment_authorizes_only_the_school_key_from_the_server(self):
        self.extract()
        self.profile()
        with patch.object(enroll_device, "validator", self.validator):
            enroll_device.apply_profile(self.root)
        key = self.root / "etc/ssh/makervaerkstedet-admin.pub"
        self.assertEqual(key.read_text(), 'from="192.0.2.2" ssh-ed25519 ' + 'A' * 68 + '\n')
        self.assertEqual(key.stat().st_mode & 0o777, 0o644)
    def test_release_hash_lines_and_exact_four_package_binding(self):
        self.extract();repo=self.root/"repo";(repo/"pool").mkdir(parents=True)
        shutil.copyfile(self.root/"usr/share/makervaerkstedet/trust/makervaerkstedet.gpg",repo/"makervaerkstedet.gpg")
        entries={};blocks=[]
        for name,arch in build_iso.PACKAGES.items():
            filename=name+"_1.0_"+arch+".deb";file=repo/"pool"/filename;file.write_bytes(b"synthetic fixture "+name.encode())
            entries[name]={"file":filename,"version":"1.0","architecture":arch,"sha256":build_iso.sha(file)}
            blocks.append("Package: "+name+"\nVersion: 1.0\nArchitecture: "+arch+"\nFilename: pool/"+filename+"\nSHA256: "+build_iso.sha(file)+"\nSize: "+str(file.stat().st_size)+"\n")
        (repo/"Packages").write_text("\n".join(blocks));(repo/"Packages.gz").write_bytes(gzip.compress((repo/"Packages").read_bytes()))
        (repo/"Release").write_text("SHA256:\n"+"".join(" "+build_iso.sha(repo/name)+" "+str((repo/name).stat().st_size)+" "+name+"\n" for name in ("Packages","Packages.gz")))
        for name in ("InRelease","Release.gpg"):(repo/name).write_text("synthetic parser fixture, not signature evidence")
        receipt=self.root/"gate.json";receipt.write_text(json.dumps({"schema":1,"target":"debian13-amd64-empty-status","all_packages_simulated":True,"actual_install":False,"packages":entries}))
        # Parser-only historical fixture; test_bare_iso separately verifies real
        # native GPG signatures for modern and explicit legacy repositories.
        with patch.object(build_iso,'verify_repository_signatures'):
            packages,_=build_iso.validated_repository(repo,receipt,build_iso.sha(receipt),release_set='legacy')
        self.assertEqual(len(packages),4)
        (repo/"Packages").write_text("changed")
        with patch.object(build_iso,'verify_repository_signatures'),self.assertRaisesRegex(ValueError,"index_hash_mismatch"):
            build_iso.validated_repository(repo,receipt,build_iso.sha(receipt),release_set='legacy')

    def test_late_command_applies_hidden_boot_menu_and_cleans_cdrom_before_payload(self):
        # Reproduce Debian finish-install ordering: 07preseed precedes the
        # normal 10apt-cdrom-setup hook, leaving a CD source active at this point.
        cdrom=self.root/"cdrom/elevhub";cdrom.mkdir(parents=True)
        target=self.root/"target";sources=target/"etc/apt/sources.list"
        sources.parent.mkdir(parents=True)
        sources.write_text("deb cdrom:[Debian netinst]/ trixie main\ndeb https://deb.debian.org/debian trixie main\n")
        empty=self.root/"empty";empty.mkdir()
        payload=cdrom/"payload.tar.gz"
        subprocess.run(["tar","-czf",str(payload),"-C",str(empty),"."],check=True)
        cleanup=self.root/"10apt-cdrom-setup"
        cleanup.write_text("#!/bin/sh\nsed -i '/^deb cdrom:/s/^/#/' '"+str(sources)+"'\n")
        cleanup.chmod(0o755)
        commands=self.root/"bin";commands.mkdir()
        in_target=commands/"in-target"
        calls=self.root/"in-target.log"
        in_target.write_text(
            "#!/bin/sh\nset -eu\n"
            "printf '%s\\n' \"$1\" >> '"+str(calls)+"'\n"
            "if [ \"$1\" = update-grub ]; then\n"
            "  . '"+str(target/"etc/default/grub.d/90-makervaerkstedet.cfg")+"'\n"
            "  test \"$GRUB_TIMEOUT_STYLE\" = hidden && test \"$GRUB_TIMEOUT\" = 3\n"
            "  exit $?\nfi\n"
            "if grep -q '^deb cdrom:' '"+str(sources)+"'; then exit 73; fi\n"
            "test -d '"+str(target/"opt/makervaerkstedet-install")+"'\n")
        in_target.chmod(0o755)
        text=build_iso.preseed(HERE.parents[1]/"testmiljoe/vm/preseed-usb.skabelon.cfg",build_iso.sha(payload),["python3"])
        command=text.split("d-i preseed/late_command string ",1)[1].split("\n\n",1)[0]
        command=command.replace("/cdrom/",str(self.root/"cdrom")+"/").replace("/target/",str(target)+"/")
        command=command.replace("/usr/lib/finish-install.d/10apt-cdrom-setup",str(cleanup))
        result=subprocess.run(["/bin/sh","-c",command],env={**os.environ,"PATH":str(commands)+":/usr/bin:/bin"},capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(calls.read_text().splitlines(),["update-grub","python3"])
        self.assertIn("deb https://deb.debian.org/debian trixie main",sources.read_text())

    def test_inert_payload_check_rejects_changed_bytes(self):
        payload=self.root/"payload";payload.mkdir();(payload/"public.txt").write_text("original")
        packages=[{"package":k,"architecture":v,"version":"1.0"} for k,v in build_iso.PACKAGES.items()]
        (payload/"install-lock.json").write_text(json.dumps({"schema":1,"packages":packages,"files":{"public.txt":build_iso.sha(payload/"public.txt")}}))
        self.assertEqual(len(install_payload.check(payload)["packages"]),4)
        (payload/"public.txt").write_text("changed")
        with self.assertRaisesRegex(ValueError,"payload_hash_mismatch"):install_payload.check(payload)
if __name__=="__main__":unittest.main()
