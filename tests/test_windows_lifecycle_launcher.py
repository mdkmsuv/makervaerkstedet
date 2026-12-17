from pathlib import Path as _LayoutPath
import sys as _layout_sys
_LAYOUT_ROOT = next(p for p in _LayoutPath(__file__).resolve().parents if (p / 'REPOSITORY-LAYOUT.json').is_file())
_layout_sys.path[:0] = [str(_LAYOUT_ROOT), str(_LAYOUT_ROOT / 'system')]
from repository import source_path, repo_root
import os
"""Program/pause invariants using synthetic files and an explicit fake OS edge."""
import importlib.util
import base64
import errno
import hashlib
import json
from pathlib import Path
import stat
import sqlite3
import subprocess
import tempfile
import unittest
import uuid
from unittest.mock import patch
from unittest.mock import Mock
from contextlib import contextmanager, nullcontext
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('inno_lifecycle',source_path('windows/inno/lifecycle.py', ROOT))
life=importlib.util.module_from_spec(spec);spec.loader.exec_module(life)
spec=importlib.util.spec_from_file_location('inno_build',source_path('windows/inno/build.py', ROOT))
build=importlib.util.module_from_spec(spec);spec.loader.exec_module(build)

class FakeOS:
    old_print=False
    def __init__(self,data,*,health_fail=False,stop_fail=False,pause_fail=False):
        self.data=data;self.events=[];self.paused=False;self.holder=None;self.jobs=['printing','dispatching','attention'];self.health_fail=health_fail;self.stop_fail=stop_fail;self.pause_fail=pause_fail
    def protect_journal(self,path):self.events.append('protect')
    def preflight_update(self,program,journal):self.events.append('preflight')
    def acquire_pause(self,operation):
        self.paused=True;self.holder=operation;self.events.append('pause')
        if self.pause_fail:raise ValueError('laser_endpoint_missing')
    def assert_pause(self,operation):
        assert self.paused and self.holder==operation;self.events.append('assert')
    def release_hold(self,operation):
        # The healthy authorities reopen submissions and dispatch together.
        self.events.append('release_hold')
        if self.holder!=operation:return False
        self.holder=None;self.paused=False;return True
    def stop_owned(self,journal):
        assert self.paused;self.events.append('stop_owned')
        if self.stop_fail:self.stop_fail=False;raise ValueError('process_remains')
    def restore_owned(self,journal):self.events.append('restore_owned')
    def prepare_rollback(self,operation):self.events.append('prepare_rollback')
    def configure_simple(self,package,journal):self.events.append('configure_simple')
    def backup_databases(self,journal):self.events.append('database_backup')
    def restore_simple(self,journal):self.events.append('restore_simple')
    def health(self):
        self.events.append('health')
        if self.health_fail:
            self.health_fail=False
            self.data.write_bytes(b'new submission after restart');raise ValueError('health_failed')

