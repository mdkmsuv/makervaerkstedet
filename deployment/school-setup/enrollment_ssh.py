"""Short-lived, teacher-owned SSH sessions for the local enrollment broker."""
import base64
import os
from pathlib import Path, PureWindowsPath
import queue
import re
import secrets
import subprocess
import threading
import time


INPUT_LIMIT = 4 * 1024
OUTPUT_LIMIT = 64 * 1024
POLL_LIMIT = 12 * 1024
SESSION_LIMIT = 4
_INPUT_QUEUE_LIMIT = 8
_REAP_SECONDS = .20
_SHUTDOWN_SECONDS = 4
_OWNER = re.compile(r'[0-9a-f]{64}')


class ShellSessionError(ValueError):
    def __init__(self, code, status):
        super().__init__(code)
        self.code, self.status = code, status


def _windows_ssh_executable():
    if os.name != 'nt':
        raise ShellSessionError('shell_unavailable', 503)
    import ctypes

    path = ctypes.create_unicode_buffer(32768)
    length = ctypes.WinDLL('kernel32', use_last_error=True).GetSystemDirectoryW(path, len(path))
    if not 0 < length < len(path):
        raise ShellSessionError('shell_unavailable', 503)
    ssh = Path(path.value) / 'OpenSSH/ssh.exe'
    if not ssh.is_file():
        raise ShellSessionError('shell_unavailable', 503)
    return ssh


def _launch_ssh(command):
    # Only the enrollment broker supplies argv, after validating the registered
    # host and selecting its local identity and known_hosts entry.
    if not command or command[0] != 'ssh':
        raise ShellSessionError('shell_invalid_request', 400)
    options = list(command[1:])
    known_hosts = 'UserKnownHostsFile='
    for index, option in enumerate(options):
        if option.startswith(known_hosts):
            # OpenSSH parses -o as a config line after Windows decodes argv.
            path = PureWindowsPath(option.removeprefix(known_hosts)).as_posix().replace('%', '%%')
            options[index] = f'{known_hosts}"{path}"'
    argv = [_windows_ssh_executable(), '-F', 'none', '-tt', '-e', 'none',
            '-o', 'BatchMode=yes', '-o', 'IdentityAgent=none',
            '-o', 'GlobalKnownHostsFile=none', '-o', 'StrictHostKeyChecking=yes',
            '-o', 'UpdateHostKeys=no', '-o', 'ClearAllForwardings=yes',
            *options]
    return subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, bufsize=0, close_fds=True, shell=False,
                            env=os.environ | {'TERM': 'xterm-256color'},
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))


