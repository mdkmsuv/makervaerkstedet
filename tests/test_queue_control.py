"""Maintenance controls the queue across retries, releases and restarts."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid

from app import core, maintenance
from app.core import Queue
from app.laser_server import Inbox
from scripts.smoke_slice import cube

SVG = '<svg xmlns="http://www.w3.org/2000/svg" data-laservaerksted="1" width="20mm" height="20mm" viewBox="0 0 20 20"><g data-operation="cut"><path data-operation="cut" d="M1 1H19V19H1Z"/></g></svg>'


class QueueControlTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.owner = str(uuid.uuid4())

    def test_receipt_and_new_submission_during_update(self):
        queue = Queue(self.root / "print", [], demo=True)
        self.addCleanup(queue.close)
        inbox = Inbox(self.root / "laser", code="test-code")
        def print_job(request):
            return queue.submit(cube(5), "cube.stl", "any", request)
        def laser_job(request):
            return inbox.submit(dict(elevnavn="Elev", klasse="5.A", projekt="Skilt", requestId=request, svg=SVG))
        for service, submit in ((queue, print_job), (inbox, laser_job)):
            with self.subTest(service=type(service).__name__):
                old = submit("before-update-request")
                self.assertTrue(service.maintenance_control("acquire", self.owner)["submissions_closed"])
                with self.assertRaises(maintenance.MaintenanceError):
                    submit("during-update-request")
                self.assertEqual(submit("before-update-request")["id"], old["id"])
                with self.assertRaises(maintenance.MaintenanceError):
                    service.maintenance_control("release", str(uuid.uuid4()))
                self.assertFalse(service.maintenance_control("release", self.owner)["submissions_closed"])
                new = submit("during-update-request")
                self.assertEqual(submit("during-update-request")["id"], new["id"])
                self.assertNotEqual(new["id"], old["id"])
        self.assertFalse(queue.paused)

    def test_update_starting_during_stl_validation_prevents_commit(self):
        queue = Queue(self.root, [], demo=True)
        self.addCleanup(queue.close)
        inspect = core.inspect_stl
        def start_update(data):
            queue.maintenance_control("acquire", self.owner)
            return inspect(data)
        with patch.object(core, "inspect_stl", side_effect=start_update):
            with self.assertRaises(maintenance.MaintenanceError):
                queue.submit(cube(5), "cube.stl", "any", "during-model-inspection")
        self.assertEqual(queue.snapshot()["jobs"], [])

    def test_old_manual_pause_expires_but_an_update_hold_survives_restart(self):
        queue = Queue(self.root, [])
        with queue.db:
            queue.db.execute("INSERT OR REPLACE INTO settings VALUES('paused','true')")
        queue.close()
        queue = Queue(self.root, [])
        try:
            self.assertFalse(queue.paused)
            queue.maintenance_control("acquire", self.owner)
        finally:
            queue.close()
        queue = Queue(self.root, [])
        self.addCleanup(queue.close)
        self.assertTrue(queue.paused)
        queue.maintenance_control("release", self.owner)
        self.assertFalse(queue.paused)
