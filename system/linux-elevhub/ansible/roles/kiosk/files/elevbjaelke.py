#!/usr/bin/env python3
"""Elevbjælken: en fast bjælke øverst på elevens skærm.

- "Til start" bringer eleven tilbage til startsiden fra ethvert værksted og lukker et internetvindue.
- Melder hvert 3. sekund til elevhubben, at computeren er tændt, og hvilken version af lærerens
  valg elevhub-regler faktisk har sat (/run/elevhub/anvendt.json).
- Læser den lokale projektservices loopback-health, så læreren ser installerede lokale apps og
  den aktuelle Scratch/Datatræner/Kredsløb-visning uden at sende projektdata.
- Viser en reversibel besked oven på det aktive værksted, hvis læreren lukker det.
- Lukker internetvinduer (også dem, en elev selv åbner), når Internet er lukket.
- Viser en indsat USB-nøgle og kan tage den sikkert ud.

Styres af Ansible (rollen kiosk). Indstillinger: /etc/elevhub/kiosk.json
"""
import json
import http.client
import math
import os
import re
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from elevhub_klient import hent_json  # noqa: E402
try:
    from elevhub_klient import server_utilgaengelig  # noqa: E402
except ImportError:  # kept for older staged bundles during rolling updates
    import ssl
    import urllib.error
    from elevhub_klient import RedirectError
    def server_utilgaengelig(fejl):
        return (isinstance(fejl, (OSError, TimeoutError)) and
                not isinstance(fejl, (urllib.error.HTTPError, RedirectError, ssl.SSLError)))
from pause_overlay import PauseOverlay  # noqa: E402
from screen_geometry import screen_size, watch_screen  # noqa: E402
from update_status import STATUS_PATH, current_boot_id, message, read_status  # noqa: E402

BRUGER = os.environ.get('USER', 'elev')
HOEJDE = 60
ANVENDT = '/run/elevhub/anvendt.json'
APP_VINDUE = '^usr_local_share_elevhub_start[.]html$'  # Chromium --app=file:///.../start.html
ALMINDELIGT_VINDUE = '^chromium$'      # almindelige browservinduer (internet)
START_TITEL = 'Makerværkstedet · Værksteder'   # Ready title, shared with startup_screen.py.
BRAND, BRAND_MOERK = '#af1724', '#82101b'
KIOSK_CONFIG = Path('/etc/elevhub/kiosk.json')
THEME_COLORS = {
    'red': ('#af1724', '#82101b'),
    'yellow': ('#765600', '#5a4000'),
    'green': ('#256348', '#184b34'),
}


FARVE = re.compile(r'#[0-9a-f]{6}')


def apply_theme(theme, brand=None, brand_dark=None):
    """Apply the configured accent; malformed values safely use red.

    Optional private school colours win over the theme when both are valid
    lower-case #rrggbb values. A bad colour only falls back to the theme.
    """
    global BRAND, BRAND_MOERK
    if (isinstance(brand, str) and isinstance(brand_dark, str)
            and FARVE.fullmatch(brand) and FARVE.fullmatch(brand_dark)):
        BRAND, BRAND_MOERK = brand, brand_dark
    else:
        BRAND, BRAND_MOERK = THEME_COLORS.get(theme, THEME_COLORS['red'])
    return BRAND, BRAND_MOERK

def toolbar_appearance(config_path, config):
    # The Debian and Ansible layouts place the pupil profile reader here.
    here = Path(__file__).resolve().parent
    projects = Path(os.environ.get('ELEVHUB_PROJECT_PACKAGE', here / 'projekter'))
    if not projects.is_dir() and here.parent.name == 'kiosk':
        projects = here.parents[3] / 'projekter'
    if str(projects) not in sys.path:
        sys.path.append(str(projects))
    try:
        from student_appearance import read_appearance
    except ModuleNotFoundError as error:
        if error.name != 'student_appearance':
            raise
        return config  # Ansible can install the toolbar without local workshops.
    return read_appearance(config_path, config=config)


BATTERI_ROOT = '/sys/class/power_supply'
BATTERI_LAVT = 20
BATTERI_KRITISK = 5


def xdo(*argumenter, check=False):
    return subprocess.run(['xdotool', *argumenter], capture_output=True, text=True,
                          timeout=5, check=check).stdout.split()


