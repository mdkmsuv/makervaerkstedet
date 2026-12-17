"""Real loopback product services, ephemeral ports and a disposable pupil store.

Installed third-party assets are served read-only. No active pilot, printer,
browser profile, school configuration or pupil directory is accessed.
"""
from pathlib import Path as _LayoutPath
import sys as _layout_sys
_LAYOUT_ROOT = next(p for p in _LayoutPath(__file__).resolve().parents if (p / 'REPOSITORY-LAYOUT.json').is_file())
_layout_sys.path[:0] = [str(_LAYOUT_ROOT), str(_LAYOUT_ROOT / 'system')]
from repository import source_path, repo_root
import json
import os
import contextlib
import importlib.util
import io
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlsplit

ROOT = repo_root(__file__)
sys.path[:0] = [str(ROOT), str(source_path('linux-elevhub/projekter', ROOT)), str(source_path('linux-elevhub/server/elevhub', ROOT))]
from lokal import make_server, Navigation, Handler as LocalHandler
from projektarkiv import Projektarkiv
from app.laser_local import create_local_servers, ForwardingInbox
from app.laser_server import create_server
from app.server import Application, Server as PrintServer, Handler as PrintHandler
from elevhub import Server, Indgang
from regler import laser as laser_rules
from sikkerhed import tls_kontekst
from tilstand import Tilstand
import kiosk_browser_fixture as kiosk


class StyledAssets(LocalHandler):
    """Serve only the small output of the real versioned integration overlay.

    All upstream bundles still go through the normal loopback asset handler.
    This avoids mutating installed assets or copying an entire build for tests.
    """
    def do_GET(self):
        relative = urlsplit(self.path).path.lstrip('/') or 'index.html'
        target = (self.server.overlay / relative).resolve()
        if (self.headers.get('Host') == f'127.0.0.1:{self.server.server_port}' and
                target.is_relative_to(self.server.overlay) and target.is_file()):
            import mimetypes
            data = target.read_bytes()
            if target.name == 'index.html':
                from lokal import BRIDGE
                data = data.replace(b'</head>', (BRIDGE+'</head>').encode())
                self.server.navigation.visit(self.server.app)
            self.svar(200, data, mimetypes.guess_type(target.name)[0])
            return
        super().do_GET()


