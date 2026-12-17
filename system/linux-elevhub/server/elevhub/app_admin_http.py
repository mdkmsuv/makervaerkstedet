"""Bounded teacher administration and native app/profile routes."""
import hashlib
import http.client
import json
import os
import re
import sqlite3
import ssl
from urllib.parse import urlsplit

from app_admin import AppAdmin
from school_profile_admin import SchoolProfileAdmin, SchoolProfileError
from simple_updates import UpdateError

PROFILE_LIMIT = 3 * 1024**2
APP_LIMIT = 128 * 1024
PROFILE = '/api/admin/school-profile'
ENROLLMENT = '/api/admin/enrollment/'
ENROLLMENT_METHODS = {'code': 'POST', 'revoke': 'POST', 'connection': 'GET', 'check': 'GET', 'devices': 'GET'}
SHELL_ACTIONS = ('ssh/open', 'ssh/poll', 'ssh/write', 'ssh/close')
SHELL_ERRORS = {400: ('shell_invalid_request',), 404: ('shell_not_found',),
                409: ('shell_device_unavailable', 'shell_already_open', 'shell_closed'),
                429: ('shell_limit_reached', 'shell_input_busy'), 503: ('shell_unavailable',)}
TEACHER = frozenset(('/api/admin/apps', '/api/admin/apps/order', '/api/admin/apps/defaults', PROFILE))


def handle(handler, path, length=0):
    if path.startswith(ENROLLMENT) and hasattr(handler, 'logget_ind'):
        return _school_enrollment(handler, path[len(ENROLLMENT):], length)
    raw = urlsplit(handler.path).path
    catalog = re.fullmatch(r'/apt/apps/catalog/([a-f0-9]{64})\.(json|minisig)', raw)
    migration = raw.startswith('/api/device/migration')
    school_device = path == '/api/device/school-profile' or raw.startswith('/api/device/school-profile/assets/')
    if path not in TEACHER and path != '/api/device/apps' and not raw.startswith('/apt/apps/catalog/') and not school_device and not migration:
        return False
    try:
        profile = path == PROFILE or school_device
        service = getattr(handler.server, 'simple_updates', None)
        if not profile and service is None:
            raise UpdateError('simple_updates_unavailable', 503)
        if migration:
            if handler.command!='GET':raise UpdateError('method_not_allowed',405)
            if handler.headers.get('Origin') is not None or not hasattr(handler,'enhed'):
                raise UpdateError('native_device_required',403)
            device=handler.enhed('root')
            if device is None:return True
            match=re.fullmatch(r'/api/device/migration/([a-f0-9]{64})/([1-9][0-9]{0,18})',raw)
            if match is None or urlsplit(handler.path).query:raise UpdateError('migration_not_found',404)
            handler.svar(200,service.migration(device,match[1],int(match[2])))
            return True
        if profile:
            admin = getattr(handler.server, 'school_profile_admin', None)
            if admin is None:
                admin = handler.server.school_profile_admin = SchoolProfileAdmin(handler.server.tilstand.mappe)
        else:
            admin = getattr(service, 'app_admin', None)
            if admin is None:
                admin = service.app_admin = AppAdmin(service)
        if school_device:
            if handler.command not in ('GET', 'HEAD'):
                raise UpdateError('method_not_allowed', 405)
            if handler.headers.get('Origin') is not None or not hasattr(handler, 'enhed'):
                raise UpdateError('native_device_required', 403)
            if handler.enhed('root') is None:
                return True
            if path == '/api/device/school-profile':
                handler.svar(200, admin.distribution())
            else:
                match = re.fullmatch(r'/api/device/school-profile/assets/([a-f0-9]{64})(\.(?:png|ttf|css))', raw)
                if match is None:
                    raise UpdateError('profile_asset_not_found', 404)
                handler.svar(200, admin.distributed_asset(*match.groups()), 'application/octet-stream')
            return True
        if raw.startswith('/apt/apps/catalog/'):
            if catalog is None:
                raise UpdateError('invalid_app_catalog_path', 404)
            if handler.command not in ('GET', 'HEAD'):
                raise UpdateError('method_not_allowed', 405)
            file = admin.catalog_file(*catalog.groups())
            with file.open('rb') as stream:
                handler.send_response(200)
                handler.send_header('Content-Type', 'application/octet-stream')
                handler.send_header('Content-Length', str(os.fstat(stream.fileno()).st_size))
                handler.send_header('X-Content-Type-Options', 'nosniff')
                handler.end_headers()
                if handler.command == 'GET':
                    while chunk := stream.read(64 * 1024):
                        handler.wfile.write(chunk)
            return True
        if path in TEACHER:
            if not hasattr(handler, 'logget_ind') or not handler.logget_ind():
                raise UpdateError('teacher_login_required', 401)
            if handler.command in ('GET', 'HEAD'):
                if path.endswith(('/order', '/defaults')):
                    raise UpdateError('method_not_allowed', 405)
                response = admin.overview()
            elif handler.command == 'POST':
                _teacher_origin(handler)
                if path == '/api/admin/apps':
                    raise UpdateError('method_not_allowed', 405)
                body = _body(handler, length, PROFILE_LIMIT if profile else APP_LIMIT)
                response = admin.save(body) if profile else admin.defaults(body) if path.endswith('/defaults') else admin.order(body)
            else:
                raise UpdateError('method_not_allowed', 405)
        else:
            if handler.command != 'POST':
                raise UpdateError('method_not_allowed', 405)
            if handler.headers.get('Origin') is not None or not hasattr(handler, 'enhed'):
                raise UpdateError('native_device_required', 403)
            device = handler.enhed('root')
            if device is None:
                return True
            response = admin.poll(device, _body(handler, length, APP_LIMIT))
        handler.svar(200, response)
    except (UpdateError, SchoolProfileError) as error:
        handler.close_connection = True
        handler.svar(error.status, {'error': error.code})
    except (ValueError, TypeError, KeyError, OverflowError):
        handler.close_connection = True
        handler.svar(400, {'error': 'invalid_app_request'})
    except (OSError, sqlite3.Error):
        handler.close_connection = True
        handler.svar(503, {'error': 'app_administration_unavailable'})
    return True


