"""Pianalytics as a desktop app: the Windows installer starts this.

It runs the server on a free local port, keeps your data in your user folder, and opens the app in its own
window (Microsoft Edge or Chrome in app mode, which every Windows 10 and 11 PC has). Closing the window
stops the server. Starting the app again while it is open just opens another window on the running server.

    Pianalytics.exe              open the app
    Pianalytics.exe --browser    open it in the default browser instead (stop it from the tray-less console)
    Pianalytics.exe --smoke      start, check that the API and the page answer, stop (used by the build)

The installed app keeps itself up to date (:mod:`pianalytics.updater`): it downloads a newer release in the
background and installs it when the window is closed, or at once from the app's "Restart to update".

Data lives in %LOCALAPPDATA%\\Pianalytics on Windows (~/Library/Application Support/Pianalytics on macOS,
$XDG_DATA_HOME/pianalytics on Linux); PIANALYTICS_DATA overrides it. A log is kept there in desktop.log.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

APP = "Pianalytics"


def data_dir() -> Path:
    if os.environ.get("PIANALYTICS_DATA"):
        return Path(os.environ["PIANALYTICS_DATA"])
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / APP
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / APP
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / APP.lower()


def bundle_dir() -> Path:
    """Where the bundled web app lives: next to the frozen exe's files, or the repository when run from source."""
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    return Path(__file__).resolve().parents[2]


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def answers(url: str, timeout: float = 1.0) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return r.status == 200
    except OSError:
        return False


def browser_command(url: str, profile: Path) -> list[str] | None:
    """Edge or Chrome in app mode (a window with no tabs or address bar), with a profile of its own."""
    candidates: list[str] = []
    if sys.platform == "win32":
        for base in filter(None, (os.environ.get("PROGRAMFILES(X86)"), os.environ.get("PROGRAMFILES"), os.environ.get("LOCALAPPDATA"))):
            candidates += [str(Path(base) / "Microsoft" / "Edge" / "Application" / "msedge.exe"),
                           str(Path(base) / "Google" / "Chrome" / "Application" / "chrome.exe")]
    elif sys.platform == "darwin":
        candidates += ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                       "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
    else:
        candidates += [shutil.which(n) or "" for n in ("microsoft-edge", "google-chrome", "chromium", "chromium-browser")]
    exe = next((c for c in candidates if c and Path(c).exists()), None)
    if exe is None:
        return None
    return [exe, f"--app={url}", f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check",
            "--disable-features=Translate", "--autoplay-policy=no-user-gesture-required",
            # the piano is heard at full speed behind other windows too
            # when its window closes the browser ends, and with it this app: only then can an update be installed
            "--disable-background-mode",
            "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--window-size=1280,860"]


def browser_env() -> dict[str, str]:
    """The environment for the window's browser. Without ``__COMPAT_LAYER`` (a Windows compatibility shim the app can
    inherit, for example when the installer starts it): Edge given one relaunches itself without it and the process
    we started exits at once, which looked like the window closing and stopped the server under the open window."""
    return {k: v for k, v in os.environ.items() if k.upper() != "__COMPAT_LAYER"}


def profile_in_use(profile: Path) -> bool:
    """Is a browser using this profile? Chromium holds ``<profile>/lockfile`` open, undeletable, while it runs (on
    Windows), whichever of its processes that is: a relaunched copy, or one a second launch handed its window to."""
    lock = profile / "lockfile"
    if not lock.exists():
        return False
    try:
        lock.unlink()  # only possible when no browser holds it; Chromium makes a new one when it starts
        return False
    except FileNotFoundError:
        return False
    except OSError:
        return True


def wait_for_window(proc: subprocess.Popen, profile: Path, settle_s: float = 15.0, poll_s: float = 0.5) -> None:
    """Return when the app's window is closed: the browser we started has exited and no browser holds the profile."""
    started = time.monotonic()
    proc.wait()
    if sys.platform != "win32":
        return
    quick = time.monotonic() - started < settle_s
    if quick:  # it exited at once: it may have relaunched itself or handed over; give the new process time to start
        deadline = time.monotonic() + settle_s
        while not profile_in_use(profile) and time.monotonic() < deadline:
            time.sleep(poll_s)
    while profile_in_use(profile):
        time.sleep(poll_s)


def close_profile_windows(profile: Path) -> None:
    """Close every browser process using the app's profile (and no other): "Restart to update" closes the window,
    which may belong to a process other than the one we started."""
    if sys.platform != "win32":
        return
    needle = str(profile).replace("'", "''")
    script = ("Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\" | "
              f"Where-Object {{ $_.CommandLine -like '*{needle}*' }} | "
              "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }")
    try:
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], timeout=20,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=False)
    except (OSError, subprocess.TimeoutExpired):
        pass


