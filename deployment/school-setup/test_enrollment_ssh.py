"""Exercise terminal sessions with local synthetic subprocesses."""
import base64
from concurrent.futures import ThreadPoolExecutor
import subprocess
import sys
import threading
import time
import unittest
from unittest.mock import patch

import enrollment_ssh as ssh


OWNER = 'a' * 64
OTHER = 'b' * 64
KEEP_RUNNING = 'import time; time.sleep(60)'


class ShellSessionTests(unittest.TestCase):
    def manager(self, **options):
        processes = []

        def launch(command):
            process = subprocess.Popen(
                [sys.executable, '-u', '-c', command[0]], stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=0,
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            processes.append(process)
            return process

        manager = ssh.ShellSessions(launch=launch, **options)
        self.addCleanup(manager.close_all)
        return manager, processes

    def until(self, read, condition):
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            result = read()
            if condition(result):
                return result
            time.sleep(.02)
        self.fail('The session did not reach the expected state.')

    def test_roundtrip_preserves_bytes_and_drains_output_before_reporting_exit(self):
        manager, _ = self.manager()
        program = ('import sys; out=sys.stdout.buffer; out.write(b"ready\\r\\n"); out.flush(); '
                   'data=sys.stdin.buffer.read(4); out.write(data); out.flush(); sys.exit(7)')
        session = manager.open(OWNER, [program])
        first = self.until(lambda: manager.poll(OWNER, session, 0), lambda row: row['offset'] == 7)
        self.assertEqual(base64.b64decode(first['output']), b'ready\r\n')
        self.assertFalse(first['closed'])
        self.assertIsNone(first['exit_code'])
        manager.write(OWNER, session, b'\x1b\x03\xf8\r')
        last = self.until(lambda: manager.poll(OWNER, session, first['offset']), lambda row: row['closed'])
        self.assertEqual(last['offset'], 11)
        self.assertEqual(base64.b64decode(last['output']), b'\x1b\x03\xf8\r')
        self.assertEqual(last['exit_code'], 7)
        self.assertFalse(last['truncated'])

    def test_owner_isolation_and_explicit_close(self):
        manager, processes = self.manager()
        session = manager.open(OWNER, [KEEP_RUNNING])
        for action in (lambda: manager.poll(OTHER, session, 0),
                       lambda: manager.write(OTHER, session, b'hello'),
                       lambda: manager.close(OTHER, session)):
            with self.assertRaises(ssh.ShellSessionError) as error:
                action()
            self.assertEqual(error.exception.status, 404)
        self.assertIsNone(processes[0].poll())
        with self.assertRaises(ssh.ShellSessionError) as error:
            manager.open(OWNER, [KEEP_RUNNING])
        self.assertEqual(error.exception.status, 409)
        manager.close(OWNER, session)
        processes[0].wait(timeout=6)
        with self.assertRaises(ssh.ShellSessionError):
            manager.poll(OWNER, session, 0)

    def test_simultaneous_opens_share_the_owner_and_global_limits(self):
        manager, processes = self.manager()
        start = threading.Barrier(2)

        def claim():
            start.wait(timeout=5)
            try:
                manager.open(OWNER, [KEEP_RUNNING])
                return 'started'
            except ssh.ShellSessionError as error:
                return error.code

        with ThreadPoolExecutor(max_workers=2) as clients:
            requests = [clients.submit(claim) for _ in range(2)]
            self.assertCountEqual([request.result() for request in requests], ['started', 'shell_already_open'])
        for owner in ('b', 'c', 'd'):
            manager.open(owner * 64, [KEEP_RUNNING])
        with self.assertRaises(ssh.ShellSessionError) as error:
            manager.open('e' * 64, [KEEP_RUNNING])
        self.assertEqual(error.exception.code, 'shell_limit_reached')
        self.assertEqual(len(processes), 4)

    def test_output_is_bounded_and_can_resume_after_truncation(self):
        manager, processes = self.manager()
        limit = ssh.OUTPUT_LIMIT
        total = limit + 9
        program = f'import sys; sys.stdout.buffer.write(b"X" * 9 + b"A" * {limit})'
        session = manager.open(OWNER, [program])
        processes[0].wait(timeout=6)
        row = self.until(lambda: manager.poll(OWNER, session, 0), lambda result: result['truncated'])
        chunks = [base64.b64decode(row['output'])]
        while row['offset'] < total:
            previous = row['offset']
            row = self.until(lambda: manager.poll(OWNER, session, previous),
                             lambda result: result['offset'] > previous)
            self.assertFalse(row['truncated'])
            chunks.append(base64.b64decode(row['output']))
        self.assertEqual(b''.join(chunks), b'A' * limit)
        self.assertTrue(all(len(chunk) <= 12 * 1024 for chunk in chunks))
        self.assertEqual(row['offset'], total)
        self.assertTrue(self.until(lambda: manager.poll(OWNER, session, total), lambda result: result['closed']))

    def test_idle_process_is_killed_without_another_request(self):
        manager, processes = self.manager(idle_seconds=.12)
        session = manager.open(OWNER, [KEEP_RUNNING])
        processes[0].wait(timeout=6)
        with self.assertRaises(ssh.ShellSessionError):
            manager.poll(OWNER, session, 0)

    def test_absolute_lifetime_is_enforced_even_with_polls(self):
        manager, processes = self.manager(idle_seconds=10, lifetime_seconds=.16)
        session = manager.open(OWNER, [KEEP_RUNNING])

        def active():
            try:
                manager.poll(OWNER, session, 0)
                return True
            except ssh.ShellSessionError as error:
                self.assertEqual(error.status, 404)
                return False

        self.until(active, lambda is_active: not is_active)
        processes[0].wait(timeout=6)

    def test_stalled_subprocess_input_is_bounded_and_close_unblocks_it(self):
        manager, processes = self.manager()
        session = manager.open(OWNER, [KEEP_RUNNING])
        for _ in range(100):
            try:
                manager.write(OWNER, session, b'x' * ssh.INPUT_LIMIT)
            except ssh.ShellSessionError as error:
                self.assertEqual(error.status, 429)
                break
        else:
            self.fail('Stalled input queue accepted the entire flood.')
        manager.close_all()
        self.assertIsNotNone(processes[0].poll())
        self.assertTrue(processes[0].stdin.closed)
        self.assertTrue(processes[0].stdout.closed)

    def test_child_receives_only_fixed_windows_ssh_binary_and_security_flags(self):
        command = ['ssh', '-i', 'private-key', '-o',
                   r'UserKnownHostsFile=C:\school data\trusted-host',
                   '-o', 'HostKeyAlias=synthetic', 'elevhub@127.0.0.1']
        with patch.object(ssh, '_windows_ssh_executable', return_value='system-ssh.exe'), \
                patch.object(ssh.subprocess, 'Popen') as launch:
            ssh._launch_ssh(command)
        argv = launch.call_args.args[0]
        self.assertEqual(argv[0], 'system-ssh.exe')
        self.assertIn('UserKnownHostsFile="C:/school data/trusted-host"', argv)
        self.assertEqual(argv[-3:], command[-3:])
        for flag in ('-tt', 'none', 'BatchMode=yes', 'IdentityAgent=none',
                     'GlobalKnownHostsFile=none', 'StrictHostKeyChecking=yes',
                     'ClearAllForwardings=yes'):
            self.assertIn(flag, argv)
        self.assertFalse(launch.call_args.kwargs['shell'])
        self.assertEqual(launch.call_args.kwargs['env']['TERM'], 'xterm-256color')


if __name__ == '__main__':
    unittest.main()
