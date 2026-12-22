"""WebSocket play loop: ``/ws/play``, and the sound of the piano: ``/ws/midi``.

``/ws/midi`` is open for as long as the app is. The page hands its notes straight to the audio thread.

Server -> client:
    [status, data1, data2]   (a note on 144, a note off 128 or the sustain pedal 176, as in MIDI)
    {"state": "connected" | "disconnected" | "waiting" | "busy", "port"}
Client -> server: anything: the MIDI settings changed, read them again.

``/ws/play``:

Client -> server (JSON):
    {"type": "start", "piece_id", "first_bar", "last_bar", "tempo_percent", "hands",
     "source": "virtual" | "simulator" | "midi", "port"?: str, "lead_in"?: float, "seed"?: int,
     "profile"?: "learner" | "perfect", "session_step"?: str, "run"?: int}   ("run" comes back on every message of the take)
    {"type": "note", "kind": "on" | "off", "pitch": int, "velocity": int}   (virtual keyboard)
    {"type": "stop"}
    {"type": "cancel"}   (end the take without judging or keeping it)
    {"type": "pause"} / {"type": "resume"}   (a paused take ignores notes; it resumes a second before where it stopped)
    {"type": "listen", "source": "midi" | "virtual", "port"?: str}   (note-by-note learning: raw notes, no take)
    {"type": "unlisten"}
    {"type": "ping", "client": float}   (clock sync)
    A note may carry "age_ms": how long ago the browser saw it (Web MIDI and key presses have their own time stamps).
Server -> client:
    {"type": "pong", "client", "server_ms"}
    {"type": "started", "passage", "end_time", "expected", "source", "port"?}
    {"type": "judgement", "verdict", "pitch", "time", "expected_id", "offset", "bar", "hand", "wall_ms"?}
    {"type": "note_off", "pitch", "time"}
    {"type": "paused", "time"} / {"type": "resumed", "time"}   (take time; a paused take never counts for the ladder)
    {"type": "result", "take_id", "summary", "feedback"?, "latency_ms"}
        A result with "demo": true was the simulated pianist's: judged and shown, never kept or rewarded.
    {"type": "discarded", "stopped_early", "source"}   (instead of a result: nothing was played, or the music never began)
    {"type": "listening", "source", "port"?}
    {"type": "input", "kind": "on" | "off", "pitch", "velocity"}   (while listening)
    {"type": "pedal", "down": bool}   (the sustain pedal, in a take or while listening)
    {"type": "midi", "state": "connected" | "disconnected" | "waiting" | "busy", "port"?}   (a take pauses on "disconnected")
    {"type": "error", "message", "context"?: "listen"}

The sound, listening and a take share the MIDI port through one :class:`~pianalytics.inputs.MidiHub`. Starting a take
still ends the listening, and the client asks to listen again when it goes back to a note-by-note step.

Nothing in the event path blocks: input threads hand events to the loop, scoring is microseconds, sends
go through a queue drained by one sender task, and file I/O (saving the take, progress) runs in a worker
thread after the take.
"""
from __future__ import annotations

import asyncio
import json
import logging
import statistics
import time
from collections.abc import Callable

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool

from .inputs import MAX_AGE_MS, MidiHub, MidiOptions, NoteEvent, NoteSource, ReplaySource, VirtualSource, list_midi_inputs
from .score import Score
from .aligner import AlignerConfig
from .live import LiveSession
from .settings import Settings
from .simulate import PerformerProfile, simulate_performance
from .takes import Passage

log = logging.getLogger(__name__)
TICK_S = 0.005
# Called once per finished take, in a worker thread: (piece_id, passage, take, meta) -> result fields.
# It stores the take and must return its id as "take_id" (the teacher's after_take does both).
FinishTake = Callable[[str, Passage, dict, dict], dict]


def _latency_stats(values: list[float]) -> dict:
    if not values:
        return {"count": 0}
    v = sorted(values)
    return {"count": len(v), "p50": round(statistics.median(v), 3), "p95": round(v[min(len(v) - 1, int(0.95 * len(v)))], 3),
            "max": round(v[-1], 3)}


