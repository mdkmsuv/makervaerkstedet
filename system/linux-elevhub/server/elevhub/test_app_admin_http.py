"""Real HTTPS auth for teacher administration and the native app channel."""
import base64
from contextlib import ExitStack, closing, contextmanager
import hashlib
import http.client
import importlib.util
import json
import sqlite3
import ssl
import threading
import unittest
import uuid
import elevhub
import test_app_admin as domain
import test_simple_updates as existing


def enrollment_key(byte):
    raw = b'\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20' + bytes([byte]) * 32
    return 'ssh-ed25519 ' + base64.b64encode(raw).decode('ascii')


def enrollment_school(root):
    security = root / 'security'
    security.mkdir()
    register = security / 'enheder.json'
    register.write_bytes((root / 'registry.json').read_bytes())
    (root / 'school.json').write_text(json.dumps({
        'schemaVersion': 1, 'school_name': 'Testskolen', 'server': '192.0.2.10',
        'student_subnet': '192.0.2.0/24', 'role': 'vm', 'theme': 'green',
        'admin_public_key': enrollment_key(1),
    }), encoding='utf-8')


@contextmanager
def enrollment_panel(root, tls_fixture=None):
    enrollment_school(root)
    spec = importlib.util.spec_from_file_location('test_enrollment_redeemer',
        elevhub.PROGRAM_ROOT.parent / 'deployment/school-setup/enrollment.py')
    enrollment = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(enrollment)
    enrollment.write_service_protocol(root)
    with ExitStack() as cleanup:
        security = root / 'security'
        if tls_fixture is None and importlib.util.find_spec('cryptography') is not None:
            spec = importlib.util.spec_from_file_location('test_enrollment_provision',
                elevhub.PROGRAM_ROOT / 'windows-elevhub/server/provision.py')
            provision = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(provision)
            pem = provision._tls_material('192.0.2.10')
            for name in ('ca.crt', 'server.crt', 'server.key'):
                (security / name).write_text(pem[name], encoding='ascii')
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.load_cert_chain(security / 'server.crt', security / 'server.key')
        else:
            if tls_fixture is None:
                if not existing.tls_fixture.OPENSSL:
                    raise RuntimeError('Enrollment browser fixture requires cryptography or OpenSSL.')
                tls_fixture = existing.tls_fixture.SikkerIntegration
                tls_fixture.setUpClass()
                cleanup.callback(tls_fixture.tearDownClass)
            (security / 'ca.crt').write_bytes(tls_fixture.cert.read_bytes())
            tls = tls_fixture.tls
        server = cleanup.enter_context(enrollment.PanelEnrollmentServer(root, tls))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield enrollment, server.server_port
        finally:
            server.shutdown()
            thread.join()