def anvendt_version(sti=ANVENDT, nu=None, maks_alder=15):
    """Returnér den nyligt anvendte politikversion, ellers 0.

    Statusfilen kan blive liggende, når elevhub-regler er stoppet. Derfor må
    versionen kun meldes som anvendt, hvis filens tidsstempel er gyldigt,
    højst ``maks_alder`` sekunder gammelt og ikke ligger i fremtiden.
    """
    if nu is None:
        nu = time.time()
    try:
        with open(sti, encoding='utf-8') as f:
            data = json.load(f)
        version = data.get('version') if isinstance(data, dict) else None
        tid = data.get('tid') if isinstance(data, dict) else None
        if (type(version) is not int or version <= 0 or
                isinstance(tid, bool) or not isinstance(tid, (int, float)) or
                not math.isfinite(tid) or tid > nu or nu - tid > maks_alder):
            return 0
        return version
    except (OSError, ValueError, TypeError, AttributeError, OverflowError):
        return 0


def usb_noegler():
    """Monterede USB-nøgler (udiskie monterer under /media/<bruger>/)."""
    fundet = []
    try:
        with open('/proc/mounts', encoding='utf-8') as mounts:
            for linje in mounts:
                enhed, sted = linje.split()[:2]
                # /proc/mounts skriver mellemrum m.m. som oktale koder (backslash + tre cifre).
                sted = re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), sted)
                if sted.startswith(f'/media/{BRUGER}/') and enhed.startswith('/dev/'):
                    # MICROBIT is the workshop device's firmware volume, not
                    # a student USB drive for project files.
                    if Path(sted).name.upper().startswith('MICROBIT'):
                        continue
                    fundet.append((enhed, sted))
    except OSError:
        pass
    return fundet


@dataclass(frozen=True)
class BatteriStatus:
    """A small, UI-independent snapshot of the local power supply state."""

    percent: int | None = None
    oplader: bool | None = None
    stroemforsyning: bool | None = None
    batteri_fundet: bool = False


def _sysfs_tekst(sti):
    try:
        return Path(sti).read_text(encoding='ascii').strip()
    except (OSError, UnicodeError):
        return None


def _sysfs_energi(mappe):
    try:
        nu = float(_sysfs_tekst(Path(mappe) / 'energy_now'))
        fuld = float(_sysfs_tekst(Path(mappe) / 'energy_full'))
        if (math.isfinite(nu) and math.isfinite(fuld) and
                0 <= nu <= fuld and fuld > 0):
            return nu, fuld
    except (TypeError, ValueError):
        pass
    return None


def _sysfs_procent(mappe):
    raw = _sysfs_tekst(Path(mappe) / 'capacity')
    try:
        procent = int(raw)
        if 0 <= procent <= 100:
            return procent
    except (TypeError, ValueError):
        pass

    # Some systems omit ``capacity`` but expose energy_now/full instead.  Use
    # those only when both values are finite and positive; never invent 0%.
    energi = _sysfs_energi(mappe)
    if energi is not None:
        nu, fuld = energi
        return round(100 * nu / fuld)
    return None


def batteri_status(root=BATTERI_ROOT):
    """Read battery and mains state from sysfs without assuming a battery exists."""
    base = Path(root)
    try:
        forsyninger = [sti for sti in base.iterdir() if sti.is_dir()]
    except OSError:
        return BatteriStatus()

    batterier = []
    mains_signaler = []
    for forsyning in forsyninger:
        forsyningstype = _sysfs_tekst(forsyning / 'type')
        if forsyningstype is None:
            er_batteri = forsyning.name.upper().startswith('BAT')
        else:
            er_batteri = forsyningstype.lower() == 'battery'
        if er_batteri:
            batterier.append(forsyning)
            continue
        online = _sysfs_tekst(forsyning / 'online')
        if online == '1':
            mains_signaler.append(True)
        elif online == '0':
            mains_signaler.append(False)

    if not batterier:
        return BatteriStatus()

    energi = [_sysfs_energi(sti) for sti in batterier]
    if all(par is not None for par in energi):
        samlet_nu = sum(par[0] for par in energi)
        samlet_fuld = sum(par[1] for par in energi)
        percent = round(100 * samlet_nu / samlet_fuld) if samlet_fuld else None
    else:
        # Capacity values are not comparable across differently sized packs;
        # use the lowest known value until complete energy data is available.
        procenter = [procent for procent in (_sysfs_procent(sti) for sti in batterier)
                     if procent is not None]
        percent = min(procenter) if procenter else None
    tilstande = []
    for sti in batterier:
        tilstand = _sysfs_tekst(sti / 'status')
        if tilstand:
            tilstande.append(tilstand.lower())
    oplader = True if 'charging' in tilstande else (
        False if any(tilstand in ('discharging', 'not charging', 'full') for tilstand in tilstande)
        else None)
    if True in mains_signaler:
        stroemforsyning = True
    elif False in mains_signaler:
        stroemforsyning = False
    elif 'charging' in tilstande or 'full' in tilstande:
        stroemforsyning = True
    elif 'discharging' in tilstande:
        stroemforsyning = False
    else:
        stroemforsyning = None
    return BatteriStatus(percent, oplader, stroemforsyning, True)


