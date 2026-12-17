"""School-local, TLS-only enrollment and pinned SSH for generic pupil media.

Only the local administrator issues tickets. No discovery, passwords, or
automatic acceptance of SSH host keys. This module has no external packages.
"""
from __future__ import annotations

import argparse
import base64
from contextlib import contextmanager
import hashlib
import hmac
import importlib.util
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import socket
import sqlite3
import ssl
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time

NAME = re.compile(r'[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?')
REGISTERED_NAME = re.compile(r'[a-z0-9][a-z0-9-]{0,31}')
CODE = re.compile(r'[A-Z2-7]{12}')
NONCE = re.compile(r'[0-9a-f]{64}')
TTL = 30 * 60
SERVICE_LOCK = 'security/enrollment/instance.lock'
OPERATIONS_LOCK = 'security/enrollment/operations/instance.lock'
SERVICE_PROTOCOL = 'security/enrollment/backup-protocol.json'
ADMIN_SESSION = 'security/enrollment/panel-session.json'
SHELL_FIELDS = {'/ssh/open': {'computer', 'owner'}, '/ssh/poll': {'session', 'owner', 'offset'},
                '/ssh/write': {'session', 'owner', 'data'}, '/ssh/close': {'session', 'owner'}}
HOLD_FILE = '.restore-hold.json'
REQUEST_SECONDS = 10
REVOKE_JOURNAL = 'security/enrollment/revoke-device.json'
MAX_REVOKE_INTENT_BYTES = 2 * 1024
# Optional private school colours.  They are installation data only and are
# never part of the public source; readers fall back to the theme.
COLOUR = re.compile(r'#[0-9a-f]{6}')
COLOUR_KEYS = ('brand', 'brand_dark')
# 5.3:1 against white keeps brand-coloured text readable (>= 4.5:1) on the
# light paper and tint backgrounds the pages use, not only white on brand.
MIN_WHITE_CONTRAST = 5.3
COLOUR_LABELS = {'brand': 'Hovedfarven', 'brand_dark': 'Den mørke farve'}

class RevokeIntentSuperseded(RuntimeError):
    """Abort this operation after discarding only an obsolete validated intent."""


class TicketError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def plain_path(path):
    path = Path(path).absolute()
    for part in (path, *path.parents):
        try:
            info = part.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
            raise ValueError('Enrollmentstien må ikke indeholde links eller reparse points.')
    return path


def name(value):
    if not isinstance(value, str) or not NAME.fullmatch(value):
        raise ValueError('Brug 1–32 små bogstaver, tal eller bindestreger til computernavnet.')
    return value


def registered_name(value):
    if not isinstance(value, str) or not REGISTERED_NAME.fullmatch(value):
        raise TicketError('invalid_computer_name', 'Ugyldigt registreret computernavn.')
    return value


def host_key(value):
    if not isinstance(value, str):
        raise ValueError('En offentlig Ed25519-nøgle kræves.')
    parts = value.strip().split()
    if len(parts) not in (2, 3) or parts[0] != 'ssh-ed25519':
        raise ValueError('En offentlig Ed25519-nøgle kræves.')
    try:
        decoded = base64.b64decode(parts[1], validate=True)
    except ValueError as error:
        raise ValueError('Ugyldig SSH-nøgle.') from error
    prefix = struct.pack('>I', 11) + b'ssh-ed25519' + struct.pack('>I', 32)
    if len(decoded) != 51 or not decoded.startswith(prefix):
        raise ValueError('Ugyldig Ed25519-nøgle.')
    return 'ssh-ed25519 ' + parts[1]


def read_json(path, default=None):
    if not path.exists() and default is not None:
        return default
    if path.is_symlink() or path.stat().st_size > 2 * 1024 * 1024:
        raise ValueError('Ugyldig konfigurationsfil.')
    return json.loads(path.read_text(encoding='utf-8-sig'))


def write_json(path, value):
    path = plain_path(path)
    pending = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent,
                                         prefix='.enrollment-', suffix='.tmp', delete=False) as stream:
            pending = Path(stream.name)
            if os.name != 'nt':
                os.fchmod(stream.fileno(), 0o600)
            json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        plain_path(path)
        os.replace(pending, path)
        pending = None
    finally:
        if pending is not None:
            pending.unlink(missing_ok=True)


def _revoke_sources(root):
    """Read and validate the three registries before creating a revoke intent."""
    state_path = plain_path(root / 'security/enrollment.json')
    registry_path = plain_path(root / 'security/enheder.json')
    pins_path = plain_path(root / 'security/ssh-pins.json')
    state = read_json(state_path, {'tickets': {}})
    registry = read_json(registry_path)
    pins = read_json(pins_path, {})
    if not isinstance(state, dict) or not isinstance(state.get('tickets'), dict):
        raise ValueError('Ugyldig tilmeldingsstatus.')
    if not isinstance(registry, dict) or not isinstance(registry.get('enheder'), dict):
        raise ValueError('Ugyldigt enhedsregister.')
    if not isinstance(pins, dict):
        raise ValueError('Ugyldige SSH-identiteter.')
    return state, registry, pins


