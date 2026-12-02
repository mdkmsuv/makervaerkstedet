"""Detect what would lock the program folder before the Windows server is stopped."""
import os
from pathlib import Path
import re


_LAUNCHER = re.compile(
    r'(?:^|[\\/"\s])(?:Manage-School|Open-ControlPanel|Open-SetupWizard|Choose-Setup|Setup-School|school-setup[\\/]Start)'
    r'\.(?:cmd|ps1)(?=$|["\s])', re.IGNORECASE)


class SchoolAdminCheckUnavailable(ValueError):
    code = 'school_admin_check_unavailable'


def school_admin_open(program):
    if os.name != 'nt':
        return False
    import psutil
    for process in psutil.process_iter(['name']):
        if (process.info['name'] or '').lower() not in ('cmd.exe', 'powershell.exe', 'pwsh.exe'):
            continue
        try:
            if not any(_LAUNCHER.search(arg) for arg in process.cmdline()):
                continue
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
        try:
            cwd = process.cwd()
            if not cwd:
                raise SchoolAdminCheckUnavailable('Arbejdsområdet for Elevhub skoleadmin kunne ikke kontrolleres.')
            if Path(cwd).is_relative_to(program):
                return True
        except psutil.NoSuchProcess:
            continue
        except psutil.AccessDenied:
            raise SchoolAdminCheckUnavailable('Arbejdsområdet for Elevhub skoleadmin kunne ikke kontrolleres.') from None
    return False


def program_folder_users(program):
    """Names of other programs that keep the program folder from being renamed.

    A working directory or a running executable inside the folder blocks the
    rename. The server's own runtime and everything it started is left out:
    the installer stops those itself. A process Windows will not let us inspect
    cannot be judged here; the rename retries and rolls back if it still blocks.
    """
    if os.name != 'nt':
        return []
    import psutil
    program = Path(program)
    runtime = program / 'runtime'

    def inside(path, folder):
        return bool(path) and Path(path).is_relative_to(folder)

    rows = {}
    for process in psutil.process_iter(['name', 'ppid', 'exe']):
        try:
            cwd = process.cwd()
        except (psutil.Error, OSError):
            cwd = None
        rows[process.pid] = (process.info['name'] or 'ukendt', process.info['ppid'], process.info['exe'], cwd)
    own = {pid for pid, row in rows.items() if inside(row[2], runtime)}
    while True:
        added = {pid for pid, row in rows.items() if pid not in own and row[1] in own}
        if not added:
            break
        own |= added
    return sorted({row[0] for pid, row in rows.items()
                   if pid not in own and (inside(row[2], program) or inside(row[3], program))})
