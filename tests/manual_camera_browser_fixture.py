"""One local teacher login, isolated service adapters and sample queues."""
import io
import json
from pathlib import Path
import sys
import threading
import time
from unittest.mock import patch
import uuid

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'system'), str(ROOT), str(ROOT / 'system/linux-elevhub/server/elevhub')]
from app.server import Application, Handler, Server
from app.laser_server import create_server
from scripts.smoke_slice import cube
from tests.test_laser_inbox import SVG
from makerspace_laser_admin import LaserAdministration
from makerspace_printers import PrinterAdministration
from test_makerspace_api import MakerspaceHTTPTest


def main():
    web = MakerspaceHTTPTest()
    web.setUp()
    try:
        folder = Path(web.temp.name)
        web.teacher.tilstand.mappe.mkdir(exist_ok=True)
        (web.teacher.tilstand.mappe / 'pladenet.json').write_text('{"cidr":"127.0.0.1/32"}')
        (folder / 'school.json').write_text(json.dumps({'school_name':'Prøveskolen', 'theme':'green'}), encoding='utf-8')
        root = folder / 'print'
        root.mkdir()
        # No driver is created. The only image source is an in-memory test JPEG.
        config = {'id': 'one', 'name': 'Orange printer', 'model': 'P1S',
                  'serial': 'SYNTHETIC', 'host': '192.0.2.10', 'enabled': True}
        (root / 'settings.json').write_text(json.dumps({'studio_path': 'not-used.exe', 'printers': [config]}), encoding='utf-8')
        image = io.BytesIO()
        Image.new('RGB', (640, 480), '#808080').save(image, 'JPEG')
        with patch('app.server.Worker'), patch('app.server.FirmwareChecks'):
            app = Application(root, demo=False)
        web.addCleanup(app.shutdown)
        app.firmware.snapshot.return_value = {'enabled':False}
        app.cameras.capture_image = lambda *_: image.getvalue()
        trays = [{'slot':254, 'extruder':0, 'colour':'#3678DC', 'material':'PLA',
                  'profile':'Bambu PLA Basic', 'remaining':80}]
        def report():
            app.queue.update_report('one', state='IDLE', task='', error=0, trays=trays)
        report()
        for n, filename in enumerate(('Båd.stl', 'Hus.stl', 'Nøglering.stl')):
            job = app.queue.submit(cube(10+n), filename, 'any', 'library-browser-' + str(n))
            app.queue.fail(job['id'], 'Stoppet i den lokale prøve')
        server = Server(('127.0.0.1', 0), Handler)
        server.app = app
        laser = create_server(folder / 'laser', code=uuid.uuid4().hex, port=0, surface='teacher')
        for n, name in enumerate(('Navneskilt','Tårn','Ugle','Planet','Blomst','Nøgle','Mønster','Byen')):
            laser.inbox.submit({'elevnavn':'Elev ' + str(n+1), 'klasse':'3.A' if n % 2 else '4.B',
                                'projekt':name, 'requestId':str(uuid.uuid4()), 'svg':SVG})
        for service in (server, laser):
            worker = threading.Thread(target=service.serve_forever, kwargs={'poll_interval':.05})
            worker.start()
            web.addCleanup(worker.join)
            web.addCleanup(service.server_close)
            web.addCleanup(service.shutdown)
        facade = web.teacher.makerspace
        facade.printers = PrinterAdministration(
            {'backend':f'127.0.0.1:{server.server_port}', 'key_file':'makerspace-bridge.key'},root)
        facade.laser_admin = LaserAdministration(
            {'backend':f'127.0.0.1:{laser.server_port}', 'key_file':'makerspace-laser.key'},folder / 'laser')
        facade.overview = lambda: {'printers': {'status':'ok','checked_at':time.time(),
            'items':[{**row, 'online':True} for row in app.queue.snapshot()['printers']]},
            'computers_status':'ok', 'computers':[]}

        stop = threading.Event()
        def heartbeat():
            while not stop.wait(3):
                report()
        thread = threading.Thread(target=heartbeat)
        thread.start()
        web.addCleanup(thread.join)
        web.addCleanup(stop.set)
        print(json.dumps({'url': f'https://127.0.0.1:{web.teacher.server_port}', 'code': web.teacher_code,
                          'printer':f'http://127.0.0.1:{server.server_port}', 'laser':f'http://127.0.0.1:{laser.server_port}'}), flush=True)
        sys.stdin.readline()
    finally:
        web.doCleanups()


if __name__ == '__main__':
    main()
