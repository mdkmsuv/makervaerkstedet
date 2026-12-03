"""Compatibility for local queue databases served by an older program.

The public updater uses the live maintenance API. Older services honour its
dispatch hold but accept new jobs. The school-flat migration also predates the
authenticated bridge. SQLite guards make the same durable hold effective for
those processes, including across restart or rollback.
"""
from contextlib import closing
import sqlite3

from . import maintenance


def local_gate(path, queue, action, holder, *, review_dispatch=False):
    with closing(sqlite3.connect(path.as_uri() + '?mode=rw', uri=True, timeout=10)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        maintenance.ensure_schema(db)
        if action in ('guard', 'acquire'):
            guard = """ WHEN EXISTS (SELECT 1 FROM maintenance_hold)
                        BEGIN SELECT RAISE(ABORT,'maintenance_dispatch_paused'); END"""
            db.execute('CREATE TRIGGER IF NOT EXISTS update_guard_submit BEFORE INSERT ON jobs' + guard)
            if queue == 'printer':
                db.execute("""CREATE TRIGGER IF NOT EXISTS update_guard_dispatch BEFORE UPDATE OF status ON jobs
                              WHEN NEW.status != OLD.status AND NEW.status IN ('preparing','dispatching')
                              AND EXISTS (SELECT 1 FROM maintenance_hold)
                              BEGIN SELECT RAISE(ABORT,'maintenance_dispatch_paused'); END""")
            elif any(row[1] == 'handoff_claimed' for row in db.execute('PRAGMA table_info(jobs)')):
                db.execute("""CREATE TRIGGER IF NOT EXISTS update_guard_handoff BEFORE UPDATE OF handoff_claimed ON jobs
                              WHEN NEW.handoff_claimed=1 AND OLD.handoff_claimed=0
                              AND EXISTS (SELECT 1 FROM maintenance_hold)
                              BEGIN SELECT RAISE(ABORT,'maintenance_dispatch_paused'); END""")
        if action != 'guard':
            review=(lambda owner: maintenance.review_print_dispatch(db,owner)) if review_dispatch else None
            result=maintenance.command(db, action, holder, facts=dict, on_acquire=review)
            if review_dispatch:
                row=db.execute("SELECT value FROM settings WHERE key='paused'").fetchone()
                result['previous_pause']=bool(row and row[0]=='true')
            return result


def restore_old_print_setting(path, holder, paused):
    """Prime the older process's startup cache while dispatch is still held."""
    with closing(sqlite3.connect(path.as_uri()+'?mode=rw',uri=True)) as db,db:
        db.execute('BEGIN IMMEDIATE')
        maintenance.command(db,'assert',holder,facts=dict)
        db.execute("INSERT OR REPLACE INTO settings(key,value) VALUES('paused',?)",
                   ('true' if paused else 'false',))
