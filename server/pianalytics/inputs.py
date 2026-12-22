"""Note-event sources behind one interface.

Every source delivers :class:`NoteEvent` objects to a sink on the asyncio event-loop thread, stamped with
``time.perf_counter()`` at the moment the event reached the app:

* :class:`VirtualSource` - notes typed or clicked in the browser's virtual keyboard (sent over the WebSocket);
* :class:`ReplaySource` - a simulated pianist replaying a performance from its own thread, the same way the
  MIDI driver thread delivers events, so the live path is exercised end to end without hardware;
* :class:`MidiInputSource` - the thin adapter for a real USB MIDI piano (mido + python-rtmidi). Its callback
  runs on rtmidi's thread and hands events to the loop with ``call_soon_threadsafe``. It survives the piano
  being unplugged or switched off: a watcher notices, says so, and opens the port again when it comes back.

A MIDI port can be opened once (on Windows, by one program and one time only), but several parts of the app want the
notes at the same time: the sound of the piano, the lesson that follows it and the take that judges it.
:class:`MidiHub` opens the port for all of them and passes every note on.

Every MIDI source runs its messages through one :class:`NoteFilter`, which takes out what is not playing (key
bounce, ghost touches, hung notes), reads the sustain pedal and corrects for the setup's measured delay.

Real-hardware status: MidiInputSource has only been exercised with injected mido messages; see BUILD.md.
"""
from __future__ import annotations

import asyncio
import logging
import re
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, replace

from .simulate import PlayedNote

log = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class NoteEvent:
    kind: str  # "on", "off" or "pedal" (velocity 127 down, 0 up)
    pitch: int
    velocity: int
    t: float  # time.perf_counter() when the event reached the app
    wall_ms: float = 0.0  # time.time() * 1000 at the same moment, for cross-process latency measurement


Sink = Callable[[NoteEvent], None]
StatusSink = Callable[[str, "str | None"], None]  # ("connected" | "disconnected" | "waiting" | "busy", port name)


@dataclass(frozen=True)
class MidiOptions:
    """What Settings say about reading the piano."""
    latency_ms: float = 0.0  # the setup's delay, measured by the calibration: events are moved this much earlier
    min_velocity: int = 1  # softer touches are brushes against a key, not notes
    debounce_ms: float = 30.0  # a second strike of a key this soon is contact bounce; no hand repeats that fast


class NoteFilter:
    """Raw channel messages in, clean note events out. One per connection; pure apart from the time stamp."""

    def __init__(self, options: MidiOptions = MidiOptions(), clock: Callable[[str, int, int], NoteEvent] | None = None):
        self.o = options
        self._stamp = clock or now_event
        self._down: dict[int, float] = {}  # sounding keys -> when struck
        self._last_on: dict[int, float] = {}
        self._pedal = False

    def _event(self, kind: str, pitch: int, velocity: int) -> NoteEvent:
        ev = self._stamp(kind, pitch, velocity)
        shift = self.o.latency_ms / 1000.0
        return replace(ev, t=ev.t - shift) if shift else ev

    def message(self, status: int, d1: int, d2: int) -> list[NoteEvent]:
        kind = status & 0xF0
        if kind == 0x90 and d2 > 0:
            return self._on(d1, d2)
        if kind in (0x80, 0x90):
            return [self._event("off", d1, 0)] if self._down.pop(d1, None) is not None else []
        if kind == 0xB0 and d1 == 64:
            down = d2 >= 64
            if down == self._pedal:  # a half-pedalling piano sends a stream of values: only the change matters
                return []
            self._pedal = down
            return [self._event("pedal", 0, 127 if down else 0)]
        if kind == 0xB0 and d1 in (120, 123):  # all sound off, all notes off
            return self.release_all()
        return []

    def _on(self, pitch: int, velocity: int) -> list[NoteEvent]:
        if velocity < self.o.min_velocity:
            return []
        ev = self._event("on", pitch, velocity)
        last = self._last_on.get(pitch)
        if last is not None and (ev.t - last) * 1000.0 < self.o.debounce_ms:
            if pitch not in self._down:  # it bounced off and on again: the key is still held
                self._down[pitch] = ev.t
            return []
        self._last_on[pitch] = ev.t
        self._down[pitch] = ev.t
        return [ev]

    def release_all(self) -> list[NoteEvent]:
        """Everything up: the piano went away, or said so. No note is left hanging."""
        out = [self._event("off", p, 0) for p in self._down]
        self._down.clear()
        if self._pedal:
            self._pedal = False
            out.append(self._event("pedal", 0, 0))
        return out


# ports a computer offers that no piano is behind
_NOT_A_PIANO = re.compile(r"midi through|through port|gs wavetable|microsoft|rtmidi|virtual raw|iac driver|network session|announce", re.I)


