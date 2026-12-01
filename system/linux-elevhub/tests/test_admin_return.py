"""Authenticated return keeps the pupil's save flow and never changes a real VT."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(__file__).parents[1] / 'ansible/roles/adminkonto/files/elevhub-admin-return.py'
SPEC = importlib.util.spec_from_file_location('admin_return_test', SOURCE)
M = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)


class ReturnTests(unittest.TestCase):
    def test_only_authenticated_admin_requests_home_and_navigation_failure_never_blocks_return(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'admin.json'
            config.write_text(json.dumps({'username': 'makeradmin'}))
            config.chmod(0o644)
            run, request = Mock(), Mock()
            with self.assertRaises(RuntimeError):
                M.return_to_pupil(config, run, euid=0, environ={'SUDO_USER': 'elev'}, request_home=request)
            request.assert_not_called()
            run.assert_not_called()
            for failure in (None, OSError('unavailable'), RuntimeError('bad config'),
                            subprocess.TimeoutExpired('home', 5)):
                run.reset_mock()
                request.reset_mock()
                request.side_effect = failure
                M.return_to_pupil(config, run, euid=0, environ={'SUDO_USER': 'makeradmin'}, request_home=request)
                request.assert_called_once_with()
                run.assert_called_once_with(['/usr/bin/chvt', '1'], check=True)

    @unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Root/Linux ownership probe')
    def test_navigation_is_written_as_pupil_and_accepts_no_command_or_privilege(self):
        import pwd
        pupil = pwd.getpwnam('nobody')
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            home = root / 'home'
            home.mkdir()
            root.chmod(0o755)
            os.chown(home, pupil.pw_uid, pupil.pw_gid)
            config = root / 'kiosk.json'
            config.write_text('{"elev":"nobody"}')
            config.chmod(0o644)
            account = SimpleNamespace(pw_uid=pupil.pw_uid, pw_gid=pupil.pw_gid, pw_dir=str(home))
            def run(argv, **kwargs):
                self.assertEqual(argv, ['/usr/bin/python3', '-I',
                    '/usr/local/lib/elevhub/workshop_launcher.py', '--request-home'])
                self.assertEqual(kwargs['user'], pupil.pw_uid)
                self.assertEqual(kwargs['group'], pupil.pw_gid)
                self.assertEqual(kwargs['extra_groups'], ())
                argv[2] = str(SOURCE.parents[2] / 'kiosk/files/workshop_launcher.py')
                return subprocess.run(argv, **kwargs)
            with patch.object(pwd, 'getpwnam', return_value=account):
                M.request_pupil_home(config, run)
            request = home / '.local/state/elevhub/navigation/finish.request'
            self.assertEqual(request.stat().st_uid, pupil.pw_uid)
            self.assertIn('created', json.loads(request.read_text()))
            config.chmod(0o666)
            rejected = Mock()
            with self.assertRaises(RuntimeError):
                M.request_pupil_home(config, rejected)
            rejected.assert_not_called()


if __name__ == '__main__':
    unittest.main()
