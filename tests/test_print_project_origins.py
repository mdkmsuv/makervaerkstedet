"""Exact local iframe parent contract, without changing a live installation."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import tempfile
import threading
import unittest
from types import SimpleNamespace

from app.server import Server, Handler, configured_project_origins, validate_project_origins, DEFAULT_PROJECT_ORIGINS


class PrintProjectOriginsTests(unittest.TestCase):
    def test_explicit_loopback_ports_and_duplicates(self):
        values = ['http://localhost:30101', 'http://127.0.0.1:30102', 'http://[::1]:30103']
        self.assertEqual(validate_project_origins(values + values), tuple(values))
        self.assertEqual(validate_project_origins(['http://localhost:80', 'http://[::1]:80']),
                         ('http://localhost', 'http://[::1]'))

    def test_malformed_remote_and_ambiguous_origins_fail_closed(self):
        bad = ['http://localhost', 'https://localhost:8791', 'http://localhost:0',
               'http://localhost:65536', 'http://localhost:08791', 'http://localhost:8791/',
               'http://localhost:8791?x=1', 'http://localhost:8791#fragment',
               'http://user@localhost:8791', 'http://*.localhost:8791',
               'http://192.168.1.4:8791', 'http://127.1:8791', 'null',
               'http://localhost:8791\n', 'http://localhost:8791; script-src *']
        for value in bad:
            with self.subTest(value=value), self.assertRaises(ValueError):
                Server(('127.0.0.1', 0), Handler, project_origins=[value])
        for values in ('http://localhost:8791', [None], ['http://localhost:8791'] * 33):
            with self.subTest(values=values), self.assertRaises(ValueError):
                validate_project_origins(values)

    def test_file_contract_defaults_and_explicit_disable(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'origins.json'
            self.assertEqual(configured_project_origins(path), DEFAULT_PROJECT_ORIGINS)
            path.write_text(json.dumps({'allowed_origins': []}))
            self.assertEqual(configured_project_origins(path), ())
            path.write_text('{"allowed_origins":[],"extra":true}')
            with self.assertRaises(ValueError):
                configured_project_origins(path)

    def test_real_http_csp_and_external_config_agree_teacher_is_never_embedded(self):
        origins = ['http://127.0.0.1:30201']
        data = tempfile.TemporaryDirectory()
        self.addCleanup(data.cleanup)
        server = Server(('127.0.0.1', 0), Handler, project_origins=origins)
        server.app = SimpleNamespace(folder=Path(data.name) / 'print')
        server.app.folder.mkdir()

        def get(path, status, ancestor):
            # Inspect the print server's own headers without following redirects.
            with closing(HTTPConnection('127.0.0.1', server.server_port, timeout=3)) as connection:
                connection.request('GET', path)
                with connection.getresponse() as response:
                    self.assertEqual(response.status, status, path)
                    policies = response.headers.get_all('Content-Security-Policy', [])
                    self.assertEqual(len(policies), 1, path)
                    self.assertNotIn('8791', policies[0], path)
                    directives = [part.split() for part in policies[0].split(';') if part.strip()]
                    for name, source in (('frame-ancestors', ancestor), ('script-src', "'self'")):
                        self.assertEqual([rule[1:] for rule in directives if rule[0].lower() == name],
                                         [[source]], path)
                    return response.headers, response.read()

        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            _, page = get('/', 200, origins[0])
            self.assertLess(page.index(b'/project-import-config.js'), page.index(b'/project-import.js'))
            headers, config = get('/project-import-config.js', 200, origins[0])
            self.assertEqual(headers.get_content_type(), 'text/javascript')
            self.assertIn(b'ElevhubProjectOrigins', config)
            self.assertIn(json.dumps(origins).encode(), config)
            get('/project-import.js', 200, origins[0])

            teacher_paths = ('/laerer', '/laerer/', '/laerer.html')
            for path in teacher_paths:
                with self.subTest(retired_path=path):
                    headers, _ = get(path, 410, "'none'")
                    self.assertNotIn('Location', headers)

            (Path(data.name) / 'konfiguration.json').write_text(json.dumps({
                'laerer_adresse': '127.0.0.1', 'elev_adresse': '192.0.2.10', 'laerer_port': 30202,
            }), encoding='utf-8')
            for path in teacher_paths:
                with self.subTest(redirect_path=path):
                    headers, _ = get(path, 302, "'none'")
                    self.assertEqual(headers['Location'], 'https://127.0.0.1:30202/?vis=printopgaver')
        finally:
            server.shutdown()
            thread.join()
            server.server_close()
