# scripts/model_origins.py

import json
import re
from urllib.parse import urlsplit


def exact_origin(value):
    if not isinstance(value, str) or len(value) > 2048:
        return False
    if re.fullmatch(r'chrome-extension://[a-p]{32}', value):
        return True
    if re.fullmatch(r'moz-extension://[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', value):
        return True
    if not re.fullmatch(r'https?://[^/\s?#@]+', value):
        return False
    try:
        parsed = urlsplit(value)
        return bool(parsed.hostname) and (
            parsed.port is None or 0 <= parsed.port <= 65535)
    except ValueError:
        return False


def permitted_origins(base, filename=None):
    # Only additional persisted grants are dynamic. Invalid/missing files
    # fail closed for those grants; never fall back to an old saved list.
    allowed = set(base)
    if not filename:
        return allowed
    try:
        with open(filename, 'rb') as source:
            data = source.read(16385)
        if len(data) > 16384:
            return allowed
        saved = json.loads(data).get('origins', [])
        if isinstance(saved, list) and all(exact_origin(item) for item in saved):
            allowed.update(saved)
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return allowed