def register_play_socket(app: FastAPI, scores: Callable[[str], Score], finish_take: FinishTake,
                         settings: Callable[[], Settings] = Settings) -> None:
    @app.get("/api/midi/ports")
    async def midi_ports():
        return await run_in_threadpool(list_midi_inputs)

    hub = app.state.midi = MidiHub()

    async def midi_settings() -> tuple[str | None, MidiOptions]:
        m = (await run_in_threadpool(settings)).midi
        return m.input_port, MidiOptions(m.latency_ms, m.min_velocity, m.debounce_ms)

    @app.websocket("/ws/midi")
    async def sound(ws: WebSocket):
        await ws.accept()
        out: asyncio.Queue = asyncio.Queue()

        def note(ev: NoteEvent) -> None:
            out.put_nowait("[176,64,%d]" % ev.velocity if ev.kind == "pedal" else
                           "[%d,%d,%d]" % (144 if ev.kind == "on" else 128, ev.pitch, ev.velocity))

        def status(state: str, port: str | None) -> None:
            out.put_nowait(json.dumps({"state": state, "port": port}))

        async def sender() -> None:
            try:
                while True:
                    await ws.send_text(await out.get())
            except (WebSocketDisconnect, RuntimeError):  # the page has gone; the loop below hears of it too
                pass

        send_task = asyncio.create_task(sender())
        source = None
        try:
            port, options = await midi_settings()
            source = await hub.listen(port, options, note, status)
            status("connected" if source.connected else "busy" if hub.busy else "waiting", source.port_name)
            while True:
                await ws.receive_text()
                await hub.configure(*await midi_settings())
        except (WebSocketDisconnect, RuntimeError):
            pass
        except Exception:
            log.exception("the piano cannot be listened to")
        finally:
            send_task.cancel()
            if source is not None:
                source.stop()

    @app.websocket("/ws/play")
    async def play(ws: WebSocket):
        await ws.accept()
        loop = asyncio.get_running_loop()
        out: asyncio.Queue = asyncio.Queue()
        cur: dict = {"session": None, "source": None, "ticker": None, "meta": None, "listener": None, "run": None}

        async def sender():
            while True:
                msg = await out.get()
                if msg is None:
                    return
                t_in = msg.pop("_t", None)
                await ws.send_text(json.dumps(msg))
                if t_in is not None and cur["session"] is not None:
                    cur["session"].latencies_ms.append((time.perf_counter() - t_in) * 1000.0)

        send_task = asyncio.create_task(sender())

        def put(msg: dict) -> None:
            """A message about the running take, marked with the client's number for it: a take left behind cannot be
            taken for the next one."""
            out.put_nowait(msg if cur["run"] is None else msg | {"run": cur["run"]})

        def sink(ev: NoteEvent) -> None:
            s = cur["session"]
            if s is None:
                return
            for m in s.on_event(ev):
                m["_t"] = ev.t
                put(m)

        async def end_take(keep: bool = True) -> None:
            s: LiveSession | None = cur["session"]
            if s is None or s.finished:
                return
            now = time.perf_counter()
            for m in s.tick(now) if keep else ():
                put(m)
            take = s.finish(now)
            src, cur["source"] = cur["source"], None
            ticker, cur["ticker"] = cur["ticker"], None
            if ticker is not None and ticker is not asyncio.current_task():
                ticker.cancel()
            if src is not None:
                await run_in_threadpool(src.stop)
            meta = cur["meta"]
            if not keep or not take["played"] or not take["summary"]["expected"]:  # nothing was played, or it ended before the first note: not a take
                put({"type": "discarded", "stopped_early": take["stopped_early"], "source": meta["source"]})
                return
            latency = _latency_stats(s.latencies_ms)
            take["latency_ms"] = latency
            take["source"] = meta["source"]
            take["paused"] = s.was_paused
            try:
                extra = await run_in_threadpool(finish_take, meta["piece_id"], s.passage, take, meta)
            except Exception:  # e.g. the piece was deleted meanwhile, or the disk is full: say so, or the player waits for ever
                log.exception("the take could not be saved")
                put({"type": "error", "message": "the take could not be saved"})
                return
            put({"type": "result", "summary": take["summary"], "latency_ms": latency, **extra})

        async def ticker_loop():
            try:
                while True:
                    await asyncio.sleep(TICK_S)
                    s = cur["session"]
                    if s is None or s.finished:
                        return
                    now = time.perf_counter()
                    for m in s.tick(now):
                        put(m)
                    if s.due(now):
                        await end_take()
                        return
            except asyncio.CancelledError:
                pass

        def midi_status(state: str, port: str | None) -> None:
            """The piano went away or came back. A running take pauses, so nothing is marked missed meanwhile."""
            out.put_nowait({"type": "midi", "state": state, "port": port})
            s = cur["session"]
            if state == "disconnected" and s is not None and not s.finished and (msg := s.pause(time.perf_counter())):
                cur["meta"]["paused"] = True
                put(msg)

        async def midi_source(req: dict, to: Callable[[NoteEvent], None], wait: bool) -> NoteSource:
            port, options = await midi_settings()
            return await hub.listen(req.get("port") or port, options, to, midi_status, wait)

        def listen_sink(ev: NoteEvent) -> None:
            if ev.kind == "pedal":
                out.put_nowait({"type": "pedal", "down": ev.velocity > 0})
                return
            out.put_nowait({"type": "input", "kind": ev.kind, "pitch": ev.pitch, "velocity": ev.velocity})

        async def stop_listen() -> None:
            src, cur["listener"] = cur["listener"], None
            if src is not None:
                await run_in_threadpool(src.stop)

        async def start_listen(req: dict) -> None:
            if cur["session"] is not None and not cur["session"].finished:
                out.put_nowait({"type": "error", "message": "a take is running", "context": "listen"})
                return
            await stop_listen()
            kind = req.get("source")
            if kind != "midi":  # the virtual keyboard is read in the browser itself
                out.put_nowait({"type": "listening", "source": "virtual"})
                return
            try:
                source = await midi_source(req, listen_sink, wait=True)
            except Exception as exc:  # e.g. no MIDI device, or the port is busy
                out.put_nowait({"type": "error", "message": f"could not open the MIDI input: {exc}", "context": "listen"})
                return
            cur["listener"] = source
            out.put_nowait({"type": "listening", "source": "midi", "port": source.port_name if source.connected else None})
            if not source.connected:
                midi_status("busy" if hub.busy else "waiting", source.port_name)

        async def start_take(req: dict) -> None:
            await stop_listen()  # one owner of the MIDI port at a time
            if cur["session"] is not None and not cur["session"].finished:
                await end_take(keep=False)
            cur["run"] = req.get("run")
            piece_id = str(req.get("piece_id", ""))
            try:
                score = await run_in_threadpool(scores, piece_id)
            except KeyError:
                out.put_nowait({"type": "error", "message": "no such piece"})
                return
            n = len(score.bars)
            first = max(1, min(n, int(req.get("first_bar", 1))))
            last = max(first, min(n, int(req.get("last_bar", n))))
            tempo = float(req.get("tempo_percent", 100))
            if tempo not in (50.0, 70.0, 100.0):
                tempo = max(25.0, min(150.0, tempo))
            hands = req.get("hands", "both") if req.get("hands") in ("L", "R", "both") else "both"
            passage = Passage(first, last, tempo, max(0.0, min(15.0, float(req.get("lead_in", 2.0)))), hands)
            prefs = await run_in_threadpool(settings)
            th = prefs.thresholds()
            kind = req.get("source", "virtual")
            delay = {"simulator": 0.0, "midi": prefs.midi.latency_ms}.get(kind, MAX_AGE_MS) / 1000.0
            session = LiveSession(score, passage, AlignerConfig.live(th["good_ms"], th["outer_ms"], prefs.midi.follow), delay)
            source: NoteSource | None
            if kind == "simulator":
                profile = PerformerProfile.perfect() if req.get("profile") == "perfect" else PerformerProfile.learner(seed=int(req.get("seed", 0)))
                notes = simulate_performance(passage.timed_notes(score), profile)
                t0 = time.perf_counter() + 0.05  # leave the started message time to arrive
                source = ReplaySource(notes, t0)
            elif kind == "midi":
                source = None
                t0 = None
            else:
                kind = "virtual"
                source = VirtualSource()
                t0 = None
            try:
                if source is None:
                    source = await midi_source(req, sink, wait=False)
                else:
                    await run_in_threadpool(source.start, sink, loop)
            except Exception as exc:  # e.g. no MIDI device
                put({"type": "error", "message": f"could not start {kind} input: {exc}"})
                return
            t0 = t0 if t0 is not None else time.perf_counter()
            cur.update(session=session, source=source, meta={"piece_id": piece_id, "source": kind,
                                                             "session_step": req.get("session_step")})
            started = session.start(t0)
            started["source"] = kind
            if kind == "midi":
                started["port"] = source.port_name
            started["starts_in"] = round(t0 - time.perf_counter(), 4)
            put(started)
            cur["ticker"] = asyncio.create_task(ticker_loop())

        try:
            while True:
                req = json.loads(await ws.receive_text())
                typ = req.get("type")
                if typ == "ping":  # clock sync for the browser's latency measurement
                    out.put_nowait({"type": "pong", "client": req.get("client"), "server_ms": time.time() * 1000.0})
                elif typ == "note":
                    src = cur["source"]
                    if isinstance(src, VirtualSource):
                        src.feed(req.get("kind", ""), int(req.get("pitch", -1)), int(req.get("velocity", 80)),
                                 float(req.get("age_ms") or 0.0))
                elif typ == "start":
                    await start_take(req)
                elif typ == "stop":
                    await end_take()
                elif typ == "cancel":
                    await end_take(keep=False)
                elif typ in ("pause", "resume"):
                    s = cur["session"]
                    if s is None or s.finished:
                        continue
                    now = time.perf_counter()
                    src = cur["source"]
                    if typ == "pause":
                        msg = s.pause(now)
                        if msg and isinstance(src, ReplaySource):
                            src.pause()
                    else:
                        msg = s.resume(now)
                        if msg and isinstance(src, ReplaySource):
                            src.resume(s.t0)
                    if msg:
                        cur["meta"]["paused"] = True
                        put(msg)
                elif typ == "listen":
                    await start_listen(req)
                elif typ == "unlisten":
                    await stop_listen()
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            for src in (cur["source"], cur["listener"]):
                if src is not None:
                    await run_in_threadpool(src.stop)
            if cur["ticker"] is not None:
                cur["ticker"].cancel()
            out.put_nowait(None)
            try:
                await asyncio.wait_for(send_task, timeout=1.0)
            except (asyncio.TimeoutError, Exception):
                send_task.cancel()


__all__ = ["register_play_socket"]