def main():
    with tempfile.TemporaryDirectory(prefix='makervaerksted-student-') as temp, contextlib.ExitStack() as cleanup:
        root = Path(temp)
        servers = []

        def manage(server):
            servers.append(server)
            cleanup.callback(server.server_close)
            return server

        if '--installed-laser' in sys.argv:
            # Exercise the actual installed editor through its local gateway.
            # Both queue surfaces share a disposable, loopback-only inbox.
            sys.path.insert(0, str(ROOT / 'tests' / 'fixtures'))
            from installed_app_server import project_servers
            local, workshops, urls = project_servers(root, ('laser',))
            manage(local)
            laser = manage(workshops[0])
            central = manage(create_server(root / 'laser', port=0))
            teacher = manage(create_server(root / 'laser', port=0, surface='teacher', inbox=central.inbox))
            urls['design'] = f'http://127.0.0.1:{central.server_port}'
            urls['laserPanel'] = f'http://127.0.0.1:{teacher.server_port}/api/makerspace/laser/panel/jobs'
            urls['panelKey'] = central.inbox.makerspace_key
            laser.inbox = ForwardingInbox(urls['design'])
            run_servers(servers, cleanup, urls)
            return

        store, navigation = Projektarkiv(root/'projects'), Navigation()
        local = manage(make_server(0, store, navigation=navigation))
        laser, folie = create_local_servers('http://127.0.0.1:1', laser_port=0, folie_port=0, projects_port=local.server_port)
        manage(laser)
        manage(folie)
        print_app = Application(root/'print', False)
        cleanup.callback(print_app.shutdown)
        printer = manage(PrintServer(('127.0.0.1', 0), PrintHandler,
                              project_origins=[f'http://127.0.0.1:{local.server_port}']))
        printer.app = print_app
        central = manage(create_server(root/'laser', port=0,
                                project_origins=[f'http://127.0.0.1:{local.server_port}']))
        teacher = manage(create_server(root/'laser', port=0, surface='teacher', inbox=central.inbox))
        laser.inbox = folie.inbox = ForwardingInbox(f'http://127.0.0.1:{central.server_port}')
        cert, key = root/'test.crt', root/'test.key'
        openssl = shutil.which('openssl') or 'C:/Program Files/Git/usr/bin/openssl.exe'
        subprocess.run([openssl, 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                        '-subj', '/CN=localhost', '-keyout', str(key), '-out', str(cert),
                        '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
                       capture_output=True, check=True, timeout=30)
        gateway = manage(Server(('127.0.0.1', 0), Indgang,
                         tls=tls_kontekst({'tls': {'certifikat':str(cert), 'noegle':str(key)}}, root)))
        app = {'id':'laser', 'navn':'Laser', 'standard_aaben':True, 'regler':'laser'}
        gateway.navn, gateway.app, gateway.regel = 'laser', app, laser_rules
        gateway.bagved, gateway.tilstand = central.server_address, Tilstand(root/'hub', [app])
        workshops = {'laser':f'http://127.0.0.1:{laser.port}/laser.html',
                     'folie':f'http://127.0.0.1:{folie.port}/folie.html',
                     '3dprint':f'http://127.0.0.1:{printer.server_port}/'}
        if os.environ.get('ELEVHUB_CENTRAL_LASER_IMPORT') == '1':
            workshops['laser'] = f'http://school.example.test:{central.server_port}/laser.html'
        if os.environ.get('ELEVHUB_CENTRAL_FOLIE_IMPORT') == '1':
            workshops['folie'] = f'http://school.example.test:{central.server_port}/folie.html'
        sources = {'microbit':source_path('linux-elevhub/server/microbit-controller', ROOT)}
        for name in ('scratch',):
            override = os.environ.get('ELEVHUB_TEST_SCRATCH_ASSETS')
            if override:
                sources[name] = Path(override)
            else:
                record = json.loads((source_path(f'linux-elevhub/server/{name}/installation.json', ROOT)).read_text(encoding='utf-8-sig'))
                sources[name] = Path(record['outputPath'])
        urls = {'projekter':f'http://127.0.0.1:{local.server_port}',
                'print':workshops['3dprint'].rstrip('/'), 'laser':workshops['laser'],
                'folie':workshops['folie'], 'design':f'http://127.0.0.1:{central.server_port}',
                'gateway':f'https://127.0.0.1:{gateway.server_port}/'}
        urls['laserTeacher'] = f'http://127.0.0.1:{teacher.server_port}'
        urls['laserTeacherCode'] = central.inbox.code
        untrusted_assets = root/'untrusted-parent'
        untrusted_assets.mkdir()
        (untrusted_assets/'index.html').write_text(
            '<html><head></head><body><script>window.received=[];'
            'addEventListener("message",e=>received.push(e.data));</script>'
            f'<iframe id="blocked" src="{urls["print"]}/?elevhub_import=1" '
            'onload="this.contentWindow.postMessage({type:\'elevhub-file-hello\',request:\'untrusted\'},\'*\')"></iframe>'
            '</body></html>', encoding='utf-8')
        untrusted = manage(make_server(0, store, app='untrusted', assets=untrusted_assets, workshops=workshops))
        urls['untrusted'] = f'http://127.0.0.1:{untrusted.server_port}'
        apps = []
        for name, source in sources.items():
            if not (source/'index.html').is_file():
                raise FileNotFoundError(f'Real {name} assets missing: {source}')
            server = manage(make_server(0, store, app=name, assets=source, navigation=navigation,
                                 sessions=local.workshop_sessions, workshops=workshops))
            apps.append({'id':name, 'port':server.server_port})
            urls[name] = f'http://127.0.0.1:{server.server_port}'
        for server in servers:
            server.projekt_apps = apps
            server.workshop_urls = workshops
        kiosk.Handler.mode = 'down'
        hub = manage(kiosk.ThreadingHTTPServer(('127.0.0.1',0), kiosk.Handler))
        kiosk.PORT = hub.server_port
        urls['hub'] = f'http://127.0.0.1:{hub.server_port}'
        run_servers(servers, cleanup, urls)


def run_servers(servers, cleanup, urls):
    for server in servers:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
    print(json.dumps(urls), flush=True)
    sys.stdin.readline()


if __name__ == '__main__':
    main()
