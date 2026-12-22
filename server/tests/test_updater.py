"""The Windows updater, against a fake GitHub (no network)."""
import hashlib
import re
import time
import urllib.error
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from pianalytics import __version__
from pianalytics.server import create_app
from pianalytics.updater import (
    CHECK_EVERY_S,
    FIRST_CHECK_AFTER_S,
    RETRY_AFTER_S,
    SUMS_URL,
    Updater,
    download_url,
    installer_name,
    is_newer,
    latest_installer,
    parse_version,
    sums_for,
)

ROOT = Path(__file__).resolve().parents[2]


def test_version_matches_pyproject():
    text = (ROOT / "server" / "pyproject.toml").read_text(encoding="utf-8")
    assert re.search(r'^version = "([^"]+)"', text, re.M).group(1) == __version__


def test_versions():
    assert parse_version("v2.10.1") == (2, 10, 1) and parse_version("2.3") == (2, 3) and parse_version("2.3.0-beta") is None
    assert is_newer("2.10.0", "2.9.9") and is_newer("v2.3.1", "2.3") and not is_newer("2.3.0", "2.3") and not is_newer("junk", "1.0")
    assert sums_for(f"{'a' * 64}  Pianalytics-2.3.0-windows-x64-setup.exe\n{'B' * 64} *x.apk\nnoise") == {
        "Pianalytics-2.3.0-windows-x64-setup.exe": "a" * 64, "x.apk": "b" * 64}


class FakeGitHub:
    def __init__(self, version="9.0.0", payload=b"installer bytes", listed=True, tamper=False):
        self.version, self.payload, self.calls, self.tamper = version, payload, [], tamper
        name, digest = installer_name(version), hashlib.sha256(payload).hexdigest()
        self.sums = (f"{digest}  {name}\n" if listed else "") + f"{'0' * 64}  Pianalytics-{version}-android.apk\n"

    def __call__(self, url, dest=None, progress=None):
        self.calls.append(url)
        if url == SUMS_URL:
            return self.sums.encode()
        assert url == download_url(self.version), url
        progress(0.5)
        Path(dest).write_bytes(self.payload + (b"!" if self.tamper else b""))

    @property
    def downloads(self):
        return self.calls.count(download_url(self.version))


def until(u, *states):
    end = time.monotonic() + 5
    while u.status()["state"] not in states and time.monotonic() < end:
        time.sleep(0.01)
    return u.status()


@pytest.fixture
def installed(tmp_path):
    exe_dir = tmp_path / "Programs"
    exe_dir.mkdir()
    (exe_dir / "unins000.exe").write_bytes(b"")  # what marks an installed (not portable) copy
    return exe_dir


def make(tmp_path, exe_dir, gh, **kw):
    spawned = []
    (tmp_path / "data").mkdir(parents=True, exist_ok=True)
    u = Updater(tmp_path / "data", "2.3.0", exe_dir=exe_dir, fetch=gh, spawn=spawned.append, platform="win32", frozen=True, **kw)
    return u, spawned


