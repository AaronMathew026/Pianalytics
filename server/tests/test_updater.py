"""The Windows updater, against a fake GitHub (no network)."""
import hashlib
import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from pianalytics import __version__
from pianalytics.server import create_app
from pianalytics.updater import LATEST_URL, Updater, installer_name, is_newer, parse_version, sums_for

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
        self.version, self.payload, self.calls = version, payload, []
        name = installer_name(version)
        digest = hashlib.sha256(payload).hexdigest()
        self.sums = (f"{digest}  {name}\n" if listed else "") + f"{'0' * 64}  other.apk\n"
        self.tamper = tamper
        self.release = {"tag_name": f"v{version}", "assets": [
            {"name": name, "browser_download_url": "https://dl/setup"},
            {"name": "SHA256SUMS.txt", "browser_download_url": "https://dl/sums"}]}

    def __call__(self, url, dest=None, accept=None):
        self.calls.append(url)
        if url == LATEST_URL:
            return json.dumps(self.release).encode()
        if url == "https://dl/sums":
            return self.sums.encode()
        if url == "https://dl/setup":
            Path(dest).write_bytes(self.payload + (b"!" if self.tamper else b""))
            return None
        raise AssertionError(url)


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
    assert gh.calls.count("https://dl/setup") == 1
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
    import time
    time.sleep(0.8)
    assert closed == [True]


@pytest.mark.parametrize("gh, error", [
    (FakeGitHub(listed=False), "does not list"),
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
    assert not u.can_install and u.check()["state"] == "available" and "https://dl/setup" not in gh.calls
    gh = FakeGitHub()
    u, spawned = make(tmp_path / "x", installed, gh, auto=lambda: False)
    assert u.check()["state"] == "available" and "https://dl/setup" not in gh.calls and not u.install_on_exit()


def test_network_errors_keep_a_ready_installer(tmp_path, installed):
    gh = FakeGitHub()
    u, spawned = make(tmp_path, installed, gh)
    u.check()

    def offline(url, dest=None, accept=None):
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
    assert client.post("/api/app/update/check").json()["update"]["state"] == "ready"
    assert client.post("/api/app/update/install").json()["update"]["state"] == "installing" and spawned
