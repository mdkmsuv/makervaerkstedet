"""Pure sysfs tests for the pupil-bar battery indicator."""

from __future__ import annotations

import importlib.util
import json
from unittest.mock import Mock, patch
import tempfile
import unittest
import os
import shutil
import sys
from pathlib import Path


_ROOT = Path(__file__).parents[1]
_FILE = _ROOT / 'ansible' / 'roles' / 'kiosk' / 'files' / 'elevbjaelke.py'
_SPEC = importlib.util.spec_from_file_location('elevbjaelke_batteri_test', _FILE)
ELEVBAELKE = importlib.util.module_from_spec(_SPEC)
assert _SPEC.loader is not None
_SPEC.loader.exec_module(ELEVBAELKE)

try:
    sys.path.insert(0, str(_ROOT / 'tests'))
    from test_pause_overlay_x11 import _Xvfb
except (ImportError, OSError):  # pragma: no cover - Linux/WSL only
    _Xvfb = None


def _write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value, encoding='ascii')


class BatteriStatusTest(unittest.TestCase):
    def test_missing_battery_is_hidden(self):
        with tempfile.TemporaryDirectory() as directory:
            status = ELEVBAELKE.batteri_status(directory)
        self.assertFalse(status.batteri_fundet)
        self.assertEqual(ELEVBAELKE.batteri_tekst(status), '')
        self.assertIsNone(ELEVBAELKE.batteri_advarsel(status))

    def test_discharge_percentage_and_low_warning(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            _write(root / 'BAT0/type', 'Battery\n')
            _write(root / 'BAT0/capacity', '18\n')
            _write(root / 'BAT0/status', 'Discharging\n')
            _write(root / 'AC/online', '0\n')
            status = ELEVBAELKE.batteri_status(root)
        self.assertEqual(status.percent, 18)
        self.assertFalse(status.oplader)
        self.assertFalse(status.stroemforsyning)
        self.assertEqual(ELEVBAELKE.batteri_tekst(status), 'Batteri 18 % · På batteri')
        self.assertEqual(ELEVBAELKE.batteri_advarsel(status), 'Lavt batteri · Tilslut strøm')

    def test_critical_warning_is_suppressed_when_charging(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            _write(root / 'BAT0/type', 'Battery\n')
            _write(root / 'BAT0/capacity', '4\n')
            _write(root / 'BAT0/status', 'Charging\n')
            _write(root / 'AC/online', '1\n')
            status = ELEVBAELKE.batteri_status(root)
        self.assertTrue(status.oplader)
        self.assertTrue(status.stroemforsyning)
        self.assertEqual(ELEVBAELKE.batteri_tekst(status), 'Batteri 4 % · Oplader')
        self.assertIsNone(ELEVBAELKE.batteri_advarsel(status))

    def test_unknown_capacity_does_not_invent_a_percentage(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            _write(root / 'BAT0/type', 'Battery\n')
            _write(root / 'BAT0/capacity', 'unknown\n')
            _write(root / 'BAT0/status', 'Unknown\n')
            status = ELEVBAELKE.batteri_status(root)
        self.assertIsNone(status.percent)
        self.assertEqual(ELEVBAELKE.batteri_tekst(status), 'Batteri · Strømstatus ukendt')
        self.assertIsNone(ELEVBAELKE.batteri_advarsel(status))

    def test_missing_status_is_unknown_instead_of_crashing(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            _write(root / 'BAT0/type', 'Battery\n')
            _write(root / 'BAT0/capacity', '64\n')
            status = ELEVBAELKE.batteri_status(root)
        self.assertEqual(status.percent, 64)
        self.assertIsNone(status.oplader)
        self.assertIsNone(status.stroemforsyning)
        self.assertEqual(ELEVBAELKE.batteri_tekst(status), 'Batteri 64 % · Strømstatus ukendt')

    def test_negative_energy_is_unknown_not_zero(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            _write(root / 'BAT0/type', 'Battery\n')
            _write(root / 'BAT0/energy_now', '-1\n')
            _write(root / 'BAT0/energy_full', '500\n')
            _write(root / 'BAT0/status', 'Discharging\n')
            status = ELEVBAELKE.batteri_status(root)
        self.assertIsNone(status.percent)

    def test_multiple_batteries_use_total_energy_or_conservative_minimum(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            _write(root / 'BAT0/type', 'Battery\n')
            _write(root / 'BAT0/energy_now', '900\n')
            _write(root / 'BAT0/energy_full', '1000\n')
            _write(root / 'BAT0/status', 'Discharging\n')
            _write(root / 'BAT1/type', 'Battery\n')
            _write(root / 'BAT1/energy_now', '100\n')
            _write(root / 'BAT1/energy_full', '500\n')
            _write(root / 'BAT1/status', 'Discharging\n')
            weighted = ELEVBAELKE.batteri_status(root)
            _write(root / 'BAT1/energy_now', '-1\n')
            _write(root / 'BAT1/energy_full', '500\n')
            conservative = ELEVBAELKE.batteri_status(root)
        self.assertEqual(weighted.percent, 67)
        self.assertEqual(conservative.percent, 90)

    def test_energy_values_are_a_safe_fallback_for_missing_capacity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            _write(root / 'BAT0/type', 'Battery\n')
            _write(root / 'BAT0/energy_now', '250\n')
            _write(root / 'BAT0/energy_full', '500\n')
            _write(root / 'BAT0/status', 'Discharging\n')
            status = ELEVBAELKE.batteri_status(root)
        self.assertEqual(status.percent, 50)


@unittest.skipUnless(_Xvfb is not None and shutil.which('Xvfb') and sys.platform.startswith('linux'),
                     'private Xvfb is required')
class BatteriLayoutX11Test(unittest.TestCase):
    def test_real_bar_profile_changes_and_busy_layout(self):
        import power_controls
        from contextlib import ExitStack
        with _Xvfb.tk_session(), tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
            root = Path(directory)
            config = {'computer': 'test', 'computer_visning': 'Kiosk med langt navn', 'theme': 'green'}
            (root/'admin-login.json').write_text('{}')
            stack.enter_context(patch('admin_shortcuts.GlobalShortcut'))
            stack.enter_context(patch('workshop_launcher.attach'))
            stack.enter_context(patch.object(ELEVBAELKE.Bjaelke, 'meld'))
            stack.enter_context(patch.object(ELEVBAELKE.Bjaelke, 'tjek_vinduer'))
            bar = ELEVBAELKE.Bjaelke(config, config_path=root/'kiosk.json')
            stack.callback(_Xvfb.close_toolbar, bar.rod)
            bar.rod.geometry('1024x60+0+0')
            bar.rod.update()
            self.assertEqual(bar.ramme.cget('bg'), ELEVBAELKE.THEME_COLORS['green'][0])

            base = root/'local-appearance'
            base.mkdir()
            manifest = base/'manifest.json'
            for accent, ink in [('#80364c', '#ffffff'), ('#fff3a1', '#000000')]:
                manifest.write_text(json.dumps({'schemaVersion':1, 'theme':'red', 'school_name':'Testskole',
                                                'brand':accent, 'brand_dark':'#542033', 'style':{}}))
                bar.tjek_tema()
                self.assertEqual(bar.ramme.cget('bg'), accent)
                self.assertEqual(bar.workshop_launcher.colours, {'theme': 'red', 'brand': accent, 'brand_dark': '#542033'})
                self.assertEqual(bar.batteri_status.cget('fg'), ink)
                self.assertEqual(bar.power.accent, accent)
            manifest.write_text('{')
            bar.tjek_tema()
            self.assertEqual(bar.ramme.cget('bg'), '#fff3a1')
            self.assertEqual(bar.workshop_launcher.colours['brand'], '#fff3a1')

            with patch.object(ELEVBAELKE, 'usb_noegler', return_value=[('/dev/test','/media/elev/Min-projektmappe')]), \
                 patch.object(ELEVBAELKE, 'batteri_status', return_value=ELEVBAELKE.BatteriStatus(4, False, False, True)), \
                 patch.object(ELEVBAELKE, 'message', return_value='OPDATERING FEJLEDE · GENDANNELSE KRÆVER HJÆLP · BED LÆREREN OM HJÆLP'):
                bar.tjek_usb()
                bar.tjek_batteri()
                bar.tjek_opdatering()
                bar.rod.update_idletasks()
            controls = [bar.start, bar.usb_knap, *bar.power.buttons]
            for name, accent in [('dark', '#80364c'), ('light', '#fff3a1')]:
                manifest.write_text(json.dumps({'schemaVersion':1, 'theme':'red', 'school_name':'Testskole',
                                                'brand':accent, 'brand_dark':'#542033', 'style':{}}))
                bar.tjek_tema()
                bar.rod.update_idletasks()
                for control in controls:
                    self.assertTrue(control.winfo_ismapped())
                    self.assertGreaterEqual(control.winfo_height(), 44)
                    self.assertGreaterEqual(control.winfo_width(), control.winfo_reqwidth())
                    self.assertGreaterEqual(control.winfo_rootx(), 0)
                    self.assertLessEqual(control.winfo_rootx()+control.winfo_width(), 1024)
                    self.assertTrue(control.cget('takefocus'))
                for label in (bar.batteri_status, bar.batteri_advarsel, bar.opdateringsstatus):
                    self.assertTrue(label.winfo_ismapped())
                    self.assertGreaterEqual(label.winfo_height(), label.winfo_reqheight(),
                                            (label.cget('text'), label.winfo_width(), label.cget('wraplength')))
                for control, following in zip(controls, controls[1:] + controls[:1]):
                    self.assertEqual(str(control.tk_focusNext()), str(following))
                if os.environ.get('ELEVHUB_TOOLBAR_RENDER_DIR'):
                    from PIL import ImageGrab
                    target = Path(os.environ['ELEVHUB_TOOLBAR_RENDER_DIR'])
                    target.mkdir(parents=True, exist_ok=True)
                    ImageGrab.grab().save(target / ('toolbar-' + name + '.png'))
            # A projector can force an 800x600 desktop. The USB failure and
            # current update warning must still fit with low battery.
            bar.rod.geometry('800x60+0+0')
            bar.rod.update_idletasks()
            self.assertLessEqual(bar.opdateringsstatus.winfo_reqheight(), 60)
            bar.opdateringsstatus.grid_remove()
            bar.vis_usb()
            with patch.object(ELEVBAELKE, 'usb_noegler', return_value=[('/dev/test','/media/elev/Min-projektmappe')]), \
                    patch.object(ELEVBAELKE.subprocess, 'run', return_value=Mock(returncode=1, stdout='')):
                bar.skub_ud()
            bar.rod.update_idletasks()
            self.assertIn('USB', bar.tekst.cget('text'))
            self.assertLessEqual(bar.tekst.winfo_reqheight(), 60)
            for control in controls:
                self.assertGreaterEqual(control.winfo_height(), 44)
                self.assertLessEqual(control.winfo_rootx() + control.winfo_width(), 800)
            bar.rod.geometry('1024x60+0+0')
            bar.rod.update_idletasks()
            self.assertIn('Min-projektmappe', bar.usb_knap.cget('text'))
            with patch.object(power_controls, 'read_status', return_value=None), \
                 patch.object(power_controls, 'request_power') as request:
                trigger = bar.power.buttons[0]
                trigger.focus_force()
                bar.rod.update()
                trigger.event_generate('<space>')
                bar.rod.update()
                self.assertIsNotNone(bar.power.dialog)
                bar.power.dialog.event_generate('<Escape>')
                bar.rod.update()
                self.assertIsNone(bar.power.dialog)
                self.assertEqual(bar.rod.focus_get(), trigger)
                trigger.event_generate('<Tab>')
                bar.rod.update()
                self.assertEqual(bar.rod.focus_get(), bar.power.buttons[1])
                request.assert_not_called()


if __name__ == '__main__':
    unittest.main()
