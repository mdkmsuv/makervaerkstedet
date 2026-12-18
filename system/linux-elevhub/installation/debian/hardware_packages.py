"""Shared package-name validation for the student .deb and netinstaller."""
import re


def hardware_packages(components):
    # Names become APT arguments as well as a line in the installer preseed.
    if (not isinstance(components, dict) or set(components) != {"main", "non-free-firmware"}
            or any(not isinstance(names, list) or not names for names in components.values())):
        raise ValueError("invalid_hardware_packages")
    names = components["main"] + components["non-free-firmware"]
    if any(not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9+.-]*[a-z0-9]", name)
           or name.startswith("makervaerkstedet-") for name in names) or len(names) != len(set(names)):
        raise ValueError("invalid_hardware_packages")
    return names
