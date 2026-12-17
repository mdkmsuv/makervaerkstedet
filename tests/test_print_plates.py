"""Physical plate confirmation on synthetic telemetry, without a printer driver."""
import tempfile
import threading
import unittest
from types import SimpleNamespace
from uuid import uuid4

from app.core import FILAMENT_CONFIRMATION, FRESH_SECONDS, Queue
from app.printer_config import ConfigConflict
from app.server import Handler, Server
from scripts.smoke_slice import cube
from tests import test_queue_workflows as workflows
from tests.test_library_retention_integration import _HTTP


class PrintPlateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.now = 1000
        self.config = {'id': 'p1s', 'name': 'Testprinter', 'model': 'P1S', 'enabled': True}
        self.queue = self.open_queue()
        self.addCleanup(lambda: self.queue.close())

    def open_queue(self):
        return Queue(self.temp.name, [self.config], clock=lambda: self.now)

    def report(self, state='IDLE', task='', error=0):
        self.queue.update_report('p1s', state=state, task=task, error=error)

    def starting_job(self):
        self.report()
        self.queue.update_report('p1s', trays=[{
            'slot': 0, 'colour': '#3678DC', 'material': 'PLA', 'profile': 'Bambu PLA Basic'}])
        self.queue.confirm_plate('p1s', self.plate('waiting'))
        self.queue.submit(cube(10), 'test.stl', 'any', 'plate-stop-request-1')
        job = self.queue.reserve()
        self.assertTrue(self.queue.begin_dispatch(job['id']))
        self.queue.dispatched(job['id'])
        return job

    def plate(self, status):
        plate, = self.queue.plates()['plates']
        self.assertEqual(set(plate), {'id', 'name', 'status', 'token'})
        self.assertEqual(plate['status'], status)
        if status == 'waiting':
            self.assertRegex(plate['token'], r'^[a-f0-9]{32}$')
        else:
            self.assertEqual(plate['token'], '')
        return plate['token']

    def test_tokens_follow_machine_cycles_and_restart_even_at_identical_clock_times(self):
        self.plate('offline')
        self.report()
        before = self.plate('waiting')
        self.report()
        self.assertEqual(self.plate('waiting'), before)
        self.report('RUNNING', 'unobserved')
        self.report()
        with self.assertRaises(ConfigConflict):
            self.queue.confirm_plate('p1s', before)
        before = self.plate('waiting')
        self.report('RUNNING', 'external')
        self.plate('printing')
        self.report()
        with self.assertRaises(ConfigConflict):
            self.queue.confirm_plate('p1s', before)
        current = self.plate('waiting')
        self.assertNotEqual(current, before)
        self.report(error=2)
        self.plate('blocked')
        self.report()
        with self.assertRaises(ConfigConflict):
            self.queue.confirm_plate('p1s', current)
        current = self.plate('waiting')
        self.now += FRESH_SECONDS
        self.plate('offline')
        self.report()
        with self.assertRaises(ConfigConflict):
            self.queue.confirm_plate('p1s', current)
        current = self.plate('waiting')
        self.queue.close()
        self.queue = self.open_queue()
        self.report()
        with self.assertRaises(ConfigConflict):
            self.queue.confirm_plate('p1s', current)

    def test_physical_clear_on_failed_job_survives_task_cleanup_and_is_audited_once(self):
        self.report('FAILED', 'stopped-job')
        token = self.plate('waiting')
        self.assertEqual(self.queue.confirm_plate('p1s', token), {'ok': True})
        self.plate('clear')
        self.report('FAILED')
        self.assertTrue(self.queue.ready(self.queue.printers['p1s']))
        self.assertFalse(self.queue.teacher_cleared(self.queue.printers['p1s']))
        with self.assertRaises(ConfigConflict):
            self.queue.confirm_plate('p1s', token)
        row, = self.queue.db.execute('SELECT actor,job_id,step_id FROM workflow_audit')
        self.assertEqual(tuple(row), ('station:plate', 'printer:p1s', 'clear'))

    def test_unknown_machine_activity_revokes_a_previous_clear(self):
        self.report()
        self.queue.confirm_plate('p1s', self.plate('waiting'))
        self.report('UNKNOWN')
        self.plate('blocked')
        self.report()
        self.assertFalse(self.queue.ready(self.queue.printers['p1s']))
        self.plate('waiting')

    def test_confirmed_stop_after_a_fault_requires_the_full_report_before_a_local_print(self):
        job = self.starting_job()
        task = job['remote_name']
        self.report('RUNNING', task)
        self.queue.update_report('p1s', error=123)
        self.report('FAILED', task, error=123)
        self.plate('blocked')
        for partial in ({'state': 'FAILED', 'error': 0}, {'task': task, 'error': 0},
                        {'state': 'FAILED', 'task': task}):
            self.queue.update_report('p1s', **partial)
            self.assertEqual(self.queue.get_job(job['id'])['status'], 'attention')
            self.plate('blocked')

        self.report('FAILED', task)
        self.assertEqual(self.queue.get_job(job['id'])['status'], 'cancelled')
        stopped = self.plate('waiting')
        # A reprint from the printer itself creates no new queue job.
        self.report('RUNNING', 'local-reprint')
        self.plate('printing')
        self.report('FINISH', 'local-reprint')
        with self.assertRaises(ConfigConflict):
            self.queue.confirm_plate('p1s', stopped)
        self.queue.confirm_plate('p1s', self.plate('waiting'))
        self.assertIsNone(self.queue.reserve())
        self.assertEqual(self.queue.get_job(job['id'])['status'], 'cancelled')

    def test_partial_running_report_does_not_authorize_later_fault_recovery(self):
        job = self.starting_job()
        task = job['remote_name']
        self.queue.update_report('p1s', state='RUNNING', task=task)
        self.report('FAILED', task, error=123)
        self.report('FAILED', task)
        self.assertEqual(self.queue.get_job(job['id'])['status'], 'attention')
        self.plate('blocked')

    def test_idle_without_a_finish_only_recovers_on_a_new_complete_matching_run(self):
        job = self.starting_job()
        task = job['remote_name']
        self.report('RUNNING', task)
        self.report('IDLE', task)
        self.plate('blocked')
        for update in ({'state': 'RUNNING', 'task': task}, {'state': 'RUNNING', 'error': 0},
                       {'state': 'RUNNING', 'task': 'other-file', 'error': 0},
                       {'state': 'RUNNING', 'task': task, 'error': 123},
                       {'state': 'PREPARE', 'task': task, 'error': 0},
                       {'state': 'PAUSE', 'task': task, 'error': FILAMENT_CONFIRMATION},
                       {'state': 'FINISH', 'task': task, 'error': 0, 'progress': 100}):
            self.queue.update_report('p1s', **update)
            self.assertEqual(self.queue.get_job(job['id'])['status'], 'attention')
        self.report('RUNNING', task)
        self.assertEqual(self.queue.get_job(job['id'])['status'], 'printing')
        self.report('FINISH', task)
        self.assertEqual(self.queue.get_job(job['id'])['status'], 'done')
        self.plate('waiting')

    def test_idle_cancel_after_a_confirmed_run_still_needs_manual_clearance(self):
        job = self.starting_job()
        task = job['remote_name']
        self.report('RUNNING', task)
        self.queue.update_report('p1s', state='IDLE')
        self.plate('blocked')
        self.queue.update_report('p1s', state='IDLE', task=task, error=0, cancelled=True)
        self.assertEqual(self.queue.get_job(job['id'])['status'], 'cancelled')
        self.plate('waiting')
        self.assertFalse(self.queue.ready(self.queue.printers['p1s']))

    def test_incomplete_restart_cannot_borrow_the_previous_running_report(self):
        job = self.starting_job()
        task = job['remote_name']
        for state in ('RUNNING', 'PREPARE', 'PAUSE'):
            self.report('RUNNING', task)
            self.report('IDLE', task)
            self.queue.update_report('p1s', state=state, error=0)
            self.queue.update_report('p1s', state='IDLE', task=task, error=0, cancelled=True)
            self.assertEqual(self.queue.get_job(job['id'])['status'], 'attention')
            self.plate('blocked')

    def test_idle_cancel_requires_a_fresh_identity_and_uninterrupted_run(self):
        job = self.starting_job()
        task = job['remote_name']
        self.queue.update_report('p1s', state='IDLE', task=task, error=0, cancelled=True)
        self.assertEqual(self.queue.get_job(job['id'])['status'], 'starting')
        for update in ({'task': task}, {'error': 0}, {'task': task, 'error': 123},
                       {'task': 'other-file', 'error': 0}):
            self.report('RUNNING', task)
            self.queue.update_report('p1s', state='IDLE', cancelled=True, **update)
            self.assertEqual(self.queue.get_job(job['id'])['status'], 'attention')
            self.plate('blocked')
        self.queue.update_report('p1s', state='IDLE', task=task, error=0, cancelled=True)
        self.plate('blocked')
        self.report('RUNNING', task)
        self.now += FRESH_SECONDS
        self.queue.update_report('p1s', state='IDLE', task=task, error=0, cancelled=True)
        self.plate('blocked')

    def test_fault_then_stop_needs_a_confirmed_uninterrupted_run_of_this_job(self):
        self.now = 0  # A confirmed report at the clock origin still expires.
        job = self.starting_job()
        task = job['remote_name']
        for interruption in ('never ran', 'missing task', 'other task', 'unknown state',
                             'offline', 'timeout', 'restart'):
            with self.subTest(interruption=interruption):
                if interruption != 'never ran':
                    self.report('RUNNING', task)
                    self.assertEqual(self.queue.get_job(job['id'])['status'], 'printing')
                self.report('FAILED', task, error=123)
                self.plate('blocked')
                if interruption == 'missing task':
                    self.report('FAILED', '')
                elif interruption == 'other task':
                    self.report('FAILED', 'another-file')
                elif interruption == 'unknown state':
                    self.report('UNKNOWN', task)
                elif interruption == 'offline':
                    self.queue.offline('p1s')
                elif interruption == 'timeout':
                    self.now += FRESH_SECONDS
                elif interruption == 'restart':
                    self.queue.close()
                    self.queue = self.open_queue()
                self.report('FAILED', task)
                self.assertEqual(self.queue.get_job(job['id'])['status'], 'attention')
                self.plate('blocked')

    def test_partial_reports_do_not_restore_a_clear_after_losing_contact(self):
        for disconnect in ('timeout', 'offline'):
            with self.subTest(disconnect=disconnect):
                self.report('FAILED', 'stopped')
                self.queue.confirm_plate('p1s', self.plate('waiting'))
                if disconnect == 'timeout':
                    self.now += FRESH_SECONDS
                    self.queue.update_report('p1s', progress=100)
                else:
                    self.queue.offline('p1s')
                self.queue.update_report('p1s', state='FAILED')
                self.plate('offline')
                self.report('FAILED', 'stopped')
                self.plate('waiting')
                self.assertFalse(self.queue.acknowledged_stop(self.queue.printers['p1s']))

    def test_bridge_requires_service_auth_and_rejects_extra_commands_and_replays(self):
        self.report()
        server = Server(('127.0.0.1', 0), Handler)
        service_token = uuid4().hex
        server.app = SimpleNamespace(queue=self.queue, printer_bridge=SimpleNamespace(token=service_token))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        http = _HTTP(server)
        path = '/api/makerspace/printers/plates'
        self.assertEqual(http.json('GET', path)[0], 401)
        self.assertEqual(http.json('GET', path, cookie='test=1', authorization=service_token)[0], 401)
        status, _, result = http.json('GET', path, authorization=service_token)
        self.assertEqual(status, 200)
        plate, = result['plates']
        confirm = {'id': plate['id'], 'token': plate['token']}
        self.assertEqual(http.json('POST', path, confirm)[0], 401)
        self.assertEqual(http.json('POST', path, dict(confirm, action='start'), authorization=service_token)[0], 400)
        status, _, result = http.json('POST', path, confirm, authorization=service_token)
        self.assertEqual((status, result), (200, {'ok': True}))
        self.assertEqual(http.json('POST', path, confirm, authorization=service_token)[0], 409)


