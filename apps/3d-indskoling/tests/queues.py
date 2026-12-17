"""Exercise both real inboxes with temporary databases, no drivers, no school connection."""
from contextlib import ExitStack
import json
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP.parents[1]))
from sdk.preview import preview_server
from app import laser_local, laser_server, server
from app.core import Queue
from app.teacher_auth import TeacherAuth


def serve(stack, service):
    stack.callback(service.server_close)
    threading.Thread(target=service.serve_forever, daemon=True).start()
    stack.callback(service.shutdown)
    return f'http://127.0.0.1:{service.server_port}'


def run():
    with ExitStack() as stack:
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        # Never reuse an installed workshop's port or its workspace.
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        source = root / 'apps' / APP.name
        shutil.copytree(APP / 'web', source / 'web')
        shutil.copyfile(APP / 'files.json', source / 'files.json')
        meta = json.loads((APP / 'app.json').read_text(encoding='utf-8'))
        meta['start'] = f'http://127.0.0.1:{port}/'
        (source / 'app.json').write_text(json.dumps(meta), encoding='utf-8')
        pupil = stack.enter_context(preview_server(root, APP.name))
        nonce = secrets.token_hex(16)
        pupil.runtime_health['testInstance'] = nonce
        threading.Thread(target=pupil.serve_forever, daemon=True).start()
        stack.callback(pupil.shutdown)

        def exercise(mode):
            subprocess.run(['node', 'tests/queues.cjs', str(port), nonce, mode],
                           cwd=APP, check=True, timeout=60)

        exercise('offline')
        wood, plastic = pupil.inbox.outbox, pupil.print_inbox.outbox
        assert len(wood.waiting()) == len(plastic.waiting()) == 1
        submission = json.loads(wood.waiting()[0].read_text(encoding='utf-8'))
        laser = laser_server.create_server(root / 'laser', port=0, code=secrets.token_urlsafe())
        pupil.inbox = laser_local.ForwardingInbox(serve(stack, laser), outbox=wood)
        queue = Queue(root / 'print', [dict(id='mini', name='Test', model='A1 mini', enabled=True)], demo=True)
        stack.callback(queue.close)
        printer = server.Server(('127.0.0.1', 0), server.Handler)
        printer.app = SimpleNamespace(queue=queue, auth=TeacherAuth(secrets.token_urlsafe()))
        pupil.print_inbox = laser_local.PrintForwardingInbox(serve(stack, printer), outbox=plastic)
        assert wood.flush(pupil.inbox.send) == 1
        assert plastic.flush(pupil.print_inbox.send) == 1
        assert not wood.waiting() and not plastic.waiting()
        assert pupil.inbox.submit(submission)['duplicate'] is True
        assert len(laser.inbox.jobs()) == 1
        queue.update_report('mini', state='IDLE', task='', error=0, trays=[
            dict(slot=254, colour='#3678DC', material='PLA', profile='Bambu PLA Basic')])
        exercise('online')
        jobs = laser.inbox.jobs()
        assert len(jobs) == 2 and {j['project'] for j in jobs} == {'Figur offline', 'Figur online'}
        for job in jobs:
            assert (job['student'], job['classroom'], job['status']) == ('Test', '1Test', 'received')
            ops = job['details']['operations']
            assert ops['cut'] and ops['engrave-line'] and not ops['engrave-fill']
        prints = queue.db.execute('SELECT filename,colour,status FROM jobs').fetchall()
        assert sorted(tuple(row) for row in prints) == [
            ('Figur-offline.stl', None, 'queued'), ('Figur-online.stl', '#3678DC', 'queued')]
        print('Both local queues received both jobs. One job per submission, no drivers started.')


if __name__ == '__main__':
    run()
