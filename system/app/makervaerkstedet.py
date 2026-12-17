"""Navigation only: no machine clients, queue workers or installation actions."""
import json
from pathlib import Path
import re
from urllib.parse import urlsplit


def panel_url(value):
    """Validate the configured teacher address without trusting old print links."""
    name = 'Lærerpanelets adresse'
    if value is None or value == '':
        return ''
    if not isinstance(value, str) or len(value) > 2048 or any(c.isspace() for c in value):
        raise ValueError(f'{name} skal være en HTTP- eller HTTPS-adresse.')
    parsed = urlsplit(value)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password or parsed.fragment or parsed.query:
        raise ValueError(f'{name} må ikke indeholde login, søgeparametre eller fragmenter.')
    parsed.port  # Reject malformed port numbers.
    if any(c in value for c in '<>"\'\\;'):
        raise ValueError(f'{name} indeholder ugyldige tegn.')
    if parsed.path.rstrip('/') in ('/kontrolpanel', '/makerspace'):
        return parsed._replace(path='/').geturl()
    return value


def navigation_settings(web, config_path=None):
    web = Path(web)
    admin = ''
    error = ''
    try:
        path = Path(config_path) if config_path else web.parent / 'makervaerkstedet.json'
        if not config_path and not path.is_file():
            # Installations from before the rename keep working.
            path = web.parent / 'megavaerkstedet.json'
        if path.is_file():
            if path.stat().st_size > 4096:
                raise ValueError('Makerværkstedets indstilling er for stor.')
            config = json.loads(path.read_text(encoding='utf-8-sig'))
            if not isinstance(config, dict):
                raise ValueError('Makerværkstedets indstilling skal være et JSON-objekt.')
            admin = panel_url(config.get('admin_url'))
    except (OSError, ValueError, UnicodeError):
        error = 'Lærerpanelets adresse skal kontrolleres i lasercomputerens opsætning (makervaerkstedet.json).'
    return {'adminUrl': admin, 'error': error}


def render(web, config_path=None):
    """The laser computer's start page: laser, print plates and the teacher panel.

    Server pages open in the same tab, with a link back to the local station.
    Without ``admin_url`` the browser links to the queue server's control panel.
    """
    web = Path(web)
    # Read the installed UI at request time: preserve local laser UI changes.
    laser = web.joinpath('laserstation.html').read_text(encoding='utf-8')
    body = re.search(r'<body\b[^>]*>(.*?)</body\s*>', laser, re.S | re.I)
    if not body:
        raise ValueError('Den eksisterende laserflade kunne ikke indlæses.')
    station_body = body.group(1)
    if re.search(r'<script\b', station_body, re.I):
        raise ValueError('Laserfladens scripts skal ligge i dokumentets head før samling.')
    settings = json.dumps(navigation_settings(web, config_path), ensure_ascii=False).replace('<', '\\u003c')
    page = web.joinpath('makervaerkstedet.html').read_text(encoding='utf-8')
    page = page.replace('<!--MAKER_SETTINGS-->', settings).replace('<!--LASER_BODY-->', station_body)
    policy = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
              "img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; "
              "frame-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    return page, policy