def redirect_output(log: Path) -> None:
    """A windowed exe has no console: send output to the log, so the server's logging has somewhere to go."""
    if sys.stdout is None or sys.stderr is None:
        f = open(log, "a", buffering=1, encoding="utf-8")  # noqa: SIM115 (kept open for the process)
        sys.stdout = sys.stdout or f
        sys.stderr = sys.stderr or f


def first_run(data: Path) -> None:
    """Put a short practice piece in the library the first time, so there is something to try at once."""
    marker = data / ".welcomed"
    if marker.exists():
        return
    from .midigen import generate_test_piece
    from .store import DB_NAME, Store
    store = Store(data / DB_NAME)
    if not store.pieces():
        midi, _ = generate_test_piece(minutes=1.0, bpm=96)
        store.import_piece(midi, "practice-study.mid", title="Practice study (sample)")
    marker.write_text("1", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog=APP)
    ap.add_argument("--browser", action="store_true", help="open in the default browser")
    ap.add_argument("--smoke", action="store_true", help="start, check the API and the page, stop")
    ap.add_argument("--port", type=int, default=0)
    args = ap.parse_args(argv)

    data = data_dir()
    data.mkdir(parents=True, exist_ok=True)
    redirect_output(data / "desktop.log")
    print(f"\n{time.strftime('%Y-%m-%d %H:%M:%S')} {APP} starting; data in {data}", flush=True)

    # Already open? Then open another window on the running server and leave.
    state = data / "desktop.json"
    if not args.smoke and state.exists():
        try:
            url = json.loads(state.read_text(encoding="utf-8"))["url"]
            if answers(url + "api/settings"):
                cmd = browser_command(url, data / "window")
                subprocess.Popen(cmd, env=browser_env()) if cmd and not args.browser else webbrowser.open(url)
                return 0
        except (OSError, ValueError, KeyError):
            pass

    os.environ["PIANALYTICS_DATA"] = str(data)
    web = bundle_dir() / "web" / "dist"
    if (web / "index.html").exists():
        os.environ.setdefault("PIANALYTICS_WEB", str(web))

    import uvicorn

    from . import __version__
    from .server import create_app
    from .updater import Updater

    first_run(data)
    port = args.port or free_port()
    url = f"http://127.0.0.1:{port}/"
    app = create_app(data)

    def updates_on() -> bool:
        try:
            return app.state.store.settings().updates.auto
        except Exception:  # never let a settings problem stop the app
            return True

    updater = app.state.updater = Updater(data, __version__, exe_dir=Path(sys.executable).parent, auto=updates_on)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning",
                                           ws="websockets-sansio", ws_per_message_deflate=False, http="h11",
                                           loop="asyncio", lifespan="on"))
    sys.setswitchinterval(0.001)  # a note from the piano waits at most this long for busy Python threads, not 5 ms
    thread = threading.Thread(target=server.run, name="pianalytics-server", daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while not server.started:
        if not thread.is_alive() or time.monotonic() > deadline:
            print("the server did not start", flush=True)
            return 1
        time.sleep(0.05)
    print(f"serving {url}", flush=True)

    if args.smoke:
        ok = answers(url + "api/pieces", 5) and answers(url, 5)
        with urllib.request.urlopen(url, timeout=5) as r:
            page = r.read().decode("utf-8", "replace")
        ok = ok and "<div id=\"root\">" in page
        from websockets.sync.client import connect
        with connect(f"ws://127.0.0.1:{port}/ws/play", open_timeout=5) as ws:  # the live play socket
            ws.send(json.dumps({"type": "ping", "client": 1.0}))
            ok = ok and json.loads(ws.recv(timeout=5)).get("type") == "pong"
        latest = updater.check()  # against the real GitHub: a build that cannot find updates would never get another
        print(f"update check: {latest['state']}, latest {latest['latest']}, {latest['error'] or 'no error'}", flush=True)
        ok = ok and (latest["error"] is None or bool(os.environ.get("PIANALYTICS_OFFLINE")))
        print("smoke test", "passed" if ok else "FAILED", flush=True)
        server.should_exit = True
        thread.join(10)
        return 0 if ok else 1

    state.write_text(json.dumps({"url": url, "pid": os.getpid()}), encoding="utf-8")
    window: subprocess.Popen | None = None
    profile = data / "window"

    def close_for_update() -> None:  # "Restart to update": the installer is running; close the window and stop
        server.should_exit = True
        if window is not None and window.poll() is None:
            window.terminate()
        close_profile_windows(profile)

    updater.on_exit_request = close_for_update
    updater.start_background()
    try:
        cmd = None if args.browser else browser_command(url, profile)
        if cmd:
            window = subprocess.Popen(cmd, env=browser_env())
            wait_for_window(window, profile)  # returns when the window is closed
        else:
            webbrowser.open(url)
            thread.join()  # until the process is ended
    finally:
        updater.stop()
        server.should_exit = True
        thread.join(10)
        try:
            state.unlink()
        except OSError:
            pass
        if updater.state != "installing" and updater.install_on_exit():  # a waiting update, installed silently
            print(f"installing update {updater.latest} on exit", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
