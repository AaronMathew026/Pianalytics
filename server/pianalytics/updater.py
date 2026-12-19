"""Automatic updates for the Windows app.

The installed app (the Inno Setup installer puts it in %LOCALAPPDATA%\\Programs\\Pianalytics, with an
uninstaller beside it) checks the latest GitHub release in the background: at start and every few hours.
When the release is newer it downloads ``Pianalytics-<version>-windows-x64-setup.exe`` into the data folder
and checks it against the release's ``SHA256SUMS.txt``. A verified installer is then run silently either when
the app is closed, or at once when the person chooses "Restart to update" (the installer then opens the app
again, see ``/relaunch=1`` in ``packaging/windows/pianalytics.iss``).

The portable zip and runs from source never install anything: they only say that a newer version is out.
Updates can be switched off in Settings (``updates.auto``); then nothing is downloaded or installed, but a
newer version is still shown. Android updates itself natively (``packaging/android/.../Updater.kt``).

Only the release's tag, asset names and download URLs are read from GitHub; nothing about the person is sent
(the requests carry a generic User-Agent and no identifiers).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
import urllib.request
from collections.abc import Callable
from pathlib import Path

log = logging.getLogger("pianalytics.updater")

REPO = "AaronMathew026/Pianalytics"
LATEST_URL = f"https://api.github.com/repos/{REPO}/releases/latest"
RELEASES_PAGE = f"https://github.com/{REPO}/releases/latest"
CHECK_EVERY_S = 6 * 3600
FIRST_CHECK_AFTER_S = 15  # let the app open first
SILENT_ARGS = ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS"]


def parse_version(text: str | None) -> tuple[int, ...] | None:
    """'v2.10.1' -> (2, 10, 1); None if it is not a plain dotted version."""
    m = re.fullmatch(r"v?(\d+(?:\.\d+){0,3})", (text or "").strip())
    return tuple(int(x) for x in m.group(1).split(".")) if m else None


def is_newer(candidate: str | None, current: str | None) -> bool:
    a, b = parse_version(candidate), parse_version(current)
    if a is None or b is None:
        return False
    n = max(len(a), len(b))
    return a + (0,) * (n - len(a)) > b + (0,) * (n - len(b))


def installer_name(version: str) -> str:
    return f"Pianalytics-{version}-windows-x64-setup.exe"


def sums_for(text: str) -> dict[str, str]:
    """SHA256SUMS.txt (``<hash>  <name>`` per line) as {name: hash}."""
    out = {}
    for line in text.splitlines():
        m = re.fullmatch(r"([0-9a-fA-F]{64})\s+\*?(\S.*)", line.strip())
        if m:
            out[m.group(2).strip()] = m.group(1).lower()
    return out


def _request(url: str, accept: str | None = None):
    headers = {"User-Agent": "Pianalytics-updater"}
    if accept:
        headers["Accept"] = accept
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30)


def http_get(url: str, dest: Path | None = None, accept: str | None = None) -> bytes | None:
    """GET a URL: its bytes, or (with ``dest``) streamed into that file."""
    with _request(url, accept) as r:
        if dest is None:
            return r.read()
        with open(dest, "wb") as f:
            while chunk := r.read(1 << 16):
                f.write(chunk)
    return None


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def spawn_detached(args: list[str]) -> None:
    """Start a process that outlives this one (the installer replaces this app's files)."""
    flags = 0
    if sys.platform == "win32":
        flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP  # type: ignore[attr-defined]
    subprocess.Popen(args, creationflags=flags, close_fds=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL)


class Updater:
    """States: idle, checking, up_to_date, available (newer, but this copy cannot install it), downloading,
    ready (a verified installer is waiting), installing, error."""

    def __init__(self, data_dir: Path, current: str, *, exe_dir: Path | None = None, auto: Callable[[], bool] = lambda: True,
                 fetch: Callable = http_get, spawn: Callable[[list[str]], None] = spawn_detached, platform: str = sys.platform,
                 frozen: bool | None = None):
        self.dir = Path(data_dir) / "updates"
        self.state_file = Path(data_dir) / "update.json"
        self.current = current
        self.exe_dir = Path(exe_dir) if exe_dir else Path(sys.executable).parent
        self.auto = auto
        self._fetch = fetch
        self._spawn = spawn
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._checking = False
        frozen = bool(getattr(sys, "frozen", False)) if frozen is None else frozen
        # only the installed app updates itself: the portable zip has no uninstaller beside the exe
        self.can_install = platform == "win32" and frozen and (self.exe_dir / "unins000.exe").exists()
        self.on_exit_request: Callable[[], None] | None = None  # set by the desktop shell: closes the window
        self.state = "idle"
        self.latest: str | None = None
        self.error: str | None = None
        self.checked_at: float | None = None
        self.progress: float | None = None
        self.installer: Path | None = None
        self.sha256: str | None = None
        self._load()

    # -- state on disk: a verified installer survives a restart ---------------------------------------------
    def _load(self) -> None:
        try:
            saved = json.loads(self.state_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        self.checked_at = saved.get("checked_at")
        latest = saved.get("latest")
        if is_newer(latest, self.current):
            self.latest = latest
            path = Path(saved["installer"]) if saved.get("installer") else None
            if self.can_install and path and path.exists() and saved.get("sha256"):
                self.installer, self.sha256, self.state = path, saved["sha256"], "ready"
            elif not self.can_install:
                self.state = "available"

    def _save(self) -> None:
        try:
            self.state_file.write_text(json.dumps({"checked_at": self.checked_at, "latest": self.latest,
                                                   "installer": str(self.installer) if self.installer else None,
                                                   "sha256": self.sha256}), encoding="utf-8")
        except OSError:
            pass

    def status(self) -> dict:
        with self._lock:
            return self._status()

    def _status(self) -> dict:
        return {"state": self.state, "current": self.current, "latest": self.latest, "error": self.error,
                "progress": self.progress, "can_install": self.can_install, "auto": bool(self.auto()),
                "checked_at": self.checked_at, "release_page": RELEASES_PAGE}

    def _set(self, state: str, **kw) -> None:
        with self._lock:
            self.state = state
            for k, v in kw.items():
                setattr(self, k, v)

    # -- checking and downloading ---------------------------------------------------------------------------
    def check(self) -> dict:
        """Blocking: ask GitHub for the latest release and, when it is newer and this copy can install it, download
        and verify its installer. Safe to call again: a verified installer is not fetched twice."""
        with self._lock:
            if self._checking or self.state == "installing":
                return self._status()
            self._checking = True
            if self.state != "ready":  # a waiting update stays installable while the next check runs
                self.state, self.error = "checking", None
        try:
            release = json.loads(self._fetch(LATEST_URL, accept="application/vnd.github+json"))
            latest = (release.get("tag_name") or "").lstrip("v")
            self.checked_at = time.time()
            if not is_newer(latest, self.current):
                self._set("up_to_date", latest=latest or self.latest, installer=None, sha256=None)
                self._save()
                return self.status()
            self.latest = latest
            if not self.can_install or not self.auto():
                self._set("available")
                self._save()
                return self.status()
            self._download(release, latest)  # returns at once if this installer is already here and verified
        except Exception as exc:  # network down, GitHub rate limit, a bad file: try again at the next check
            log.warning("update check failed: %s", exc)
            with self._lock:
                self.error, self.progress = _short(exc), None
                if self.state != "ready":  # a verified installer already here stays usable
                    self.state = "error"
        finally:
            with self._lock:
                self._checking = False
        self._save()
        return self.status()

    def _download(self, release: dict, version: str) -> None:
        assets = {a.get("name"): a.get("browser_download_url") for a in release.get("assets") or []}
        name = installer_name(version)
        if name not in assets or "SHA256SUMS.txt" not in assets:
            raise RuntimeError(f"release {version} has no Windows installer with a checksum")
        expected = sums_for(self._fetch(assets["SHA256SUMS.txt"]).decode("utf-8", "replace")).get(name)
        if not expected:
            raise RuntimeError(f"SHA256SUMS.txt does not list {name}")
        self.dir.mkdir(parents=True, exist_ok=True)
        for old in self.dir.glob("Pianalytics-*"):  # earlier downloads
            if old.name != name:
                old.unlink(missing_ok=True)
        target = self.dir / name
        if target.exists() and sha256_of(target) == expected:
            self._set("ready", installer=target, sha256=expected, progress=None)
            return
        self._set("downloading", progress=0.0)
        part = target.with_suffix(".part")
        self._fetch(assets[name], dest=part)
        if sha256_of(part) != expected:
            part.unlink(missing_ok=True)
            raise RuntimeError("the downloaded installer does not match its checksum")
        os.replace(part, target)
        self._set("ready", installer=target, sha256=expected, progress=None)
        log.info("update %s downloaded and verified", version)

    def start_background(self) -> None:
        def loop():
            if self._stop.wait(FIRST_CHECK_AFTER_S):
                return
            while True:
                self.check()
                if self._stop.wait(CHECK_EVERY_S):
                    return
        threading.Thread(target=loop, name="pianalytics-updater", daemon=True).start()

    def stop(self) -> None:
        self._stop.set()

    # -- installing -----------------------------------------------------------------------------------------
    def _run_installer(self, relaunch: bool) -> bool:
        with self._lock:
            if self.state != "ready" or not self.installer or not self.can_install:
                return False
            installer, expected = self.installer, self.sha256
        if not installer.exists() or sha256_of(installer) != expected:  # changed on disk since it was checked
            self._set("error", error="the downloaded installer changed; it will be fetched again", installer=None, sha256=None)
            self._save()
            return False
        self._spawn([str(installer), *SILENT_ARGS] + (["/relaunch=1"] if relaunch else []))
        self._set("installing")
        log.info("installing update %s%s", self.latest, " and reopening" if relaunch else " on exit")
        return True

    def install_now(self) -> bool:
        """"Restart to update": start the installer (which reopens the app when done) and ask the app to close."""
        if not self._run_installer(relaunch=True):
            return False
        if self.on_exit_request:
            threading.Timer(0.5, self.on_exit_request).start()  # let the HTTP reply go out first
        return True

    def install_on_exit(self) -> bool:
        """The app is closing: install a waiting update silently, if updates are on."""
        return bool(self.auto()) and self._run_installer(relaunch=False)


def _short(exc: Exception) -> str:
    text = str(exc) or type(exc).__name__
    return text if len(text) <= 160 else text[:159] + "…"
