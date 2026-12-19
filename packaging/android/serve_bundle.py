"""Serve the Android page bundle as static files, the way the app's WebView does, to test it in a browser.

    python packaging/android/serve_bundle.py DIR [--port 8770]

Nothing else runs: the page starts Python itself. No /api route exists here, so every API call the page
makes must be answered in the page.
"""
import argparse
import functools
import http.server
from pathlib import Path

TYPES = {".wasm": "application/wasm", ".mjs": "text/javascript", ".js": "text/javascript", ".json": "application/json",
         ".whl": "application/octet-stream", ".zip": "application/zip", ".css": "text/css", ".html": "text/html"}


class Handler(http.server.SimpleHTTPRequestHandler):
    def guess_type(self, path):
        return TYPES.get(Path(str(path)).suffix, super().guess_type(path))

    def log_message(self, *args):
        pass


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("dir", type=Path)
    ap.add_argument("--port", type=int, default=8770)
    a = ap.parse_args()
    http.server.ThreadingHTTPServer(("127.0.0.1", a.port), functools.partial(Handler, directory=str(a.dir))).serve_forever()


if __name__ == "__main__":
    main()