def test_downloads_verifies_and_installs_on_exit(tmp_path, installed):
    gh = FakeGitHub()
    u, spawned = make(tmp_path, installed, gh)
    assert u.can_install and u.check()["state"] == "ready" and u.latest == "9.0.0"
    target = tmp_path / "data" / "updates" / installer_name("9.0.0")
    assert target.read_bytes() == gh.payload
    u.check()  # checked again: the verified file is not downloaded twice
    assert gh.downloads == 1
    # a restart remembers the waiting installer
    u2, spawned2 = make(tmp_path, installed, gh)
    assert u2.status()["state"] == "ready"
    assert u2.install_on_exit() and spawned2 == [[str(target), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS"]]
    assert u2.state == "installing" and not u2.install_on_exit()  # only once


def test_restart_to_update_relaunches_and_closes_the_window(tmp_path, installed):
    u, spawned = make(tmp_path, installed, FakeGitHub())
    closed = []
    u.on_exit_request = lambda: closed.append(True)
    assert not u.install_now()  # nothing ready yet
    u.check()
    assert u.install_now() and spawned[0][-1] == "/relaunch=1"
    time.sleep(0.8)
    assert closed == [True]


@pytest.mark.parametrize("gh, error", [
    (FakeGitHub(listed=False), "no Windows installer yet"),
    (FakeGitHub(tamper=True), "does not match its checksum"),
])
def test_bad_downloads_are_not_installed(tmp_path, installed, gh, error):
    u, spawned = make(tmp_path, installed, gh)
    st = u.check()
    assert st["state"] == "error" and error in st["error"] and not u.install_on_exit() and spawned == []
    assert not list((tmp_path / "data" / "updates").glob("*.exe"))


def test_file_changed_on_disk_is_not_run(tmp_path, installed):
    u, spawned = make(tmp_path, installed, FakeGitHub())
    u.check()
    u.installer.write_bytes(b"something else")
    assert not u.install_on_exit() and spawned == [] and u.state == "error"


def test_up_to_date_portable_and_switched_off(tmp_path, installed):
    u, _ = make(tmp_path, installed, FakeGitHub(version="2.3.0"))
    assert u.check()["state"] == "up_to_date"
    portable = tmp_path / "portable"
    portable.mkdir()
    gh = FakeGitHub()
    u, spawned = make(tmp_path, portable, gh)  # no uninstaller beside the exe: only says a new version is out
    assert not u.can_install and u.check()["state"] == "available" and not gh.downloads
    gh = FakeGitHub()
    u, spawned = make(tmp_path / "x", installed, gh, auto=lambda: False)
    assert u.check()["state"] == "available" and not gh.downloads and not u.install_on_exit()


def test_network_errors_keep_a_ready_installer(tmp_path, installed):
    gh = FakeGitHub()
    u, spawned = make(tmp_path, installed, gh)
    u.check()

    def offline(url, dest=None, progress=None):
        raise OSError("network is unreachable")
    u._fetch = offline
    st = u.check()
    assert st["state"] == "ready" and "unreachable" in st["error"] and u.install_on_exit()


def test_api(tmp_path, installed):
    client = TestClient(create_app(tmp_path / "srv"))
    assert client.get("/api/app").json() == {"version": __version__, "update": {"state": "unsupported", "current": __version__}}
    assert client.post("/api/app/update/install").status_code == 409
    assert client.get("/api/settings").json()["settings"]["updates"] == {"auto": True}
    app = client.app
    u, spawned = make(tmp_path, installed, FakeGitHub())
    app.state.updater = u
    assert client.post("/api/app/update/check").json()["update"]["state"] in ("checking", "downloading", "ready")  # answers at once
    assert until(u, "ready")["latest"] == "9.0.0" and client.get("/api/app").json()["update"]["state"] == "ready"
    assert client.post("/api/app/update/install").json()["update"]["state"] == "installing" and spawned


def test_the_newest_version_with_an_installer_is_found():
    files = ["Pianalytics-3.9.0-windows-x64-setup.exe", "Pianalytics-3.10.0-windows-x64-setup.exe", "Pianalytics-4.0.0-android.apk", "SHA256SUMS.txt"]
    assert latest_installer(dict.fromkeys(files, "a" * 64)) == "3.10.0" and latest_installer({}) is None


def test_with_updates_off_a_new_version_is_fetched_only_when_asked_for(tmp_path, installed):
    gh = FakeGitHub()
    u, _ = make(tmp_path, installed, gh, auto=lambda: False)
    assert u.check()["state"] == "available" and not gh.downloads
    u.check_now(download=True)
    assert until(u, "ready")["state"] == "ready" and gh.downloads == 1


def test_a_failed_check_says_why_and_the_next_good_one_clears_it(tmp_path, installed):
    u, _ = make(tmp_path, installed, FakeGitHub())
    good = u._fetch

    def broken(url, dest=None, progress=None):
        raise urllib.error.URLError("getaddrinfo failed")
    u._fetch = broken
    assert "online" in u.check()["error"] and u.state == "error" and u.checked_at is None
    u._fetch = good
    assert u.check()["error"] is None and u.state == "ready"


def test_the_background_check_tries_again_soon_after_a_failure(tmp_path, installed):
    u, _ = make(tmp_path, installed, FakeGitHub())
    outcomes, waits = iter(["down", "down", None]), []
    u.check = lambda: {"error": next(outcomes)}

    class Stop:
        def wait(self, s):
            waits.append(s)
            return len(waits) == 4
    u._stop = Stop()
    u.start_background()
    end = time.monotonic() + 3
    while len(waits) < 4 and time.monotonic() < end:
        time.sleep(0.01)
    assert waits == [FIRST_CHECK_AFTER_S, *RETRY_AFTER_S[:2], CHECK_EVERY_S]


def test_old_downloads_are_cleared_once_up_to_date(tmp_path, installed):
    u, _ = make(tmp_path, installed, FakeGitHub(version="2.3.0"))
    u.dir.mkdir()
    (u.dir / installer_name("2.3.0")).write_bytes(b"done with")
    u.check()
    assert list(u.dir.iterdir()) == []
