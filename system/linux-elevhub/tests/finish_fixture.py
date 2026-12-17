"""Isolated services for project lifecycle tests; never the pupil's home/store."""
from pathlib import Path as _LayoutPath
import sys as _layout_sys
_LAYOUT_ROOT = next(p for p in _LayoutPath(__file__).resolve().parents if (p / 'REPOSITORY-LAYOUT.json').is_file())
_layout_sys.path[:0] = [str(_LAYOUT_ROOT), str(_LAYOUT_ROOT / 'system')]
from repository import source_path, repo_root
import json
import sys
import tempfile
import threading
from pathlib import Path

ROOT = repo_root(__file__)
sys.path[:0] = [str(ROOT), str(source_path('linux-elevhub/projekter', ROOT))]
sys.path.insert(0, str(ROOT / 'tests' / 'fixtures'))
from installed_app_server import project_servers
from urllib.parse import urlsplit


with tempfile.TemporaryDirectory(prefix='elevhub-finish-test-') as temp:
    kinds = ('laser', 'folie', 'scratch') if '--adapters' in sys.argv else ('laser', 'folie')
    local, workshops, urls = project_servers(Path(temp), app_ids=kinds)
    servers = [local, *workshops]
    for server in servers:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    app_ports = {kind:urlsplit(url).port for kind, url in urls.items()}
    print(json.dumps({'local': local.server_port, **app_ports}), flush=True)
    try:
        sys.stdin.readline()
    finally:
        for server in servers:
            server.shutdown()
            server.server_close()
