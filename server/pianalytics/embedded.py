"""The server inside the page: how the Android app runs Pianalytics with no separate server process.

The Android app is a WebView around the same web app. Python runs in the page with Pyodide (CPython compiled
to WebAssembly), and a small script (``packaging/android/web/shim.js``) hands the page's ``fetch('/api/...')``
calls and its ``/ws/play`` WebSocket to the FastAPI app here, through plain ASGI calls. Nothing listens on a
port.

Differences from the desktop server, all set up by :func:`boot`:

- Pyodide has no threads. ``anyio.to_thread.run_sync`` (behind Starlette's ``run_in_threadpool``) runs the
  function directly, and the simulated pianist plays from an asyncio task (``inputs.threads_available``).
- Claude Code cannot run on a phone: ``PIANALYTICS_CLAUDE=0``, so uploads get the Quick guide.
- USB MIDI comes from Android's MIDI service through the app shell (``window.PianalyticsAndroid``), not
  python-rtmidi. In a plain browser there is no USB MIDI.
- The database lives in ``/data``, which the page keeps in IndexedDB.
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
from collections.abc import Callable
from urllib.parse import unquote

from .inputs import MidiBackend, MidiOptions, NoteFilter, NoteSource, Sink, pick_port

_app = None


def _patch_threads() -> None:
    import anyio.to_thread

    async def run_sync(func, *args, abandon_on_cancel=False, cancellable=None, limiter=None):
        return func(*args)

    anyio.to_thread.run_sync = run_sync


# -- USB MIDI through the Android shell ----------------------------------------------------------------------
def _android():
    """The app shell's JavaScript interface, or None in a plain browser (or under CPython, in tests)."""
    try:
        import js  # type: ignore[import-not-found]  # Pyodide only
    except ImportError:
        return None
    return getattr(js, "PianalyticsAndroid", None)


class AndroidMidiSource(NoteSource):
    name = "midi"
    current: AndroidMidiSource | None = None  # the one source receiving notes from the shell

    def __init__(self, port_name: str | None, shell, options: MidiOptions = MidiOptions(), wait: bool = False):
        self.wanted = self.port_name = port_name
        self._wait = wait
        self._filter = NoteFilter(options)
        self._open_now = False
        self._watch: asyncio.Task | None = None
        self._shell = shell
        self._sink: Sink | None = None

    @property
    def connected(self) -> bool:
        return self._open_now

    def _connect(self) -> str:
        """Open the port; returns "" or what is wrong."""
        name = pick_port(json.loads(str(self._shell.midiInputs())), self.wanted)
        if name is None:
            return "no MIDI input devices found: is the piano connected by USB and switched on?"
        error = str(self._shell.openMidi(name) or "")
        if not error:
            self.port_name, self._open_now = name, True
        return error

    def start(self, sink: Sink, loop: asyncio.AbstractEventLoop) -> None:
        self._sink = sink
        error = self._connect()
        if error and not self._wait:
            self._sink = None
            raise RuntimeError(error)
        AndroidMidiSource.current = self
        if error and self.on_status:
            self.on_status("waiting", self.port_name)
        self._watch = loop.create_task(self._watch_port()) if loop is not None else None

    async def _watch_port(self) -> None:
        """Notice the piano being unplugged, and open it again when it is back."""
        while True:
            await asyncio.sleep(1.5)
            here = self.port_name in json.loads(str(self._shell.midiInputs()))
            if self._open_now and not here:
                self._open_now = False
                self._shell.closeMidi()
                self._emit(self._filter.release_all())
                state = "disconnected"
            elif not self._open_now and not self._connect():
                state = "connected"
            else:
                continue
            if self.on_status:
                self.on_status(state, self.port_name)

    def _emit(self, events) -> None:
        for ev in events:
            if self._sink is not None:
                self._sink(ev)

    def message(self, status: int, data1: int, data2: int) -> None:
        self._emit(self._filter.message(status, data1, data2))

    def stop(self) -> None:
        self._sink = None
        if self._watch is not None:
            self._watch.cancel()
        if AndroidMidiSource.current is self:
            AndroidMidiSource.current = None
            self._shell.closeMidi()


