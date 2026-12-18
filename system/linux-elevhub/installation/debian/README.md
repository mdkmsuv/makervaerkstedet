# Generic Debian student installer

`build_iso.py` builds a public Debian 13.7 netinstall image. By default it
uses the three base packages. The explicit legacy option accepts four packages.
Required inputs are a verified base ISO, the signed flat project repository, its simulation receipt
and its SHA256. The builder uses existing Python3, xorriso, cpio, gzip, OpenSSL,
dpkg/apt and the existing BIOS/UEFI ISO builder plus disk-selection guard. It
installs no tools, packages or services on the build machine. Native APT checks
use empty-status, hook-free temporary roots and retain native signatures, HTTPS
and Debian Valid-Until verification.

The ISO contains program files, public signing keys and installer sources only.
No device profile, server address, CA/private key, ticket, password, Wi-Fi secret
or student data is embedded. Debian mirror access is required during installation
for normal OS/runtime dependencies. This is a netinstaller, not a fully offline
live system. Enrollment uses openssh-client, openssh-server, libnss3-tools and
ca-certificates. SSH starts after school enrollment. The school server can log
in as `elevhub` using its enrolled Ed25519 key from its configured address.
The installer also configures the console and keyboard. The recipe dependency gate simulates the program packages
and these OS packages together before image construction.

## Audio, displays and USB peripherals

[`hardware-packages.json`](hardware-packages.json) lists the Debian 13 packages
shared with managed installations. The installer and the isolated APT check
use [`main` and `non-free-firmware`](https://www.debian.org/releases/trixie/amd64/apbs04.en.html#preseed-apt).
Debian supplies the signed Intel SOF firmware, Intel SST firmware and Intel
and AMD graphics firmware under their own package licences. The project
does not copy these binaries into its own packages.

The local login starts the user's PipeWire and WirePlumber services. The
ALSA profiles describe microphones, speakers, headphone jacks and HDMI
outputs. USB audio, UVC webcams and USB keyboards and mice use the standard
Debian kernel drivers, with Xorg libinput for pointing devices and keyboards.
The installed system can use those devices without a network connection.
Browser permissions for recording remain separate. Bluetooth stays optional.

For a physical check after reboot, run `wpctl status`, `aplay -l` and
`arecord -l` in the pupil session. Check playback and microphone input with
the built-in devices, then connect and remove a USB headset and an HDMI
display with speakers. Check the camera with permission in the intended
workshop, and test a USB keyboard and mouse. Repeat with the network offline.
An APT simulation only verifies that package dependencies can be resolved.

## Installation and first boot

The existing disk guard selects one eligible internal disk, excludes installation
USB/ambiguous targets and requires explicit confirmation of disk erasure. The
initial preseed disk is deliberately invalid until the guard succeeds. This is
CLEAN INSTALLATION ONLY: it erases the selected disk, and must never be used for
ordinary program updates. Normal updates use apt and preserve identity and data.

On the installed disk, GRUB starts the default system automatically. To open the
boot menu for maintenance, start tapping F4 when the firmware logo appears and
continue until the menu opens. GRUB listens for three seconds. Press Enter on
the first entry to resume normal startup.
The automatic pupil login skips the console greeting. Kiosk startup messages
are available with `journalctl -b -t makervaerkstedet-kiosk`.

On first boot, local workshops are rendered offline even without school setup.
A short optional console prompt offers the EXISTING school-connection.json USB
and single-use enrollment ticket. Enter/wait skips school contact and starts the
local workshops. Reboot to choose setup later. The operator explicitly selects
the file, computer name and ticket and confirms JA. Enrollment uses existing TLS
port8774; the new helper reuses the existing profile validator without executing
the historical Ansible firstboot program. A pure validator reuses the unchanged function text (normalized LF), without its historical deployment entrypoint.

The root device token is stored0600 outside packages. Only the UI token enters
kiosk configuration/templates. School CA trust uses the same system/Chromium NSS
method as the existing kiosk role. Public project signing keys bootstrap the apt
client; no updater configuration is created until enrollment is available. The
teacher then binds the registered computer to student/debian-amd64 and chooses an
update. No role is inferred from the enrollment client. This introduces no pupil
login or storage scheme. Projects remain /home/elev/Projekter. The transition of
an existing computer (`bootstrap_existing.py`) empties old pupil projects once;
see OVERGANG-OG-VEDLIGEHOLDELSE.md. Normal apt updates never delete projects.

After enrollment, firstboot prepares the teacher rules on the ISO's nftables and
squid-openssl and enables `elevhub-regler.service`. It reports the computer to the
teacher overview. Debian's own Squid stays masked. Without enrollment the rules stay
off. A computer with its own or Ansible-managed rules is left untouched.

`install_payload.py --payload <path>` only checks payload hashes. Its explicit
`--apply` option is invoked by Debian Installer on the freshly partitioned target,
never by the image builder/tests. It installs signed exact package versions,
creates the local kiosk session and boot links, and does not start services in
the installer. No destructive purge or migration of existing data is provided.
The generic pupil account has a locked password. The base ISO leaves local
administrator provisioning to the school. On a kiosk with the existing
Ansible local administrator configured, Ctrl+Alt+A opens the tty2 login
prompt. Ctrl+Alt+B exits the graphical admin session and returns to the
pupil home flow. Updating the core preserves that account and its permissions.

Build evidence records hashes, package versions, native dependency simulation,
BIOS/UEFI records, initrd/preseed/diskguard and read-back payload checks. Those
checks are not evidence of boot, successful installation, graphical session,
USB/audio/display operation or powercut recovery. Those require a separately
authorized installation/pilot trial. Neither building nor extracting this image
boots it, writes a disk, contacts a school, or enables host services.
