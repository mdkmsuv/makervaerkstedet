"""Single-purpose print plate interface on the school's designated IoT network."""
import ipaddress
import json
import re
import ssl

from makerspace_store import Conflict


def plate_network(folder):
    """The review is part of this panel. Ignore legacy laererside overrides."""
    path = folder / 'pladenet.json'
    try:
        if path.is_symlink() or path.stat().st_size > 256:
            return None
        config = json.loads(path.read_text(encoding='utf-8-sig'))
        network = ipaddress.ip_network(config['cidr'])
        if network.prefixlen >= (8 if network.version == 4 else 32):
            return network
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def allowed_peer(address, network):
    return network is not None and ipaddress.ip_address(address) in network


def _valid_id(value):
    return isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,79}', value) is not None


def _valid_token(value):
    return isinstance(value, str) and re.fullmatch(r'[a-f0-9]{32}', value) is not None


def _public_plates(rows):
    if not isinstance(rows, list):
        raise OSError('Ugyldig pladeliste.')
    plates, seen = {}, set()
    for row in rows:
        if not isinstance(row, dict) or not _valid_id(row.get('id')):
            continue
        printer_id = row['id']
        # A duplicate makes even the first token ambiguous, regardless of row order.
        duplicate = printer_id in seen
        seen.add(printer_id)
        if printer_id in plates:
            plates[printer_id].update(status='unknown', token='')
            continue
        name = row.get('name')
        if not isinstance(name, str) or not name.strip() or not name.isprintable():
            continue
        status, token = row.get('status'), row.get('token')
        waiting = status == 'waiting' and _valid_token(token)
        read_only = status in ('clear', 'blocked', 'offline', 'printing', 'preparing', 'starting') and token == ''
        if duplicate or not (waiting or read_only):
            status = 'unknown'
            token = ''
        plates[printer_id] = {'id': printer_id, 'name': name, 'status': status, 'token': token}
    if rows and not plates:
        raise OSError('Ingen gyldige pladeoplysninger.')
    return list(plates.values())


def plate_request(printers, body):
    if body is None:
        return {'plates': _public_plates(printers.plates()['plates'])}
    if set(body) != {'id', 'token'} or not _valid_id(body['id']) or not _valid_token(body['token']):
        raise ValueError('Vælg en aktuel printplade.')
    if printers.plates(body).get('ok') is not True:
        raise OSError('Kvitteringen kunne ikke bekræftes.')
    return {'ok': True}


def handle(handler, path, body=None):
    if path not in ('/ryd-plade', '/api/printplader'):
        return False
    network = plate_network(handler.server.tilstand.mappe)
    if (not isinstance(handler.connection, ssl.SSLSocket)
            or not allowed_peer(handler.client_address[0], network)):
        message = 'Forbind enheden til værkstedets IoT-netværk for at åbne printpladerne.'
        if path == '/ryd-plade':
            handler.fil('print-plates.html', status=403)
        else:
            handler.svar(403, {'error': message})
    elif path == '/ryd-plade' and body is None:
        handler.fil('print-plates.html')
    elif path != '/api/printplader':
        handler.svar(405, {'error': 'Brug pladesidens knap.'})
    elif body is not None and (handler.headers.get('Origin') != 'https://' + handler.headers.get('Host', '')
                               or handler.headers.get('Sec-Fetch-Site') == 'cross-site'):
        handler.svar(403, {'error': 'Brug pladesidens egen knap.'})
    else:
        try:
            result = plate_request(handler.server.makerspace.printers, body)
            handler.svar(200, result)
        except Conflict:
            handler.svar(409, {'error': 'Pladens status er ændret. Kontrollér printeren igen.'})
        except ValueError:
            handler.svar(400, {'error': 'Vælg en aktuel printplade.'})
        except (OSError, KeyError, TypeError):
            handler.svar(503, {'error': 'Printertjenesten svarer ikke. Prøv igen om lidt.'})
    return True