class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
        self.program=self.root/'program';self.package=self.root/'package';self.program.mkdir();self.package.mkdir()
        (self.program/'main.py').write_bytes(b'old program');(self.program/'installation.json').write_bytes(b'old ownership metadata')
        (self.package/'main.py').write_bytes(b'new program')
        self.data=self.root/'projects.sqlite3';self.data.write_bytes(b'original project and queue bytes')
        self.journal=self.root/'journals'/str(uuid.uuid4())
    def test_school_admin_check_happens_before_stopping_or_creating_a_journal(self):
        native=life.NativeWindows.__new__(life.NativeWindows)
        native.program=self.program
        native.state=self.root/'state'
        with patch('app.server_update_preflight.school_admin_open',return_value=True):
            with self.assertRaisesRegex(ValueError,'Luk Elevhub skoleadmin'):
                life.update_server(self.package,self.program,self.journal,native)
        self.assertFalse(self.journal.exists())
        self.assertEqual((self.program/'main.py').read_bytes(),b'old program')

    def test_first_update_holds_old_print_without_leaving_its_manual_cache_paused(self):
        from app.core import Queue
        from app import maintenance
        native=life.NativeWindows.__new__(life.NativeWindows)
        native.state=self.root/'state'
        native.program=self.program
        native.external=frozenset()
        native.old_print=True
        native.barrier=Mock()
        folder=native.state/'printvaerksted'
        queue=Queue(folder,[],demo=True)
        self.addCleanup(queue.db.close)
        native.print_database=folder/'queue.sqlite3'
        laser=native.state/'designvaerksted/afleveringer.sqlite3'
        laser.parent.mkdir(parents=True)
        laser_db=sqlite3.connect(laser);self.addCleanup(laser_db.close)
        laser_db.execute('CREATE TABLE jobs(id TEXT PRIMARY KEY, handoff_claimed INTEGER)')
        with queue.db:
            queue.db.execute("""INSERT INTO jobs(id,request_id,digest,filename,colour,meta,created,updated,status)
                                VALUES('job','req','digest','file','red','{}',0,0,'dispatching')""")
        native.acquire_pause(self.journal.name)
        self.assertFalse(queue.paused)
        self.assertEqual(maintenance.current_holder(queue.db),self.journal.name)
        self.assertEqual(queue.db.execute("SELECT status FROM jobs WHERE id='job'").fetchone()[0],'attention')
        # Candidate startup would write its own derived paused value. A verified
        # rollback primes the old process cache before restoring its tasks.
        with queue.db:queue.db.execute("UPDATE settings SET value='true' WHERE key='paused'")
        native.prepare_rollback(self.journal.name)
        self.assertEqual(queue.db.execute("SELECT value FROM settings WHERE key='paused'").fetchone()[0],'false')
        self.assertEqual(maintenance.current_holder(queue.db),self.journal.name)
        self.assertTrue(native.release_hold(self.journal.name))
        native.barrier.release.assert_called_once_with('laser')
        self.assertIsNone(maintenance.current_holder(queue.db))

    def test_late_program_lock_is_reported_as_restored_after_services_return(self):
        native=FakeOS(self.data)
        rename=Path.rename
        def lock_program(path,target):
            if path==self.program:
                raise PermissionError('synthetic program lock')
            return rename(path,target)
        with patch.object(Path,'rename',lock_program),patch.object(life.time,'sleep'):
            with self.assertRaises(PermissionError):
                life.update_server(self.package,self.program,self.journal,native)
        receipt=life.read(self.journal/'state.json')
        self.assertEqual(receipt['phase'],'program_restored_paused')
        self.assertTrue(receipt['hold_released'])
        self.assertIn('restore_owned',native.events)

    def hold_program_directory(self):
        # Use the interpreter directly so the test has one local child and no network traffic.
        return subprocess.Popen([_layout_sys._base_executable,'-I','-S','-c','import time; time.sleep(60)'],
                                cwd=self.program,creationflags=subprocess.CREATE_NO_WINDOW)

    @unittest.skipUnless(os.name=='nt','Windows folder locks')
    def test_open_program_in_the_folder_is_named_before_anything_is_stopped(self):
        from app.server_update_preflight import program_folder_users
        self.assertEqual(program_folder_users(self.program),[])
        process=self.hold_program_directory()
        try:
            name=Path(process.args[0]).name
            self.assertIn(name.lower(),[user.lower() for user in program_folder_users(self.program)])
            native=life.NativeWindows.__new__(life.NativeWindows)
            native.program=self.program;native.state=self.root/'state'
            with self.assertRaisesRegex(ValueError,'programmappe er i brug af') as failure:
                life.update_server(self.package,self.program,self.journal,native)
            self.assertIn(name.lower(),str(failure.exception).lower())
        finally:process.kill();process.wait()
        self.assertFalse(self.journal.exists())
        self.assertEqual((self.program/'main.py').read_bytes(),b'old program')

    @unittest.skipUnless(os.name=='nt','Windows folder locks')
    def test_update_waits_for_a_short_real_folder_lock(self):
        native=FakeOS(self.data)
        process=self.hold_program_directory()
        def release(_seconds):process.kill();process.wait()
        try:
            with patch.object(life.time,'sleep',side_effect=release) as waited:
                result=life.update_server(self.package,self.program,self.journal,native)
        finally:process.kill();process.wait()
        self.assertTrue(waited.called)
        self.assertEqual(result['status'],'complete_paused')
        self.assertEqual((self.program/'main.py').read_bytes(),b'new program')

    def test_new_and_parked_program_both_locked_still_leaves_the_old_program(self):
        native=FakeOS(self.data);rename=Path.rename
        def lock(path,target):
            if '.candidate-' in path.name or '.previous-' in path.name:
                raise PermissionError('synthetic folder lock')
            return rename(path,target)
        with patch.object(Path,'rename',lock),patch.object(life.time,'sleep'):
            with self.assertRaises(PermissionError):
                life.update_server(self.package,self.program,self.journal,native)
        self.assertEqual((self.program/'main.py').read_bytes(),b'old program')
        receipt=life.read(self.journal/'state.json')
        self.assertEqual(receipt['phase'],'program_restored_paused');self.assertTrue(receipt['hold_released'])
        self.assertIn('restore_owned',native.events)

    def test_restore_simple_uses_installer_payload_for_updater_hook(self):
        native=life.NativeWindows.__new__(life.NativeWindows)
        native.payload=self.root/'payload';native.command=Mock()
        native.restore_simple(self.journal)
        native.command.assert_called_once_with(native.payload/'task_control.ps1',
            '-Action','RestoreSimple','-Journal',self.journal,'-PackageRoot',native.payload/'package')
    def test_active_and_full_queues_do_not_block_update_and_pause_precedes_owned_stop(self):
        native=FakeOS(self.data);result=life.update_server(self.package,self.program,self.journal,native)
        self.assertEqual(result['status'],'complete_paused');self.assertFalse(native.paused)
        # The historical phase name is still understood by older workers. The
        # healthy queues reopen automatically.
        self.assertIsNone(native.holder);self.assertTrue(result['hold_released'])
        self.assertEqual(native.events[-1],'release_hold');self.assertLess(native.events.index('health'),native.events.index('release_hold'))
        self.assertTrue(json.loads((self.journal/'state.json').read_text())['hold_released'])
        self.assertEqual(native.jobs,['printing','dispatching','attention'])
        self.assertLess(native.events.index('pause'),native.events.index('stop_owned'))
        self.assertLess(native.events.index('stop_owned'),native.events.index('database_backup'))
        self.assertEqual((self.program/'main.py').read_bytes(),b'new program')
        self.assertEqual((self.program/'installation.json').read_bytes(),b'old ownership metadata')
        self.assertEqual(self.data.read_bytes(),b'original project and queue bytes')
        self.assertNotIn('physical_stop',native.events)
    def test_failed_health_restores_only_program_and_preserves_new_submissions(self):
        native=FakeOS(self.data,health_fail=True)
        with self.assertRaisesRegex(ValueError,'health_failed'):life.update_server(self.package,self.program,self.journal,native)
        self.assertEqual((self.program/'main.py').read_bytes(),b'old program')
        self.assertEqual(self.data.read_bytes(),b'new submission after restart')
        self.assertFalse(native.paused)
        # Clean rollback: tasks restored first, then the hold is lifted.
        self.assertIsNone(native.holder);self.assertLess(native.events.index('restore_owned'),native.events.index('release_hold'))
        self.assertTrue(json.loads((self.journal/'state.json').read_text())['hold_released'])
        self.assertEqual(json.loads((self.journal/'state.json').read_bytes())['phase'],'program_restored_paused')
    def test_later_update_frees_space_held_by_earlier_finished_updates_only(self):
        native=FakeOS(self.data);first=self.journal;life.update_server(self.package,self.program,first,native)
        self.assertTrue((first/'program-before').is_dir())
        # An interrupted cleanup left the first update's previous folder behind.
        leftover=self.program.with_name(self.program.name+'.previous-'+first.name);leftover.mkdir();(leftover/'old.py').write_bytes(b'x')
        # A journal that did not finish cleanly must keep its backup.
        broken=self.root/'journals'/str(uuid.uuid4());(broken/'program-before').mkdir(parents=True)
        (broken/'state.json').write_text(json.dumps({'phase':'rollback_stop_failed_manual_recovery_required'}))
        (self.package/'main.py').write_bytes(b'newer program')
        second=self.root/'journals'/str(uuid.uuid4());result=life.update_server(self.package,self.program,second,native)
        self.assertFalse((first/'program-before').exists());self.assertFalse(leftover.exists())
        self.assertTrue((first/'state.json').is_file());self.assertTrue((second/'program-before').is_dir())
        self.assertTrue((broken/'program-before').is_dir())
        self.assertEqual(sorted(result['pruned']),sorted([leftover.name,first.name+'/program-before']))
    def test_release_failure_keeps_verified_new_program_and_unfinished_receipt(self):
        native=FakeOS(self.data)
        with patch.object(native,'release_hold',return_value=False),self.assertRaisesRegex(ValueError,'maintenance_release_unconfirmed'):
            life.update_server(self.package,self.program,self.journal,native)
        self.assertEqual((self.program/'main.py').read_bytes(),b'new program')
        self.assertFalse(life.read(self.journal/'state.json')['hold_released'])
        self.assertTrue(native.paused)
        self.assertNotIn('restore_simple',native.events)

    def test_unhealthy_rollback_never_releases_the_queues(self):
        native=FakeOS(self.data)
        with patch.object(native,'health',side_effect=ValueError('unhealthy')),self.assertRaisesRegex(ValueError,'rollback_health_failed'):
            life.update_server(self.package,self.program,self.journal,native)
        self.assertEqual((self.program/'main.py').read_bytes(),b'old program')
        self.assertEqual(native.holder,self.journal.name)
        self.assertNotIn('release_hold',native.events)
    def test_cleanup_retries_a_briefly_locked_or_read_only_file(self):
        folder=self.root/'parked';folder.mkdir();locked=folder/'a.py';locked.write_bytes(b'x');os.chmod(locked,0o400)
        life.remove_tree(folder,attempts=2,pause=0);self.assertFalse(folder.exists())
    def test_two_updates_in_a_row_are_possible(self):
        native=FakeOS(self.data);life.update_server(self.package,self.program,self.journal,native)
        (self.package/'main.py').write_bytes(b'newer program')
        result=life.update_server(self.package,self.program,self.root/'journals'/str(uuid.uuid4()),native)
        self.assertEqual(result['status'],'complete_paused');self.assertEqual((self.program/'main.py').read_bytes(),b'newer program')
    def test_database_backup_failure_leaves_program_and_data_before_replacement(self):
        native=FakeOS(self.data)
        with patch.object(native,'backup_databases',side_effect=ValueError('database_backup_failed')):
            with self.assertRaisesRegex(ValueError,'database_backup_failed'):
                life.update_server(self.package,self.program,self.journal,native)
        self.assertFalse((self.journal/'program-before').exists())
        self.assertEqual((self.program/'main.py').read_bytes(),b'old program')
        self.assertEqual(self.data.read_bytes(),b'original project and queue bytes')
        self.assertIn('restore_owned',native.events);self.assertFalse(native.paused)
    def test_partial_pause_failure_reopens_queues_and_does_not_stop_anything(self):
        native=FakeOS(self.data,pause_fail=True)
        with self.assertRaisesRegex(ValueError,'laser_endpoint_missing'):life.update_server(self.package,self.program,self.journal,native)
        self.assertFalse(native.paused);self.assertNotIn('stop_owned',native.events)
        self.assertEqual((self.program/'main.py').read_bytes(),b'old program')
    def test_failed_stop_restores_owned_task_state_without_program_replacement(self):
        native=FakeOS(self.data,stop_fail=True)
        with self.assertRaisesRegex(ValueError,'process_remains'):life.update_server(self.package,self.program,self.journal,native)
        self.assertIn('restore_owned',native.events);self.assertFalse(native.paused)
        self.assertEqual((self.program/'main.py').read_bytes(),b'old program')
    def test_source_package_change_after_validation_does_not_activate(self):
        native=FakeOS(self.data);expected=life.tree(self.package);(self.package/'main.py').write_bytes(b'changed after signature')
        with self.assertRaisesRegex(life.LifecycleError,'source_package_changed'):
            life.update_server(self.package,self.program,self.journal,native,expected_files=expected)
        self.assertEqual(native.events,[]);self.assertFalse(self.journal.exists())
        self.assertEqual((self.program/'main.py').read_bytes(),b'old program')

    def test_transient_directory_read_after_copy_does_not_hide_signed_files(self):
        (self.package/'runtime').mkdir()
        (self.package/'runtime'/'support.txt').write_text('package file',encoding='ascii')
        expected=life.tree(self.package)
        native=FakeOS(self.data)
        copytree=life.shutil.copytree
        scandir=os.scandir
        copied=False
        interrupted_reads=0

        def copy(source,destination,*args,**kwargs):
            nonlocal copied
            result=copytree(source,destination,*args,**kwargs)
            if source==self.package:copied=True
            return result

        def scan(path):
            nonlocal interrupted_reads
            if copied and Path(path)==self.package/'runtime' and interrupted_reads==0:
                interrupted_reads+=1
                raise OSError(errno.EIO,'synthetic storage retry')
            return scandir(path)

        with patch.object(life.shutil,'copytree',side_effect=copy), patch.object(os,'scandir',side_effect=scan):
            result=life.update_server(self.package,self.program,self.journal,native,expected_files=expected)
        self.assertEqual(interrupted_reads,1)
        self.assertEqual(result['status'],'complete_paused')
        self.assertEqual((self.program/'runtime'/'support.txt').read_text(encoding='ascii'),'package file')

    def test_persistent_directory_read_error_cannot_form_a_partial_program_inventory(self):
        (self.package/'runtime').mkdir()
        scandir=os.scandir

        def scan(path):
            if Path(path)==self.package/'runtime':raise OSError(errno.EIO,'synthetic storage failure')
            return scandir(path)

        with patch.object(os,'scandir',side_effect=scan), self.assertRaises(OSError):
            life.tree(self.package)

    def test_transient_metadata_read_can_complete_inventory(self):
        path=self.package/'main.py'
        expected=life.tree(self.package)
        original_stat=Path.stat
        reads=0

        def read_metadata(entry, *, follow_symlinks=True):
            nonlocal reads
            if entry==path and not follow_symlinks:
                reads+=1
                if reads==1:raise OSError(errno.EIO,'synthetic metadata retry')
            return original_stat(entry,follow_symlinks=follow_symlinks)

        with patch.object(Path,'stat',read_metadata):
            self.assertEqual(life.tree(self.package),expected)
        self.assertEqual(reads,2)

    @unittest.skipUnless(hasattr(stat,'IO_REPARSE_TAG_MOUNT_POINT'),'Windows junction metadata required')
    def test_inventory_refuses_junction_from_no_follow_metadata(self):
        directory=self.package/'runtime'
        directory.mkdir()
        original_stat=Path.stat
        junction=Mock(st_mode=stat.S_IFDIR,st_reparse_tag=stat.IO_REPARSE_TAG_MOUNT_POINT)

        def read_metadata(entry, *, follow_symlinks=True):
            if entry==directory and not follow_symlinks:return junction
            return original_stat(entry,follow_symlinks=follow_symlinks)

        with patch.object(Path,'stat',read_metadata), self.assertRaisesRegex(life.LifecycleError,'linked_path_rejected'):
            life.tree(self.package)

    def test_changed_backup_never_overwrites_program(self):
        backup=self.root/'backup';expected=life.backup_program(self.program,backup);(backup/'main.py').write_bytes(b'tampered')
        with self.assertRaisesRegex(life.LifecycleError,'program_backup_changed'):life.restore_program(self.program,backup,expected)
        self.assertEqual((self.program/'main.py').read_bytes(),b'old program')
    def test_payload_tamper_and_test_installer_refuse_before_native_actions(self):
        payload=self.root/'payload';(payload/'package/runtime').mkdir(parents=True);exe=payload/'package/runtime/python.exe';exe.write_bytes(b'synthetic')
        manifest=payload/'installer-payload.json';manifest.write_text(json.dumps({'schema':1,'role':'server','version':'2.0.0','test_artifact':True,'files':{'package/runtime/python.exe':life.digest(exe)}}))
        expected=life.digest(manifest)
        with patch.object(life,'NativeWindows') as native:
            self.assertEqual(life.run(payload,expected,'install')['status'],'validated_only')
            with self.assertRaisesRegex(life.LifecycleError,'test_artifact_installation_forbidden'):life.run(payload,expected,'install',apply=True)
            native.assert_not_called()
        exe.write_bytes(b'tampered')
        with self.assertRaisesRegex(life.LifecycleError,'payload_file_hash_mismatch'):life.run(payload,expected,'update')
    def test_role_privilege_separation_is_fixed_in_recipe(self):
        recipe=(source_path('windows/inno/Makervaerkstedet.iss', ROOT)).read_text()
        self.assertIn('PrivilegesRequired=admin',recipe);self.assertIn('PrivilegesRequired=lowest',recipe)
        self.assertNotIn('PrivilegesRequiredOverridesAllowed',recipe)
        source=(source_path('windows/inno/lifecycle.py', ROOT)).read_text()
        self.assertNotIn('assert_idle(',source)
        self.assertIn("self.barrier.release('server')",source)
