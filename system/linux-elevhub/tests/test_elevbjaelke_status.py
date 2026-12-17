import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


FIL = Path(__file__).parents[1] / 'ansible/roles/kiosk/files/elevbjaelke.py'
SPEC = importlib.util.spec_from_file_location('elevbjaelke', FIL)
ELEVBAELKE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ELEVBAELKE)


class AnvendtVersionTest(unittest.TestCase):
    NU = 1_700_000_000

    def version(self, data):
        with tempfile.NamedTemporaryFile('w', encoding='utf-8', delete=False) as fil:
            json.dump(data, fil)
            sti = fil.name
        try:
            return ELEVBAELKE.anvendt_version(sti, nu=self.NU)
        finally:
            Path(sti).unlink()

    def test_gyldig_nu_og_15_sekunder_gammel(self):
        self.assertEqual(self.version({'version': 7, 'tid': self.NU}), 7)
        self.assertEqual(self.version({'version': 7, 'tid': self.NU - 15}), 7)

    def test_16_sekunder_gammel_eller_fremtidig_er_ugyldig(self):
        self.assertEqual(self.version({'version': 7, 'tid': self.NU - 16}), 0)
        self.assertEqual(self.version({'version': 7, 'tid': self.NU + 1}), 0)

    def test_manglende_eller_defekt_fil_er_ugyldig(self):
        with tempfile.NamedTemporaryFile('w', encoding='utf-8', delete=False) as fil:
            sti = fil.name
            fil.write('{"version": 7,')
        try:
            self.assertEqual(ELEVBAELKE.anvendt_version(sti, nu=self.NU), 0)
        finally:
            Path(sti).unlink()
        self.assertEqual(ELEVBAELKE.anvendt_version('findes-ikke.json', nu=self.NU), 0)

    def test_forkerte_datatyper_og_ikke_positive_version_er_ugyldig(self):
        for version in (True, 1.0, '7', 0, -1, None):
            with self.subTest(version=version):
                self.assertEqual(self.version({'version': version, 'tid': self.NU}), 0)
        for tid in (True, '1700000000', None, float('inf'), float('nan'), 10**1000):
            with self.subTest(tid=tid):
                self.assertEqual(self.version({'version': 7, 'tid': tid}), 0)


