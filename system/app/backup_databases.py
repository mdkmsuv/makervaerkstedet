"""Bounded SQLite snapshots for known service and school state databases.

This module copies databases only.  Installation files, payloads, keys and
service quiescing are deliberately owned by the installation coordinator.
"""
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import stat
import time


_SCHEMAS = {
    "hub": {
        "versions": (1,),
        "tables": {
            "objects": {"type", "id", "version", "body"},
            "workflow_versions": {"id", "revision", "body"},
            "requests": {"actor", "request_id", "digest", "response"},
            "audit": {"sequence", "at", "actor", "action", "target", "request_id", "outcome"},
        },
        "optional_tables": {
            "agents": {"id", "name", "scopes", "token_hash", "created_at", "revoked"},
            "agent_requests": {"actor", "request_id", "action", "digest", "agent_id"},
        },
    },
    "print": {
        "versions": (0, 1),
        "tables": {
            "jobs": {"id", "request_id", "digest", "filename", "created", "updated", "status", "printer_id",
                     "workflow", "workflow_step", "workflow_version", "workflow_authorized", "workflow_complete"},
            "settings": {"key", "value"},
            "library_models": {"digest", "filename", "meta", "created", "object_name", "aliases"},
            "workflow_commands": {"actor", "request_id", "digest", "response"},
            "workflow_audit": {"sequence", "at", "actor", "request_id", "job_id", "step_id"},
            "submission_access": {"source", "reset_after", "blocked_until", "block_id", "blocked_at", "trigger_count"},
        },
        "optional_tables": {
            "library_deletion_journal": {"operation_id", "digest", "object_name", "state", "generation", "created"},
            "library_delete_receipts": {"request_id", "digest", "state", "generation", "created", "completed"},
            "library_policy_receipts": {"request_id", "version", "policy", "created"},
            "library_settings": {"key", "value"},
        },
    },
    "laser": {
        "versions": (0, 1),
        "tables": {
            "jobs": {"id", "request_id", "created_at", "status", "svg", "details", "payload_available",
                     "workflow", "workflow_step", "workflow_version", "workflow_authorized", "workflow_complete",
                     "station_id", "workflow_model", "physical_done", "handoff_claimed"},
            "image_settings": {"job_id", "modes"},
            "laser_stations": {"id", "name", "location", "model", "enabled", "version", "workflow"},
            "laser_workflow_commands": {"actor", "request_id", "digest", "response"},
            "laser_workflow_audit": {"at", "actor", "action", "target", "request_id", "outcome"},
        },
    },
    # SimpleUpdates, AppAdmin, and UpdateImporter share one database. The
    # app and importer tables are created only when those features initialize.
    "simple_updates": {
        "versions": (0,),
        "tables": {
            "meta": {"id", "revision"},
            "highwater": {"scope", "sequence", "hash"},
            "commands": {"id", "body", "receipt"},
            "desired": {"device", "component", "hash", "revision", "rollback"},
            "reports": {"device", "installed", "result", "seen"},
            "bindings": {"device", "role", "platform"},
        },
        "optional_tables": {
            "revoked_devices": {"device", "token_sha256"},
            "migrations": {"device", "core_hash", "revision", "identity", "catalog_hash", "core_version",
                           "apps", "ack", "completed"},
            "apps_meta": {"id", "highwater", "catalog_hash", "defaults"},
            "apps_catalogs": {"hash", "document"},
            "apps_reports": {"device", "body", "seen"},
            "apps_enrolled": {"device", "defaults_done"},
            "apps_jobs": {"job_id", "device", "app_id", "action", "catalog_hash", "revision", "state", "code", "created"},
            "import_state": {"id", "seen_sequence", "seen_hash", "active_sequence", "state", "last_attempt",
                             "last_success", "code"},
            "import_commands": {"id", "receipt"},
        },
    },
    # The enrollment hook can create these two tables before SimpleUpdates runs.
    "simple_update_revocations": {
        "versions": (0,),
        "tables": {
            "meta": {"id", "revision"},
            "revoked_devices": {"device", "token_sha256"},
        },
        "exact_tables": True,
    },
    "school_profile_admin": {
        "versions": (0,),
        "tables": {
            "meta": {"id", "revision", "profile", "manifest_hash", "observed"},
            "commands": {"id", "body_hash", "receipt"},
            "pending": {"id", "command_id", "body_hash", "receipt", "profile", "old_hash", "new_hash"},
        },
    },
    "update_admin": {
        "versions": (0,),
        "tables": {
            "jobs": {"id", "target_id", "release_id", "status", "paused", "version", "attempt",
                     "lease", "lease_until", "updated", "code", "role_verified"},
            "requests": {"id", "payload", "result"},
            "audit": {"sequence", "at", "actor", "action", "target", "release"},
            "workers": {"release_id", "checked"},
            "credentials": {"target_id", "config_hash", "checked", "ready"},
            "releases": {"release_id", "catalog_hash", "manifest_sha256", "checked", "ready"},
            "installations": {"target_id", "target_binding", "release_id", "installed_version",
                              "manifest_sha256", "verified_at"},
        },
    },
    "release_feed": {
        "versions": (0,),
        "tables": {
            "state": {"id", "last_checked", "worker_checked", "requested", "error", "latest"},
            "downloads": {"id", "repository", "release_id", "asset", "package", "status", "updated", "path", "error"},
            "requests": {"id", "payload", "result"},
            "importer_state": {"id", "checked"},
            "audit": {"id", "at", "actor", "action", "target"},
        },
    },
    "device_updates": {
        "versions": (0,),
        "tables": {
            "intents": {"computer", "request_id", "version", "package_sha256", "status", "error", "updated"},
            "commands": {"id", "payload"},
        },
    },
}
_SIDE_SUFFIXES = ("-wal", "-shm", "-journal")