def port_key(name: str) -> str:
    """A port's name without the numbers the system adds, which change with the socket or the order of plugging in
    (``Digital Piano:Digital Piano MIDI 1 28:0`` on Linux, ``Digital Piano 1`` on Windows)."""
    return re.sub(r"(\s+\d+(:\d+)?)+$", "", name).strip().lower()


def pick_port(names: list[str], wanted: str | None) -> str | None:
    """The port to open: the chosen one, the same piano under a new number, else the first that looks like one."""
    if wanted:
        if wanted in names:
            return wanted
        same = next((n for n in names if port_key(n) == port_key(wanted)), None)
        if same:
            return same
    real = [n for n in names if not _NOT_A_PIANO.search(n)]
    return next(iter(real or ([] if not wanted else names)), None)


def now_event(kind: str, pitch: int, velocity: int) -> NoteEvent:
    return NoteEvent(kind, pitch, velocity, time.perf_counter(), time.time() * 1000.0)


class NoteSource:
    name = "source"
    on_status: StatusSink | None = None  # told (on the loop) when a MIDI piano goes away and comes back
    connected = False  # a MIDI piano is there and open

    def start(self, sink: Sink, loop: asyncio.AbstractEventLoop) -> None:
        raise NotImplementedError

    def stop(self) -> None:
        pass


MAX_AGE_MS = 100.0  # a browser note older than this is taken as this old: the take waits no longer for one


class VirtualSource(NoteSource):
    """Events arrive as WebSocket messages, already on the loop thread."""
    name = "virtual"

    def __init__(self):
        self._sink: Sink | None = None

    def start(self, sink: Sink, loop: asyncio.AbstractEventLoop) -> None:
        self._sink = sink

    def feed(self, kind: str, pitch: int, velocity: int = 80, age_ms: float = 0.0) -> None:
        """``age_ms``: how long ago the browser saw the event (its own time stamp), so the trip here is not
        charged to the player."""
        if self._sink is None or kind not in ("on", "off", "pedal") or not 0 <= pitch <= 127:
            return
        ev = now_event(kind, pitch, max(0, min(127, velocity)))
        age = max(0.0, min(MAX_AGE_MS, age_ms))
        self._sink(replace(ev, t=ev.t - age / 1000.0) if age else ev)

    def stop(self) -> None:
        self._sink = None


class ReplaySource(NoteSource):
    """Plays ``notes`` (times relative to ``t0``, a perf_counter value) from a background thread, or from an
    asyncio task where there are no threads (Pyodide, in the Android app). Pausable, for paused takes."""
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
        self._task: asyncio.Task | None = None
        self._lock = threading.Lock()
        self._paused = False

    def pause(self) -> None:
        with self._lock:
            self._paused = True

    def resume(self, take_t0: float) -> None:
        """Carry on with the take's new time zero. Events are played in order, so none is played twice."""
        with self._lock:
            self._paused = False
            self._t0 = take_t0

    def _target(self, at: float) -> float | None:
        with self._lock:
            return None if self._paused else self._t0 + at

    def start(self, sink: Sink, loop: asyncio.AbstractEventLoop) -> None:
        if not threads_available():
            self._task = loop.create_task(self._run_async(sink))
            return

        def run():
            for at, is_on, pitch, vel in self._events:
                while True:  # coarse sleep, then a short spin for sub-millisecond accuracy
                    if self._stop.is_set():
                        return
                    target = self._target(at)
                    if target is None:  # paused
                        time.sleep(0.01)
                        continue
                    remaining = target - time.perf_counter()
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

    async def _run_async(self, sink: Sink) -> None:
        for at, is_on, pitch, vel in self._events:
            while True:
                if self._stop.is_set():
                    return
                target = self._target(at)
                if target is None:
                    await asyncio.sleep(0.01)
                    continue
                remaining = target - time.perf_counter()
                if remaining <= 0:
                    break
                await asyncio.sleep(min(0.05, remaining))
            sink(now_event("on" if is_on else "off", pitch, vel))

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=1.0)
        if self._task is not None:
            self._task.cancel()


def threads_available() -> bool:
    """False in Pyodide (the Android app), where Python has no threads."""
    return sys.platform != "emscripten"


class MidiBackend:
    """Where USB MIDI comes from. The default is mido/python-rtmidi; the Android app installs its own, which
    reads Android's MIDI service through the app shell (see ``pianalytics.embedded``)."""

    def inputs(self) -> dict:
        return _mido_inputs()

    def source(self, port_name: str | None, options: MidiOptions = MidiOptions(), wait: bool = False) -> NoteSource:
        return MidiInputSource(port_name, options, wait)