class AppHTTPTests(existing.Fixture, unittest.TestCase):
    setUpClass = classmethod(existing.UpdateHTTPTests.setUpClass.__func__)
    tearDownClass = classmethod(existing.UpdateHTTPTests.tearDownClass.__func__)
    request = existing.UpdateHTTPTests.request
    close_servers = existing.UpdateHTTPTests.close_servers
    publish = domain.AppAdminTests.publish
    legacy_report = domain.AppAdminTests.legacy_report
    inventory = domain.AppAdminTests.inventory
    app_body = domain.AppAdminTests.body

    def setUp(self):
        existing.UpdateHTTPTests.setUp(self)
        import app_admin
        from app import app_catalog
        from unittest.mock import patch
        self.crypto_app = patch.object(app_catalog.simple_release, '_minisign')
        self.crypto_app.start(); self.addCleanup(self.crypto_app.stop)
        self.admin = app_admin.AppAdmin(self.service, verifier=app_catalog.verify_catalog)
        self.service.app_admin = self.admin
        self.catalog_hash = self.publish()
        self.origin = 'https://localhost:' + str(self.teacher.server_port)
        self.auth = {'Cookie': self.cookie, 'Origin': self.origin}

    def test_enrollment_code_requires_teacher_origin_and_redeems_in_existing_service(self):
        route = '/api/admin/enrollment/code'
        body = {'computer': 'ny-pc-01'}
        self.teacher.school_enrollment_root = self.root
        enrollment, port = self.enterContext(enrollment_panel(self.root, existing.tls_fixture.SikkerIntegration))
        register = self.root / 'security/enheder.json'
        before = register.read_bytes()
        self.assertEqual(self.request(1, route, body, {'Origin': self.origin})[0], 401)
        self.assertEqual(self.request(1, route, body, {'Cookie': self.cookie})[0], 403)
        self.assertEqual(self.request(1, route, body, self.auth | {'Origin': 'https://foreign.invalid'})[0], 403)
        self.assertEqual(self.request(0, route, body, {'Cookie': self.cookie})[0], 404)
        self.assertEqual(self.request(1, route, headers=self.auth)[0], 405)
        broker = http.client.HTTPSConnection('127.0.0.1', port, context=existing.tls_fixture.SikkerIntegration.client_tls)
        try:
            broker.request('POST', '/code', json.dumps(body), {'Content-Type': 'application/json'})
            self.assertEqual(broker.getresponse().status, 403)
        finally:
            broker.close()
        tickets = self.root / 'security/enrollment.json'
        self.assertFalse(tickets.exists())

        status, raw, headers = self.request(1, route, body, self.auth)
        self.assertEqual(status, 200)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        result = json.loads(raw)
        self.assertEqual(set(result), {'computer', 'code', 'expires_in'})
        self.assertEqual((result['computer'], result['expires_in']), ('ny-pc-01', 1800))
        self.assertRegex(result['code'], r'^[A-Z2-7]{4}(?:-[A-Z2-7]{4}){2}$')
        self.assertEqual(register.read_bytes(), before)
        normalized = result['code'].replace('-', '').encode('ascii')
        initial = tickets.read_bytes()
        self.assertNotIn(normalized, initial)
        self.assertIn(hashlib.sha256(normalized).hexdigest().encode('ascii'), initial)

        client = body | {'code': result['code'], 'installation_id': 'a' * 64,
                         'ssh_host_key': enrollment_key(2)}
        with self.assertRaises(ValueError):
            enrollment.redeem(self.root, client | {'computer': 'anden-pc'}, '192.0.2.20')
        received = enrollment.redeem(self.root, client, '192.0.2.20')
        self.assertEqual(received['settings']['computer'], 'ny-pc-01')
        self.assertEqual(json.loads(register.read_bytes())['enheder']['pc1'],
                         json.loads(before)['enheder']['pc1'])

    def test_enrollment_code_reports_existing_name_and_missing_school_setup(self):
        route = '/api/admin/enrollment/code'
        body = {'computer': 'ny-pc-01'}
        status, raw, _ = self.request(1, route, body, self.auth)
        self.assertEqual((status, json.loads(raw)), (503, {'error': 'enrollment_unavailable'}))
        self.teacher.school_enrollment_root = self.root
        self.enterContext(enrollment_panel(self.root, existing.tls_fixture.SikkerIntegration))
        for computer, expected in (('Forkert navn', (400, 'invalid_computer_name')),
                                   ('pc1', (409, 'computer_already_enrolled'))):
            with self.subTest(computer=computer):
                status, raw, _ = self.request(1, route, {'computer': computer}, self.auth)
                self.assertEqual((status, json.loads(raw)['error']), expected)
        self.assertFalse((self.root / 'security/enrollment.json').exists())
        register = {'enheder': {f'{i:032d}': {'token_sha256': f'{i:064x}'} for i in range(256)}}
        (self.root / 'security/enheder.json').write_text(json.dumps(register), encoding='utf-8')
        status, raw, _ = self.request(1, '/api/admin/enrollment/devices', headers=self.auth)
        self.assertEqual((status, len(json.loads(raw)['devices'])), (200, 256))
        status, raw, _ = self.request(1, route, body, self.auth)
        self.assertEqual((status, json.loads(raw)), (409, {'error': 'enrollment_register_full'}))

    def test_panel_exports_public_connection_and_revokes_offline_computer(self):
        prefix = '/api/admin/enrollment/'
        self.teacher.school_enrollment_root = self.root
        self.enterContext(enrollment_panel(self.root, existing.tls_fixture.SikkerIntegration))
        register = self.root / 'security/enheder.json'
        self.assertEqual(self.request(1, prefix + 'connection')[0], 401)
        status, raw, headers = self.request(1, prefix + 'connection', headers=self.auth)
        self.assertEqual((status, headers['Content-Disposition']), (200, 'attachment; filename="school-connection.json"'))
        self.assertEqual(set(json.loads(raw)), {'schemaVersion', 'kind', 'school_name', 'theme', 'server',
                                              'enrollment_port', 'caCertificatePem', 'admin_public_key'})
        self.assertEqual(json.loads(self.request(1, prefix + 'check', headers=self.auth)[1]), {'ready': True})
        version = json.loads(self.request(1, prefix + 'devices', headers=self.auth)[1])['devices'][0]['version']
        revoke = {'computer': 'pc1', 'confirmation': 'pc1', 'version': version}
        (self.root / 'konfiguration.json').write_text('{"simple_updates":{}}', encoding='utf-8')
        (self.root / 'installation-owner.json').write_text(json.dumps({
            'product': 'ElevhubServer', 'state': 'installed', 'dataRoot': str(self.root),
        }), encoding='utf-8')
        self.assertEqual(self.request(1, prefix + 'revoke', revoke | {'confirmation': 'pc2'}, self.auth)[0], 400)
        self.assertEqual(self.request(1, prefix + 'revoke', revoke, {'Cookie': self.cookie})[0], 403)
        original = json.loads(register.read_bytes())
        self.assertIn('pc1', original['enheder'])
        self.assertNotEqual(version, original['enheder']['pc1']['token_sha256'])
        self.assertEqual(self.request(1, prefix + 'revoke', revoke, self.auth)[0], 200)
        self.assertNotIn('pc1', json.loads(register.read_bytes())['enheder'])
        with closing(sqlite3.connect(self.root / 'hub/simple-updates.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT device, token_sha256 FROM revoked_devices').fetchall(),
                             [('pc1', original['enheder']['pc1']['token_sha256'])])
        register.write_text(json.dumps({'enheder': {'pc1': {'token_sha256': 'e'*64, 'ui_token_sha256': 'd'*64},
                                                    'legacy-': {'token_sha256': 'a'*64, 'ui_token_sha256': 'b'*64}}}),
                            encoding='utf-8')
        self.assertEqual(self.request(1, prefix + 'revoke', revoke, self.auth)[0], 409)
        self.assertEqual(json.loads(register.read_bytes())['enheder']['pc1']['token_sha256'], 'e'*64)
        devices = json.loads(self.request(1, prefix + 'devices', headers=self.auth)[1])['devices']
        legacy = next(device for device in devices if device['computer'] == 'legacy-')
        self.assertEqual(self.request(1, prefix + 'revoke', legacy | {'confirmation': 'legacy-'}, self.auth)[0], 200)
        self.assertNotIn('legacy-', json.loads(register.read_bytes())['enheder'])

    def test_local_laser_link_omits_retired_backend_ports(self):
        enrollment_school(self.root)
        self.teacher.school_enrollment_root = self.root
        (self.root / 'konfiguration.json').write_text(json.dumps({
            'laerer_adresse': '127.0.0.1', 'elev_adresse': '192.0.2.10',
            'laerer_port': self.teacher.server_port, 'backend_ports': {'teacher': 28767},
        }), encoding='utf-8')
        path = '/api/laerer/lokale-paneler'
        self.assertEqual(self.request(1, path)[0], 401)
        status, raw, _ = self.request(1, path, headers=self.auth)
        self.assertEqual((status, json.loads(raw)), (200, {'laser': None}))

    def test_panel_ssh_needs_teacher_origin_and_a_recent_pinned_device(self):
        path = '/api/admin/enrollment/ssh/open'
        self.teacher.school_enrollment_root = self.root
        self.enterContext(enrollment_panel(self.root, existing.tls_fixture.SikkerIntegration))
        body = {'computer': 'pc1'}
        self.assertEqual(self.request(1, path, body, {'Origin': self.origin})[0], 401)
        self.assertEqual(self.request(1, path, body, {'Cookie': self.cookie})[0], 403)
        status, raw, _ = self.request(1, path, body, self.auth)
        self.assertEqual((status, json.loads(raw)), (409, {'error': 'shell_device_unavailable'}))

    def test_teacher_login_origin_and_native_root_are_required(self):
        self.assertEqual(self.request(1, '/api/admin/apps')[0], 401)
        self.assertEqual(self.request(1, '/api/admin/apps', headers=self.auth)[0], 200)
        self.legacy_report()
        body = {'schema': 1, 'capabilities': ['apps-v1'], 'updater_version': '1.1.0~20261114.1',
                'core_version': '2.1.0~20261114.1', 'installed': [], 'issues': [], 'result': None}
        for role, expected in (('ui', 401), ('root', 200)):
            headers = {'Authorization': 'Bearer ' + self.tokens[role], 'X-Elevhub-Computer': 'pc1'}
            self.assertEqual(self.request(0, '/api/device/apps', body, headers)[0], expected)
        root = {'Authorization': 'Bearer ' + self.tokens['root'], 'X-Elevhub-Computer': 'pc1'}
        self.assertEqual(self.request(0, '/api/device/apps', body, root | {'Origin': 'null'})[0], 403)
        order = self.app_body()
        self.assertEqual(self.request(1, '/api/admin/apps/order', order, {'Cookie': self.cookie})[0], 403)
        self.assertEqual(self.request(1, '/api/admin/apps/order', order, self.auth)[0], 200)
        status, raw, _ = self.request(0, '/api/device/apps', body, root)
        self.assertEqual((status, json.loads(raw)['jobs'][0]['app_id']), (200, 'noter'))
        self.assertEqual(self.request(0, '/apt/apps/catalog/' + self.catalog_hash + '.json')[0], 200)
        self.assertEqual(self.request(0, '/apt/apps/catalog/' + '0'*64 + '.json')[0], 404)

    def test_migration_get_uses_native_root_auth_and_exact_immutable_wire(self):
        from test_app_migration import CORE,PRESERVED,native_report,publish_catalog
        self.catalog_hash=publish_catalog(self)
        target=self.release(version=CORE,sequence=3)
        self.service.poll('pc1',native_report())
        command=self.order(target,revision=self.service.overview()['revision'])
        receipt=self.service.order(command)
        path='/api/device/migration/'+target+'/'+str(receipt['revision'])
        root={'Authorization':'Bearer '+self.tokens['root'],'X-Elevhub-Computer':'pc1'}
        ui={'Authorization':'Bearer '+self.tokens['ui'],'X-Elevhub-Computer':'pc1'}
        self.assertEqual(self.request(0,path)[0],401)
        self.assertEqual(self.request(0,path,headers=ui)[0],401)
        self.assertEqual(self.request(0,path,headers={'Cookie':self.cookie})[0],401)
        self.assertEqual(self.request(0,path,headers=root|{'Origin':'null'})[0],403)
        self.assertEqual(self.request(0,path,headers=root,method='POST')[0],405)
        self.assertEqual(self.request(0,path,headers=root,method='HEAD')[0],405)
        status,raw,_=self.request(0,path,headers=root)
        self.assertEqual(status,200)
        expected={'schema':1,'core_manifest_sha256':target,'revision':receipt['revision'],
                  'catalog_sha256':self.catalog_hash,'apps':PRESERVED,'completed':False}
        self.assertEqual(json.loads(raw),expected)
        self.assertNotIn(self.registry.identitet('pc1').encode(),raw)
        self.assertEqual(self.request(0,path+'?other=1',headers=root)[0],404)
        self.assertEqual(self.request(0,path.rsplit('/',1)[0]+'/0',headers=root)[0],404)
        self.assertEqual(self.request(0,'/api/device/migration/'+'0'*64+'/1',headers=root)[0],404)
        ack={'revision':receipt['revision'],'state':'succeeded','code':None}
        self.assertEqual(self.request(0,'/api/device/updates',native_report(core=CORE,result=ack),root)[0],200)
        self.assertIs(json.loads(self.request(0,path,headers=root)[1])['completed'],False)
        from test_app_migration import BRIDGE
        inventory={'schema':1,'capabilities':['apps-v1'],'updater_version':BRIDGE,'core_version':CORE,
            'installed':[{'id':name,'package':self.entries[name]['package'],'version':self.entries[name]['version'],'state':'installed'} for name in PRESERVED],
            'issues':[],'result':None}
        self.assertEqual(self.request(0,'/api/device/apps',inventory,root)[0],200)
        status,raw,_=self.request(0,path,headers=root)
        self.assertEqual((status,json.loads(raw)),(200,expected|{'completed':True}))

    def test_stopping_migration_retries_requires_teacher_origin_and_preserves_native_status(self):
        from test_app_migration import CORE,native_report,publish_catalog
        publish_catalog(self);target=self.release(version=CORE,sequence=3)
        self.service.poll('pc1',native_report())
        receipt=self.service.order(self.order(target,revision=self.service.overview()['revision']))
        path='/api/admin/updates/cancel-migration'
        body={'command_id':str(uuid.uuid4()),'expected_revision':self.service.overview()['revision'],
              'device':'pc1','core_manifest_sha256':target,'migration_revision':receipt['revision']}
        self.assertEqual(self.request(1,path,body)[0],401)
        self.assertEqual(self.request(1,path,body,{'Cookie':self.cookie})[0],403)
        self.assertEqual(self.request(1,path,body,self.auth|{'Origin':'https://foreign.invalid'})[0],403)
        self.assertEqual(self.request(1,path,headers=self.auth)[0],405)
        one=self.request(1,path,body,self.auth);two=self.request(1,path,body,self.auth)
        self.assertEqual((one[0],two[0]),(200,200));self.assertEqual(json.loads(one[1]),json.loads(two[1]))
        root={'Authorization':'Bearer '+self.tokens['root'],'X-Elevhub-Computer':'pc1'}
        status,raw,_=self.request(0,'/api/device/migration/'+target+'/'+str(receipt['revision']),headers=root)
        self.assertEqual((status,json.loads(raw)),(404,{'error':'migration_not_found'}))


    def test_profile_editor_is_authenticated_origin_checked_and_delivers_long_name(self):
        path = '/api/admin/school-profile'
        self.assertEqual(self.request(1, path)[0], 401)
        status, raw, _ = self.request(1, path, headers=self.auth)
        self.assertEqual(status, 200)
        value = json.loads(raw)
        body = {'command_id': str(uuid.uuid4()), 'expected_revision': value['revision'],
                'profile': {'school_name': 'S'*100, 'colour': '#e7bb40', 'font': 'standard',
                            'logo_mode': 'keep', 'logo_png': None}}
        self.assertEqual(self.request(1, path, body, {'Cookie': self.cookie})[0], 403)
        self.assertEqual(self.request(1, path, body, self.auth)[0], 200)
        status, raw, _ = self.request(1, '/api/school-appearance', headers=self.auth)
        self.assertEqual((status, json.loads(raw)['school_name']), (200, 'S'*100))
        self.assertEqual(self.request(1, path, body, self.auth)[0], 200)
        body['command_id'] = str(uuid.uuid4())
        self.assertEqual(self.request(1, path, body, self.auth)[0], 409)

    def test_profile_distribution_uses_existing_device_root_auth_and_hashes(self):
        import hashlib
        path = '/api/device/school-profile'
        root = {'Authorization':'Bearer '+self.tokens['root'], 'X-Elevhub-Computer':'pc1'}
        self.assertEqual(self.request(0,path)[0],401)
        status,raw,_ = self.request(0,path,headers=root)
        self.assertEqual((status,json.loads(raw)),(200,{'schema':1,'enabled':False}))
        status,raw,_ = self.request(1,'/api/admin/school-profile',headers=self.auth)
        from test_school_profile_admin import png
        body={'command_id':str(uuid.uuid4()),'expected_revision':json.loads(raw)['revision'],
              'profile':{'school_name':'Skolen','colour':'#67bd23','font':'manrope','logo_mode':'replace','logo_png':png()}}
        self.assertEqual(self.request(1,'/api/admin/school-profile',body,self.auth)[0],200)
        status,raw,_=self.request(0,path,headers=root);value=json.loads(raw)
        self.assertEqual((status,value['manifest']['value']['font']),(200,'manrope'))
        self.assertEqual(self.request(0,path,headers=root|{'Origin':'null'})[0],403)
        self.assertEqual(len(value['assets']),3)
        for asset in value['assets']:
            self.assertEqual(self.request(0,asset['path'])[0],401)
            status,content,_=self.request(0,asset['path'],headers=root)
            self.assertEqual((status,len(content),hashlib.sha256(content).hexdigest()),(200,asset['size'],asset['sha256']))


if __name__ == '__main__':
    unittest.main()
