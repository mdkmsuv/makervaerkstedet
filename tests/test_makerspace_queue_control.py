"""Manual queue commands must be unavailable at both service boundaries."""
from pathlib import Path as _LayoutPath
import sys as _layout_sys
_LAYOUT_ROOT = next(p for p in _LayoutPath(__file__).resolve().parents if (p / 'REPOSITORY-LAYOUT.json').is_file())
_layout_sys.path[:0] = [str(_LAYOUT_ROOT), str(_LAYOUT_ROOT / 'system')]
from repository import source_path, repo_root

import http.client
import json
from pathlib import Path
import sys
import tempfile
import threading
import types
import unittest

from app.core import Queue
from app.printer_bridge import PrinterBridge
from app.server import Handler, Server

ELEVHUB = source_path('linux-elevhub/server/elevhub', Path(__file__).parents[1])
if str(ELEVHUB) not in sys.path:
    sys.path.insert(0, str(ELEVHUB))
from makerspace_api import MakerspaceService  # noqa: E402
from makerspace_printers import PrinterAdministration  # noqa: E402


TEACHER = "teacher:" + "9" * 32
READ_SCOPES = ["makerspace:read"]
WRITE_SCOPES = ["makerspace:read", "queues:write"]


class QueueControlIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.app = types.SimpleNamespace(
            folder=self.root,
            settings_path=self.root / "settings.json",
            settings={"printers": []},
            settings_lock=threading.RLock(),
            queue=Queue(self.root, []),
            slicer=types.SimpleNamespace(profiles=types.SimpleNamespace()),
            drivers={}, demo=False,
        )
        self.bridge = PrinterBridge(self.app, lambda *args: None)
        self.app.printer_bridge = self.bridge
        self.server = Server(("127.0.0.1", 0), Handler)
        self.server.app = self.app
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        port = self.server.server_address[1]
        admin = PrinterAdministration(
            {"backend": f"127.0.0.1:{port}", "key_file": "makerspace-bridge.key"},
            base=self.root,
        )
        self.service = MakerspaceService(
            self.root / "makerspace.sqlite3",
            overview=lambda: {"printers": {"status": "ok", "items": []},
                              "computers": [], "computers_status": "ok"},
            printer_administration=admin,
        )
        self.writer = {"id": TEACHER, "name": "LÃ¦rer", "role": "teacher", "scopes": WRITE_SCOPES}
        self.reader = {"id": TEACHER, "name": "LÃ¦rer", "role": "teacher", "scopes": READ_SCOPES}

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.app.queue.close()
        self.temp.cleanup()

    @staticmethod
    def envelope(paused, expected, request_id):
        return {"action": "printer.queue.pause",
                "params": {"id": "print", "paused": paused},
                "expected_version": expected, "request_id": request_id}

    def command(self, actor, paused, expected, request_id):
        return self.service.store.execute(
            actor, self.envelope(paused, expected, request_id), external=self.service.printers)

    def http_command(self, actor_id, paused, expected, request_id):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        try:
            body = json.dumps({"actor": actor_id,
                               "envelope": self.envelope(paused, expected, request_id)}).encode()
            connection.request("POST", "/api/makerspace/printers/commands", body,
                               {"Authorization": "Bearer " + self.bridge.token,
                                "Content-Type": "application/json"})
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def test_manual_control_removed_from_catalogue_store_and_local_bridge(self):
        self.assertNotIn("printer.queue.pause", [a["action"] for a in self.service.actions(self.writer)["actions"]])
        for paused in (True, False):
            with self.assertRaises(ValueError):
                self.command(self.writer, paused, 1, "4" * 32)
            status, _ = self.http_command(TEACHER, paused, 1, "5" * 32)
            self.assertEqual(status, 400)
        self.assertFalse(self.bridge.snapshot()["queue"]["paused"])


if __name__ == "__main__":
    unittest.main()
