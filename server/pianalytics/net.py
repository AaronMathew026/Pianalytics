"""HTTPS for the desktop app.

A packaged Python on Windows trusts only the root certificates that Windows happens to have fetched already. Edge
brings its own and Windows fetches the rest on demand, but not for Python, so a site can open in the browser and
still fail here with CERTIFICATE_VERIFY_FAILED. Mozilla's list (certifi) is therefore trusted as well.
"""
from __future__ import annotations

from functools import lru_cache


@lru_cache(maxsize=1)
def tls():
    import ssl  # not at the top: Python in the Android app's page has none, and the browser does its HTTPS
    context = ssl.create_default_context()
    try:
        import certifi
        context.load_verify_locations(certifi.where())
    except (ImportError, OSError):  # the system's own list has to do
        pass
    return context