def batteri_tekst(status):
    """Return the short, always-visible status used in the pupil bar."""
    if not status or not status.batteri_fundet:
        return ''
    dele = []
    if status.percent is not None:
        dele.append(f'Batteri {status.percent} %')
    else:
        dele.append('Batteri')
    if status.oplader is True:
        dele.append('Oplader')
    elif status.stroemforsyning is True:
        dele.append('Tilsluttet strøm')
    elif status.stroemforsyning is False:
        dele.append('På batteri')
    else:
        dele.append('Strømstatus ukendt')
    return ' · '.join(dele)


def batteri_advarsel(status):
    """Return a gentle inline warning, or ``None`` when no warning is needed."""
    if (not status or not status.batteri_fundet or status.percent is None or
            status.stroemforsyning is True or status.oplader is True):
        return None
    if status.percent <= BATTERI_KRITISK:
        return 'Kritisk batteri · Tilslut strøm nu'
    if status.percent <= BATTERI_LAVT:
        return 'Lavt batteri · Tilslut strøm'
    return None


def lokal_status(konf, timeout=0.5):
    """Read the loopback project service's bounded health snapshot.

    The kiosk start page is a ``file:`` document and cannot make a safe CORS
    health request.  The privileged, root-authenticated status heartbeat is
    the right place to carry readiness and the current local app navigation.
    """
    raw = konf.get('lokale_app_urler', {}).get('projekter', '')
    try:
        url = urlsplit(raw)
        if url.scheme != 'http' or url.hostname != '127.0.0.1' or not url.port:
            return None
        path = '/_elevhub/health'
        connection = http.client.HTTPConnection(url.hostname, url.port, timeout=timeout)
        try:
            connection.request('GET', path, headers={'Host': f'127.0.0.1:{url.port}'})
            response = connection.getresponse()
            if response.status != 200:
                return None
            data = json.loads(response.read(64 * 1024))
        finally:
            connection.close()
        if not isinstance(data, dict) or data.get('local') is not True:
            return None
        apps = data.get('apps')
        navigation = data.get('navigation')
        if not isinstance(apps, list) or len(apps) > 32:
            return None
        ready = []
        ids = set()
        for app in apps:
            if not isinstance(app, dict) or not isinstance(app.get('id'), str):
                return None
            app_id = app['id']
            if app_id in ids or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,31}', app_id):
                return None
            ids.add(app_id)
            if type(app.get('ready', True)) is not bool:
                return None
            ready.append({'id': app_id, 'ready': app.get('ready', True)})
        if navigation is None:
            return {'apps': ready, 'navigation': None}
        if not isinstance(navigation, dict):
            return None
        nav_id = navigation.get('id')
        nav_version = navigation.get('version')
        if nav_id != 'start' and nav_id not in ids:
            return None
        if not isinstance(nav_version, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,128}', nav_version):
            return None
        return {'apps': ready, 'navigation': {'id': nav_id, 'version': nav_version}}
    except (OSError, ValueError, TypeError, json.JSONDecodeError, http.client.HTTPException):
        return None