def _teacher_origin(handler):
    origins, hosts = handler.headers.get_all('Origin', []), handler.headers.get_all('Host', [])
    scheme = 'https://' if isinstance(handler.connection, ssl.SSLSocket) else 'http://'
    if len(origins) != 1 or len(hosts) != 1 or origins[0] != scheme + hosts[0]:
        raise UpdateError('teacher_origin_required', 403)


def _school_enrollment(handler, action, length):
    try:
        if not handler.logget_ind():
            raise UpdateError('teacher_login_required', 401)
        method = 'POST' if action in SHELL_ACTIONS else ENROLLMENT_METHODS.get(action)
        if method is None:
            raise UpdateError('unknown_enrollment_action', 404)
        if handler.command != method and (handler.command, method) != ('HEAD', 'GET'):
            raise UpdateError('method_not_allowed', 405)
        body = {}
        if method == 'POST':
            _teacher_origin(handler)
            body = _body(handler, length, 6000 if action in SHELL_ACTIONS else 256)
            if action in SHELL_ACTIONS:
                if 'owner' in body:
                    raise UpdateError('shell_invalid_request')
                body['owner'] = hashlib.sha256(handler.token().encode('ascii')).hexdigest()
        root = getattr(handler.server, 'school_enrollment_root', None)
        if root is None:
            raise UpdateError('enrollment_unavailable', 503)
        status, response = _enrollment_request(root, action, body)
        headers = {'Content-Disposition': 'attachment; filename="school-connection.json"'} if status == 200 and action == 'connection' else None
        handler.svar(status, response, ekstra=headers)
    except UpdateError as error:
        handler.close_connection = True
        handler.svar(error.status, {'error': error.code})
    except (OSError, ValueError, RecursionError, http.client.HTTPException):
        handler.close_connection = True
        handler.svar(503, {'error': 'enrollment_unavailable'})
    return True


def _enrollment_request(root, action, body):
    security = root / 'security'
    with (security / 'enrollment/panel-session.json').open('rb') as stream:
        session = json.loads(stream.read(257))
    if not isinstance(session, dict):
        raise ValueError('invalid enrollment session')
    port, token = session.get('port'), session.get('token')
    if (type(port) is not int or not 1 <= port <= 65535 or not isinstance(token, str)
            or re.fullmatch(r'[a-zA-Z0-9_-]{43}', token) is None):
        raise ValueError('invalid enrollment session')
    tls = ssl.create_default_context(cafile=str(security / 'ca.crt'))
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    timeout = 20 if action in ('code', 'revoke') else 5
    con = http.client.HTTPSConnection('127.0.0.1', port, context=tls, timeout=timeout)
    try:
        con.request('POST', '/' + action, json.dumps(body), {
            'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
        response = con.getresponse()
        raw = response.read(40 * 1024 + 1)
        if len(raw) > 40 * 1024:
            raise ValueError('invalid enrollment response')
        value = json.loads(raw)
    finally:
        con.close()
    if isinstance(value, dict):
        if response.status == 200:
            return 200, value
        if action in SHELL_ACTIONS and set(value) == {'error'} and value['error'] in SHELL_ERRORS.get(response.status, ()):
            return response.status, value
        errors = {400: ('invalid_computer_name', 'enrollment_confirmation_mismatch', 'invalid_enrollment_request'),
                  409: ('computer_already_enrolled', 'enrollment_register_full', 'enrollment_codes_full',
                        'enrollment_changed', 'enrollment_busy')}
        if set(value) == {'error'} and value['error'] in errors.get(response.status, ()):
            return response.status, value
    raise UpdateError('enrollment_unavailable', 503)


def _body(handler, length, limit):
    if handler.headers.get_content_type() != 'application/json':
        raise UpdateError('json_required', 415)
    if type(length) is not int or not 0 < length <= limit:
        raise UpdateError('invalid_app_body_size', 413)
    from release_feed import strict_json
    value = strict_json(handler.laes_krop(length))
    if not isinstance(value, dict):
        raise UpdateError('invalid_app_request')
    return value