midi_backend = MidiBackend()


def list_midi_inputs() -> dict:
    """Input port names for the device picker, and the one that would be used if none is chosen. Never raises:
    no backend or no device is a normal state."""
    found = midi_backend.inputs()
    return found | {"suggested": pick_port(found["ports"], None)}


def open_midi_source(port_name: str | None, options: MidiOptions = MidiOptions(), wait: bool = False) -> NoteSource:
    """``wait``: start even with no piano connected, and pick it up when it is."""
    return midi_backend.source(port_name, options, wait)


def _mido_inputs() -> dict:
    try:
        import mido
        return {"available": True, "ports": list(mido.get_input_names()), "error": None}
    except Exception as exc:  # backend missing (python-rtmidi not installed) or driver error
        return {"available": False, "ports": [], "error": f"{type(exc).__name__}: {exc}"}


class MidiInputSource(NoteSource):
    """A USB MIDI piano through mido/python-rtmidi."""
    name = "midi"
    WATCH_S = 1.0  # how often to look whether the piano is still there

    def __init__(self, port_name: str | None = None, options: MidiOptions = MidiOptions(), wait: bool = False):
        self.wanted = port_name
        self.port_name = port_name
        self._wait = wait
        self._filter = NoteFilter(options)
        self._port = None
        self._sink: Sink | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._stop = threading.Event()
        self._watcher: threading.Thread | None = None

    @property
    def connected(self) -> bool:
        return self._port is not None

    def _call(self, fn, *args) -> None:
        if self._loop is not None:
            try:
                self._loop.call_soon_threadsafe(fn, *args)
            except RuntimeError:  # the loop has closed
                pass

    def _emit(self, events: list[NoteEvent]) -> None:
        sink = self._sink
        if sink is not None:
            for ev in events:
                self._call(sink, ev)

    def _status(self, state: str) -> None:
        if self.on_status is not None:
            self._call(self.on_status, state, self.port_name)

    def _on_message(self, msg) -> None:
        """Runs on the rtmidi thread: stamp and filter at once, hand over to the loop, do nothing else here."""
        if msg.type in ("note_on", "note_off", "control_change"):
            b = msg.bytes()
            self._emit(self._filter.message(b[0], b[1], b[2]))

    def _open(self, names: list[str]) -> bool:
        import mido
        name = pick_port(names, self.wanted)
        if name is None:
            return False
        self.port_name = name
        self._port = mido.open_input(name, callback=self._on_message)
        return True

    def _close(self) -> None:
        port, self._port = self._port, None
        if port is not None:
            try:
                port.close()
            except Exception:  # the driver may already have let go of it
                pass

    def start(self, sink: Sink, loop: asyncio.AbstractEventLoop) -> None:
        import mido
        self._sink, self._loop = sink, loop
        names: list[str] = []
        try:
            names = mido.get_input_names()
            if not self._open(names) and not self._wait:
                raise RuntimeError("no MIDI input devices found: is the piano connected and switched on?")
        except Exception:  # the driver failed, or the port is there but will not open: another program has it
            if not self._wait:
                raise
        if not self.connected:  # the watcher keeps trying
            self._status("busy" if pick_port(names, self.wanted) else "waiting")
        self._watcher = threading.Thread(target=self._watch, name="pianalytics-midi-watch", daemon=True)
        self._watcher.start()

    def _watch(self) -> None:
        import mido
        while not self._stop.wait(self.WATCH_S):
            try:
                names = mido.get_input_names()
                if self._port is not None and self.port_name not in names:
                    self._close()
                    self._emit(self._filter.release_all())
                    self._status("disconnected")
                elif self._port is None and self._open(names):
                    self._status("connected")
            except Exception:  # a driver mid-change: look again in a second
                continue

    def stop(self) -> None:
        self._stop.set()
        self._sink = None
        if self._watcher is not None:
            self._watcher.join(timeout=2.0)
        self._close()


class HubSource(NoteSource):
    """One listener of a :class:`MidiHub`. It hears a key go up only if it heard it go down."""
    name = "midi"

    def __init__(self, hub: MidiHub, sink: Sink, on_status: StatusSink | None):
        self._hub, self._sink, self.on_status = hub, sink, on_status
        self._down: set[int] = set()
        self._pedal = False

    @property
    def port_name(self) -> str | None:
        return self._hub.port_name

    @property
    def connected(self) -> bool:
        return self._hub.connected

    def _hear(self, ev: NoteEvent) -> None:
        if ev.kind == "on":
            self._down.add(ev.pitch)
        elif ev.kind == "off":
            if ev.pitch not in self._down:
                return
            self._down.discard(ev.pitch)
        elif ev.kind == "pedal":
            if (ev.velocity > 0) == self._pedal:
                return
            self._pedal = ev.velocity > 0
        self._sink(ev)

    def _release(self) -> None:
        for p in sorted(self._down):
            self._hear(now_event("off", p, 0))
        self._hear(now_event("pedal", 0, 0))

    def stop(self) -> None:
        """Safe from any thread, and does not wait for the port to close."""
        self._hub._leave(self)


