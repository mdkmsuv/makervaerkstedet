"""Real teacher session and isolated print/laser queues. No device clients."""
from pathlib import Path
import http.client
import json
import secrets
import subprocess
import sys
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'system'), str(ROOT / 'system/linux-elevhub/server/elevhub')]

from app.core import Queue
from app.job_diagnostics import save_diagnostic
from app.server import Handler, Server as PrintServer
from app.laser_server import create_server
from makerspace_laser_admin import LaserAdministration
from makerspace_printers import PrinterAdministration
import test_makerspace_api as fixture
from tests.test_laser_inbox import SVG
from scripts.smoke_slice import cube


PRINT = '/api/makerspace/print-control/'
LASER = '/api/makerspace/laser-inbox/'


@unittest.skipUnless(fixture.OPENSSL, 'Temporary TLS certificate requires OpenSSL')
class TeacherToolTests(unittest.TestCase):
    def setUp(self):
        self.web = fixture.MakerspaceHTTPTest()
        self.web.setUp()
        self.addCleanup(self.web.doCleanups)
        self.root = Path(self.web.temp.name)
        self.cookie = self.web.login()
        self.queue = Queue(self.root, [{'id': 'p1', 'name': 'Orange', 'model': 'P1S', 'enabled': True}])
        self.addCleanup(self.queue.close)
        self.queue.update_report('p1', state='IDLE', task='', error=0)
        key = 'mkbridge_' + secrets.token_urlsafe(32)
        (self.root / 'print.key').write_text(key, encoding='ascii')
        self.printer = PrintServer(('127.0.0.1', 0), Handler)
        self.printer.app = SimpleNamespace(
            printer_bridge=SimpleNamespace(token=key), queue=self.queue, cameras=Mock(), folder=self.root)
        self.laser = create_server(self.root / 'laser', port=0, code=secrets.token_urlsafe(), surface='teacher')
        for server in (self.printer, self.laser):
            thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .05})
            thread.start()
            self.addCleanup(thread.join)
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
        tools = self.web.teacher.makerspace
        tools.printers = PrinterAdministration(
            {'backend': f'127.0.0.1:{self.printer.server_port}', 'key_file': 'print.key'}, self.root)
        tools.laser_admin = LaserAdministration(
            {'backend': f'127.0.0.1:{self.laser.server_port}', 'key_file': 'laser/makerspace-laser.key'}, self.root)

    def get(self, route, status=200):
        code, headers, body = self.web.get(route, self.cookie)
        self.assertEqual(code, status, body)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertNotIn('Set-Cookie', headers)
        return body

    def post(self, route, data, status=200):
        code, _, body = self.web.post(route, data, self.cookie)
        self.assertEqual(code, status, body)
        return body

    def test_retired_teacher_links_only_open_the_installed_panel(self):
        def read(server, route, hostile=False):
            connection = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=3)
            try:
                connection.request('GET', route, headers={'Host': 'example.invalid'} if hostile else {})
                response = connection.getresponse()
                response.read()
                return response.status, response.getheader('Location')
            finally:
                connection.close()
        self.printer.app.folder = self.root / 'print'
        config = self.root / 'konfiguration.json'
        profile = {'laerer_adresse':'192.0.2.10', 'elev_adresse':'192.0.2.10', 'laerer_port':19876}
        config.write_text(json.dumps(profile), encoding='utf-8')
        self.assertEqual(read(self.printer, '/laerer', hostile=True), (403, None))
        for server, route, target in (
                (self.printer, '/laerer?token=old', '/?vis=printopgaver'),
                (self.laser, '/', '/#laser'), (self.laser, '/laser-teacher.html', '/#laser')):
            self.assertEqual(read(server, route), (302, 'https://192.0.2.10:19876' + target))
        for change in ({'laerer_adresse': '192.0.2.99'}, {'laerer_port': True}, {'laerer_port': 65536}):
            config.write_text(json.dumps(profile | change), encoding='utf-8')
            self.assertEqual(read(self.printer, '/laerer'), (410, None))
            self.assertEqual(read(self.laser, '/'), (410, None))

    def test_only_the_teacher_session_reaches_the_fixed_operations(self):
        for path in [PRINT + 'review/p1', LASER + 'jobs']:
            self.assertEqual(self.web.get(path)[0], 401)
            self.assertEqual(self.web.get(path, token=secrets.token_urlsafe(32))[0], 403)
            self.assertNotEqual(self.web.call(self.web.hub, 'GET', path, headers={'Cookie': self.cookie})[0], 200)
        for path in [PRINT + 'service/stop', PRINT + 'auth/login', LASER + 'jobs', LASER + 'commands']:
            self.post(path, {}, 404)
        self.assertEqual(self.web.post(PRINT + 'release', {}, self.cookie, origin=False)[0], 403)
        self.get(PRINT + 'library?page=1&page=2', 400)
        self.get(LASER + 'jobs?target=localhost', 400)
        for backend, route in [(self.printer, 'printers/panel/review/p1'), (self.laser, 'laser/panel/jobs')]:
            conn = http.client.HTTPConnection('127.0.0.1', backend.server_port, timeout=2)
            try:
                conn.request('GET', '/api/makerspace/' + route, headers={'Cookie': self.cookie})
                self.assertIn(conn.getresponse().status, (401, 403))
            finally:
                conn.close()

    def test_receipt_is_read_only_scoped_and_available_after_printing(self):
        item = self.queue.submit(cube(20), 'Terning.stl', 'any', 'synthetic-receipt-original')
        number = item['id'][:8]
        route = PRINT + 'receipt/' + number
        self.assertEqual(self.web.get(route)[0], 401)
        self.get(route[:-1], 404)
        self.get(route + '0', 404)
        self.post(route, {}, 404)
        self.get(route + '?query=all', 400)
        found = self.get(route)
        self.assertEqual(found, {'number': number, 'match': 'one', 'filename': 'Terning.stl',
                                 'printer': None, 'status': 'queued', 'retry': None})
        self.assertEqual(self.queue.waiting_prints()['jobs'][0]['id'], item['id'])
        with self.queue.lock:
            self.queue._change(item['id'], status='done', printer_id='p1')
        found = self.get(route)
        self.assertEqual((found['status'], found['printer']), ('done', 'Orange'))
        missing = '01234567' if number != '01234567' else '89abcdef'
        self.assertEqual(self.get(PRINT + 'receipt/' + missing), {'number':missing, 'match':'none'})
        other = self.queue.submit(cube(12), 'Terning.stl', 'any', 'synthetic-receipt-other')
        with self.queue.lock:
            self.queue.db.execute('UPDATE jobs SET id=? WHERE id=?', (number + other['id'][8:], other['id']))
            self.queue.db.commit()
        self.assertEqual(self.get(route), {'number':number, 'match':'multiple'})

    def test_original_receipt_shows_later_teacher_retry_without_exposing_other_data(self):
        item = self.queue.submit(cube(20), 'Skilt.stl', 'any', 'synthetic-receipt-failed')
        route = PRINT + 'receipt/' + item['id'][:8]
        save_diagnostic(self.root, item['id'], 'slicing', subprocess.TimeoutExpired('studio', 600))
        self.queue.fail(item['id'], 'Stoppet under klargøringen.')
        self.assertEqual(self.get(route)['status'], 'failed')
        first = self.queue.retry_failed_print(item['id'])
        save_diagnostic(self.root, first['retry_id'], 'slicing', subprocess.TimeoutExpired('studio', 600))
        self.queue.fail(first['retry_id'], 'Stoppet under klargøringen.')
        latest = self.queue.retry_failed_print(first['retry_id'])
        result = self.get(route)
        self.assertEqual(result['retry'], latest['retry_id'][:8])
        self.assertEqual(result['status'], 'queued')
        self.assertNotIn(latest['retry_id'], json.dumps(result))
        self.assertEqual(len(self.queue.waiting_prints()['jobs']), 1)

    def test_isolated_print_is_not_reported_as_stopped_before_physical_clearance(self):
        item = self.queue.submit(cube(20), 'Plade.stl', 'any', 'synthetic-receipt-isolation')
        route = PRINT + 'receipt/' + item['id'][:8]
        with self.queue.lock:
            self.queue._change(item['id'], status='attention', printer_id='p1')
        self.queue.offline('p1')
        self.queue.resolve(item['id'], 'isolated')
        self.assertEqual(self.get(route)['status'], 'unconfirmed')
        self.queue.update_report('p1', state='IDLE', task='', error=0)
        self.assertEqual(self.get(route)['status'], 'unconfirmed')
        self.queue.release_bed('p1')
        self.assertEqual(self.get(route)['status'], 'cancelled')

    def test_laser_receipt_does_not_match_an_unrelated_project_title(self):
        exact = self.submit(12)
        title = exact[:8].upper()
        other = self.laser.inbox.submit({'elevnavn':'Prøve', 'klasse':'4.B', 'projekt':title,
                                         'requestId':str(uuid.uuid4()), 'svg':SVG})['id']
        with self.laser.inbox.db() as db:
            db.execute('UPDATE jobs SET id=? WHERE id=?', ('bbbbbbbb' + other[8:] if exact[:8]!='bbbbbbbb'
                                                           else 'aaaaaaaa' + other[8:], other))
        result = self.get(LASER + 'jobs?query=' + title[:4] + '-' + title[4:])
        self.assertEqual([job['id'] for job in result['jobs']], [exact])
        result = self.get(LASER + 'jobs?query=' + title)
        self.assertEqual([job['id'] for job in result['jobs']], [exact])

    def test_printer_review_rejects_stale_confirmation_and_keeps_actor(self):
        page = self.get(PRINT + 'review/p1')
        self.assertEqual(page['printer']['name'], 'Orange')
        self.assertEqual(page['plate']['status'], 'waiting')
        data = {'id': 'p1', 'token': page['plate']['token'], 'confirmed': True}
        self.post(PRINT + 'release', dict(data, confirmed=False), 400)
        self.post(PRINT + 'resolve', {'id': 'p1', 'job': 'a' * 32, 'result': 'cancelled', 'confirmed': True}, 409)
        self.queue.update_report('p1', state='RUNNING', task='test', error=0)
        self.post(PRINT + 'release', data, 409)
        self.queue.update_report('p1', state='IDLE', task='', error=0)
        fresh = self.get(PRINT + 'review/p1')
        self.assertNotEqual(data['token'], fresh['plate']['token'])
        data['token'] = fresh['plate']['token']
        self.assertTrue(self.post(PRINT + 'release', data)['ok'])
        self.post(PRINT + 'release', data, 409)
        self.assertEqual(self.get(PRINT + 'review/p1')['plate']['status'], 'clear')
        audit = self.queue.db.execute('SELECT actor FROM workflow_audit').fetchall()
        self.assertEqual(len(audit), 1)
        self.assertRegex(audit[0][0], '^teacher:[a-f0-9]{32}$')
        self.get(PRINT + 'review/missing', 409)

    def test_camera_is_on_request_only_and_downloads_are_bounded_by_type(self):
        camera = self.printer.app.cameras
        token = secrets.token_hex(16)
        camera.status.return_value = {'latest': {'captured': 12345, 'token':token}}
        camera.image.return_value = b'\xff\xd8\xff\xd9'
        self.get(PRINT + 'review/p1')
        camera.capture.assert_not_called()
        self.post(PRINT + 'camera/capture', {'id': 'p1'})
        camera.capture.assert_called_once_with('p1')
        status, headers, body = self.web.get(PRINT + 'camera/image/p1/' + token, self.cookie)
        camera.image.assert_called_once_with('p1', token=token)
        self.assertEqual((status, headers['Content-Type'], body), (200, 'image/jpeg', camera.image.return_value))
        self.assertEqual(self.get(PRINT + 'review/p1')['plate']['status'], 'waiting')
        self.assertEqual(self.get(PRINT + 'library?query=plade%20%26%20kasse')['query'], 'plade & kasse')
        digest = '2' * 64
        with patch.object(self.queue, 'library_download_entry', return_value=(b'solid test', 'model.stl')) as read:
            self.assertEqual(self.get(PRINT + 'library/' + digest + '/download'), b'solid test')
            read.assert_called_once_with(digest)
        self.get(PRINT + 'camera/status/p1', 404)
        self.get(PRINT + 'library/storage')
        self.get(PRINT + 'maintenance')
        self.assertEqual(self.get(PRINT + 'issues')['jobs'], [])
        self.post(PRINT + 'print-access/settings', {'trigger_count': 11})
        self.assertEqual(self.get(PRINT + 'print-access')['settings']['trigger_count'], 11)

    def submit(self, n):
        return self.laser.inbox.submit({'elevnavn': 'Prøve', 'klasse': '3.A' if n % 2 else '4.B',
                                        'projekt': f'Æske {n}', 'requestId': str(uuid.uuid4()), 'svg': SVG})['id']

    def test_laser_search_pagination_drawing_and_concurrent_completion(self):
        ids = [self.submit(n) for n in range(5)]
        by_number = self.get(LASER + 'jobs?query=' + ids[0][:8].upper())
        self.assertEqual([j['id'] for j in by_number['jobs']], [ids[0]])
        self.assertFalse(self.get(LASER + 'jobs?classroom=3.A&query=' + ids[0][:8])['jobs'])
        first = self.get(LASER + 'jobs?limit=1&query=%C3%A6SKE&classroom=3.A')
        self.assertCountEqual(first['classrooms'], ['3.A', '4.B'])
        self.assertEqual(len(first['jobs']), 1)
        self.assertIsNotNone(first['nextCursor'])
        from urllib.parse import quote
        second = self.get(LASER + 'jobs?limit=1&classroom=3.A&cursor=' + quote(first['nextCursor']))
        self.assertNotEqual(first['jobs'][0]['id'], second['jobs'][0]['id'])
        self.assertIsNone(second['nextCursor'])
        route = LASER + 'jobs/' + ids[0] + '/'
        status, headers, preview = self.web.get(route + 'preview', self.cookie)
        self.assertEqual((status, headers['Content-Type']), (200, 'image/svg+xml'))
        self.assertIn('sandbox', headers['Content-Security-Policy'])
        self.assertIn(b'<svg', preview)
        self.assertIn(b'<svg', self.get(route + 'download'))
        transition = {'status': 'ready', 'expected': 'received', 'confirmed': True}
        self.post(route + 'status', transition)
        self.post(route + 'status', dict(transition, status='done'), 409)
        self.post(route + 'status', dict(transition, expected='ready', status='done', confirmed=False), 400)
        self.assertIn(b'<svg', self.get(route + 'source'))
        self.post(route + 'status', dict(transition, expected='ready', status='done'))
        self.assertNotIn(ids[0], [item['id'] for item in self.get(LASER + 'jobs')['jobs']])
        self.assertFalse(self.get(LASER + 'jobs?status=done')['jobs'][0]['payload_available'])