class BjaelkeKontaktTest(unittest.TestCase):
    def test_timeout_cannot_overtake_a_fresh_pause_response(self):
        bar = ELEVBAELKE.Bjaelke.__new__(ELEVBAELKE.Bjaelke)
        bar._melding = None
        bar.rod = type('Root', (), {'after': lambda self, delay, callback: None})()
        with patch.object(ELEVBAELKE.threading, 'Thread') as thread:
            thread.return_value.is_alive.return_value = True
            bar.meld()
            bar.meld()
            self.assertEqual(thread.return_value.start.call_count, 1)
            thread.return_value.is_alive.return_value = False
            bar.meld()
            self.assertEqual(thread.return_value.start.call_count, 2)

    def test_netfejl_aabner_offline_mode(self):
        bar = ELEVBAELKE.Bjaelke.__new__(ELEVBAELKE.Bjaelke)
        bar.konf = {'computer': 'pc-1', 'hub': 'https://hub:8773', 'ui_token': 'ui-token',
                    'ca_fil': '/ca.pem', 'internet_app': 'internet'}
        bar.internet_aaben = True
        bar.server_status = 'online'
        bar.rod = type('Root', (), {'after': lambda self, _delay, callback: callback()})()
        class Overlay:
            def acknowledgement(self):
                return None
            def offline(self):
                self.called = True
        bar.pause_overlay = Overlay()
        with patch.object(ELEVBAELKE, 'usb_noegler', return_value=[]), \
                patch.object(ELEVBAELKE, 'hent_json', side_effect=OSError('forbindelse')):
            bar._meld()
        self.assertTrue(bar.internet_aaben)
        self.assertEqual(bar.server_status, 'offline')
        self.assertTrue(bar.pause_overlay.called)

    def test_first_valid_reply_after_outage_determines_whether_input_is_paused(self):
        class Overlay(ELEVBAELKE.PauseOverlay):
            def _show(self, _title, _message):
                self._shown = True

            def _destroy(self):
                self._shown = False

        bar = ELEVBAELKE.Bjaelke.__new__(ELEVBAELKE.Bjaelke)
        bar.konf = {'computer': 'pc-1', 'hub': 'https://hub:8773', 'ui_token': 'ui-token',
                    'ca_fil': '/ca.pem', 'internet_app': 'internet'}
        bar.rod = type('Root', (), {'after': lambda self, _delay, callback: callback()})()
        bar.pause_overlay = Overlay(bar.rod, clock=lambda: 10, wall_clock=lambda: 50000)
        active = {'apps': [], 'pause': {'version': 4, 'paused': True, 'until': 100, 'remaining': 60}}
        released = {'apps': [], 'pause': {'version': 5, 'paused': False, 'until': None}}
        # Cold boot offline, server confirms, network drops, same pause resumes,
        # then the teacher ends it before the computer reconnects.
        replies = [TimeoutError(), active, ConnectionResetError(), active, TimeoutError(), released]
        with patch.object(ELEVBAELKE, 'usb_noegler', return_value=[]), \
                patch.object(ELEVBAELKE, 'lokal_status', return_value=None), \
                patch.object(ELEVBAELKE, 'hent_json', side_effect=replies) as request:
            for index, expected in enumerate((False, True, False, True, False, False)):
                bar._meld()
                self.assertEqual(bar.pause_overlay.paused, expected, index)
                self.assertEqual(bar.pause_overlay._shown, expected, index)
                self.assertEqual(bar.server_status, 'online' if index % 2 else 'offline')
            self.assertEqual(request.call_args_list[3].kwargs['data']['pause_ack'],
                             {'version': 4, 'shown': False})
            self.assertEqual(bar.pause_overlay.acknowledgement(), {'version': 5, 'shown': False})

    def test_reachable_http_failure_does_not_open_offline_mode(self):
        bar = ELEVBAELKE.Bjaelke.__new__(ELEVBAELKE.Bjaelke)
        bar.konf = {'computer': 'pc-1', 'hub': 'https://hub:8773', 'ui_token': 'ui-token',
                    'ca_fil': '/ca.pem', 'internet_app': 'internet'}
        bar.internet_aaben = True
        bar.server_status = 'offline'
        bar.rod = type('Root', (), {'after': lambda self, _delay, callback: callback()})()
        bar.pause_overlay = type('Overlay', (), {'acknowledgement': lambda self: None,
            'offline': lambda self: (_ for _ in ()).throw(
            AssertionError('reachable failure must not release overlay'))})()
        import urllib.error
        with patch.object(ELEVBAELKE, 'usb_noegler', return_value=[]), \
                patch.object(ELEVBAELKE, 'hent_json', side_effect=urllib.error.HTTPError(
                    'https://hub:8773/api/status', 401, 'unauthorized', {}, None)):
            bar._meld()
        self.assertFalse(bar.internet_aaben)
        self.assertEqual(bar.server_status, 'online')

    def test_malformed_reachable_reply_invalidates_old_internet_policy(self):
        bar = ELEVBAELKE.Bjaelke.__new__(ELEVBAELKE.Bjaelke)
        bar.konf = {'computer': 'pc-1', 'hub': 'https://hub:8773', 'ui_token': 'ui-token',
                    'ca_fil': '/ca.pem', 'internet_app': 'internet'}
        bar.rod = type('Root', (), {'after': lambda self, _delay, callback: callback()})()
        bar.pause_overlay = type('Overlay', (), {'acknowledgement': lambda self: None,
            'offline': lambda self: (_ for _ in ()).throw(AssertionError('must stay closed'))})()
        with patch.object(ELEVBAELKE, 'usb_noegler', return_value=[]), \
                patch.object(ELEVBAELKE, 'lokal_status', return_value=None), \
                patch.object(ELEVBAELKE, 'hent_json') as request:
            for reply in (None, {}, {'apps': None}):
                with self.subTest(reply=reply):
                    bar.internet_aaben = True
                    bar.server_status = 'offline'
                    request.return_value = reply
                    bar._meld()
                    self.assertEqual(bar.server_status, 'online')
                    self.assertFalse(bar.internet_aaben)

    def test_invalid_app_entry_closes_internet_without_losing_pause(self):
        bar = ELEVBAELKE.Bjaelke.__new__(ELEVBAELKE.Bjaelke)
        bar.konf = {'computer': 'pc-1', 'hub': 'https://hub:8773', 'ui_token': 'ui-token',
                    'ca_fil': '/ca.pem', 'internet_app': 'internet'}
        bar.rod = type('Root', (), {'after': lambda self, _delay, callback: callback()})()
        bar.pause_overlay = Mock()
        bar.pause_overlay.acknowledgement.return_value = None
        internet = {'id': 'internet', 'aaben': True}
        pause = {'version': 4, 'paused': True, 'until': 100, 'remaining': 60}
        with patch.object(ELEVBAELKE, 'usb_noegler', return_value=[]), \
                patch.object(ELEVBAELKE, 'lokal_status', return_value=None), \
                patch.object(ELEVBAELKE, 'hent_json') as request:
            for entry in (None, {'aaben': True}, {'id': ' ', 'aaben': True},
                          {'id': 'scratch', 'aaben': 'false'}, {'id': 'scratch', 'aaben': 1}):
                with self.subTest(entry=entry):
                    bar.internet_aaben = True
                    bar.pause_overlay.reset_mock()
                    request.return_value = {'apps': [internet, entry], 'pause': pause}
                    bar._meld()
                    self.assertFalse(bar.internet_aaben)
                    self.assertEqual(bar.server_status, 'online')
                    bar.pause_overlay.update_pause.assert_called_once_with(pause)
            request.return_value = {'apps': [internet, {'id': 'scratch', 'aaben': False}]}
            bar._meld()
            self.assertTrue(bar.internet_aaben)


