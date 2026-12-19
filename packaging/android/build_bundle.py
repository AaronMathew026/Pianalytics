"""Put together the page the Android app shows: the web app, Python (Pyodide) and the server, offline.

    cd web && npm ci && npm run build && cd ..
    python packaging/android/build_bundle.py            # -> packaging/android/app/src/main/assets/www
    python packaging/android/build_bundle.py --out DIR  # somewhere else (the browser test serves it)

Everything downloaded is checked against a fixed hash: the Pyodide release from npm, its packages from the
Pyodide CDN (hashes from its lock file), and the few pure-Python wheels Pyodide does not carry, from PyPI.
Downloads are cached in packaging/android/.cache. Needs Python 3.11+ and network access the first time.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import shutil
import tarfile
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CACHE = HERE / ".cache"

PYODIDE = "314.0.8"
PYODIDE_TGZ_SHA256 = "9a52704e0ae5b07aaacb8e4fed9f1658e8024694a078695ea45ac79dee4cefcb"
PYODIDE_FILES = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]
# loaded from the Pyodide release (their dependencies come too); keep in step with PACKAGES in web/shim.js
PYODIDE_PACKAGES = ["pydantic", "starlette", "anyio", "sniffio", "idna", "typing-extensions", "annotated-types",
                    "typing-inspection", "annotated-doc", "packaging"]
# pure-Python wheels unpacked into site-packages: FastAPI without the extras Pyodide's copy pulls in, and the
# two the server needs that Pyodide does not carry
PYPI_WHEELS = {"fastapi": "0.136.1", "mido": "1.3.3", "python-multipart": "0.0.37"}


def fetch(url: str, sha256: str, name: str) -> bytes:
    path = CACHE / name
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == sha256:
        return path.read_bytes()
    print(f"  downloading {url}")
    with urllib.request.urlopen(url, timeout=120) as r:
        data = r.read()
    got = hashlib.sha256(data).hexdigest()
    if got != sha256:
        raise SystemExit(f"{name}: sha256 {got} does not match {sha256}")
    CACHE.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return data


def pypi_wheel(name: str, version: str) -> tuple[str, bytes]:
    with urllib.request.urlopen(f"https://pypi.org/pypi/{name}/{version}/json", timeout=60) as r:
        info = json.load(r)
    wheel = next(u for u in info["urls"] if u["packagetype"] == "bdist_wheel" and u["filename"].endswith("-py3-none-any.whl"))
    return wheel["filename"], fetch(wheel["url"], wheel["digests"]["sha256"], wheel["filename"])


def closure(lock: dict, names: list[str]) -> list[str]:
    seen: list[str] = []
    todo = list(names)
    while todo:
        n = todo.pop().lower().replace("_", "-")
        if n in seen:
            continue
        seen.append(n)
        todo += lock["packages"][n].get("depends", [])
    return seen


def build(out: Path) -> None:
    dist = ROOT / "web" / "dist"
    if not (dist / "index.html").exists():
        raise SystemExit("build the web app first: cd web && npm ci && npm run build")
    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(dist, out)

    # the page: the shim goes first in <head>, so it is in place before the app's module runs
    index = (out / "index.html").read_text(encoding="utf-8")
    tag = '<script src="/embedded/shim.js"></script>'
    index = index.replace("<head>", "<head>\n    " + tag, 1)
    index = index.replace('<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
                          '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />')
    (out / "index.html").write_text(index, encoding="utf-8")
    (out / "embedded").mkdir()
    shutil.copy2(HERE / "web" / "shim.js", out / "embedded" / "shim.js")

    print(f"Pyodide {PYODIDE}")
    tgz = fetch(f"https://registry.npmjs.org/pyodide/-/pyodide-{PYODIDE}.tgz", PYODIDE_TGZ_SHA256, f"pyodide-{PYODIDE}.tgz")
    pyo = out / "pyodide"
    pyo.mkdir()
    with tarfile.open(fileobj=io.BytesIO(tgz)) as t:
        for f in PYODIDE_FILES:
            (pyo / f).write_bytes(t.extractfile(f"package/{f}").read())
    lock = json.loads((pyo / "pyodide-lock.json").read_text(encoding="utf-8"))

    print("packages from the Pyodide release")
    for name in sorted(closure(lock, PYODIDE_PACKAGES)):
        p = lock["packages"][name]
        data = fetch(f"https://cdn.jsdelivr.net/pyodide/v{PYODIDE}/full/{p['file_name']}", p["sha256"], p["file_name"])
        (pyo / p["file_name"]).write_bytes(data)
        print(f"  {name} {p['version']}")

    print("site.zip: wheels from PyPI and the server")
    with zipfile.ZipFile(pyo / "site.zip", "w", zipfile.ZIP_DEFLATED) as site:
        for name, version in PYPI_WHEELS.items():
            fname, data = pypi_wheel(name, version)
            with zipfile.ZipFile(io.BytesIO(data)) as whl:
                for item in whl.infolist():
                    if not item.is_dir():
                        site.writestr(item.filename, whl.read(item))
            print(f"  {fname}")
        pkg = ROOT / "server" / "pianalytics"
        for f in sorted(pkg.rglob("*.py")):
            site.write(f, f"pianalytics/{f.relative_to(pkg).as_posix()}")
        print("  pianalytics (server/pianalytics)")

    size = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    print(f"wrote {out} ({size / 1e6:.1f} MB)")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=HERE / "app" / "src" / "main" / "assets" / "www")
    build(ap.parse_args().out.resolve())


if __name__ == "__main__":
    main()