class Bjaelke:
    def __init__(self, konf, *, config_path=KIOSK_CONFIG):
        # Import only when the graphical process starts; status helpers/tests
        # must also work on headless controller/WSL environments.
        global tk
        import tkinter as tk
        self.konf = konf
        self.rod = tk.Tk(className='elevbjaelke')
        self.rod.protocol('WM_DELETE_WINDOW', lambda: None)
        self._skaermstoerrelse(*screen_size(self.rod))
        watch_screen(self.rod, self._skaermstoerrelse)
        self.rod.configure(bg='white')
        try:
            self.rod.wm_attributes('-type', 'dock')
        except tk.TclError:
            pass
        self.rod.wm_attributes('-topmost', True)
        self.rod.overrideredirect(False)

        self.internet_aaben = True
        # A cold-start network outage is an offline workshop mode.  A valid
        # response (or a reachable-but-invalid response) changes this to
        # online; only transport unavailability returns to offline mode.
        self.server_status = 'offline'
        self.local_navigation_version = None
        self.besked_timer = None
        self.laas = threading.Lock()
        self.navigation_busy = False
        # The overlay is deliberately local to this Tk process. It keeps the
        # current Chromium document alive, so Scratch work can remain in the
        # open editor while a teacher temporarily closes the workshop.
        # A modal confirmation loses its grab to the teacher's overlay.
        # Do not leave an old power action hidden behind the editor.
        self.pause_overlay = PauseOverlay(
            self.rod, before_show=lambda: self.power.cancel(restore_focus=False))

        self.config_path = Path(config_path)
        self.profile_stamp = None
        self.ramme = ramme = tk.Frame(self.rod, bd=0, padx=12)
        ramme.pack(fill='both', expand=True)
        ramme.grid_rowconfigure(0, weight=1)
        ramme.grid_columnconfigure(1, weight=1)

        from toolbar_style import ToolbarStyle
        self.style = ToolbarStyle(self.rod)
        self.start = self.style.button(ramme, 'Home', text='  Til start', command=self.til_start)
        self.start.grid(row=0, column=0, sticky='ns', pady=8, padx=(0, 16))

        # Device name, transient notices and update progress share the flexible
        # slot, leaving room for the power controls even when a USB is present.
        self.info = tk.Frame(ramme, width=1, height=HOEJDE)
        self.info.grid_propagate(False)
        self.info.grid(row=0, column=1, sticky='nsew', padx=(0, 8))
        self.info.grid_columnconfigure(0, weight=1)
        self.info.grid_rowconfigure(0, weight=1)
        self.tekst = tk.Label(self.info, text=self.konf['computer_visning'], anchor='w', justify='left')
        self.tekst.grid(row=0, column=0, sticky='nsew')
        self.opdateringsstatus = tk.Label(self.info, anchor='w', justify='left')
        self.info.bind('<Configure>', self._resize_status)

        self.usb_tekst = tk.Label(ramme, justify='left', anchor='w')
        self.usb_knap = self.style.button(ramme, text='Tag USB ud', command=self.skub_ud)
        self.usb_navn = ''
        self.batteri = tk.Frame(ramme)
        self.batteri_status = tk.Label(self.batteri, anchor='w')
        self.batteri_status.pack(anchor='w')
        self.batteri_advarsel = tk.Label(self.batteri, anchor='w')
        self.deler = tk.Frame(ramme, width=1)
        self.deler.grid(row=0, column=5, sticky='ns', pady=16, padx=(4, 10))

        from workshop_launcher import attach
        self.workshop_launcher = attach(None, self)
        # Return uses the same save/continue flow as the visible Home button,
        # including while another workshop or browser window owns focus.
        from admin_shortcuts import GlobalShortcut
        try:
            self.home_shortcut = GlobalShortcut(self.rod, 'b', self.til_start)
        except Exception as exc:
            print(f'Ctrl+Alt+B: {exc}', file=sys.stderr)
        try:
            from audio_keys import AudioKeys
            self.audio_keys = AudioKeys(self.rod, paused=lambda: self.pause_overlay.paused,
                                        notify=lambda text: self.besked(text, 2))
        except Exception as exc:
            print(f'Lydtaster: {exc}', file=sys.stderr)
        if self.config_path.with_name('admin-login.json').is_file():
            try:
                self.admin_shortcut = GlobalShortcut(self.rod, 'a', self.admin_login)
            except Exception as exc:
                print(f'Ctrl+Alt+A: {exc}', file=sys.stderr)

        from power_controls import PowerControls
        self.power_slot = tk.Frame(ramme)
        self.power_slot.grid(row=0, column=6, sticky='ns')
        self.power = PowerControls(self.rod, self.power_slot, paused=lambda: self.pause_overlay.paused,
                                   before_power=self.afslut_foer, button_factory=self.style.button)
        ramme.bind('<Configure>', self._tilpas_bjaelke)
        self._style(self.konf)
        self.tjek_tema()

        self._melding = None
        self.rod.after(500, self.meld)
        self.rod.after(1000, self.tjek_usb)
        self.rod.after(1000, self.tjek_batteri)
        self.rod.after(1000, self.tjek_opdatering)
        self.rod.after(2000, self.tjek_vinduer)

    def _skaermstoerrelse(self, bredde, _hoejde):
        self.rod.geometry(f'{bredde}x{HOEJDE}+0+0')

    def _tilpas_bjaelke(self, event):
        # Leave space for a readable warning on an 800x600 projector.
        smal = event.width < 960
        self.ramme.configure(padx=4 if smal else 12)
        self.start.grid_configure(padx=(0, 4 if smal else 16))
        self.power.frame.pack_configure(padx=0 if smal else (6, 10))
        if smal:
            self.deler.grid_remove()
        else:
            self.deler.grid()
        self.vis_usb()

    def _resize_status(self, event):
        for label in (self.tekst, self.opdateringsstatus):
            label.configure(wraplength=max(1, event.width - 6))

    def _style(self, appearance):
        from tkinter import font
        from toolbar_style import contrast_ink, mix
        bg, dark = apply_theme(appearance.get('theme'), appearance.get('brand'), appearance.get('brand_dark'))
        ink = contrast_ink(bg)
        family = {'manrope': 'Manrope', 'metrophobic': 'Metrophobic'}.get(appearance.get('font'), 'Manrope')
        if family not in font.families(self.rod):
            family = 'DejaVu Sans'
        for frame in (self.ramme, self.info, self.batteri, self.power_slot, self.power.frame):
            frame.configure(bg=bg)
        self.deler.configure(bg=mix(bg, ink, .40))
        for label in (self.tekst, self.opdateringsstatus, self.batteri_status, self.batteri_advarsel, self.usb_tekst):
            label.configure(bg=bg, fg=ink, bd=0, padx=0, pady=0, font=(family, -14))
        self.tekst.configure(font=(family, -16, 'bold'))
        self.batteri_status.configure(font=(family, -14, 'bold'))
        self.batteri_advarsel.configure(font=(family, -13))
        self.power.accent, self.power.accent_dark = bg, dark
        self.style.apply(bg, dark, family)
        if self.workshop_launcher is not None:
            # Share the toolbar's validated palette with the already open home page.
            theme = appearance.get('theme')
            self.workshop_launcher.colours = {
                'theme': theme if theme in THEME_COLORS else 'red', 'brand': bg, 'brand_dark': dark}

    def tjek_tema(self):
        manifest = self.config_path.parent / 'local-appearance' / 'manifest.json'
        try:
            try:
                info = manifest.stat()
                stamp = (info.st_ino, info.st_mtime_ns, info.st_size)
            except FileNotFoundError:
                stamp = ()
            if stamp != self.profile_stamp:
                self._style(toolbar_appearance(self.config_path, self.konf))
                self.profile_stamp = stamp
        except (OSError, ValueError):
            # Keep the last working appearance while a profile is unavailable.
            pass
        self.rod.after(3000, self.tjek_tema)

    # --- start og beskeder --------------------------------------------------------------
    def admin_login(self):
        if self.pause_overlay.paused or getattr(self, 'admin_login_busy', False):
            return
        self.admin_login_busy = True
        # This changes only the active console. Projects and the X session stay alive.
        def open_login():
            try:
                subprocess.run(['sudo', '-n', '/usr/local/sbin/elevhub-admin-login'],
                               check=True, capture_output=True, timeout=25)
            except (OSError, subprocess.SubprocessError):
                self.rod.after(0, lambda: self.besked('Admin-login kunne ikke åbnes.'))
            finally:
                self.rod.after(0, lambda: setattr(self, 'admin_login_busy', False))
        threading.Thread(target=open_login, daemon=True).start()

    def luk_internetvinduer(self):
        """Luk almindelige browservinduer pænt (Ctrl+Shift+W). Rør aldrig app-vinduet eller en
        gem-/åbn-dialog: kun vinduer med rollen "browser" er internetvinduer."""
        lukkede = 0
        for vindue in xdo('search', '--onlyvisible', '--classname', ALMINDELIGT_VINDUE):
            rolle = subprocess.run(['xprop', '-id', vindue, 'WM_WINDOW_ROLE'], capture_output=True, text=True).stdout
            if '"browser"' not in rolle:
                continue
            xdo('windowactivate', '--sync', vindue, 'key', '--clearmodifiers', 'ctrl+shift+w')
            lukkede += 1
        return lukkede

    def til_start(self):
        self.afslut_foer(lambda: threading.Thread(target=self._til_start, daemon=True).start())

    def afslut_foer(self, action, reason='home', completed=None):
        """Serialize exits; Tk only changes windows after every editor agrees."""
        if self.pause_overlay.paused or getattr(self, 'navigation_busy', False):
            if completed:
                completed({'state': 'cancelled'})
            return False
        self.navigation_busy = True
        self.start.configure(state='disabled')

        def deliver(result):
            try:
                if result.get('state') == 'completed' and not self.pause_overlay.paused:
                    action()
                elif result.get('state') == 'completed':
                    result = {'state': 'cancelled'}
                elif result.get('state') == 'error':
                    self.besked(result.get('message') or 'Værkstedet kunne ikke afsluttes. Dit arbejde er stadig åbent.')
            except Exception:
                result = {'state': 'error', 'message': 'Det næste værksted kunne ikke åbnes. Prøv igen.'}
                self.besked(result['message'])
            finally:
                self.navigation_busy = False
                self.start.configure(state='normal')
                if completed:
                    completed(result)

        def finish():
            from workshop_launcher import finish_web_sessions
            try:
                windows = xdo('search', '--onlyvisible', '--classname', APP_VINDUE)
                editor = next((wid for wid in reversed(windows) if not self.paa_start(wid)), None)
                if editor and reason == 'home':
                    # The global shortcut also works outside Chromium. Make
                    # its save/continue question visible before waiting for it.
                    xdo('windowactivate', '--sync', editor, check=True)
                # The start page is available even when project services are down.
                result = (finish_web_sessions(reason) if editor or not windows
                          else {'state': 'completed'})
                self.rod.after(0, lambda: deliver(result))
            except Exception:
                self.rod.after(0, lambda: deliver({'state': 'error',
                    'message': 'Værkstedet kunne ikke afsluttes. Dit arbejde er stadig åbent. Prøv igen.'}))
        threading.Thread(target=finish, daemon=True, name='workshop-finish').start()
        return True

    def _til_start(self):
        """Luk internetvinduer, og gå tilbage i app-vinduet, til startsiden vises.
        Chromium slår "Hjem" (Alt+Home) fra i app-vinduer, men "Tilbage" (Alt+venstre) virker.
        Kommer vi ikke frem, lukkes app-vinduet; kiosksessionen starter det igen på startsiden."""
        with self.laas:
            self.luk_internetvinduer()
            for vindue in xdo('search', '--onlyvisible', '--classname', APP_VINDUE):
                # Every project has acknowledged finish before this method is
                # called. Never press Escape: it can dismiss a save dialog.
                xdo('windowactivate', '--sync', vindue)
                for _ in range(15):
                    if self.paa_start(vindue):
                        break
                    xdo('windowactivate', '--sync', vindue, 'key', '--clearmodifiers', 'alt+Left')
                    for _ in range(8):                      # vent op til 2 s på, at siden skifter
                        time.sleep(0.25)
                        if self.paa_start(vindue):
                            break
                else:
                    # Only this deliberate toolbar recovery may close the protected container.
                    subprocess.run(['xprop', '-id', vindue, '-f', '_ELEVHUB_ALLOW_CLOSE_ONCE', '32c',
                                    '-set', '_ELEVHUB_ALLOW_CLOSE_ONCE', str(int(time.time()) + 5)],
                                   capture_output=True, timeout=5, check=True)
                    xdo('windowactivate', '--sync', vindue, 'key', '--clearmodifiers', 'ctrl+w')

    @staticmethod
    def paa_start(vindue):
        navn = subprocess.run(['xdotool', 'getwindowname', vindue], capture_output=True, text=True).stdout
        return navn.startswith(START_TITEL)

    def besked(self, tekst, sekunder=10):
        self.tekst.configure(text=tekst)
        self.tekst.tkraise()
        if self.besked_timer:
            self.rod.after_cancel(self.besked_timer)
        def restore():
            self.besked_timer = None
            self.tekst.configure(text=self.konf['computer_visning'])
            if self.opdateringsstatus.winfo_ismapped():
                self.opdateringsstatus.tkraise()
        self.besked_timer = self.rod.after(sekunder * 1000, restore)

    def tjek_opdatering(self):
        """Show only a current, local, root-owned update heartbeat."""
        text = message(read_status(STATUS_PATH, boot_id=current_boot_id()))
        if text:
            self.opdateringsstatus.configure(text=text.capitalize())
            self.opdateringsstatus.grid(row=0, column=0, sticky='nsew')
            if not self.besked_timer:
                self.opdateringsstatus.tkraise()
        else:
            self.opdateringsstatus.grid_remove()
        self.vis_usb()
        self.rod.after(1000, self.tjek_opdatering)

    # --- melding til elevhubben ---------------------------------------------------------
    def meld(self):
        # A request can outlast the poll interval. A late timeout from an
        # earlier poll must never unlock a pause confirmed by a newer one.
        if self._melding is None or not self._melding.is_alive():
            self._melding = threading.Thread(target=self._meld, daemon=True)
            self._melding.start()
        self.rod.after(3000, self.meld)

    def _meld(self):
        usb = usb_noegler()
        data = {'computer': self.konf['computer'], 'kilde': 'bjaelke', 'version': anvendt_version(),
                'usb': os.path.basename(usb[0][1]) if usb else None}
        local = lokal_status(self.konf)
        pending_navigation = None
        if local is not None:
            data['local_apps'] = local['apps']
            navigation = local['navigation']
            if (navigation is not None
                    and navigation['version'] != getattr(self, 'local_navigation_version', None)):
                data['visning'] = navigation['id']
                pending_navigation = navigation['version']
        elif self.konf.get('lokale_app_urler'):
            # A missing local service is a readiness failure, not a reason to
            # leave the teacher-facing app cards falsely marked ready.
            data['local_apps'] = []
        overlay = getattr(self, 'pause_overlay', None)
        ack = overlay.acknowledgement() if overlay is not None else None
        if ack is not None:
            # Acknowledgement is sent separately from the desired pause state:
            # the server must never treat a requested overlay as visible before
            # Tk has made it visible on this machine.
            data['pause_ack'] = ack
        try:
            svar = hent_json(self.konf['hub'], '/api/status', token=self.konf['ui_token'],
                             computer=self.konf['computer'], ca_fil=self.konf['ca_fil'],
                             usikker_test=self.konf.get('usikker_test', False),
                             data=data, timeout=4)
        except Exception as fejl:
            # Transport loss is deliberately permissive: the local workshop
            # catalogue and local apps remain usable while the hub is down.
            # HTTP/auth/TLS failures are reachable-server failures and must
            # retain the closed state until a valid policy is received.
            if server_utilgaengelig(fejl):
                self.server_status = 'offline'
                self.internet_aaben = True
                self.rod.after(0, self.pause_overlay.offline)
            else:
                self.server_status = 'online'
                self.internet_aaben = False
            return
        self.server_status = 'online'
        if not isinstance(svar, dict) or not isinstance(svar.get('apps'), list):
            self.internet_aaben = False
            return
        # Match the start page's whole-list check. A bad app entry closes
        # Internet but must not suppress a separate screen pause.
        gyldig_liste = all(isinstance(app, dict) and isinstance(app.get('id'), str)
                           and app['id'].strip() and type(app.get('aaben')) is bool
                           for app in svar['apps'])
        self.internet_aaben = gyldig_liste and next(
            (app['aaben'] for app in svar['apps'] if app['id'] == self.konf['internet_app']), False)
        if pending_navigation is not None:
            # Do not acknowledge a navigation state that the hub did not
            # accept.  A service restart gets a fresh version and therefore
            # resets a stale app view back to its new health snapshot.
            self.local_navigation_version = pending_navigation
        pause = svar.get('pause')
        if overlay is not None and isinstance(pause, dict):
            self.rod.after(0, lambda p=pause: overlay.update_pause(p))
        # A closed workshop gets an attention overlay, but the browser window
        # is intentionally left alone. When it is opened again the overlay is
        # removed and the live project is still in the same editor document.
        if overlay is not None:
            lukket_app = svar.get('lukket_app')
            lukket = bool(lukket_app) or svar.get('gaa_hjem') is True
            vaerksted = lukket_app if isinstance(lukket_app, str) else 'værkstedet'
            self.rod.after(0, lambda lukket=lukket, navn=vaerksted:
                           overlay.update_workshop_closed(lukket, navn))

    def tjek_vinduer(self):
        self.pause_overlay.check_stale()
        # Internetvinduer må kun findes, når læreren har åbnet Internet (også Ctrl+N-vinduer).
        if not self.internet_aaben and not self.pause_overlay.paused:
            threading.Thread(target=self._luk_hvis_lukket, daemon=True).start()
        self.rod.after(2000, self.tjek_vinduer)

    def _luk_hvis_lukket(self):
        if not self.laas.acquire(blocking=False):
            return
        try:
            if self.luk_internetvinduer():
                self.rod.after(0, lambda: self.besked('Internettet er lukket af læreren.'))
        finally:
            self.laas.release()

    # --- USB ----------------------------------------------------------------------------
    def tjek_usb(self):
        usb = usb_noegler()
        if usb:
            # elevhub-regler peger Chromiums downloads på nøglen, så længe den sidder i.
            navn = os.path.basename(usb[0][1])
            navn = navn if len(navn) <= 18 else navn[:17] + '…'
            self.usb_navn = navn
        else:
            self.usb_navn = ''
        self.vis_usb()
        self.rod.after(2000, self.tjek_usb)

    def vis_usb(self):
        if not self.usb_navn:
            self.usb_knap.grid_remove()
            self.usb_tekst.grid_remove()
            return
        width = self.ramme.winfo_width()
        if width < 1200:
            self.usb_tekst.grid_remove()
            text = 'Tag USB ud'
            if width >= 960 and not self.opdateringsstatus.winfo_manager():
                text += f'\n«{self.usb_navn}»'
            self.usb_knap.configure(text=text)
        else:
            self.usb_tekst.configure(text=f'Gemmer på USB\n«{self.usb_navn}»')
            self.usb_tekst.grid(row=0, column=2, padx=(0, 4))
            self.usb_knap.configure(text='Tag USB ud')
        self.usb_knap.grid(row=0, column=3, sticky='ns', pady=8, padx=(0, 8))

    def tjek_batteri(self):
        status = batteri_status()
        tekst = batteri_tekst(status)
        advarsel = batteri_advarsel(status)
        if not tekst:
            self.batteri.grid_remove()
        else:
            niveau, _, kilde = tekst.partition(' · ')
            if advarsel:
                kategori, _, handling = advarsel.partition(' · ')
                niveau = f'{kategori} · {status.percent} %'
                kilde = handling
            self.batteri_status.configure(text=niveau)
            self.batteri_advarsel.configure(text=kilde)
            self.batteri_advarsel.pack(anchor='w')
            self.batteri.grid(row=0, column=4, padx=(4, 12))
        self.rod.after(10000, self.tjek_batteri)

    def skub_ud(self):
        if self.pause_overlay.paused:
            return
        for enhed, _ in usb_noegler():
            forael = subprocess.run(['lsblk', '-no', 'pkname', enhed], capture_output=True, text=True).stdout.strip()
            ud = subprocess.run(['udisksctl', 'unmount', '-b', enhed], capture_output=True, text=True)
            if ud.returncode != 0:
                self.besked('USB er i brug. Luk filen, og prøv igen.')
                return
            if forael:
                subprocess.run(['udisksctl', 'power-off', '-b', f'/dev/{forael}'], capture_output=True)
        self.besked('Nu kan du tage USB-nøglen ud.')

    def koer(self):
        self.rod.mainloop()


if __name__ == '__main__':
    with open('/etc/elevhub/kiosk.json', encoding='utf-8') as f:
        KONF = json.load(f)
    Bjaelke(KONF).koer()
