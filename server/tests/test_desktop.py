"""The desktop app's launcher (the Windows installer runs it)."""
import subprocess
import sys
from pathlib import Path

import pytest

from pianalytics import desktop
from pianalytics.store import DB_NAME, Store


def test_data_folder_per_platform(monkeypatch, tmp_path):
    monkeypatch.delenv("PIANALYTICS_DATA", raising=False)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "Local"))
    assert desktop.data_dir() == tmp_path / "Local" / "Pianalytics"
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "share"))
    assert desktop.data_dir() == tmp_path / "share" / "pianalytics"
    monkeypatch.setenv("PIANALYTICS_DATA", str(tmp_path / "mine"))
    assert desktop.data_dir() == tmp_path / "mine"


def test_first_run_puts_one_practice_piece_in_the_library_once(tmp_path):
    desktop.first_run(tmp_path)
    store = Store(tmp_path / DB_NAME)
    pieces = store.pieces()
    assert [p.title for p in pieces] == ["Practice study (sample)"]
    store.delete_piece(pieces[0].id)
    desktop.first_run(tmp_path)  # deleted on purpose: it does not come back
    assert store.pieces() == []


def test_app_window_command(monkeypatch, tmp_path):
    exe = tmp_path / "msedge.exe"
    exe.write_text("")
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(desktop.shutil, "which", lambda n: str(exe) if n == "microsoft-edge" else None)
    cmd = desktop.browser_command("http://127.0.0.1:5000/", Path("/profile"))
    assert cmd[0] == str(exe) and "--app=http://127.0.0.1:5000/" in cmd and f"--user-data-dir={Path('/profile')}" in cmd
    monkeypatch.setattr(desktop.shutil, "which", lambda n: None)
    assert desktop.browser_command("http://x/", Path("/p")) is None


def test_browser_env_drops_the_compat_layer(monkeypatch):
    monkeypatch.setenv("__COMPAT_LAYER", "RunAsInvoker")
    monkeypatch.setenv("KEEP_ME", "1")
    env = desktop.browser_env()
    assert "__COMPAT_LAYER" not in env and env["KEEP_ME"] == "1"


@pytest.mark.skipif(sys.platform != "win32", reason="the lockfile check is how Chromium behaves on Windows")
def test_window_lives_as_long_as_its_profile_is_in_use(tmp_path):
    """The browser we start may exit at once (Edge relaunching itself): the window is open while the profile's
    lockfile is held, by whichever process."""
    import threading
    import time
    profile = tmp_path / "window"
    profile.mkdir()
    assert not desktop.profile_in_use(profile)
    lock = open(profile / "lockfile", "w")  # held open: cannot be deleted on Windows
    assert desktop.profile_in_use(profile)
    threading.Timer(1.5, lock.close).start()  # "the window is closed" after 1.5 s
    quick = subprocess.Popen([sys.executable, "-c", "pass"])  # exits at once, like the relaunching Edge
    t = time.monotonic()
    desktop.wait_for_window(quick, profile, settle_s=5, poll_s=0.1)
    assert 1.4 < time.monotonic() - t < 4
    assert not desktop.profile_in_use(profile)
