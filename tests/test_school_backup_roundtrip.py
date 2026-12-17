"""End-to-end preservation contract for an isolated school backup restore.

This deliberately composes the established installation-backup fixture and
checks the data a school would need to recover, rather than repeating the
individual manifest and SQLite unit tests.
"""
from pathlib import Path as _LayoutPath
import sys as _layout_sys
_LAYOUT_ROOT = next(p for p in _LayoutPath(__file__).resolve().parents if (p / 'REPOSITORY-LAYOUT.json').is_file())
_layout_sys.path[:0] = [str(_LAYOUT_ROOT), str(_LAYOUT_ROOT / 'system')]
from repository import source_path, repo_root
import json
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import patch
import uuid

from app.installation_backup import restore, snapshot, verify
from app.instance import InstanceLock

sys.path.insert(0, str(source_path('linux-elevhub/server/elevhub', Path(__file__).resolve().parents[1])))
from app_admin import AppAdmin  # noqa: E402
from device_updates import DeviceUpdates  # noqa: E402
from release_feed import ReleaseFeed  # noqa: E402
from school_profile_admin import SchoolProfileAdmin  # noqa: E402
from simple_update_import import UpdateImporter  # noqa: E402
from simple_updates import SimpleUpdates, revoke_device_updates  # noqa: E402
from tilstand import Laererkode  # noqa: E402
from makerspace_workflows import templates  # noqa: E402
from update_admin import UpdateAdministration  # noqa: E402


