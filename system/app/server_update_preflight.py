"""Detect an open school administration window before the Windows server is stopped."""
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
