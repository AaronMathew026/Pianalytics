"""Note-event sources behind one interface.

Every source delivers :class:`NoteEvent` objects to a sink on the asyncio event-loop thread, stamped with
``time.perf_counter()`` at the moment the event reached the app:

* :class:`VirtualSource` - notes typed or clicked in the browser's virtual keyboard (sent over the WebSocket);
* :class:`ReplaySource` - a simulated pianist replaying a performance from its own thread, the same way the
  MIDI driver thread delivers events, so the live path is exercised end to end without hardware;
* :class:`MidiInputSource` - the thin adapter for a real USB MIDI piano (mido + python-rtmidi). Its callback
  runs on rtmidi's thread and hands events to the loop with ``call_soon_threadsafe``.

Real-hardware status: MidiInputSource has only been exercised with injected mido messages; see BUILD.md.
"""
from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

from .simulate import PlayedNote


@dataclass(frozen=True, slots=True)
class NoteEvent:
    kind: str  # "on" or "off"
    pitch: int
    velocity: int
    t: float  # time.perf_counter() when the event reached the app
    wall_ms: float = 0.0  # time.time() * 1000 at the same moment, for cross-process latency measurement


Sink = Callable[[NoteEvent], None]


def now_event(kind: str, pitch: int, velocity: int) -> NoteEvent:
    return NoteEvent(kind, pitch, velocity, time.perf_counter(), time.time() * 1000.0)


class NoteSource:
    name = "source"

    def start(self, sink: Sink, loop: asyncio.AbstractEventLoop) -> None:
        raise NotImplementedError

    def stop(self) -> None:
        pass


class VirtualSource(NoteSource):
    """Events arrive as WebSocket messages, already on the loop thread."""
    name = "virtual"

    def __init__(self):
        self._sink: Sink | None = None

    def start(self, sink: Sink, loop: asyncio.AbstractEventLoop) -> None:
        self._sink = sink

    def feed(self, kind: str, pitch: int, velocity: int = 80) -> None:
        if self._sink is None or kind not in ("on", "off") or not 0 <= pitch <= 127:
            return
        self._sink(now_event(kind, pitch, max(0, min(127, velocity))))

    def stop(self) -> None:
        self._sink = None


class ReplaySource(NoteSource):
    """Plays ``notes`` (times relative to ``t0``, a perf_counter value) from a background thread."""
    name = "simulator"

    def __init__(self, notes: list[PlayedNote], t0: float):
        events = []
        for n in notes:
            events.append((n.on, 1, n.pitch, n.velocity))
            events.append((n.off, 0, n.pitch, 0))
        events.sort()
        self._events = events
        self._t0 = t0
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self, sink: Sink, loop: asyncio.AbstractEventLoop) -> None:
        def run():
            for at, is_on, pitch, vel in self._events:
                target = self._t0 + at
                while True:  # coarse sleep, then a short spin for sub-millisecond accuracy
                    remaining = target - time.perf_counter()
                    if self._stop.is_set():
                        return
                    if remaining <= 0:
                        break
                    time.sleep(min(0.05, remaining - 0.002) if remaining > 0.003 else 0)
                ev = now_event("on" if is_on else "off", pitch, vel)
                try:
                    loop.call_soon_threadsafe(sink, ev)
                except RuntimeError:  # loop closed
                    return

        self._thread = threading.Thread(target=run, name="pianalytics-replay", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=1.0)


def list_midi_inputs() -> dict:
    """Input port names for the device picker. Never raises: no backend or no device is a normal state."""
    try:
        import mido
        return {"available": True, "ports": list(mido.get_input_names()), "error": None}
    except Exception as exc:  # backend missing (python-rtmidi not installed) or driver error
        return {"available": False, "ports": [], "error": f"{type(exc).__name__}: {exc}"}


class MidiInputSource(NoteSource):
    """Thin adapter over mido/python-rtmidi. Only note-on/note-off are forwarded (sustain pedal not scored)."""
    name = "midi"

    def __init__(self, port_name: str | None = None):
        self.port_name = port_name
        self._port = None
        self._sink: Sink | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

    def _on_message(self, msg) -> None:
        """Runs on the rtmidi thread: stamp immediately, hand over to the loop, do nothing else here."""
        if msg.type == "note_on" and msg.velocity > 0:
            ev = now_event("on", msg.note, msg.velocity)
        elif msg.type == "note_off" or (msg.type == "note_on" and msg.velocity == 0):
            ev = now_event("off", msg.note, 0)
        else:
            return
        loop, sink = self._loop, self._sink
        if loop is not None and sink is not None:
            try:
                loop.call_soon_threadsafe(sink, ev)
            except RuntimeError:
                pass

    def start(self, sink: Sink, loop: asyncio.AbstractEventLoop) -> None:
        import mido
        self._sink, self._loop = sink, loop
        names = mido.get_input_names()
        if not names:
            raise RuntimeError("no MIDI input devices found: is the piano connected and switched on?")
        name = self.port_name if self.port_name in names else names[0]
        self.port_name = name
        self._port = mido.open_input(name, callback=self._on_message)

    def stop(self) -> None:
        self._sink = None
        if self._port is not None:
            try:
                self._port.close()
            finally:
                self._port = None