class PrintPlateWorkflowTests(unittest.TestCase):
    def test_removing_the_old_task_name_before_dispatch_keeps_the_physical_clear(self):
        for phase in ('workflow_wait', 'preparing'):
            for state in ('FINISH', 'FAILED'):
                with self.subTest(phase=phase, state=state):
                    fixture = workflows.QueueWorkflowTests()
                    fixture.setUp()
                    self.addCleanup(fixture.tearDown)
                    queue = fixture.q
                    queue.update_report('p1s', state=state, task='old-print', error=0)
                    plate, = queue.plates()['plates']
                    queue.confirm_plate('p1s', plate['token'])
                    job = fixture.job()
                    fixture.authorize(job)
                    if phase == 'preparing':
                        queue.reserve()
                    next_state = 'IDLE' if state == 'FINISH' else 'FAILED'
                    queue.update_report('p1s', state=next_state, task='', error=0)
                    self.assertEqual(queue.get_job(job['id'])['status'], phase)
                    current, = queue.plates()['plates']
                    self.assertEqual(current['status'], 'preparing' if phase == 'preparing' else 'clear')
                    queue.update_report('p1s', state=next_state, task='different-print', error=0)
                    self.assertFalse(queue.bed_is_clear(queue.printers['p1s']))

    def test_only_terminal_clear_advances_on_the_station(self):
        fixture = workflows.QueueWorkflowTests()
        fixture.setUp()
        self.addCleanup(fixture.tearDown)
        queue = fixture.q
        job = fixture.job()
        fixture.authorize(job)
        # The authorized job waits for a fresh physical clearance after a disconnect.
        queue.offline('p1s')
        queue.update_report('p1s', state='IDLE', task='', error=0, trays=[{
            'slot': 0, 'colour': '#3678DC', 'material': 'PLA', 'profile': 'Bambu PLA Basic'}])
        self.assertIsNone(queue.reserve())
        plate, = queue.plates()['plates']
        self.assertEqual(plate['status'], 'waiting')
        queue.confirm_plate('p1s', plate['token'])
        self.assertEqual(queue.get_job(job['id'])['workflow_version'], 4)
        prepared = queue.reserve()
        self.assertTrue(queue.begin_dispatch(job['id']))
        queue.dispatched(job['id'])
        queue.update_report('p1s', state='RUNNING', task=prepared['remote_name'], error=0)
        queue.update_report('p1s', state='FINISH', task=prepared['remote_name'], error=0)
        blocked, = queue.plates()['plates']
        self.assertEqual((blocked['status'], blocked['token']), ('blocked', ''))
        with self.assertRaises(ConfigConflict):
            queue.confirm_plate('p1s', '')
        fixture.advance(job, 'collect', 4)
        waiting, = queue.plates()['plates']
        self.assertEqual(waiting['status'], 'waiting')
        queue.confirm_plate('p1s', waiting['token'])
        self.assertTrue(queue.get_job(job['id'])['workflow_complete'])
        self.assertTrue(queue.get_job(job['id'])['physical_resolved'])
        actor, = queue.db.execute('SELECT actor FROM workflow_audit WHERE job_id=? AND step_id=?',
                                  (job['id'], 'clear')).fetchone()
        self.assertEqual(actor, 'station:plate')
        self.assertEqual(queue.plates()['plates'][0]['status'], 'clear')
        with self.assertRaises(PermissionError):
            fixture.advance(job, 'clear', 5, actor='station:plate')