class MidiHub:
    """The one owner of the MIDI port. It is open while anybody listens; whoever joined first hears each note first."""

    def __init__(self) -> None:
        self._listeners: list[HubSource] = []
        self._source: NoteSource | None = None
        self._wanted: str | None = None
        self._options = MidiOptions()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._lock = asyncio.Lock()
        self._state: tuple[str, str | None] = ("waiting", None)
        self._joining = 0  # listeners on their way in, for whom the port stays open
        self._closing: asyncio.Future | None = None

    @property
    def connected(self) -> bool:
        return self._source is not None and self._source.connected

    @property
    def port_name(self) -> str | None:
        return getattr(self._source, "port_name", None)

    @property
    def busy(self) -> bool:
        """The piano is there, but another program has it."""
        return self._state[0] == "busy" and not self.connected

    async def listen(self, port: str | None, options: MidiOptions, sink: Sink, on_status: StatusSink | None = None,
                     wait: bool = True) -> HubSource:
        """Join in, opening the port if nobody has yet. ``port`` None: whichever is open, else the first piano found.
        Without ``wait`` a missing piano is an error; with it, the listener is told when one appears."""
        sub = HubSource(self, sink, on_status)
        self._joining += 1
        try:
            async with self._lock:
                self._loop = asyncio.get_running_loop()
                await self._open(port if port or self._source is None else self._wanted, options)
                if not wait and not self.connected:
                    raise RuntimeError("another program is using the piano" if self.busy else
                                       "no MIDI input devices found: is the piano connected and switched on?")
                self._listeners.append(sub)
        finally:
            self._joining -= 1
            self._close_if_unused()
        return sub

    async def configure(self, port: str | None, options: MidiOptions) -> None:
        """The settings changed: everybody listening moves along."""
        async with self._lock:
            if self._source is not None:
                await self._open(port, options)

    async def _open(self, port: str | None, options: MidiOptions) -> None:
        if self._source is not None and port == self._wanted and options == self._options:
            return
        if self._source is not None:
            for sub in tuple(self._listeners):
                sub._release()
            self._close()
        if self._closing is not None:  # a port cannot be opened again before it is closed
            await self._closing
        self._wanted, self._options = port, options
        source = open_midi_source(port, options, wait=True)
        source.on_status = lambda state, name, s=source: self._status(s, state, name)
        self._source, self._state = source, ("waiting", port)
        try:
            await _off_loop(source.start, lambda ev, s=source: self._hear(s, ev), self._loop)
        except Exception:
            self._source = None
            raise
        await asyncio.sleep(0)  # what start() had to say about the port arrives first
        if source.connected:
            self._status(source, "connected", self.port_name)

    def _close(self) -> None:
        """Lets go of the port, in a thread: it is closed even if the loop is just stopping."""
        source, self._source = self._source, None
        if source is not None and threads_available():
            self._closing = asyncio.get_running_loop().run_in_executor(None, source.stop)
        elif source is not None:
            source.stop()

    def _close_if_unused(self) -> None:
        if not self._listeners and not self._joining:
            self._close()

    def _leave(self, sub: HubSource) -> None:
        def leave() -> None:
            if sub in self._listeners:
                self._listeners.remove(sub)
                self._close_if_unused()
        try:
            here = asyncio.get_running_loop()
        except RuntimeError:
            here = None
        if here is self._loop:
            leave()
            return
        try:
            self._loop.call_soon_threadsafe(leave)
        except RuntimeError:  # the loop has closed, and the port with it
            pass

    def _hear(self, source: NoteSource, ev: NoteEvent) -> None:
        if source is self._source:
            for sub in tuple(self._listeners):
                try:
                    sub._hear(ev)
                except Exception:  # one listener's trouble must not silence the others
                    log.exception("a MIDI listener failed")

    def _status(self, source: NoteSource, state: str, port: str | None) -> None:
        if source is not self._source or (state, port) == self._state:
            return
        self._state = (state, port)
        for sub in tuple(self._listeners):
            if sub.on_status is not None:
                sub.on_status(state, port)


async def _off_loop(fn: Callable, *args) -> None:
    """Opening and closing a port can block; Pyodide has no threads (and does not block)."""
    if threads_available():
        await asyncio.get_running_loop().run_in_executor(None, fn, *args)
    else:
        fn(*args)
