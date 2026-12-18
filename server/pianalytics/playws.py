"""WebSocket play loop: ``/ws/play``.

Client -> server (JSON):
    {"type": "start", "piece_id", "first_bar", "last_bar", "tempo_percent", "hands",
     "source": "virtual" | "simulator" | "midi", "port"?: str, "lead_in"?: float, "seed"?: int,
     "profile"?: "learner" | "perfect", "session_step"?: str}
    {"type": "note", "kind": "on" | "off", "pitch": int, "velocity": int}   (virtual keyboard)
    {"type": "stop"}
    {"type": "ping", "client": float}   (clock sync)
Server -> client:
    {"type": "pong", "client", "server_ms"}
    {"type": "started", "passage", "end_time", "expected", "source", "port"?}
    {"type": "judgement", "verdict", "pitch", "time", "expected_id", "offset", "bar", "hand", "wall_ms"?}
    {"type": "note_off", "pitch", "time"}
    {"type": "result", "take_id", "summary", "feedback"?, "latency_ms"}
    {"type": "error", "message"}

Nothing in the event path blocks: input threads hand events to the loop, scoring is microseconds, sends
go through a queue drained by one sender task, and file I/O (saving the take, progress) runs in a worker
thread after the take.
"""
from __future__ import annotations

import asyncio
import json
import statistics
import time
from collections.abc import Callable

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool

from .inputs import MidiInputSource, NoteEvent, NoteSource, ReplaySource, VirtualSource, list_midi_inputs
from .library import Library
from .live import LiveSession
from .simulate import PerformerProfile, simulate_performance
from .takes import Passage

TICK_S = 0.005
# Called after each finished take, in a worker thread: (piece_id, passage, take, meta) -> extra result fields
AfterTake = Callable[[str, Passage, dict, dict], dict]


def _latency_stats(values: list[float]) -> dict:
    if not values:
        return {"count": 0}
    v = sorted(values)
    return {"count": len(v), "p50": round(statistics.median(v), 3), "p95": round(v[min(len(v) - 1, int(0.95 * len(v)))], 3),
            "max": round(v[-1], 3)}


def register_play_socket(app: FastAPI, library: Library, after_take: list[AfterTake]) -> None:
    @app.get("/api/midi/ports")
    async def midi_ports():
        return await run_in_threadpool(list_midi_inputs)

    @app.websocket("/ws/play")
    async def play(ws: WebSocket):
        await ws.accept()
        loop = asyncio.get_running_loop()
        out: asyncio.Queue = asyncio.Queue()
        cur: dict = {"session": None, "source": None, "ticker": None, "meta": None}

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

        def sink(ev: NoteEvent) -> None:
            s = cur["session"]
            if s is None:
                return
            for m in s.on_event(ev):
                m["_t"] = ev.t
                out.put_nowait(m)

        async def end_take() -> None:
            s: LiveSession | None = cur["session"]
            if s is None or s.finished:
                return
            now = time.perf_counter()
            for m in s.tick(now):
                out.put_nowait(m)
            take = s.finish(now)
            src, cur["source"] = cur["source"], None
            ticker, cur["ticker"] = cur["ticker"], None
            if ticker is not None and ticker is not asyncio.current_task():
                ticker.cancel()
            if src is not None:
                await run_in_threadpool(src.stop)
            meta = cur["meta"]
            latency = _latency_stats(s.latencies_ms)
            take["latency_ms"] = latency
            take["source"] = meta["source"]
            extra: dict = {}

            def persist():
                tid = library.save_take(meta["piece_id"], take)
                for hook in after_take:
                    extra.update(hook(meta["piece_id"], s.passage, take, meta) or {})
                return tid

            take_id = await run_in_threadpool(persist)
            out.put_nowait({"type": "result", "take_id": take_id, "summary": take["summary"], "latency_ms": latency, **extra})

        async def ticker_loop():
            try:
                while True:
                    await asyncio.sleep(TICK_S)
                    s = cur["session"]
                    if s is None or s.finished:
                        return
                    now = time.perf_counter()
                    for m in s.tick(now):
                        out.put_nowait(m)
                    if s.due(now):
                        await end_take()
                        return
            except asyncio.CancelledError:
                pass

        async def start_take(req: dict) -> None:
            if cur["session"] is not None and not cur["session"].finished:
                await end_take()
            piece_id = str(req.get("piece_id", ""))
            try:
                score = await run_in_threadpool(library.score, piece_id)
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
            passage = Passage(first, last, tempo, float(req.get("lead_in", 2.0)), hands)
            session = LiveSession(score, passage)
            kind = req.get("source", "virtual")
            source: NoteSource
            if kind == "simulator":
                profile = PerformerProfile.perfect() if req.get("profile") == "perfect" else PerformerProfile.learner(seed=int(req.get("seed", 0)))
                notes = simulate_performance(passage.timed_notes(score), profile)
                t0 = time.perf_counter() + 0.05  # leave the started message time to arrive
                source = ReplaySource(notes, t0)
            elif kind == "midi":
                source = MidiInputSource(req.get("port") or None)
                t0 = None
            else:
                kind = "virtual"
                source = VirtualSource()
                t0 = None
            try:
                await run_in_threadpool(source.start, sink, loop)
            except Exception as exc:  # e.g. no MIDI device
                out.put_nowait({"type": "error", "message": f"could not start {kind} input: {exc}"})
                return
            t0 = t0 if t0 is not None else time.perf_counter()
            cur.update(session=session, source=source, meta={"piece_id": piece_id, "source": kind,
                                                             "session_step": req.get("session_step")})
            started = session.start(t0)
            started["source"] = kind
            if kind == "midi":
                started["port"] = source.port_name
            started["starts_in"] = round(t0 - time.perf_counter(), 4)
            out.put_nowait(started)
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
                        src.feed(req.get("kind", ""), int(req.get("pitch", -1)), int(req.get("velocity", 80)))
                elif typ == "start":
                    await start_take(req)
                elif typ == "stop":
                    await end_take()
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            src = cur["source"]
            if src is not None:
                await run_in_threadpool(src.stop)
            if cur["ticker"] is not None:
                cur["ticker"].cancel()
            out.put_nowait(None)
            try:
                await asyncio.wait_for(send_task, timeout=1.0)
            except (asyncio.TimeoutError, Exception):
                send_task.cancel()


__all__ = ["register_play_socket", "AfterTake"]
