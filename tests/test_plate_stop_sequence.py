"""Printer-side stop and reprint through the Bambu parser and a disposable queue."""
import json
import tempfile
from types import SimpleNamespace
import unittest

from app.bambu import BAMBU_CANCEL_PRINT_ERROR, BambuPrinter
from app.core import Queue
from app.printer_config import ConfigConflict
from scripts.smoke_slice import cube


class PlateStopSequenceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        config = dict(id='mini', name='Testprinter', model='A1 mini', enabled=True)
        self.queue = Queue(folder.name, [config], clock=lambda: 1000)
        self.addCleanup(self.queue.close)
        # Feed the decoder directly. No MQTT connection, worker or hardware.
        self.printer = BambuPrinter(dict(config, serial='SYNTHETIC', access_code='synthetic-printer'), self.queue, {})
        self.push(gcode_state='IDLE', subtask_name='', print_error=0, hms=[])
        self.queue.update_report('mini', trays=[dict(slot=254, colour='#0ACC38',
                                                    material='PLA', profile='Bambu PLA Basic')])
        self.queue.confirm_plate('mini', self.plate()['token'])
        self.job = self.queue.submit(cube(10), 'model.stl', 'any', 'synthetic-stop-and-reprint')
        self.task = self.queue.reserve()['remote_name']
        self.assertTrue(self.queue.begin_dispatch(self.job['id']))
        self.queue.dispatched(self.job['id'])
        self.push(gcode_state='RUNNING', subtask_name=self.task, print_error=0, mc_percent=12)
        self.assertEqual(self.queue.get_job(self.job['id'])['status'], 'printing')

    def push(self, **fields):
        data = json.dumps({'print': {'command': 'push_status', **fields}}).encode()
        self.printer._message(None, None, SimpleNamespace(payload=data))

    def plate(self):
        return self.queue.plates()['plates'][0]

    def test_stop_notification_before_stopped_state_then_reprint_at_the_printer(self):
        self.push(print_error=BAMBU_CANCEL_PRINT_ERROR)
        self.assertFalse(self.plate()['token'])
        self.push(gcode_state='FAILED', subtask_name=self.task, print_error=BAMBU_CANCEL_PRINT_ERROR, hms=[])
        self.assertEqual(self.queue.get_job(self.job['id'])['status'], 'cancelled')
        stopped = self.plate()
        self.assertEqual(stopped['status'], 'waiting')
        self.push(gcode_state='RUNNING', subtask_name=self.task, print_error=0, mc_percent=1)
        self.assertEqual(self.plate()['status'], 'printing')
        with self.assertRaises(ConfigConflict):
            self.queue.confirm_plate('mini', stopped['token'])
        self.push(gcode_state='FINISH', subtask_name=self.task, print_error=0, mc_percent=100)
        finished = self.plate()
        self.assertEqual(finished['status'], 'waiting')
        self.assertNotEqual(stopped['token'], finished['token'])
        with self.assertRaises(ConfigConflict):
            self.queue.confirm_plate('mini', stopped['token'])
        self.assertFalse(self.queue.ready(self.queue.printers['mini']))
        self.queue.confirm_plate('mini', finished['token'])
        self.assertEqual(self.plate()['status'], 'clear')
        self.assertIsNone(self.queue.reserve(), 'manual reprint must not replay the original submission')

    def test_idle_with_explicit_cancellation_allows_a_new_plate_check(self):
        self.push(gcode_state='IDLE', subtask_name=self.task, print_error=BAMBU_CANCEL_PRINT_ERROR, hms=[])
        self.assertEqual(self.queue.get_job(self.job['id'])['status'], 'cancelled')
        self.assertEqual(self.plate()['status'], 'waiting')
        self.assertFalse(self.queue.ready(self.queue.printers['mini']))
        self.queue.confirm_plate('mini', self.plate()['token'])
        self.assertEqual(self.plate()['status'], 'clear')
        self.assertIsNone(self.queue.reserve())

    def test_idle_alone_blocks_until_the_same_job_restarts_and_finishes(self):
        self.push(gcode_state='IDLE', subtask_name='', print_error=0, hms=[])
        self.assertEqual(self.plate()['status'], 'blocked')
        self.assertFalse(self.plate()['token'])
        self.push(gcode_state='RUNNING', subtask_name=self.task, print_error=0, mc_percent=1)
        self.assertEqual(self.queue.get_job(self.job['id'])['status'], 'printing')
        self.assertFalse(self.plate()['token'])
        self.push(gcode_state='FINISH', subtask_name=self.task, print_error=0, mc_percent=100)
        self.assertEqual(self.queue.get_job(self.job['id'])['status'], 'done')
        self.assertEqual(self.plate()['status'], 'waiting')
        self.queue.confirm_plate('mini', self.plate()['token'])
        self.assertEqual(self.plate()['status'], 'clear')

    def test_idle_cannot_reuse_old_hms_or_cancellation_fields(self):
        self.push(gcode_state='IDLE', subtask_name=self.task, print_error=BAMBU_CANCEL_PRINT_ERROR)
        self.assertEqual(self.plate()['status'], 'blocked')
        self.push(gcode_state='IDLE', subtask_name=self.task, hms=[])
        self.assertEqual(self.plate()['status'], 'blocked')
        self.assertFalse(self.plate()['token'])

    def test_a_real_fault_or_an_uncertain_identity_still_needs_review(self):
        self.push(gcode_state='FAILED', subtask_name=self.task, print_error=BAMBU_CANCEL_PRINT_ERROR,
                  hms=[{'attr': 50337792, 'code': 65539}])
        self.assertEqual(self.plate()['status'], 'blocked')
        self.push(gcode_state='FAILED', subtask_name='other.gcode.3mf', print_error=0, hms=[])
        self.assertEqual(self.plate()['status'], 'blocked')
        self.assertEqual(self.queue.get_job(self.job['id'])['status'], 'attention')
        self.assertFalse(self.plate()['token'])
