"""Selected teacher tools, served through the panel's authenticated session.

Only the operations below can reach the two preconfigured loopback services.
The browser never receives their credentials or supplies a destination.
"""
import http.client
import json
import re
import socket
import threading
import time
from urllib.parse import parse_qs, urlencode, urlsplit

_PRINT = '/api/makerspace/print-control/'
_LASER = '/api/makerspace/laser-inbox/'
_PRINTER = r'[A-Za-z0-9][A-Za-z0-9_-]{0,79}'
_JOB = r'[a-f0-9]{32}'
_FILE = r'[a-f0-9]{64}'
_READ_PRINT = re.compile(rf'(?:review/{_PRINTER}|receipt/[a-f0-9]{{8}}|issues|jobs/diagnostics/{_JOB}|camera/image/{_PRINTER}/{_JOB}'
                         rf'|library(?:/storage|/{_FILE}/download)?|maintenance|firmware|print-access)')
_WRITE_PRINT = re.compile(rf'(?:release|resolve|camera/capture|library/(?:policy|{_FILE}/(?:reprint|retry|delete))'
                          r'|maintenance/complete|firmware/(?:check|acknowledge)|print-access/settings|printers/discover|demo/finish)')
_READ_LASER = re.compile(rf'(?:jobs|jobs/{_JOB}/(?:preview|download|source))')
_WRITE_LASER = re.compile(rf'jobs/{_JOB}/(?:status|image-mode)')
_JSON = 'application/json'
_BINARY = {'image/jpeg': 3 * 1024**2, 'application/octet-stream': 25 * 1024**2,
           'image/svg+xml': 8 * 1024**2}


def _query(raw, resource):
    if not raw:
        return ''
    keys = {'library': {'page', 'page_size', 'query'},
            'jobs': {'cursor', 'limit', 'status', 'classroom', 'query'}}.get(resource)
    if not keys or len(raw) > 1600:
        raise ValueError('Ugyldige søgefelter.')
    query = parse_qs(raw, keep_blank_values=True, strict_parsing=True, max_num_fields=len(keys))
    if not query.keys() <= keys or any(len(values) != 1 for values in query.values()):
        raise ValueError('Ugyldige søgefelter.')
    return '?' + urlencode(query, doseq=True)


def _request(adapter, path, body, mime, timeout):
    key = adapter._key()
    if not adapter.backend or adapter.backend[0] != '127.0.0.1':
        raise OSError('Tjenesten er ikke konfigureret.')
    headers = {'Authorization': 'Bearer ' + key, 'Accept': mime}
    raw = None
    if body is not None:
        raw = json.dumps(body, ensure_ascii=False, allow_nan=False).encode()
        headers['Content-Type'] = _JSON
    limit = _BINARY.get(mime, 2 * 1024**2)
    connection = http.client.HTTPConnection(*adapter.backend, timeout=timeout)
    deadline = time.monotonic() + timeout
    timer = None
    try:
        connection.request('GET' if raw is None else 'POST', path, raw, headers)
        sock = connection.sock

        def expire():
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        # A drip of headers or data must not hold a teacher request open.
        timer = threading.Timer(max(0, deadline - time.monotonic()), expire)
        timer.daemon = True
        timer.start()
        response = connection.getresponse()
        kind = response.headers.get_content_type()
        if response.status not in (200, 201):
            if response.status in (400, 404, 409) and kind == _JSON:
                message = json.loads(response.read(4096)).get('error')
                if isinstance(message, str) and 0 < len(message) <= 400:
                    return response.status, {'error': message}
            raise OSError('Handlingen kunne ikke bekræftes.')
        if (kind != mime or response.length is None or response.length > limit or response.length <= 0):
            raise OSError('Uventet svar fra tjenesten.')
        size = response.length
        payload = response.read()
        if len(payload) != size or time.monotonic() > deadline:
            raise OSError('Ufuldstændigt svar fra tjenesten.')
        if mime == _JSON:
            payload = json.loads(payload)
            if not isinstance(payload, dict):
                raise OSError('Uventet svar fra tjenesten.')
        return 200, payload
    except (http.client.HTTPException, UnicodeError, json.JSONDecodeError, AttributeError) as error:
        raise OSError('Tjenestens svar kunne ikke bekræftes.') from error
    finally:
        if timer is not None:
            timer.cancel()
        connection.close()


def handle(handler, service, actor, path, body):
    if not path.startswith((_PRINT, _LASER)):
        return False
    printing = path.startswith(_PRINT)
    reading = handler.command in ('GET', 'HEAD')
    resource = path[len(_PRINT if printing else _LASER):]
    read, write = (_READ_PRINT, _WRITE_PRINT) if printing else (_READ_LASER, _WRITE_LASER)
    if not (read if reading else write).fullmatch(resource):
        handler.svar(404, {'error': 'Funktionen findes ikke her.'})
        return True
    service.require(actor, 'makerspace:read' if reading else 'jobs:write'
                    if resource in ('resolve', 'release') or resource.startswith(('jobs/', 'library/'))
                    else 'queues:write')
    try:
        query = _query(urlsplit(handler.path).query, resource)
        if not reading and (query or not isinstance(body, dict)):
            raise ValueError
    except ValueError:
        handler.svar(400, {'error': 'Kontrollér felterne og prøv igen.'})
        return True

    adapter = service.printers if printing else service.laser_admin
    base = '/api/makerspace/' + ('printers' if printing else 'laser') + '/panel/'
    envelope = None if reading else {'actor': actor['id'], 'params': body}
    mime, headers = _JSON, {}
    if resource.startswith('camera/image/'):
        mime = 'image/jpeg'
    elif printing and resource.endswith('/download'):
        mime = 'application/octet-stream'
        headers['Content-Disposition'] = 'attachment; filename="model.stl"'
    elif not printing and reading and resource != 'jobs':
        mime = 'image/svg+xml'
        # Even a direct navigation to a drawing must not run active content.
        headers['Content-Security-Policy'] = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox"
        if not resource.endswith('/preview'):
            headers['Content-Disposition'] = 'attachment; filename="tegning-' + resource.split('/')[1][:8] + '.svg"'
    timeout = 20 if resource in ('firmware/check', 'printers/discover', 'camera/capture') or mime != _JSON else 7
    try:
        status, result = _request(adapter, base + resource + query, envelope, mime, timeout)
    except OSError:
        kind = 'Printertjenesten' if printing else 'Laserkøen'
        message = kind + ' svarer ikke. Hent status igen.' if reading else 'Svaret mangler. Hent status, før du prøver igen.'
        handler.svar(503, {'error': message})
        return True
    if status != 200:
        handler.svar(status, result)
    else:
        if printing and resource in ('release', 'resolve', 'demo/finish'):
            snapshot = getattr(handler.server, 'printer_snapshot', None)
            if snapshot is not None:
                snapshot.invalidate()
        handler.svar(200, result, mime + '; charset=utf-8' if mime == _JSON else mime, headers)
    return True
