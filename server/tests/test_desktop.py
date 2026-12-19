"""The desktop app's launcher (the Windows installer runs it)."""
import sys
from pathlib import Path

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
    assert cmd[0] == str(exe) and "--app=http://127.0.0.1:5000/" in cmd and "--user-data-dir=/profile" in cmd
    monkeypatch.setattr(desktop.shutil, "which", lambda n: None)
    assert desktop.browser_command("http://x/", Path("/p")) is None
