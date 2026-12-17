"""Automatic print photos with a real local queue and no printer connections."""
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from PIL import Image

from app.camera import Cameras
from app.core import Queue
from app.worker import Worker
from scripts.smoke_slice import cube


class PrintPhotoTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.photos = self.folder / 'cameras' / 'one' / 'print-photos'
        self.now = 1_800_000_000
        image = io.BytesIO()
        Image.new('RGB', (640, 480), '#3a7b94').save(image, 'JPEG')
        self.jpeg = image.getvalue()
        self.capture = Mock(return_value=self.jpeg)
        self.driver = Mock()
        self.slicer = Mock()
        self.slicer.slice.side_effect = self.slice

    def open_queue(self, model='A1 mini'):
        config = {'id': 'one', 'name': 'Printer', 'model': model, 'enabled': True,
                  'host': '192.0.2.1', 'serial': 'SERIAL1', 'bed_type': 'Textured PEI Plate'}
        self.q = Queue(self.folder, [config], clock=lambda: self.now)
        self.addCleanup(self.q.close)
        cameras = Cameras(self.folder, self.q, capture=self.capture, clock=lambda: self.now)
        self.worker = Worker(self.q, self.slicer, {'one': self.driver}, cameras=cameras)
        self.addCleanup(self.worker.photos.join)

    def slice(self, job, config, source):
        output = self.folder / 'sliced' / job['id'] / job['remote_name']
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(b'synthetic sliced model')
        return output

    def report(self, state='IDLE', task='', progress=0):
        trays = [dict(slot=0, extruder=0, colour='#3678DC', material='PLA',
                      profile='Bambu PLA Basic', topology_seen=self.now)]
        self.q.update_report('one', state=state, task=task, progress=progress, error=0, trays=trays)

    def tick(self):
        self.worker.photos.tick()
        self.worker.photos.join()

    def idle_for(self, seconds):
        # Frequent reports keep the printer online without sleeping in the test.
        while seconds:
            step = min(30, seconds)
            self.now += step
            seconds -= step
            self.report()
            self.tick()

    def start_job(self, model='A1 mini'):
        self.open_queue(model)
        self.report()
        self.q.release_bed('one')
        self.q.submit(cube(10), 'model.stl', 'any', 'synthetic-photo-test')
        self.job = self.q.reserve()
        self.assertIsNotNone(self.job)
        self.worker.process(self.job)

    def finish_job(self):
        self.report('RUNNING', self.job['remote_name'], 20)
        self.now += 15
        self.report('FINISH', self.job['remote_name'], 100)
        self.assertEqual(self.q.get_job(self.job['id'])['status'], 'done')
        self.tick()

    def test_one_webp_per_stage_and_no_automatic_plate_release(self):
        events = []
        self.driver.upload.side_effect = lambda *_: events.append('upload')

        def capture(config, certs, timeout=None):
            events.append('photo')
            return self.jpeg

        self.capture.side_effect = capture
        self.driver.send.side_effect = lambda *_: events.append('send')
        self.start_job()
        self.assertEqual(events, ['upload', 'photo', 'send'])
        self.assertEqual(len(list(self.photos.glob('*-foer-start.webp'))), 1)
        self.finish_job()
        self.assertEqual(len(list(self.photos.glob('*-faerdig.webp'))), 1)
        self.now += 10
        self.report('FINISH', self.job['remote_name'], 100)
        self.tick()
        self.tick()
        self.idle_for(1189)
        self.assertEqual(self.capture.call_count, 2)
        self.idle_for(1)
        self.assertEqual(len(list(self.photos.glob('*-inaktiv-20-min.webp'))), 1)
        self.idle_for(1200)
        self.assertEqual(self.capture.call_count, 3)
        files = list(self.photos.glob('*.webp'))
        self.assertEqual(len(files), 3)
        for path in files:
            with Image.open(path) as image:
                self.assertEqual(image.format, 'WEBP')
                self.assertEqual(image.size, (640, 480))
                image.load()
        self.assertEqual(self.q.plates()['plates'][0]['status'], 'waiting')

    def test_new_activity_cancels_the_old_idle_photo(self):
        self.start_job()
        self.finish_job()
        self.idle_for(1180)
        self.report('RUNNING', 'external-job', 10)
        self.tick()
        self.idle_for(30)
        self.assertEqual(self.capture.call_count, 2)
        self.assertFalse(list(self.photos.glob('*-inaktiv-20-min.webp')))

    def test_short_task_name_is_still_the_same_job(self):
        self.start_job()
        name = self.job['remote_name']
        self.report('RUNNING', name, 80)
        self.report('FINISH', name, 100)
        self.report('FINISH', name.removesuffix('.gcode.3mf'), 100)
        self.tick()
        self.idle_for(1200)
        self.assertEqual(self.capture.call_count, 3)

    def test_lost_reply_does_not_replace_a_confirmed_machine_status(self):
        def send(job):
            self.report('RUNNING', job['remote_name'], 20)
            raise TimeoutError('reply lost')

        self.driver.send.side_effect = send
        with self.assertLogs('app.worker', level='ERROR'):
            self.start_job()
        self.assertEqual(self.q.get_job(self.job['id'])['status'], 'printing')
        self.assertEqual(len(list(self.photos.glob('*-foer-start.webp'))), 1)
        self.driver.send.assert_called_once()

    def test_corrupt_frame_does_not_change_send_or_leave_partial_file(self):
        self.capture.return_value = b'broken frame'
        with self.assertLogs('app.print_photos', level='WARNING'):
            self.start_job()
        self.assertEqual(self.q.get_job(self.job['id'])['status'], 'starting')
        self.driver.send.assert_called_once()
        self.assertEqual(list(self.photos.glob('*')), [])
        self.assertFalse((self.photos.parent / 'latest.jpg').exists())

    def test_low_disk_skips_only_the_archive_and_recovers_at_256_mib(self):
        limit = 256 * 1024 * 1024
        with patch('app.print_photos.shutil') as storage:
            storage.disk_usage.return_value.free = limit - 1
            with self.assertLogs('app.print_photos', level='WARNING'):
                self.start_job()
                cameras = self.worker.photos.cameras
                current = cameras.capture('one')
                self.finish_job()
            self.driver.send.assert_called_once()
            self.assertEqual(list(self.photos.glob('*')), [])
            storage.disk_usage.return_value.free = limit
            self.idle_for(1200)
        self.assertEqual(len(list(self.photos.glob('*-inaktiv-20-min.webp'))), 1)
        self.assertEqual(cameras.status('one')['latest'], current)
        self.assertEqual(cameras.image('one'), self.jpeg)
        self.assertEqual(self.q.plates()['plates'][0]['status'], 'waiting')

    def test_shutdown_during_finish_capture_discards_the_late_frame(self):
        self.start_job()
        before, = self.photos.glob('*-foer-start.webp')
        original = before.read_bytes()

        def capture(config, certs, timeout=None):
            self.worker.stop_event.set()
            return self.jpeg

        self.capture.side_effect = capture
        self.finish_job()
        self.idle_for(1200)
        self.assertEqual(self.capture.call_count, 2)
        self.assertEqual(list(self.photos.iterdir()), [before])
        self.assertEqual(before.read_bytes(), original)
        self.assertEqual(self.q.plates()['plates'][0]['status'], 'waiting')

    def test_manual_snapshot_and_archive_are_independent(self):
        self.start_job()
        cameras = self.worker.photos.cameras
        current = cameras.capture('one')
        self.finish_job()
        self.idle_for(1200)
        self.assertEqual(cameras.status('one')['latest'], current)
        self.assertEqual(cameras.image('one'), self.jpeg)
        self.assertEqual(len(list(self.photos.glob('*.webp'))), 3)

    def test_missing_telemetry_cannot_count_as_twenty_minutes_of_idle_time(self):
        self.start_job()
        self.finish_job()
        self.now += 1200
        self.report()
        self.tick()
        self.assertEqual(self.capture.call_count, 2)

    def test_finish_without_a_matching_queue_job_starts_no_photo_cycle(self):
        self.open_queue()
        self.report('FINISH', 'old-task', 100)
        self.tick()
        self.idle_for(1200)
        self.capture.assert_not_called()

    def test_failed_camera_does_not_stop_print_or_clear_plate(self):
        self.capture.side_effect = TimeoutError('synthetic camera timeout')
        self.start_job()
        self.driver.send.assert_called_once()
        self.assertEqual(self.q.get_job(self.job['id'])['status'], 'starting')
        self.finish_job()
        self.assertTrue(self.capture.called)
        self.assertFalse(list(self.photos.glob('*.webp')))
        self.assertEqual(self.q.plates()['plates'][0]['status'], 'waiting')

    def test_camera_cannot_bypass_final_plate_check(self):
        def capture(config, certs, timeout=None):
            self.q.offline('one')
            return self.jpeg

        self.capture.side_effect = capture
        self.start_job()
        self.capture.assert_called_once()
        self.driver.send.assert_not_called()
        self.assertEqual(self.q.get_job(self.job['id'])['status'], 'queued')

    def test_matching_finish_after_recovery_gets_one_photo_without_resending(self):
        self.start_job()
        self.report('RUNNING', self.job['remote_name'], 50)
        self.q.offline('one')
        self.assertEqual(self.q.get_job(self.job['id'])['status'], 'recovering')
        for _ in range(2):
            self.report('FINISH', self.job['remote_name'], 100)
            self.tick()
        self.assertEqual(self.q.get_job(self.job['id'])['status'], 'done')
        self.driver.send.assert_called_once()
        self.assertEqual(self.capture.call_count, 2)
        self.assertEqual(len(list(self.photos.glob('*-faerdig.webp'))), 1)

    def check_no_automatic_photos(self, model):
        self.start_job(model)
        self.driver.send.assert_called_once()
        self.finish_job()
        self.idle_for(1200)
        self.capture.assert_not_called()
        self.assertFalse(list(self.photos.glob('*.webp')))

    def test_p1s_has_no_automatic_photos(self):
        self.check_no_automatic_photos('P1S')

    def test_h2d_has_no_automatic_photos(self):
        self.check_no_automatic_photos('H2D')
