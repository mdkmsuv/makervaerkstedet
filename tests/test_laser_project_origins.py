"""Exact project-parent policy and configuration on real design HTTP surfaces."""
from pathlib import Path as _LayoutPath
import sys as _layout_sys
_LAYOUT_ROOT = next(p for p in _LayoutPath(__file__).resolve().parents if (p / 'REPOSITORY-LAYOUT.json').is_file())
_layout_sys.path[:0] = [str(_LAYOUT_ROOT), str(_LAYOUT_ROOT / 'system')]
from repository import source_path, repo_root
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from app.laser_server import create_server
from app.project_origins import DEFAULT_PROJECT_ORIGINS


class LaserProjectOriginsTests(unittest.TestCase):
    def test_shared_receiver_legacy_defaults_match_server_defaults_exactly(self):
        receiver = (source_path('web/project-import.js', Path(__file__).resolve().parents[1])).read_text(encoding='utf-8')
        expected = 'configured===undefined?[' + ','.join(repr(origin) for origin in DEFAULT_PROJECT_ORIGINS) + ']'
        self.assertIn(expected, receiver)

    def test_default_and_private_configuration_and_explicit_disable(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with patch('app.laser_server.ROOT', root):
                server = create_server(root / 'data', port=0)
                try:
                    self.assertEqual(server.project_origins, DEFAULT_PROJECT_ORIGINS)
                finally:
                    server.server_close()
                config = root / 'laser-project-origins.json'
                config.write_text(json.dumps({'allowed_origins': ['http://localhost:31234']}))
                server = create_server(root / 'data', port=0)
                try:
                    self.assertEqual(server.project_origins, ('http://localhost:31234',))
                finally:
                    server.server_close()
                config.write_text('{"allowed_origins":[]}')
                server = create_server(root / 'data', port=0)
                try:
                    self.assertEqual(server.project_origins, ())
                finally:
                    server.server_close()

    def test_invalid_or_ambiguous_configuration_fails_before_binding_or_inbox(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for origins in (['http://localhost:31234/'], ['https://localhost:31234'],
                            ['http://evil.test:31234'], ['null'], ['http://localhost:65536']):
                with self.subTest(origins=origins), self.assertRaises(ValueError):
                    create_server(root / 'data', port=0, project_origins=origins)
            self.assertFalse((root / 'data').exists())
            config = root / 'origins.json'
            for value in ('{"allowed_origins": [], "extra": true}', '[]', 'x' * 8193):
                config.write_text(value)
                with self.subTest(value=value[:60]), self.assertRaises(ValueError):
                    create_server(root / 'data', port=0, project_origin_config=config)
            with self.assertRaises(ValueError):
                create_server(root / 'data', port=0, project_origins=[], project_origin_config=config)

    def test_only_exact_teacher_plate_shortcut_redirects_to_the_installed_panel(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        student = self.enterContext(create_server(root / 'laser', port=0))
        teacher = self.enterContext(create_server(root / 'laser', port=0, surface='teacher', inbox=student.inbox))
        for server in (student, teacher):
            worker = threading.Thread(target=server.serve_forever)
            worker.start()
            self.addCleanup(worker.join)
            self.addCleanup(server.shutdown)

        def request(server, path='/ryd-plade', method='GET'):
            with closing(HTTPConnection('127.0.0.1', server.server_port, timeout=3)) as connection:
                connection.request(method, path, b'{}' if method == 'POST' else None,
                                   {'Content-Type': 'application/json', 'Host': '192.0.2.99:49888'})
                with connection.getresponse() as response:
                    return response.status, response.headers.get('Location'), response.read()

        config = root / 'konfiguration.json'
        self.assertEqual(request(teacher)[:2], (404, None))
        profile = {'laerer_adresse': '192.0.2.99', 'elev_adresse': '192.0.2.10', 'laerer_port': 31235}
        config.write_text(json.dumps(profile), encoding='utf-8')
        self.assertEqual(request(teacher)[:2], (404, None))

        profile['laerer_adresse'] = '127.0.0.1'
        config.write_text(json.dumps(profile), encoding='utf-8')
        self.assertEqual(request(student)[:2], (404, None))
        self.assertEqual(request(teacher, method='POST')[:2], (404, None))
        for path in ('/ryd-plade/', '/ryd-plade?token=private', '/%72yd-plade'):
            with self.subTest(path=path):
                self.assertEqual(request(teacher, path)[:2], (404, None))
        # A fragment-free Location lets the browser retain the station's #forside.
        self.assertEqual(request(teacher), (302, 'https://127.0.0.1:31235/ryd-plade', b''))
        profile.update(laerer_adresse='192.0.2.10', laerer_port=31236)
        config.write_text(json.dumps(profile), encoding='utf-8')
        self.assertEqual(request(teacher), (302, 'https://192.0.2.10:31236/ryd-plade', b''))

    def test_real_http_csp_config_and_script_order_teacher_never_embedded(self):
        with tempfile.TemporaryDirectory() as folder:
            origin = 'http://127.0.0.1:31234'
            data = Path(folder) / 'laser'
            student = create_server(data, port=0, project_origins=[origin])
            teacher = create_server(data, port=0, surface='teacher', inbox=student.inbox,
                                    project_origins=[origin])
            teacher.frame_ancestors = origin  # even an old embedding override cannot expose teacher

            def get(server, path, status):
                # Check the queue server's own response, including errors and redirects.
                with closing(HTTPConnection('127.0.0.1', server.server_port, timeout=3)) as connection:
                    connection.request('GET', path)
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, status, path)
                        policy = response.headers['Content-Security-Policy']
                        self.assertIsNotNone(policy, path)
                        ancestors = [item.strip() for item in policy.split(';')
                                     if item.strip().startswith('frame-ancestors ')]
                        expected = origin if server is student else "'none'"
                        self.assertEqual(ancestors, ['frame-ancestors ' + expected], path)
                        self.assertNotIn('8791', policy, path)
                        return response.headers, response.read()

            workers = []
            for server in (student, teacher):
                thread = threading.Thread(target=server.serve_forever)
                thread.start()
                workers.append(thread)
            try:
                # The editor pages and their script order are covered on the
                # installed-app gateway in test_installed_editor_pages.py.
                get(student, '/api/laser/health', 200)
                get(student, '/project-import.js', 200)
                headers, script = get(student, '/project-import-config.js', 200)
                self.assertEqual(headers.get_content_type(), 'text/javascript')
                self.assertIn(b'ElevhubProjectOrigins', script)
                self.assertIn(json.dumps([origin]).encode(), script)
                for path in ('/', '/laser-teacher.html', '/laser.html', '/folie.html'):
                    with self.subTest(student_path=path):
                        get(student, path, 404)

                get(teacher, '/api/laser/health', 200)
                get(teacher, '/api/laser/jobs', 401)
                for path in ('/project-import-config.js', '/project-import.js', '/laservaerksted/laser-editor.js',
                             '/laser.html', '/folie.html', '/laser-teacher.js', '/laser-teacher.css'):
                    with self.subTest(teacher_path=path):
                        get(teacher, path, 404)
                for path in ('/', '/laser-teacher.html'):
                    with self.subTest(retired_path=path):
                        headers, _ = get(teacher, path, 410)
                        self.assertNotIn('Location', headers)

                (Path(folder) / 'konfiguration.json').write_text(json.dumps({
                    'laerer_adresse': '127.0.0.1', 'elev_adresse': '192.0.2.10', 'laerer_port': 31235,
                }), encoding='utf-8')
                for path in ('/', '/laser-teacher.html'):
                    with self.subTest(redirect_path=path):
                        headers, _ = get(teacher, path, 302)
                        self.assertEqual(headers['Location'], 'https://127.0.0.1:31235/#laser')
            finally:
                for server, worker in zip((student, teacher), workers):
                    server.shutdown()
                    worker.join()
                    server.server_close()