def _role(role):
    if not isinstance(role, str) or role not in _SCHEMAS:
        raise ValueError("Ugyldig databaserolle.")
    return role


def _path(value, label):
    try:
        raw = os.fspath(value)
        if isinstance(raw, str) and (raw.startswith("\\\\") or raw.startswith("//")):
            raise ValueError
        path = Path(value)
    except (TypeError, ValueError, OSError) as error:
        raise ValueError(f"{label} er ugyldig.") from error
    return path if path.is_absolute() else path.absolute()


def _source(path):
    _no_links(path)
    if path.is_symlink() or not path.is_file():
        raise ValueError("Kilden skal være en almindelig fil uden symlink.")
    return path


def _no_links(path):
    for item in (path, *path.parents):
        try:
            info = item.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
            raise ValueError('Links og reparse points er ikke tilladt.')


def _reserve(path):
    _no_links(path)
    if path.exists() or path.is_symlink():
        raise FileExistsError("Destinationen skal være en ny fil.")
    if any(path.with_name(path.name + suffix).exists() or path.with_name(path.name + suffix).is_symlink()
           for suffix in _SIDE_SUFFIXES):
        raise FileExistsError("Destinationens SQLite-sidefiler findes allerede.")
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError as error:
        raise FileExistsError("Destinationen skal være en ny fil.") from error
    os.close(fd)
    if os.name != "nt":
        os.chmod(path, 0o600)
    stat = path.lstat()
    return (stat.st_dev, stat.st_ino)


def _sidecar_paths(path):
    return {suffix: path.with_name(path.name + suffix) for suffix in _SIDE_SUFFIXES}


def _remember_sidecars(path, remembered):
    """Record regular sidecars observed while this reserved DB is open."""
    for suffix, sidecar in _sidecar_paths(path).items():
        try:
            info = sidecar.lstat()
        except FileNotFoundError:
            continue
        except OSError:
            continue
        if (stat.S_ISREG(info.st_mode)
                and not (getattr(info, 'st_file_attributes', 0) & 0x400)):
            remembered[suffix] = (info.st_dev, info.st_ino)


def _cleanup_failed_snapshot(path, identity, sidecars):
    """Remove only files owned by this failed reservation, after close."""
    targets = [(path, identity)]
    targets.extend((sidecar, sidecars.get(suffix))
                   for suffix, sidecar in _sidecar_paths(path).items())
    for target, expected in targets:
        if expected is None:
            continue
        try:
            info = target.lstat()
        except FileNotFoundError:
            continue
        except OSError:
            continue
        if (stat.S_ISREG(info.st_mode)
                and not (getattr(info, 'st_file_attributes', 0) & 0x400)
                and (info.st_dev, info.st_ino) == expected):
            try:
                target.unlink()
            except OSError:
                pass


def _tables(db):
    return {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}


def _columns(db, table):
    return {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}


def _deadline_handler(db, deadline):
    def stop():
        return int(time.monotonic() >= deadline)
    db.set_progress_handler(stop, 1000)
    return stop


def _integrity(db, deadline):
    _deadline_handler(db, deadline)
    try:
        try:
            result = db.execute("PRAGMA integrity_check").fetchone()[0]
        except sqlite3.OperationalError as error:
            if time.monotonic() >= deadline:
                raise TimeoutError("SQLite-integritetskontrollen overskred tidsgrænsen.") from error
            raise
    finally:
        db.set_progress_handler(None, 0)
    if result != "ok":
        raise ValueError("SQLite-databasen består ikke integritetskontrollen.")