class OperationIdTests(unittest.TestCase):
    def setUp(self):
        temporary=tempfile.TemporaryDirectory();self.addCleanup(temporary.cleanup)
        self.root=Path(temporary.name);self.payload=self.root/'payload'
        self.native=Mock(program=self.root/'program',state=self.root/'state')
        self.native.program.mkdir()
        self.marker=self.native.program/'runtime-release.json'
        self.marker.write_text(json.dumps({'schema':1,'role':'server','release_id':'2.1.0-20261117.3'}))
        self.value={'role':'server','version':'2.1.0-20261117.4','test_artifact':False,'files':{}}
        self.verify=self.enterContext(patch.object(life,'verify_payload',return_value=self.value))
        self.constructor=self.enterContext(patch.object(life,'NativeWindows',return_value=self.native))
        self.enterContext(patch.object(life,'WindowsInstallLock',return_value=nullcontext()))
        self.detect=self.enterContext(patch.object(life,'detect_action',return_value='update'))
        def update(package,program,journal,native,**kwargs):
            journal.mkdir(parents=True)
            return {'status':'complete_paused','operation_id':journal.name}
        self.update=self.enterContext(patch.object(life,'update_server',side_effect=update))
        self.identifier='11111111-2222-3333-4444-555555555555'

    def test_explicit_operation_binds_journal_and_refuses_reuse(self):
        with patch.object(life.uuid,'uuid4') as random_id:
            result=life.run(self.payload,'a'*64,'auto',apply=True,operation_id=self.identifier)
            self.assertEqual(result['operation_id'],self.identifier)
            self.assertEqual(self.update.call_args.args[2],self.native.state/'installer-updates'/self.identifier)
            with self.assertRaisesRegex(life.LifecycleError,'operation_journal_exists'):
                life.run(self.payload,'a'*64,'auto',apply=True,operation_id=self.identifier)
            random_id.assert_not_called()
        self.assertEqual(self.update.call_count,1)

    def test_invalid_operation_id_is_rejected_before_payload_or_native_actions(self):
        for identifier in ('', '00000000-0000-0000-0000-000000000000',
                           'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
                           '{'+self.identifier+'}',self.identifier.replace('-',''),self.identifier+';whoami'):
            with self.subTest(identifier=identifier),self.assertRaisesRegex(life.LifecycleError,'invalid_operation_id'):
                life.run(self.payload,'a'*64,'auto',apply=True,operation_id=identifier)
        self.verify.assert_not_called();self.constructor.assert_not_called();self.update.assert_not_called()

    def test_operation_id_is_only_for_server_update(self):
        for action in ('install','resume'):
            with self.subTest(action=action),self.assertRaisesRegex(life.LifecycleError,'operation_id_requires_server_update'):
                life.run(self.payload,'a'*64,action,apply=True,operation_id=self.identifier)
        self.value['role']='laser_station'
        with self.assertRaisesRegex(life.LifecycleError,'operation_id_requires_server_update'):
            life.run(self.payload,'a'*64,'auto',apply=True,operation_id=self.identifier)
        self.constructor.assert_not_called();self.update.assert_not_called()

    def test_auto_install_does_not_use_operation_id(self):
        self.detect.return_value='install'
        with self.assertRaisesRegex(life.LifecycleError,'operation_id_requires_server_update'):
            life.run(self.payload,'a'*64,'auto',apply=True,operation_id=self.identifier)
        self.native.install_server.assert_not_called();self.update.assert_not_called()

    def test_manual_update_keeps_random_operation_id(self):
        self.marker.unlink()  # The manual installer's prior contract is unchanged.
        identifier=uuid.UUID('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
        with patch.object(life.uuid,'uuid4',return_value=identifier) as random_id:
            result=life.run(self.payload,'a'*64,'auto',apply=True)
        random_id.assert_called_once_with()
        self.assertEqual(result['operation_id'],str(identifier))

    def test_admin_update_rechecks_newer_version_under_installation_lock(self):
        for installed in ('2.1.0-20261117.4','2.1.0-20261117.5','2.1.1-20261101.1'):
            self.marker.write_text(json.dumps({'schema':1,'role':'server','release_id':installed}))
            with self.subTest(installed=installed),self.assertRaisesRegex(life.LifecycleError,'server_update_version_not_newer'):
                life.run(self.payload,'a'*64,'auto',apply=True,operation_id=self.identifier)
        self.update.assert_not_called()
        self.assertFalse((self.native.state/'installer-updates').exists())

    def test_unknown_installed_version_refuses_before_journal_or_pause(self):
        for marker in (None,{}, {'schema':1,'role':'server','release_id':'unknown'}):
            if marker is None:self.marker.unlink(missing_ok=True)
            else:self.marker.write_text(json.dumps(marker))
            with self.subTest(marker=marker),self.assertRaisesRegex(life.LifecycleError,'installed_server_version_unknown'):
                life.run(self.payload,'a'*64,'auto',apply=True,operation_id=self.identifier)
        self.update.assert_not_called()
        self.assertFalse((self.native.state/'installer-updates').exists())

    def test_numeric_version_check_runs_while_installer_lock_is_held(self):
        self.value['version']='2.1.0-20261117.10'
        self.marker.write_text(json.dumps({'schema':1,'role':'server','release_id':'2.1.0-20261117.9'}))
        held=[]
        @contextmanager
        def lock(name):
            held.append(name)
            try:yield
            finally:held.pop()
        original=life.runtime_identity
        def identity(program,role):
            self.assertTrue(held)
            return original(program,role)
        with patch.object(life,'WindowsInstallLock',side_effect=lock),patch.object(life,'runtime_identity',side_effect=identity) as checked:
            self.assertEqual(life.run(self.payload,'a'*64,'auto',apply=True,operation_id=self.identifier)['operation_id'],self.identifier)
        checked.assert_called_once_with(self.native.program,'server')
        self.assertEqual(held,[])


class BuilderInputTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
        compiler=self.root/'compiler';compiler.mkdir();(compiler/'ISCC.exe').write_bytes(b'synthetic compiler; never executed')
        package=self.root/'package';package.mkdir();self.package=package
        required={'runtime/python.exe','runtime/python314.dll','runtime/python314.zip','runtime/python314._pth','elevhub-package.json','school-package.json','makerspace-release.json','integrity.json','CREDITS.md','server/install.ps1','server/public-apt-cache-acl.ps1','server/verify.py','deployment/school-setup/Setup-School.ps1','deployment/school-setup/enrollment.py','hub/konfiguration.windows.json','hub/simple_updates.py','app/simple_release.py'}
        required |= {'app/server_update_preflight.py','app/update_queue_gate.py','server/server-update.ps1','server/server_update_worker.py','server/server-update-lifecycle.ps1','hub/server_update.py','hub/web/server-update.js'}
        required |= {'runtime/Lib/site-packages/psutil/__init__.py','runtime/Lib/site-packages/psutil/_psutil_windows.pyd'}
        from app.laser_station_install import REQUIRED as station_required
        required |= station_required | {'deployment/school-setup/Setup-LaserStation.ps1'}
        for name in required:
            file=package/name;file.parent.mkdir(parents=True,exist_ok=True);file.write_bytes(b'synthetic fixture')
        (package/'elevhub-package.json').write_text(json.dumps({'requiresGenerationLayout':False}),encoding='utf-8')
        # A standalone server package needs no locally built student app assets.
        verifier=self.root/'minisign.exe';verifier.write_bytes(b'synthetic verifier; never executed')
        license_file=self.root/'LICENSE';license_file.write_bytes(b'synthetic license fixture')
        provenance=self.root/'provenance.json';provenance.write_text('{"fixture":true}')
        self.value={'schema':1,'role':'server','version':'2.0.0','windows_version':'2.0.0.0','compiler_root':str(compiler),
            'compiler_files':{'ISCC.exe':build.sha(compiler/'ISCC.exe')},'package_root':str(package),
            'files':{path.relative_to(package).as_posix():build.sha(path) for path in package.rglob('*') if path.is_file()},'public_review':True,
            'release_trust':{'minisign_exe':str(verifier),'minisign_sha256':build.sha(verifier),'public_key':base64.b64encode(b'Ed'+b'0'*40).decode(),'license_file':str(license_file),'license_sha256':build.sha(license_file),'provenance_file':str(provenance),'provenance_sha256':build.sha(provenance)}}
    def test_full_hash_inventory_required_before_any_compiler_run(self):
        build.validate(self.value,test_artifact=True)
        (self.package/'runtime/python.exe').write_bytes(b'tampered')
        with patch.object(build.subprocess,'run') as run:
            with self.assertRaisesRegex(ValueError,'input_hash_mismatch'):build.build(self.value,self.root/'output',test_artifact=True)
            run.assert_not_called()
        self.assertFalse((self.root/'output').exists())
    def test_server_package_requires_real_cache_acl_helper(self):
        helper=self.package/'server/public-apt-cache-acl.ps1'
        helper.unlink();del self.value['files']['server/public-apt-cache-acl.ps1']
        with self.assertRaisesRegex(ValueError,'complete_role_runtime_required'):
            build.validate(self.value,test_artifact=True)
    def test_server_package_requires_the_preflight_module_and_native_process_inspection(self):
        for name in ('app/server_update_preflight.py','runtime/Lib/site-packages/psutil/__init__.py',
                     'runtime/Lib/site-packages/psutil/_psutil_windows.pyd'):
            with self.subTest(name=name):
                path=self.package/name
                contents=path.read_bytes()
                path.unlink()
                pin=self.value['files'].pop(name)
                try:
                    with self.assertRaisesRegex(ValueError,'complete_role_runtime_required'):
                        build.validate(self.value,test_artifact=True)
                finally:
                    path.write_bytes(contents)
                    self.value['files'][name]=pin
    def test_both_exe_roles_require_complete_station_assets_before_build(self):
        # Server EXE also offers the all-in-one role, which starts a local station.
        for role in ('server','laser_station'):
            with self.subTest(role=role):
                self.value['role']=role
                build.validate(self.value,test_artifact=True)
                css=self.package/'web/laser.css';original=css.read_bytes()
                css.unlink();del self.value['files']['web/laser.css']
                try:
                    with self.assertRaisesRegex(ValueError,'complete_role_runtime_required'):
                        build.validate(self.value,test_artifact=True)
                finally:
                    css.write_bytes(original);self.value['files']['web/laser.css']=build.sha(css)
    def test_fresh_package_gets_role_identity_during_staging_for_both_roles(self):
        # The documented school producer has no role-specific runtime identity.
        # Inno staging creates it after validating the producer's input files.
        identity=self.package/'runtime-release.json';identity.unlink()
        del self.value['files']['runtime-release.json']
        config=self.package/'hub/konfiguration.windows.json'
        config.write_text(json.dumps({'apps':[]}),encoding='utf-8')
        self.value['files']['hub/konfiguration.windows.json']=build.sha(config)
        def compile_fixture(arguments,**kwargs):
            out=Path(next(arg.split('=',1)[1] for arg in arguments if arg.startswith('/DOutputRoot=')))
            label=next(arg.split('=',1)[1] for arg in arguments if arg.startswith('/DOutputName='))
            (out/(label+'.exe')).write_bytes(b'synthetic compiler result; never executed')
        from app.laser_station_install import REQUIRED as station_required
        for role in ('server','laser_station'):
            with self.subTest(role=role):
                self.value['role']=role
                payload=self.root/(role+'-payload')
                with patch.object(build.subprocess,'run',side_effect=compile_fixture):
                    build.build(self.value,self.root/(role+'-output'),test_artifact=True,payload_output=payload)
                staged=payload/'package'
                self.assertEqual(json.loads((staged/'runtime-release.json').read_text()),
                                 {'schema':1,'role':role,'release_id':self.value['version']})
                self.assertTrue(all((staged/name).is_file() for name in station_required))
                if role=='server':
                    config=json.loads((staged/'hub/konfiguration.windows.json').read_text(encoding='utf-8'))
                    source=config['simple_updates']['source']
                    self.assertIs(source['enabled'],True)
                    self.assertIs(source['app_releases'],True)
    def test_server_exe_rejects_generation_only_or_invalid_layout_before_build(self):
        marker=self.package/'elevhub-package.json'
        for flag in (True,'true',1,None):
            with self.subTest(flag=flag):
                marker.write_text(json.dumps({'requiresGenerationLayout':flag}),encoding='utf-8')
                self.value['files']['elevhub-package.json']=build.sha(marker)
                with self.assertRaisesRegex(ValueError,'server_installer_requires_flat_layout'):
                    build.validate(self.value,test_artifact=True)
        for compatible in ({'requiresGenerationLayout':False},{}):
            marker.write_text(json.dumps(compatible),encoding='utf-8')
            self.value['files']['elevhub-package.json']=build.sha(marker)
            build.validate(self.value,test_artifact=True)
    def test_modified_or_added_source_during_copy_cannot_be_resealed(self):
        original_copytree=build.shutil.copytree
        for mutation in ('modify','add'):
            target=self.root/('stage-'+mutation)
            def changed_copy(source,destination,*args,**kwargs):
                if Path(source)!=self.package:return original_copytree(source,destination,*args,**kwargs)
                if mutation=='modify':(self.package/'runtime/python.exe').write_bytes(b'changed during copy')
                else:(self.package/'added-after-validation.py').write_bytes(b'undeclared')
                return original_copytree(source,destination,*args,**kwargs)
            with patch.object(build.shutil,'copytree',side_effect=changed_copy):
                with self.assertRaisesRegex(ValueError,'input_hash_mismatch|inventory_mismatch'):
                    build.stage_verified(self.package,target,self.value['files'])
            (self.package/'runtime/python.exe').write_bytes(b'synthetic fixture')
            (self.package/'added-after-validation.py').unlink(missing_ok=True)
    def test_modified_compiler_copy_is_rejected_against_original_tool_pins(self):
        source=Path(self.value['compiler_root']);original_copytree=build.shutil.copytree
        def changed_copy(original,destination,**kwargs):
            (source/'ISCC.exe').write_bytes(b'modified compiler')
            return original_copytree(original,destination,**kwargs)
        with patch.object(build.shutil,'copytree',side_effect=changed_copy):
            with self.assertRaisesRegex(ValueError,'input_hash_mismatch'):
                build.stage_verified(source,self.root/'staged-compiler',self.value['compiler_files'])

    def test_separate_trust_files_are_bound_to_original_pins_after_copy(self):
        original_copy=build.shutil.copyfile
        for name in ('minisign','license','provenance'):
            field='minisign_exe' if name=='minisign' else name+'_file'
            pin='minisign_sha256' if name=='minisign' else name+'_sha256'
            source=Path(self.value['release_trust'][field]);original=source.read_bytes()
            def changed_copy(original_source,destination):
                source.write_bytes(b'changed between validate and copy')
                return original_copy(original_source,destination)
            with patch.object(build.shutil,'copyfile',side_effect=changed_copy):
                with self.assertRaisesRegex(ValueError,'copied_release_trust_hash_mismatch'):
                    build.copy_file_verified(source,self.root/('copied-'+name),self.value['release_trust'][pin])
            source.write_bytes(original)

    def test_nonfixture_build_rejects_fake_runtime(self):
        with self.assertRaisesRegex(ValueError,'invalid_python_executable'):build.validate(self.value)
    def test_generic_package_never_contains_private_identity_or_retired_java(self):
        for name,error in [('device.key','private_state'),('school-setup-state.json','private_state'),('runtime/jre21/java.exe','removed_native_3d_runtime')]:
            path=self.package/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(b'synthetic');self.value['files'][name]=build.sha(path)
            with self.assertRaisesRegex(ValueError,error):build.validate(self.value,test_artifact=True)
            path.unlink();del self.value['files'][name]
    def test_windows_payload_keeps_program_helpers_and_excludes_unit_modules(self):
        spec=importlib.util.spec_from_file_location('windows_distribution_builder',source_path('windows-elevhub/build_packages.py', ROOT))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        names=['test_release_import.py','test_retired_apps.py','release_import.py','apps.py','core.py']
        ignored=module.source_ignore(str(source_path('linux-elevhub/server/elevhub', ROOT)),names)
        self.assertTrue({'test_release_import.py','test_retired_apps.py'}<=ignored)
        self.assertFalse({'release_import.py','apps.py','core.py'}&ignored)

    def test_windows_neutral_template_no_longer_requests_cadoodle(self):
        config=json.loads((source_path('windows-elevhub/server/hub/konfiguration.windows.json', ROOT)).read_text(encoding='utf-8'))
        self.assertFalse(any(item.get('id')=='cadoodle' or item.get('native_app')=='cadoodle' for item in config['apps']))

if __name__=='__main__':unittest.main()
