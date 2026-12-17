from pathlib import Path as _LayoutPath
import sys as _layout_sys
_LAYOUT_ROOT = next(p for p in _LayoutPath(__file__).resolve().parents if (p / 'REPOSITORY-LAYOUT.json').is_file())
_layout_sys.path[:0] = [str(_LAYOUT_ROOT), str(_LAYOUT_ROOT / 'system')]
from repository import source_path, repo_root
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from app.makervaerkstedet import panel_url, render
from app import laser_station

ROOT = Path(__file__).resolve().parent.parent


class StartPageTests(unittest.TestCase):
    def test_station_reads_only_the_public_palette_from_the_configured_admin(self):
        requests = []
        profile = {'theme': 'green', 'brand': '#7452a1', 'brand_dark': '#553879',
                   'style': {'website_css': '/school-appearance/website.css'}}

        class ProfileServer(BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append((self.path, self.headers.get('Cookie')))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(profile).encode('utf-8'))

            def log_message(self, *_):
                pass

        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'makervaerkstedet.json'
            with ThreadingHTTPServer(('127.0.0.1', 0), ProfileServer) as admin:
                config.write_text(json.dumps({'admin_url': f'http://127.0.0.1:{admin.server_port}/kontrolpanel'}))

                class FakeStation:
                    navigation_config = config
                    queue = laser_station.QueueClient('http://127.0.0.1:1')

                FakeStation.queue.cookie = 'synthetic-cookie'
                with laser_station.create_station_server(FakeStation(), 0) as station:
                    admin_thread = threading.Thread(target=admin.serve_forever, daemon=True)
                    station_thread = threading.Thread(target=station.serve_forever, daemon=True)
                    admin_thread.start()
                    station_thread.start()
                    try:
                        connection = http.client.HTTPConnection('127.0.0.1', station.server_port)
                        connection.request('GET', '/api/station/school-appearance')
                        response = connection.getresponse()
                        self.assertEqual(response.status, 200)
                        self.assertEqual(json.loads(response.read()), {key: profile[key]
                                                                       for key in ('theme', 'brand', 'brand_dark')})
                        connection.close()
                        self.assertEqual(requests, [('/api/school-appearance', None)])
                    finally:
                        station.shutdown()
                        admin.shutdown()
                        station_thread.join()
                        admin_thread.join()

    def test_address_validation(self):
        for value in ('javascript:alert(1)', 'file:///test', 'http://u:p@localhost/',
                      'https://localhost/#x', 'https://localhost/?token=x', 'https://localhost:bad',
                      'https://localhost/;x', 'https://localhost/\n', 123):
            with self.subTest(value=value), self.assertRaises(ValueError):
                panel_url(value)
        self.assertEqual(panel_url('https://school.example/custom/'), 'https://school.example/custom/')
        for old in ('/kontrolpanel', '/makerspace', '/kontrolpanel/'):
            self.assertEqual(panel_url('https://school.example:8780' + old), 'https://school.example:8780/')
        self.assertEqual(panel_url(''), '')

    def test_render_keeps_installed_laser_body_and_does_not_launch_script(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'makervaerkstedet.json'
            config.write_text(json.dumps({'print_url': 'http://print.example:8765/laerer',
                                          'admin_url': 'https://server.example:8780/kontrolpanel'}))
            page, policy = render(source_path('web', ROOT), config)
            self.assertIn('id="login-form"', page)
            self.assertEqual(page.count('id="login-form"'), 1)
            # One panel, a direct plate action and the local laser surface.
            for card in ('maker-laser-card', 'maker-plates-card', 'maker-admin-card'):
                self.assertEqual(page.count(f'id="{card}"'), 1)
            self.assertNotIn('"printUrl"', page)
            self.assertNotIn('print.example', page)
            self.assertNotIn('maker-print-card', page)
            self.assertIn('"adminUrl": "https://server.example:8780/"', page)
            config.write_text(json.dumps({'admin_url': 'https://server.example:8780/', 'print_url': 'invalid'}))
            self.assertEqual(render(source_path('web', ROOT), config)[0], page)
            self.assertNotIn('<iframe', page)
            self.assertIn("frame-src 'none';", policy)
            self.assertNotIn('<script src="/laserstation.js"', page)
            self.assertNotIn('<!--LASER_BODY-->', page)
            self.assertNotIn('<!--MAKER_SETTINGS-->', page)

    def test_missing_or_invalid_configuration_is_actionable(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'makervaerkstedet.json'
            page, policy = render(source_path('web', ROOT), config)
            self.assertNotIn('"printUrl"', page)
            self.assertIn('"adminUrl": ""', page)
            self.assertIn("frame-src 'none';", policy)
            for broken in ('{broken', json.dumps({'admin_url': 'javascript:alert(1)'})):
                config.write_text(broken)
                page, _ = render(source_path('web', ROOT), config)
                self.assertIn('skal kontrolleres', page)
                self.assertIn('"adminUrl": ""', page)

    def test_only_new_route_has_print_frame_policy_and_host_checks_remain(self):
        class FakeStation:
            def state(self):
                return {'loggedIn': False, 'server': 'http://127.0.0.1:1'}
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'makervaerkstedet.json'
            config.write_text(json.dumps({'print_url': 'http://print.example:8765'}))
            original = laser_station.render_makervaerkstedet
            with patch.object(laser_station, 'render_makervaerkstedet', side_effect=lambda web: original(web, config)):
                server = laser_station.create_station_server(FakeStation(), 0)
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    for route in ('/', '/makervaerkstedet.html', '/makervaerkstedet.js', '/makervaerkstedet.css',
                                  '/laserstation.css', '/laser.css', '/laserstation.js', '/assets/metrophobic-latin.ttf',
                                  '/api/station/state'):
                        conn = http.client.HTTPConnection('127.0.0.1', server.server_port)
                        conn.request('GET', route)
                        response = conn.getresponse()
                        self.assertEqual(response.status, 200, route)
                        policy = response.getheader('Content-Security-Policy')
                        if route == '/makervaerkstedet.html':
                            self.assertIn("frame-src 'none';", policy)
                        else:
                            self.assertNotIn('frame-src', policy)
                        self.assertIn("frame-ancestors 'none'", policy)
                        response.read(); conn.close()
                    conn = http.client.HTTPConnection('127.0.0.1', server.server_port)
                    conn.request('GET', '/makervaerkstedet.html', headers={'Host': 'wrong.example'})
                    response = conn.getresponse(); self.assertEqual(response.status, 403)
                    response.read(); conn.close()
                    # The address from before the rename leads to the new one.
                    conn = http.client.HTTPConnection('127.0.0.1', server.server_port)
                    conn.request('GET', '/megavaerkstedet.html')
                    response = conn.getresponse()
                    self.assertEqual((response.status, response.getheader('Location')), (308, '/makervaerkstedet.html'))
                    response.read(); conn.close()
                finally:
                    server.shutdown(); thread.join(); server.server_close()


if __name__ == '__main__':
    unittest.main()