def validate_database(path, role=None):
    path = _source(_path(path, "Kilde"))
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
        if role is not None:
            return _validate_with_deadline(db, _role(role), time.monotonic() + 30)
        candidates = []
        for candidate in _SCHEMAS:
            try:
                candidates.append(_validate_with_deadline(db, candidate, time.monotonic() + 30))
            except (ValueError, sqlite3.Error, TimeoutError):
                pass
        if len(candidates) != 1:
            raise ValueError("SQLite-databasen har ingen entydig kendt rolle.")
        return candidates[0]


def snapshot_database(source, destination, role=None, timeout=30):
    role = validate_database(source)['role'] if role is None else _role(role)
    if type(timeout) not in (int, float) or isinstance(timeout, bool) or not 0 < timeout <= 300:
        raise ValueError("Timeout skal være mellem 0 og 300 sekunder.")
    source = _source(_path(source, "Kilde"))
    destination = _path(destination, "Destination")
    identity = _reserve(destination)
    started = time.monotonic()
    source_db = target_db = None
    sidecars = {}
    try:
        source_db = sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
        source_db.row_factory = sqlite3.Row
        _validate_with_deadline(source_db, role, started + timeout)
        target_db = sqlite3.connect(destination, timeout=5)
        _remember_sidecars(destination, sidecars)
        pages = [0]
        def progress(status, remaining, total):
            pages[0] = total - remaining
            if time.monotonic() >= started + timeout:
                raise TimeoutError("SQLite-backup overskred tidsgrænsen.")
        source_db.backup(target_db, pages=100, progress=progress, sleep=0.05)
        _remember_sidecars(destination, sidecars)
        target_db.commit()
        # A standalone snapshot must not depend on WAL sidecars. Switching the
        # new copy does not change the live source's journal mode or WAL.
        target_db.execute('PRAGMA journal_mode=DELETE').fetchone()
        _remember_sidecars(destination, sidecars)
        _validate_with_deadline(target_db, role, started + timeout)
        _remember_sidecars(destination, sidecars)
        target_db.commit()
        return {"source": str(source), "destination": str(destination), "role": role,
                "user_version": target_db.execute("PRAGMA user_version").fetchone()[0],
                "pages": pages[0], "integrity": "ok"}
    except BaseException:
        try:
            if target_db is not None:
                try:
                    target_db.close()
                except Exception:
                    pass
                target_db = None
        finally:
            if source_db is not None:
                try:
                    source_db.close()
                except Exception:
                    pass
                source_db = None
        # SQLite may leave a rollback/WAL sidecar on a failed write. Cleanup
        # happens only after both handles are closed and only for exact file
        # identities observed while this reservation was active.
        _remember_sidecars(destination, sidecars)
        _cleanup_failed_snapshot(destination, identity, sidecars)
        raise
    finally:
        if target_db is not None:
            try: target_db.close()
            except Exception: pass
        if source_db is not None:
            try: source_db.close()
            except Exception: pass


def _validate_with_deadline(db, role, deadline):
    expected = _SCHEMAS[role]
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if version not in expected["versions"]:
        raise ValueError("Uventet SQLite-databaseversion.")
    actual_tables = _tables(db)
    required_tables = set(expected["tables"])
    if not required_tables <= actual_tables:
        raise ValueError("SQLite-databasen mangler nødvendige tabeller.")
    if expected.get("exact_tables") and required_tables != actual_tables:
        raise ValueError("SQLite-databasen har uventede tabeller.")
    optional_tables = expected.get("optional_tables", {})
    tables = expected["tables"] | {table: optional_tables[table] for table in actual_tables & optional_tables.keys()}
    columns = {table: _columns(db, table) for table in tables}
    for table, required in tables.items():
        if not required <= columns[table]:
            raise ValueError(f"SQLite-tabellen {table} mangler kolonner.")
    _integrity(db, deadline)
    return {"role": role, "user_version": version,
            "tables": {table: sorted(columns[table]) for table in sorted(columns)}}


def protect_restored_database(path, role):
    role = _role(role)
    path = _source(_path(path, "Database"))
    db = sqlite3.connect(path)
    try:
        with db:
            _validate_with_deadline(db, role, time.monotonic() + 30)
            if role == "hub":
                if "agents" in _tables(db):
                    db.execute("UPDATE agents SET revoked=1")
            elif role == "print":
                db.execute("INSERT INTO settings(key,value) VALUES('paused','true') ON CONFLICT(key) DO UPDATE SET value='true'")
    finally:
        db.close()