def _validate_revoke_journal(journal):
    if (not isinstance(journal, dict)
            or set(journal) not in ({'schemaVersion', 'operation', 'computer'}, {'schemaVersion', 'operation', 'computer', 'revoked_token_sha256'})
            or type(journal.get('schemaVersion')) is not int or journal.get('schemaVersion') != 1
            or journal.get('operation') != 'revoke-device'
            or not isinstance(journal.get('computer'), str)):
        raise ValueError('Ugyldig tilbagekaldelsesjournal.')
    computer = registered_name(journal['computer'])
    previous = journal.get('revoked_token_sha256')
    if previous is not None and (not isinstance(previous,str) or re.fullmatch('[a-f0-9]{64}',previous) is None):
        raise ValueError('Ugyldig tilbagekaldelsesidentitet.')
    return computer


def _registry_token_hash(registry,computer):
    entry=registry['enheder'].get(computer)
    if entry is None:return None
    if not isinstance(entry,dict) or not isinstance(entry.get('token_sha256'),str) or re.fullmatch('[a-f0-9]{64}',entry['token_sha256']) is None:
        raise ValueError('Enhedens eksisterende identitet er ugyldig.')
    return entry['token_sha256']


def _revoke_simple_updates_locked(root,computer,token_hash):
    # The existing Windows supervisor explicitly passes DataRoot/hub as --data
    # to Hub (server/bootstrap.py). No browser argument can choose a database.
    configuration=plain_path(root/'konfiguration.json')
    if not configuration.is_file():return
    config=read_json(configuration)
    if 'simple_updates' not in config:return  # Existing legacy installations.
    if not isinstance(config['simple_updates'],dict):raise ValueError('Ugyldig opdateringsopsætning.')
    owner=read_json(plain_path(root/'installation-owner.json'))
    if (owner.get('product')!='ElevhubServer' or owner.get('state')!='installed'
            or plain_path(owner.get('dataRoot',''))!=plain_path(root)):
        raise ValueError('Skoleadministrationen kan ikke genkende opdateringernes datamappe.')
    package=plain_path(Path(__file__).absolute().parents[2])
    installed=plain_path(package/'hub/simple_updates.py')
    source=plain_path(package/'system/linux-elevhub/server/elevhub/simple_updates.py')
    legacy_source=plain_path(package/'linux-elevhub/server/elevhub/simple_updates.py')
    module_path=next((path for path in (installed, source, legacy_source) if path.is_file()), None)
    if module_path is None:raise ValueError('Den installerede opdateringsadministration mangler. Afmeldingen er ikke færdig.')
    spec=importlib.util.spec_from_file_location('_school_local_update_revoke',module_path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    helper=getattr(module,'revoke_device_updates',None)
    if not callable(helper):raise ValueError('Opdateringsadministrationen skal opdateres før afmeldingen kan gennemføres.')
    helper(plain_path(root/'hub'),computer,revoked_token_sha256=token_hash)


def _recover_revoke_locked(root):
    journal_path = plain_path(root / REVOKE_JOURNAL)
    if not journal_path.exists():
        return
    try:
        if journal_path.stat().st_size > MAX_REVOKE_INTENT_BYTES:
            raise ValueError('Ugyldig tilbagekaldelsesjournal.')
        journal = read_json(journal_path)
        computer = _validate_revoke_journal(journal)
        # Re-read after an interrupted attempt. This preserves legitimate
        # changes made by another enrollment path while this intent was pending.
        state, registry, pins = _revoke_sources(root)
        current_token=_registry_token_hash(registry,computer)
        if 'revoked_token_sha256' not in journal:
            # Upgrade an old interrupted intent under the existing registry lock.
            journal['revoked_token_sha256']=current_token
            write_json(journal_path,journal)
        elif current_token is not None and current_token!=journal['revoked_token_sha256']:
            journal_path.unlink()
            raise RevokeIntentSuperseded('revoke_intent_superseded: En ældre afmelding er annulleret, fordi navnet har en ny tilmelding. Den nye enhed er bevaret; denne handling er afbrudt.')
        _revoke_simple_updates_locked(root,computer,journal['revoked_token_sha256'])
        state['tickets'] = {digest: ticket for digest, ticket in state['tickets'].items()
                            if not isinstance(ticket, dict) or ticket.get('computer') != computer}
        registry['enheder'].pop(computer, None)
        pins.pop(computer, None)
        write_json(root / 'security/enrollment.json', state)
        write_json(root / 'security/enheder.json', registry)
        write_json(root / 'security/ssh-pins.json', pins)
        journal_path.unlink()
    except (OSError, ValueError, TypeError, KeyError):
        raise RuntimeError('Enhedens tilbagekaldelse kunne ikke genoptages. Prøv igen.') from None


_thread_lock = threading.RLock()


def assert_not_restored(root):
    root = Path(root).absolute()
    for parent in (root, *root.parents):
        marker = parent / HOLD_FILE
        if marker.exists() or marker.is_symlink():
            raise RuntimeError('Gendannelsen er isoleret. Kontrollér opsætningen før ibrugtagning.')


class EnrollmentInstanceLock:
    """The same one-byte nonblocking lock protocol as app.InstanceLock."""
    def __init__(self, root, relative=SERVICE_LOCK):
        self.root = plain_path(root)
        if relative not in (SERVICE_LOCK, OPERATIONS_LOCK):
            raise ValueError('Ukendt enrollmentlås.')
        self.path = self.root / relative
        self.stream = None

    def acquire(self, blocking=False):
        if self.stream is not None:
            raise RuntimeError('Enrollmentlåsen er allerede erhvervet.')
        assert_not_restored(self.root)
        plain_path(self.path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.stream = self.path.open('a+b')
        try:
            if os.fstat(self.stream.fileno()).st_size == 0:
                self.stream.write(b'1')
                self.stream.flush()
            self.stream.seek(0)
            if os.name == 'nt':
                import msvcrt
                mode = msvcrt.LK_LOCK if blocking else msvcrt.LK_NBLCK
                msvcrt.locking(self.stream.fileno(), mode, 1)
            else:
                import fcntl
                fcntl.flock(self.stream.fileno(), fcntl.LOCK_EX if blocking else fcntl.LOCK_EX | fcntl.LOCK_NB)
            assert_not_restored(self.root)
        except BaseException as error:
            self.stream.close()
            self.stream = None
            if isinstance(error, OSError):
                raise RuntimeError('Enrollmenttjenesten er allerede i brug eller under offline vedligeholdelse.') from None
            raise
        return self

    def close(self):
        if self.stream is not None:
            self.stream.close()
            self.stream = None

    def __enter__(self):
        return self.acquire()

    def __exit__(self, *args):
        self.close()


def write_service_protocol(root):
    assert_not_restored(root)
    target = plain_path(Path(root) / SERVICE_PROTOCOL)
    target.parent.mkdir(parents=True, exist_ok=True)
    expected = {'protocol': 1, 'role': 'enrollment'}
    if target.exists():
        try:
            value = json.loads(target.read_text(encoding='utf-8'))
        except (OSError, UnicodeError, ValueError):
            value = None
        if (type(value) is dict and set(value) == set(expected) and value == expected
                and type(value['protocol']) is int):
            return
    write_json(target, expected)


@contextmanager
def lock_registry(root):
    # Operations use a separate lock so CLI administration remains available
    # while the enrollment server holds its lifetime lock.
    assert_not_restored(root)
    with _thread_lock:
        with EnrollmentInstanceLock(root, OPERATIONS_LOCK):
            assert_not_restored(root)
            with plain_path(root / 'security/enheder.lock').open('a+b') as stream:
                if os.fstat(stream.fileno()).st_size == 0:
                    stream.write(b'0')
                    stream.flush()
                stream.seek(0)
                try:
                    if os.name == 'nt':
                        import msvcrt
                        msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                    else:
                        import fcntl
                        fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                except OSError:
                    raise RuntimeError('Enhedsregisteret er optaget. Prøv igen.') from None
                try:
                    _recover_revoke_locked(root)
                    yield
                finally:
                    stream.seek(0)
                    if os.name == 'nt':
                        msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
                    else:
                        fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


def brand_colours(data):
    """Both valid private colours, or {} (single/invalid values are ignored)."""
    if not isinstance(data, dict):
        return {}
    values = [data.get(key) for key in COLOUR_KEYS]
    if all(isinstance(value, str) and COLOUR.fullmatch(value) for value in values):
        return dict(zip(COLOUR_KEYS, values))
    return {}


def white_contrast(colour):
    """WCAG 2 contrast ratio of white text on a #rrggbb colour."""
    channels = []
    for index in (1, 3, 5):
        value = int(colour[index:index + 2], 16) / 255
        channels.append(value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4)
    luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
    return 1.05 / (luminance + 0.05)


def validate_brand_colours(value):
    """Strict check where colours are set: both or neither, hex and contrast."""
    if not isinstance(value, dict) or set(value) - set(COLOUR_KEYS):
        raise ValueError('Skolefarverne skal være et JSON-objekt med kun brand og brand_dark.')
    present = [key in value for key in COLOUR_KEYS]
    if not any(present):
        return {}
    if not all(present):
        raise ValueError('Angiv både hovedfarven (brand) og den mørke farve (brand_dark), eller ingen af dem.')
    for key in COLOUR_KEYS:
        colour = value[key]
        if not isinstance(colour, str) or not COLOUR.fullmatch(colour):
            raise ValueError(f'{COLOUR_LABELS[key]} ({key}) skal skrives som # og seks tegn, fx #1f5a8c.')
        if white_contrast(colour) < MIN_WHITE_CONTRAST:
            ratio = f'{white_contrast(colour):.2f}'.replace('.', ',')
            raise ValueError(f'{COLOUR_LABELS[key]} ({key}) er for lys: kontrasten til hvid er {ratio}:1, '
                             'men skal være mindst 5,3:1, så tekst kan læses. Vælg en mørkere farve.')
    if white_contrast(value['brand_dark']) < white_contrast(value['brand']):
        raise ValueError('Den mørke farve (brand_dark) skal være mørkere end hovedfarven (brand).')
    return {key: value[key] for key in COLOUR_KEYS}


def set_brand_colours(root, value):
    """Set (or clear with {}) the private colours; every other field is preserved."""
    colours = validate_brand_colours(value)
    school(root)
    path = root / 'school.json'
    data = read_json(path)
    updated = {key: item for key, item in data.items() if key not in COLOUR_KEYS}
    updated.update(colours)
    if updated != data:
        # Atomic replace; on Windows the caller re-applies the profile ACL.
        write_json(path, updated)
    return colours


def school(root):
    data = read_json(root / 'school.json')
    if not isinstance(data, dict) or data.get('schemaVersion') != 1:
        raise ValueError('Skoleopsætningen mangler.')
    address = ipaddress.IPv4Address(data['server'])
    subnet = ipaddress.IPv4Network(data['student_subnet'], strict=True)
    if address.is_loopback or address.is_unspecified or address.is_multicast:
        raise ValueError('Vælg styreenhedens netværksadresse.')
    if subnet.prefixlen < 8 or subnet.is_multicast or subnet.is_loopback:
        raise ValueError('Vælg et afgrænset IPv4-elevnetværk.')
    if data.get('role') not in ('vm', 'makerspace') or data.get('theme') not in ('red', 'yellow', 'green'):
        raise ValueError('Vælg rolle og rød, gul eller grøn.')
    title = data.get('school_name', '')
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 80 or any(ord(c) < 32 for c in title):
        raise ValueError('Skolenavnet skal være 1–80 tegn.')
    host_key(data['admin_public_key'])
    return data


def connection(root):
    data = school(root)
    return {'schemaVersion': 1, 'kind': 'elevhub-school-connection',
            'school_name': data['school_name'], 'theme': data['theme'], **brand_colours(data),
            'server': data['server'], 'enrollment_port': 8774,
            'caCertificatePem': (root / 'security/ca.crt').read_text(encoding='ascii'),
            'admin_public_key': host_key(data['admin_public_key'])}


def issue_ticket(root, computer, now=None):
    try:
        name(computer)
    except ValueError as error:
        raise TicketError('invalid_computer_name', str(error)) from None
    school(root)
    now = time.time() if now is None else now
    with lock_registry(root):
        registry = read_json(root / 'security/enheder.json')
        if computer in registry['enheder']:
            raise TicketError('computer_already_enrolled',
                              'Computeren er allerede tilmeldt. Fjern den gamle tilmelding før geninstallation.')
        if len(registry['enheder']) >= 256:
            raise TicketError('enrollment_register_full', 'Skolen har allerede 256 enheder.')
        state_path = root / 'security/enrollment.json'
        state = read_json(state_path, {'tickets': {}})
        # A fresh ticket revokes previous unclaimed codes for this name.
        state['tickets'] = {key: value for key, value in state['tickets'].items()
                            if value['expires'] > now and value['computer'] != computer}
        if len(state['tickets']) >= 256:
            raise TicketError('enrollment_codes_full', 'For mange aktive tilmeldingskoder.')
        code = base64.b32encode(secrets.token_bytes(8)).decode('ascii')[:12]
        digest = hashlib.sha256(code.encode('ascii')).hexdigest()
        state['tickets'][digest] = {'computer': computer, 'expires': now + TTL}
        write_json(state_path, state)
    return '-'.join(code[i:i + 4] for i in range(0, 12, 4))


def redeem(root, request, source, now=None):
    cfg = school(root)
    now = time.time() if now is None else now
    if ipaddress.IPv4Address(source) not in ipaddress.IPv4Network(cfg['student_subnet']):
        raise ValueError('Computeren er ikke på det valgte elevnetværk.')
    if not isinstance(request, dict):
        raise ValueError('Ugyldig tilmelding.')
    computer = name(request.get('computer'))
    key = host_key(request.get('ssh_host_key'))
    nonce = request.get('installation_id', '')
    code = str(request.get('code', '')).replace('-', '').replace(' ', '').upper()
    if not CODE.fullmatch(code) or not isinstance(nonce, str) or not NONCE.fullmatch(nonce):
        raise ValueError('Ugyldig tilmeldingskode.')
    digest = hashlib.sha256(code.encode('ascii')).hexdigest()
    with lock_registry(root):
        state_path = root / 'security/enrollment.json'
        state = read_json(state_path, {'tickets': {}})
        ticket = state['tickets'].get(digest)
        if not ticket or ticket['expires'] <= now or ticket['computer'] != computer:
            raise ValueError('Koden er ugyldig eller udløbet, eller computernavnet er forkert.')
        registry_path = root / 'security/enheder.json'
        registry = read_json(registry_path)
        if 'installation_id' in ticket:
            if ticket['installation_id'] != nonce or ticket['ssh_host_key'] != key:
                raise ValueError('Koden er allerede brugt på en anden installation.')
        else:
            if computer in registry['enheder'] or len(registry['enheder']) >= 256:
                raise ValueError('Computernavnet er optaget, eller registeret er fuldt.')
            ticket.update(installation_id=nonce, ssh_host_key=key,
                          token=secrets.token_urlsafe(32), ui_token=secrets.token_urlsafe(32))
            # Journal first: the exact client may retry after power loss/HTTP loss.
            write_json(state_path, state)
        entry = {'token_sha256': hashlib.sha256(ticket['token'].encode('ascii')).hexdigest(),
                 'ui_token_sha256': hashlib.sha256(ticket['ui_token'].encode('ascii')).hexdigest()}
        existing = registry['enheder'].get(computer)
        if existing is not None and existing != entry:
            raise ValueError('Enhedens registrering er ændret. Opret en ny tilmelding lokalt.')
        # Keep the legacy two-hash registry schema compatible with rotation tools.
        pins_path = root / 'security/ssh-pins.json'
        pins = read_json(pins_path, {})
        if existing is not None and computer in pins and pins[computer] != key:
            raise ValueError('Computerens registrerede SSH-identitet er ændret.')
        pins[computer] = key
        write_json(pins_path, pins)
        registry['enheder'][computer] = entry
        write_json(registry_path, registry)
        return {'schemaVersion': 1, 'settings': {'computer': computer,
                'server': cfg['server'], 'school_name': cfg['school_name'], 'theme': cfg['theme'],
                **brand_colours(cfg), 'admin_sources': [cfg['server']]},
                'device': {'computer': computer, 'token': ticket['token'], 'ui_token': ticket['ui_token']},
                'caCertificatePem': connection(root)['caCertificatePem'],
                'admin_public_key': host_key(cfg['admin_public_key'])}


def revoke_device(root, computer, *, expected_identity=None):
    """Explicit local admin action; never deletes the pupil's projects or queues."""
    registered_name(computer)
    school(root)
    with lock_registry(root):
        # Commit the intended end state before touching any of the three files.
        # If a later write or process restart interrupts the sequence, the next
        # locked operation repeats the journal idempotently.
        # Validate all current source files before publishing the minimal intent.
        _state,registry,_pins=_revoke_sources(root)
        identity = _registry_token_hash(registry, computer)
        if expected_identity is not None and expected_identity != identity:
            raise TicketError('enrollment_changed', 'Tilmeldingen er ændret.')
        journal = {'schemaVersion': 1, 'operation': 'revoke-device', 'computer': computer,
                   'revoked_token_sha256':identity}
        if len((json.dumps(journal, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')) > MAX_REVOKE_INTENT_BYTES:
            raise ValueError('Tilbagekaldelsesjournalen er for stor.')
        journal_path = plain_path(root / REVOKE_JOURNAL)
        write_json(journal_path, journal)
        _recover_revoke_locked(root)


class Handler(BaseHTTPRequestHandler):
    server_version = 'ElevhubEnrollment'
    request_seconds = None

    def log_message(self, *args):
        pass  # Never log a ticket, token, pupil address or request body.

    def setup(self):
        seconds = REQUEST_SECONDS if self.request_seconds is None else self.request_seconds
        self.request.settimeout(seconds)
        super().setup()
        # A socket inactivity timeout alone lets a trickle of header/body
        # bytes keep a handler alive indefinitely, blocking offline shutdown.
        def expire():
            try:
                self.request.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        self.deadline = threading.Timer(seconds, expire)
        self.deadline.daemon = True
        self.deadline.start()

    def finish(self):
        try:
            super().finish()
        finally:
            self.deadline.cancel()

    def respond(self, status, value):
        payload = json.dumps(value, ensure_ascii=False).encode('utf-8')
        try:
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(payload)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Connection', 'close')
            self.end_headers()
            self.wfile.write(payload)
        except OSError:
            # The deadline or client can close the socket after redemption.
            # The journal still permits that same client to retry safely.
            self.close_connection = True

    def do_POST(self):
        if self.path != '/enroll':
            return self.respond(404, {'error': 'Ukendt adresse.'})
        if not self.server.allow_attempt(self.client_address[0]):
            return self.respond(429, {'error': 'Vent et minut før næste forsøg.'})
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 1 <= size <= 4096 or self.headers.get('Transfer-Encoding'):
                return self.respond(400, {'error': 'Ugyldig forespørgsel.'})
            request = json.loads(self.rfile.read(size))
            result = redeem(self.server.data_root, request, self.client_address[0])
        except (ValueError, TypeError, KeyError):
            return self.respond(403, {'error': 'Tilmelding afvist. Kontrollér netværk, computernavn og kode.'})
        except (OSError, RuntimeError):
            return self.respond(503, {'error': 'Serveren kunne ikke gemme tilmeldingen. Prøv igen.'})
        self.respond(200, result)


class EnrollmentServer(ThreadingHTTPServer):
    daemon_threads = False
    block_on_close = True
    request_queue_size = 16

    def __init__(self, root):
        root = plain_path(root)
        assert_not_restored(root)
        self.service_lock = EnrollmentInstanceLock(root).acquire()
        self.data_root = root
        self.attempts = {}
        self.attempt_lock = threading.Lock()
        try:
            with EnrollmentInstanceLock(root, OPERATIONS_LOCK):
                write_service_protocol(root)
            self.network = ipaddress.IPv4Network(school(root)['student_subnet'])
            self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            self.context.minimum_version = ssl.TLSVersion.TLSv1_2
            self.context.load_cert_chain(root / 'security/server.crt', root / 'security/server.key')
            super().__init__((school(root)['server'], 8774), Handler)
        except BaseException:
            # TCPServer closes a failed bind itself. TLS is loaded before a
            # socket is created, so it cannot leak a port on certificate error.
            self.service_lock.close()
            raise

    def server_close(self):
        super().server_close()  # Join request writers before releasing lock.
        self.service_lock.close()

    def get_request(self):
        sock, address = super().get_request()
        sock.settimeout(5)
        try:
            if ipaddress.IPv4Address(address[0]) not in self.network:
                raise OSError('Elevnetværk kræves.')
            return self.context.wrap_socket(sock, server_side=True), address
        except (OSError, ValueError):
            sock.close()
            raise

    def allow_attempt(self, source):
        now = time.monotonic()
        with self.attempt_lock:
            self.attempts = {ip: entry for ip, entry in self.attempts.items() if now - entry[0] < 60}
            start, count = self.attempts.get(source, (now, 0))
            if count >= 10 or (source not in self.attempts and len(self.attempts) >= 1024):
                return False
            self.attempts[source] = (start, count + 1)
            return True


class PanelEnrollmentHandler(Handler):
    request_seconds = 22

    def do_POST(self):
        if self.path not in ('/code', '/revoke', '/connection', '/check', '/devices') and self.path not in SHELL_FIELDS:
            return self.respond(404, {'error': 'unknown_enrollment_action'})
        auth = self.headers.get_all('Authorization', [])
        expected = b'Bearer ' + self.server.token.encode('ascii')
        if len(auth) != 1 or not hmac.compare_digest(auth[0].encode('latin-1'), expected):
            return self.respond(403, {'error': 'enrollment_unavailable'})
        sizes = self.headers.get_all('Content-Length', [])
        limit = 6144 if self.path in SHELL_FIELDS else 256
        if (len(sizes) != 1 or re.fullmatch(r'[1-9][0-9]{0,3}', sizes[0]) is None
                or int(sizes[0]) > limit or self.headers.get('Transfer-Encoding') is not None
                or self.headers.get_content_type() != 'application/json'):
            return self.respond(400, {'error': 'invalid_enrollment_request'})
        try:
            request = json.loads(self.rfile.read(int(sizes[0])))
        except (ValueError, RecursionError):
            return self.respond(400, {'error': 'invalid_enrollment_request'})
        fields = SHELL_FIELDS.get(self.path, {'/code': {'computer'},
                    '/revoke': {'computer', 'confirmation', 'version'}}.get(self.path, set()))
        if not isinstance(request, dict) or set(request) != fields:
            return self.respond(400, {'error': 'invalid_enrollment_request'})
        if self.path in SHELL_FIELDS:
            return self.shell_action(request)
        mutation = self.path in ('/code', '/revoke')
        if mutation and not self.server.mutation.acquire(blocking=False):
            return self.respond(409, {'error': 'enrollment_busy'})
        try:
            value = self.action(request)
        except TicketError as error:
            invalid = error.code in ('invalid_computer_name', 'enrollment_confirmation_mismatch')
            return self.respond(400 if invalid else 409, {'error': error.code})
        except (OSError, RuntimeError, ValueError, KeyError, TypeError, sqlite3.Error):
            return self.respond(503, {'error': 'enrollment_unavailable'})
        finally:
            if mutation:
                self.server.mutation.release()
        self.respond(200, value)

    def action(self, request):
        root = self.server.data_root
        if self.path == '/connection':
            return connection(root)
        if self.path == '/check':
            check_school(root)
            return {'ready': True}
        if self.path == '/devices':
            registry = read_json(root / 'security/enheder.json')
            devices = sorted(registry['enheder'])
            return {'devices': [{'computer': registered_name(computer),
                                 'version': self.version(computer, _registry_token_hash(registry, computer))}
                                for computer in devices]}
        computer = request['computer']
        if self.path == '/code':
            return {'computer': computer, 'code': issue_ticket(root, computer), 'expires_in': TTL}
        registered_name(computer)
        if request['confirmation'] != computer:
            raise TicketError('enrollment_confirmation_mismatch', 'Bekræft det præcise computernavn.')
        provided = request['version']
        registry = read_json(root / 'security/enheder.json')
        identity = _registry_token_hash(registry, computer)
        if (identity is None or not isinstance(provided, str) or re.fullmatch(r'[0-9a-f]{64}', provided) is None
                or not hmac.compare_digest(self.version(computer, identity), provided)):
            raise TicketError('enrollment_changed', 'Tilmeldingen er ændret.')
        revoke_device(root, computer, expected_identity=identity)
        return {'computer': computer}

    def version(self, computer, identity):
        return hmac.digest(self.server.token.encode('ascii'), f'{computer}:{identity}'.encode('ascii'), 'sha256').hex()

    def shell_action(self, request):
        owner = request['owner']
        if self.path == '/ssh/open':
            try:
                command = ssh_command(self.server.data_root, request['computer'])
            except (OSError, ValueError, RuntimeError, TypeError, KeyError):
                return self.respond(409, {'error': 'shell_device_unavailable'})
        try:
            module, shells = self.server.open_shells()
        except (OSError, RuntimeError, ImportError):
            return self.respond(503, {'error': 'shell_unavailable'})
        try:
            if self.path == '/ssh/open':
                return self.respond(200, {'session': shells.open(owner, command)})
            session = request['session']
            if self.path == '/ssh/poll':
                return self.respond(200, shells.poll(owner, session, request['offset']))
            if self.path == '/ssh/write':
                shells.write(owner, session, base64.b64decode(request['data'], validate=True))
            else:
                shells.close(owner, session)
            return self.respond(200, {'ok': True})
        except module.ShellSessionError as error:
            return self.respond(error.status, {'error': error.code})
        except (ValueError, TypeError):
            return self.respond(400, {'error': 'shell_invalid_request'})


class PanelEnrollmentServer(ThreadingHTTPServer):
    """Loopback broker for the teacher process, owned by the enrollment task."""
    daemon_threads = False
    block_on_close = True

    def __init__(self, root, context):
        self.data_root = plain_path(root)
        self.token = secrets.token_urlsafe(32)
        self.mutation = threading.Lock()
        self.shell_lock = threading.Lock()
        self.shells = None
        self.session = self.data_root / ADMIN_SESSION
        self.context = context
        self.published = False
        super().__init__(('127.0.0.1', 0), PanelEnrollmentHandler)
        try:
            write_json(self.session, {'port': self.server_port, 'token': self.token})
            self.published = True
        except BaseException:
            self.server_close()
            raise

    def get_request(self):
        sock, address = super().get_request()
        sock.settimeout(3)
        try:
            return self.context.wrap_socket(sock, server_side=True), address
        except OSError:
            sock.close()
            raise

    def server_close(self):
        super().server_close()
        if self.shells is not None:
            self.shells[1].close_all()
        if self.published:
            self.session.unlink(missing_ok=True)
            self.published = False

    def open_shells(self):
        with self.shell_lock:
            if self.shells is None:
                path = Path(__file__).with_name('enrollment_ssh.py')
                spec = importlib.util.spec_from_file_location('_elevhub_enrollment_ssh', path)
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                self.shells = module, module.ShellSessions()
            return self.shells


def ssh_command(root, computer, now=None):
    with lock_registry(root):
        return _ssh_command_locked(root, computer, now)


def _ssh_command_locked(root, computer, now):
    assert_not_restored(root)
    registered_name(computer)
    cfg = school(root)
    registered = read_json(root / 'security/enheder.json')['enheder'].get(computer)
    if not registered:
        raise ValueError('Computeren er ikke tilmeldt denne skole.')
    status = read_json(root / 'hub/computere.json', {}).get(computer, {})
    now = time.time() if now is None else now
    seen = status.get('sidst_set', 0)
    if not isinstance(seen, (int, float)) or not 0 <= now - seen < 900:
        raise ValueError('Computeren er ikke set inden for de seneste 15 minutter.')
    address = ipaddress.IPv4Address(status.get('ip', '0.0.0.0'))
    if address not in ipaddress.IPv4Network(cfg['student_subnet']):
        raise ValueError('Computeren er uden for det valgte elevnetværk.')
    pin = host_key(read_json(root / 'security/ssh-pins.json', {}).get(computer))
    if host_key(status.get('ssh_host_key')) != pin:
        raise ValueError('Computerens SSH-identitet er ændret. Forbindelsen afvises.')
    # One file per device prevents parallel SSH launches replacing each other's pins.
    known = root / ('admin-ssh/known_hosts-' + computer)
    plain_path(known)
    pending = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', encoding='ascii', dir=known.parent,
                                         prefix='.known-hosts-', suffix='.tmp', delete=False) as stream:
            pending = Path(stream.name)
            stream.write(computer + ' ' + pin + '\n')
            stream.flush()
            os.fsync(stream.fileno())
        plain_path(known)
        os.replace(pending, known)
        pending = None
    finally:
        if pending is not None:
            pending.unlink(missing_ok=True)
    return ['ssh', '-i', str(root / 'admin-ssh/id_ed25519'), '-o', 'IdentitiesOnly=yes',
            '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=' + str(known),
            '-o', 'HostKeyAlias=' + computer, '-o', 'ConnectTimeout=10', 'elevhub@' + str(address)]


def check_school(root):
    school(root)
    ssl.create_default_context(cafile=str(root / 'security/ca.crt'))


def main():
    parser = argparse.ArgumentParser(description='Skolens tilmelding og SSH-administration')
    parser.add_argument('action', choices=('serve', 'ticket', 'connection', 'ssh', 'check', 'revoke', 'colours'))
    parser.add_argument('--data-root', type=Path, required=True)
    parser.add_argument('--name')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--confirm-name')
    parser.add_argument('--colours-file', type=Path,
                        help='Privat JSON-fil med {"brand": "#rrggbb", "brand_dark": "#rrggbb"}')
    parser.add_argument('--clear', action='store_true', help='Fjern skolefarverne og brug temaets farver')
    args = parser.parse_args()
    assert_not_restored(args.data_root)
    root = plain_path(args.data_root).resolve()
    school(root)
    if args.action == 'serve':
        with EnrollmentServer(root) as server:
            try:
                panel = PanelEnrollmentServer(root, server.context)
            except (OSError, ValueError):
                print('Tilmelding kører. Administration fra lærerpanelet kunne ikke startes.', file=sys.stderr)
                server.serve_forever()
                return 0
            with panel:
                thread = threading.Thread(target=panel.serve_forever, daemon=True)
                thread.start()
                try:
                    server.serve_forever()
                finally:
                    panel.shutdown()
                    thread.join()
    elif args.action == 'ticket':
        print('Computernavn: ' + name(args.name))
        print('Engangskode (30 minutter): ' + issue_ticket(root, args.name))
    elif args.action == 'connection':
        if not args.output or args.output.exists():
            raise ValueError('Vælg en ny fil til skolens offentlige forbindelse.')
        write_json(args.output, connection(root))
    elif args.action == 'ssh':
        return subprocess.call(ssh_command(root, args.name))
    elif args.action == 'revoke':
        if not args.name or args.confirm_name != args.name:
            raise ValueError('Bekræft det præcise computernavn med --confirm-name.')
        revoke_device(root, args.name)
        print('Tilmeldingen er fjernet. Opret en ny kode til geninstallation. Elevfiler og køer er bevaret.')
    elif args.action == 'colours':
        if bool(args.colours_file) == bool(args.clear):
            raise ValueError('Vælg enten en skolefarvefil eller --clear.')
        if args.clear:
            set_brand_colours(root, {})
            print('Skolefarverne er fjernet. Temaets farver bruges igen.')
        else:
            try:
                value = read_json(plain_path(args.colours_file))
            except (OSError, ValueError):
                raise ValueError('Skolefarvefilen kunne ikke læses som JSON.') from None
            if not value:
                raise ValueError('Skolefarvefilen er tom. Vælg Fjern i skolemenuen for at fjerne farverne.')
            if isinstance(value, dict):
                # Colour pickers give upper-case hex; accept it where colours are set.
                value = {key: item.strip().lower() if isinstance(item, str) else item for key, item in value.items()}
            colours = set_brand_colours(root, value)
            print(f"Skolefarverne er gemt: hovedfarve {colours['brand']}, mørk farve {colours['brand_dark']}.")
        print('Serverens sider bruger farverne ved næste indlæsning. Elevcomputere, som allerede er '
              'tilmeldt, beholder deres farver, til de tilmeldes igen.')
    elif args.action == 'check':
        check_school(root)
        print('Skoleopsætning og CA kan læses.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