class SchoolBackupRoundtripTests(unittest.TestCase):
    def setUp(self):
        from tests.test_installation_backup import InstallationBackupTests

        self.fixture = InstallationBackupTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.tearDown)
        self.root = Path(self.fixture.temp.name)
        self.teacher_code = "korrekt-laererkode-2026"
        Laererkode(self.fixture.hub).vaelg(self.teacher_code)
        self._add_school_state()

    def _add_school_state(self):
        server = self.fixture.server
        # School identity and Danish teacher-facing text are ordinary source
        # files and must survive relocation byte-for-byte.
        (server / "school.json").write_text(json.dumps({
            "school_name": "Klostermarksskolen",
            "role": "makerspace",
            "server": "203.0.113.10",
            "student_subnet": "203.0.113.0/24",
            "welcome": "Velkommen til værkstedet",
        }, ensure_ascii=False), encoding="utf-8")
        enrollment = server / "security" / "enrollment"
        (enrollment / "operations").mkdir(parents=True)
        (enrollment / "backup-protocol.json").write_text(
            json.dumps({"protocol": 1, "role": "enrollment"}), encoding="utf-8"
        )
        admin = server / "admin-ssh"
        admin.mkdir()
        (admin / "id_ed25519").write_bytes(b"school-admin-ssh-private-key")
        (admin / "known_hosts").write_text("makerspace.example ssh-ed25519 AAAA\n", encoding="utf-8")

        # Retain files that are not represented solely by queue rows.
        (self.fixture.print / "projects").mkdir()
        (self.fixture.print / "projects" / "Øvelse – navneskilt.stl").write_bytes(b"historic-print-file")
        (self.fixture.laser / "history").mkdir()
        (self.fixture.laser / "history" / "skilt-2026.json").write_text(
            '{"status":"completed","elev":"Åse"}\n', encoding="utf-8")

        # Exercise the real workflow API, so the preserved machine/workflow
        # rows are produced by the same path as teacher administration.
        actor = {"id": "teacher:" + "1" * 32, "role": "teacher",
                 "scopes": ["makerspace:read", "machines:write", "workflows:write",
                            "jobs:write", "audit:read"]}
        definition = templates()["manual"]
        self.fixture.service.execute(actor, {"action": "workflow.create",
                                              "params": {"definition": definition},
                                              "expected_version": 0, "request_id": "a" * 32})
        workflow = self.fixture.service.store.snapshot()["workflows"][0]
        self.fixture.service.execute(actor, {"action": "workflow.publish",
                                              "params": {"id": workflow["id"]},
                                              "expected_version": 1, "request_id": "b" * 32})

    def _restored_profile(self, destination):
        profile = json.loads(json.dumps(self.fixture.profile))
        profile["roots"]["server"]["path"] = str(destination / "roots" / "server")
        profile["components"]["hub"]["root"] = "server"
        profile["components"]["print"]["root"] = "server"
        profile["components"]["laser"]["root"] = "server"
        profile["config"] = {"root": "server", "path": "konfiguration.json"}
        return profile

    def test_roundtrip_preserves_school_identity_credentials_keys_workflows_and_files(self):
        backup = self.root / "school-backup"
        destination = self.root / "restored-school"
        with patch("app.installation_backup._private_directory"):
            result = snapshot(self.fixture.profile, backup)
            self.assertTrue(result["ok"])
            self.assertTrue(verify(backup)["ok"])
            report = restore(backup, destination)
        self.assertTrue(report["isolated"])
        self.assertTrue(report["agents_revoked"])
        self.assertTrue(report["print_paused"])

        restored = destination / "roots" / "server"
        self.assertEqual(
            json.loads((restored / "school.json").read_text(encoding="utf-8"))["welcome"],
            "Velkommen til værkstedet",
        )
        self.assertEqual((restored / "admin-ssh/id_ed25519").read_bytes(), b"school-admin-ssh-private-key")
        restored_code = Laererkode(restored / "hub")
        self.assertTrue(restored_code.er_valgt())
        self.assertTrue(restored_code.log_ind(self.teacher_code, "127.0.0.1"))
        with self.assertRaises(PermissionError):
            restored_code.log_ind("forkert-laererkode", "127.0.0.1")
        self.assertEqual(
            (restored / "printvaerksted/projects/Øvelse – navneskilt.stl").read_bytes(),
            b"historic-print-file",
        )
        self.assertEqual(
            (restored / "designvaerksted/history/skilt-2026.json").read_text(encoding="utf-8"),
            '{"status":"completed","elev":"Åse"}\n',
        )
        for relative in (
            "security/server.crt", "security/server.key", "security/ca.crt",
            "printvaerksted/makerspace-bridge.key", "designvaerksted/makerspace-laser.key",
        ):
            source = self.fixture.server / relative
            self.assertEqual((restored / relative).read_bytes(), source.read_bytes())

        with closing(sqlite3.connect(self.fixture.hub / "makerspace.sqlite3")) as source_db:
            source_objects = source_db.execute(
                "SELECT type,id,version,body FROM objects ORDER BY id").fetchall()
            source_workflows = source_db.execute(
                "SELECT id,revision,body FROM workflow_versions ORDER BY id,revision").fetchall()
        with closing(sqlite3.connect(restored / "hub/makerspace.sqlite3")) as db:
            self.assertEqual(db.execute(
                "SELECT type,id,version,body FROM objects ORDER BY id").fetchall(), source_objects)
            self.assertEqual(db.execute(
                "SELECT id,revision,body FROM workflow_versions ORDER BY id,revision").fetchall(), source_workflows)
        with closing(sqlite3.connect(restored / "printvaerksted/queue.sqlite3")) as db:
            self.assertEqual(db.execute("SELECT value FROM settings WHERE key='paused'").fetchone()[0], "true")
            self.assertEqual(db.execute("SELECT status FROM jobs WHERE id=?", (self.fixture.job["id"],)).fetchone()[0], "dispatching")
            self.assertTrue(db.execute("SELECT 1 FROM library_models").fetchone())
        with closing(sqlite3.connect(restored / "designvaerksted/afleveringer.sqlite3")) as db:
            self.assertEqual(db.execute("SELECT station_id, workflow_version, handoff_claimed FROM jobs WHERE id=?",
                                        (self.fixture.laser_job["id"],)).fetchone(), ("laser-fbb2", 4, 1))
            self.assertTrue(db.execute("SELECT 1 FROM laser_workflow_audit").fetchone())

        # Every restored root and component carries a hold. It is enforced by
        # the normal backup entry point, so the isolated copy cannot be reused.
        self.assertTrue((destination / ".restore-hold.json").exists())
        with self.assertRaises(RuntimeError):
            snapshot(self._restored_profile(destination), self.root / "second-backup")

    def test_tamper_is_rejected_before_destination_and_existing_destination_is_refused(self):
        backup = self.root / "tampered-backup"
        with patch("app.installation_backup._private_directory"):
            snapshot(self.fixture.profile, backup)
        manifest = json.loads((backup / "backup-manifest.json").read_text(encoding="utf-8"))
        target = next(row["path"] for row in manifest["files"] if row["path"].endswith("school.json"))
        path = backup / target
        path.write_text(path.read_text(encoding="utf-8") + "\nændret", encoding="utf-8")
        destination = self.root / "tampered-destination"
        with patch("app.installation_backup._private_directory"):
            with self.assertRaises(ValueError):
                restore(backup, destination)
        self.assertFalse(destination.exists(), "tampered input must fail before destination creation")

        clean = self.root / "clean-backup"
        with patch("app.installation_backup._private_directory"):
            snapshot(self.fixture.profile, clean)
        existing = self.root / "already-there"
        existing.mkdir()
        with patch("app.installation_backup._private_directory"):
            with self.assertRaises(FileExistsError):
                restore(clean, existing)
        self.assertEqual(list(existing.iterdir()), [])

    def test_roundtrip_preserves_app_update_and_school_profile_databases(self):
        hub = self.fixture.hub
        config = {"device_bindings": {}, "catalog": [], "apt_cache": "public-apt-cache",
                  "repository": "mdkmsuv/makervaerkstedet"}
        updates = SimpleUpdates(hub, config, self.fixture.server, None)
        AppAdmin(updates)
        UpdateImporter(updates)
        revoke_device_updates(hub, "test-pc", revoked_token_sha256="a" * 64)
        administration = UpdateAdministration(hub)
        feed = ReleaseFeed(hub)
        requests = DeviceUpdates(administration, feed)
        appearance = SchoolProfileAdmin(hub)
        appearance.save({"command_id": str(uuid.uuid4()), "expected_revision": 0,
                         "profile": {"school_name": "Eksempelskolen", "colour": "#eeee00",
                                     "font": "standard", "logo_mode": "remove", "logo_png": None}})
        databases = [updates.path, administration.path, feed.path, requests.path, appearance.db_path]

        backup = self.root / "server-backup"
        destination = self.root / "server-restore"
        with patch("app.installation_backup._private_directory"):
            self.assertTrue(snapshot(self.fixture.profile, backup)["ok"])
            self.assertTrue(verify(backup)["ok"])
            report = restore(backup, destination)
        self.assertTrue(report["isolated"])
        self.assertTrue(report["print_paused"])
        self.assertTrue((destination / ".restore-hold.json").exists())
        for source in databases:
            with self.subTest(database=source.name):
                target = destination / "roots" / "server" / source.relative_to(self.fixture.server)
                self.assertTrue(target.is_file())
                with closing(sqlite3.connect(source)) as source_db, closing(sqlite3.connect(target)) as target_db:
                    self.assertEqual(list(target_db.iterdump()), list(source_db.iterdump()))

    def test_backup_accepts_the_revocation_database_created_before_updates_are_enabled(self):
        hub = self.fixture.hub
        revoke_device_updates(hub, "test-pc", revoked_token_sha256="a" * 64)
        backup = self.root / "revocation-backup"
        with patch("app.installation_backup._private_directory"):
            self.assertTrue(snapshot(self.fixture.profile, backup)["ok"])
        self.assertTrue(verify(backup)["ok"])

    def test_backup_refuses_unrecognized_tables_in_the_revocation_only_database(self):
        hub = self.fixture.hub
        revoke_device_updates(hub, "test-pc", revoked_token_sha256="a" * 64)
        with closing(sqlite3.connect(hub / "simple-updates.sqlite3")) as db:
            db.execute("CREATE TABLE unrelated (id INTEGER PRIMARY KEY)")
        with patch("app.installation_backup._private_directory"):
            with self.assertRaisesRegex(ValueError, "ingen entydig kendt rolle"):
                snapshot(self.fixture.profile, self.root / "unknown-backup")

    def test_backup_omits_only_the_enrollment_panel_session_and_still_requires_its_lock(self):
        enrollment = self.fixture.server / "security" / "enrollment"
        session = enrollment / "panel-session.json"
        session.write_bytes(b'{"port":1234,"token":"synthetic-session"}')
        sibling = enrollment / "panel-session-history.json"
        sibling.write_bytes(b'{"retained":true}')
        same_name_elsewhere = self.fixture.hub / session.name
        same_name_elsewhere.write_bytes(b'{"also_retained":true}')
        backup = self.root / "session-free-backup"
        destination = self.root / "session-free-restore"
        with patch("app.installation_backup._private_directory"):
            with InstanceLock(enrollment / "operations"):
                with self.assertRaises(RuntimeError):
                    snapshot(self.fixture.profile, backup)
            self.assertFalse(backup.exists())
            self.assertTrue(snapshot(self.fixture.profile, backup)["ok"])
            self.assertTrue(restore(backup, destination)["isolated"])

        archive_root = Path("roots/server")
        archived = backup / archive_root
        relative_session = session.relative_to(self.fixture.server)
        self.assertFalse((archived / relative_session).exists())
        self.assertFalse((destination / archive_root / relative_session).exists())
        self.assertEqual((archived / sibling.relative_to(self.fixture.server)).read_bytes(), sibling.read_bytes())
        self.assertEqual((archived / same_name_elsewhere.relative_to(self.fixture.server)).read_bytes(),
                         same_name_elsewhere.read_bytes())
        self.assertTrue(session.exists())


if __name__ == "__main__":
    unittest.main()