class LokalStatusTest(unittest.TestCase):
    def test_health_snapshot_validates_apps_and_navigation(self):
        class Response:
            status = 200
            def read(self, _limit):
                return json.dumps({'local': True,
                                   'apps': [{'id': 'scratch', 'port': 8792}],
                                   'navigation': {'id': 'scratch', 'version': 'a' * 32}}).encode()
        class Connection:
            def __init__(self, host, port, timeout):
                self.args = (host, port, timeout)
            def request(self, *_args, **_kwargs):
                pass
            def getresponse(self):
                return Response()
            def close(self):
                pass
        with patch.object(ELEVBAELKE.http.client, 'HTTPConnection', Connection):
            result = ELEVBAELKE.lokal_status(
                {'lokale_app_urler': {'projekter': 'http://127.0.0.1:8791/'}})
        self.assertEqual(result['apps'], [{'id': 'scratch', 'ready': True}])
        self.assertEqual(result['navigation']['id'], 'scratch')

    def test_health_without_navigation_still_reports_readiness(self):
        class Response:
            status = 200
            def read(self, _limit):
                return b'{"local":true,"apps":[],"navigation":null}'
        class Connection:
            def __init__(self, *args, **kwargs): pass
            def request(self, *args, **kwargs): pass
            def getresponse(self): return Response()
            def close(self): pass
        with patch.object(ELEVBAELKE.http.client, 'HTTPConnection', Connection):
            self.assertEqual(ELEVBAELKE.lokal_status(
                {'lokale_app_urler': {'projekter': 'http://127.0.0.1:8791/'}})['apps'], [])

    def test_navigation_is_sent_once_and_committed_after_hub_post(self):
        bar = ELEVBAELKE.Bjaelke.__new__(ELEVBAELKE.Bjaelke)
        bar.konf = {'computer': 'pc-1', 'hub': 'https://hub:8773', 'ui_token': 'ui-token',
                    'ca_fil': '/ca.pem', 'internet_app': 'internet',
                    'lokale_app_urler': {'projekter': 'http://127.0.0.1:8791/'}}
        bar.internet_aaben = False
        bar.local_navigation_version = None
        local = {'apps': [{'id': 'scratch', 'ready': True}],
                 'navigation': {'id': 'scratch', 'version': 'b' * 32}}
        with patch.object(ELEVBAELKE, 'usb_noegler', return_value=[]), \
                patch.object(ELEVBAELKE, 'anvendt_version', return_value=2), \
                patch.object(ELEVBAELKE, 'lokal_status', return_value=local), \
                patch.object(ELEVBAELKE, 'hent_json', return_value={'apps': [
                    {'id': 'internet', 'aaben': False}]} ) as post:
            bar._meld()
            bar._meld()
        first = post.call_args_list[0].kwargs['data']
        second = post.call_args_list[1].kwargs['data']
        self.assertEqual(first['visning'], 'scratch')
        self.assertEqual(first['local_apps'], [{'id': 'scratch', 'ready': True}])
        self.assertNotIn('visning', second)


class SkolefarverTest(unittest.TestCase):
    def tearDown(self):
        ELEVBAELKE.apply_theme('red')

    def test_skolefarver_vinder_over_temaet(self):
        self.assertEqual(ELEVBAELKE.apply_theme('green', '#1f5a8c', '#143c5e'), ('#1f5a8c', '#143c5e'))
        self.assertEqual((ELEVBAELKE.BRAND, ELEVBAELKE.BRAND_MOERK), ('#1f5a8c', '#143c5e'))

    def test_uden_skolefarver_er_temaet_uaendret(self):
        for tema, farver in ELEVBAELKE.THEME_COLORS.items():
            self.assertEqual(ELEVBAELKE.apply_theme(tema), farver)
            self.assertEqual(ELEVBAELKE.apply_theme(tema, None, None), farver)
        self.assertEqual(ELEVBAELKE.apply_theme(None), ELEVBAELKE.THEME_COLORS['red'])

    def test_ugyldige_skolefarver_falder_tilbage_til_temaet(self):
        for brand, dark in (('#1f5a8c', None), ('#1F5A8C', '#143c5e'), ('blue', '#143c5e'),
                            ('#1f5a8c', '#143c5e' + chr(10)), (['#1f5a8c'], '#143c5e')):
            with self.subTest(brand=brand, dark=dark):
                self.assertEqual(ELEVBAELKE.apply_theme('yellow', brand, dark),
                                 ELEVBAELKE.THEME_COLORS['yellow'])


if __name__ == '__main__':
    unittest.main()