class _Session:
    def __init__(self, owner, process, now):
        self.owner = owner
        self.process = process
        self.created = self.last_active = now
        self.retired = False
        self.input = queue.Queue(maxsize=_INPUT_QUEUE_LIMIT)
        self.output = bytearray()
        self.output_end = 0
        self.output_lock = threading.Lock()
        self.stop_input = threading.Event()
        self.reader = threading.Thread(target=self._read_output, daemon=True)
        self.writer = threading.Thread(target=self._write_input, daemon=True)

    def start(self):
        self.reader.start()
        self.writer.start()

    def _read_output(self):
        try:
            with self.process.stdout as stream:
                while chunk := stream.read(4096):
                    with self.output_lock:
                        self.output.extend(chunk)
                        self.output_end += len(chunk)
                        overflow = len(self.output) - OUTPUT_LIMIT
                        if overflow > 0:
                            del self.output[:overflow]
        except (OSError, ValueError):
            pass

    def _write_input(self):
        try:
            with self.process.stdin as stream:
                while not self.stop_input.is_set():
                    try:
                        data = self.input.get(timeout=_REAP_SECONDS)
                    except queue.Empty:
                        continue
                    remaining = memoryview(data)
                    while remaining and not self.stop_input.is_set():
                        written = stream.write(remaining)
                        if not written:
                            return
                        remaining = remaining[written:]
        except (OSError, ValueError):
            pass

    def result(self, offset):
        exit_code = self.process.poll()
        drained = exit_code is not None and not self.reader.is_alive()
        with self.output_lock:
            if offset > self.output_end:
                raise ShellSessionError('shell_invalid_request', 400)
            start = self.output_end - len(self.output)
            position = max(offset, start)
            end = min(position + POLL_LIMIT, self.output_end)
            output = self.output[position - start:end - start]
            closed = drained and end == self.output_end
        return {'output': base64.b64encode(output).decode('ascii'), 'offset': end,
                'closed': closed, 'exit_code': exit_code if closed else None,
                'truncated': offset < start}

    def submit(self, data):
        if self.process.poll() is not None or not self.writer.is_alive():
            raise ShellSessionError('shell_closed', 409)
        try:
            self.input.put_nowait(data)
        except queue.Full:
            raise ShellSessionError('shell_input_busy', 429) from None

    def retire(self):
        self.retired = True
        self.stop_input.set()
        if self.process.poll() is None:
            try:
                # Killing the child unblocks the pipe workers. Closing their
                # streams here could wait behind an in-progress write.
                self.process.kill()
            except OSError:
                pass  # The reaper checks again, including a concurrent exit.

    def ready_to_discard(self):
        if self.process.poll() is None:
            return False
        self.stop_input.set()
        return self.retired and not (self.reader.is_alive() or self.writer.is_alive())

    def close_unstarted_pipes(self):
        if self.reader.ident is None:
            self.process.stdout.close()
        if self.writer.ident is None:
            self.process.stdin.close()

    def wait(self, deadline):
        try:
            self.process.wait(timeout=max(0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            return
        for worker in (self.reader, self.writer):
            if worker.ident is not None:
                worker.join(timeout=max(0, deadline - time.monotonic()))


class ShellSessions:
    """Owns bounded sessions and reaps children independently of HTTP traffic."""
    def __init__(self, *, launch=_launch_ssh, idle_seconds=120, lifetime_seconds=1800):
        self._launch = launch
        self._idle_seconds = idle_seconds
        self._lifetime_seconds = lifetime_seconds
        self._sessions = {}
        self._lock = threading.Lock()
        self._shutdown = threading.Event()
        self._reaper = threading.Thread(target=self._reap, daemon=True)
        self._reaper.start()

    def _collect(self, now):
        for session_id, session in list(self._sessions.items()):
            if (session.retired or now - session.last_active >= self._idle_seconds
                    or now - session.created >= self._lifetime_seconds):
                session.retire()
            if session.ready_to_discard():
                del self._sessions[session_id]

    def _reap(self):
        while not self._shutdown.wait(_REAP_SECONDS):
            with self._lock:
                self._collect(time.monotonic())

    def open(self, owner, command):
        if not isinstance(owner, str) or _OWNER.fullmatch(owner) is None:
            raise ShellSessionError('shell_invalid_request', 400)
        with self._lock:
            if self._shutdown.is_set():
                raise ShellSessionError('shell_unavailable', 503)
            self._collect(time.monotonic())
            for session in self._sessions.values():
                if session.owner == owner and not session.retired:
                    if session.process.poll() is None or session.reader.is_alive():
                        raise ShellSessionError('shell_already_open', 409)
                    session.retire()
            self._collect(time.monotonic())
            if len(self._sessions) >= SESSION_LIMIT:
                raise ShellSessionError('shell_limit_reached', 429)
            try:
                process = self._launch(command)
            except OSError:
                raise ShellSessionError('shell_unavailable', 503) from None
            session = _Session(owner, process, time.monotonic())
            session_id = secrets.token_urlsafe(24)
            self._sessions[session_id] = session
            try:
                session.start()
            except RuntimeError:
                session.retire()
                session.close_unstarted_pipes()
                raise ShellSessionError('shell_unavailable', 503) from None
            return session_id

    def _lookup(self, owner, session_id):
        now = time.monotonic()
        self._collect(now)
        session = self._sessions.get(session_id) if isinstance(session_id, str) else None
        if session is None or session.retired or session.owner != owner:
            raise ShellSessionError('shell_not_found', 404)
        return session, now

    def poll(self, owner, session_id, offset):
        if type(offset) is not int or offset < 0:
            raise ShellSessionError('shell_invalid_request', 400)
        with self._lock:
            session, now = self._lookup(owner, session_id)
            result = session.result(offset)
            session.last_active = now
            return result

    def write(self, owner, session_id, data):
        if not isinstance(data, bytes) or not 1 <= len(data) <= INPUT_LIMIT:
            raise ShellSessionError('shell_invalid_request', 400)
        with self._lock:
            session, now = self._lookup(owner, session_id)
            session.submit(data)
            session.last_active = now

    def close(self, owner, session_id):
        with self._lock:
            session, _ = self._lookup(owner, session_id)
            session.retire()

    def close_all(self):
        with self._lock:
            self._shutdown.set()
            sessions = list(self._sessions.values())
            for session in sessions:
                session.retire()
            self._sessions.clear()
        deadline = time.monotonic() + _SHUTDOWN_SECONDS
        self._reaper.join(timeout=_SHUTDOWN_SECONDS)
        for session in sessions:
            session.wait(deadline)