class AndroidMidiBackend(MidiBackend):
    def inputs(self) -> dict:
        shell = _android()
        if shell is None:
            return {"available": False, "ports": [], "error": "USB MIDI needs the Pianalytics Android app"}
        try:
            return {"available": True, "ports": json.loads(str(shell.midiInputs())), "error": None}
        except Exception as exc:
            return {"available": False, "ports": [], "error": f"{type(exc).__name__}: {exc}"}

    def source(self, port_name: str | None, options: MidiOptions = MidiOptions(), wait: bool = False) -> NoteSource:
        shell = _android()
        if shell is None:
            raise RuntimeError("USB MIDI needs the Pianalytics Android app")
        return AndroidMidiSource(port_name, shell, options, wait)


def midi_message(status: int, data1: int, data2: int) -> None:
    """Called by the page for each MIDI message the shell reads."""
    src = AndroidMidiSource.current
    if src is not None:
        src.message(int(status), int(data1), int(data2))


# -- ASGI calls ----------------------------------------------------------------------------------------------
def boot(data_dir: str = "/data"):
    """Create the app. Call once, after the data folder is mounted."""
    global _app
    os.environ["PIANALYTICS_DATA"] = data_dir
    os.environ["PIANALYTICS_CLAUDE"] = "0"
    os.environ.setdefault("PIANALYTICS_WEB", "/nonexistent")  # the WebView serves the page itself
    if sys.platform == "emscripten":
        _patch_threads()
    from . import inputs
    from .server import create_app
    inputs.midi_backend = AndroidMidiBackend()
    _app = create_app(data_dir)
    return _app


def _scope(kind: str, path: str, query: str, headers: list) -> dict:
    return {
        "type": kind, "asgi": {"version": "3.0"}, "http_version": "1.1", "scheme": "http" if kind == "http" else "ws",
        "path": unquote(path), "raw_path": path.encode(), "query_string": query.encode(), "root_path": "",
        "headers": [(str(k).lower().encode("latin-1"), str(v).encode("latin-1")) for k, v in headers],
        "client": ("127.0.0.1", 0), "server": ("127.0.0.1", 80),
    }


async def http(method: str, path: str, query: str, headers, body) -> tuple[int, list[list[str]], bytes]:
    """One HTTP request through the app: returns (status, headers, body)."""
    if hasattr(headers, "to_py"):
        headers = headers.to_py()
    if hasattr(body, "to_bytes"):
        body = body.to_bytes()
    scope = _scope("http", path, query, headers) | {"method": method.upper()}
    sent = False

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": bytes(body or b""), "more_body": False}
        await asyncio.Event().wait()  # nothing more; the app stops reading once it has the body

    status, out_headers, chunks = 500, [], []

    async def send(msg):
        nonlocal status, out_headers
        if msg["type"] == "http.response.start":
            status = msg["status"]
            out_headers = [[k.decode("latin-1"), v.decode("latin-1")] for k, v in msg.get("headers", [])]
        elif msg["type"] == "http.response.body":
            chunks.append(msg.get("body", b""))

    await _app(scope, receive, send)
    return status, out_headers, b"".join(chunks)


class Socket:
    """One WebSocket between the page and the app. ``emit(kind, data)`` tells the page: open, message, close."""

    def __init__(self, path: str, query: str, emit: Callable):
        self._emit = emit
        self._queue: asyncio.Queue = asyncio.Queue()
        self._queue.put_nowait({"type": "websocket.connect"})
        self.closed = False
        self._task = asyncio.ensure_future(self._run(_scope("websocket", path, query, []) | {"subprotocols": []}))

    async def _run(self, scope):
        try:
            await _app(scope, self._queue.get, self._send)
        finally:
            if not self.closed:
                self.closed = True
                self._emit("close", 1000)

    async def _send(self, msg):
        t = msg["type"]
        if t == "websocket.accept":
            self._emit("open", None)
        elif t == "websocket.send":
            self._emit("message", msg.get("text") if msg.get("text") is not None else msg.get("bytes", b"").decode())
        elif t == "websocket.close":
            self.closed = True
            self._emit("close", msg.get("code", 1000))

    def send(self, text: str) -> None:
        self._queue.put_nowait({"type": "websocket.receive", "text": str(text)})

    def close(self, code: int = 1000) -> None:
        self._queue.put_nowait({"type": "websocket.disconnect", "code": int(code)})


def open_socket(path: str, query: str, emit: Callable) -> Socket:
    return Socket(path, query, emit)
