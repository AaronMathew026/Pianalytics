import asyncio
import threading
import time

import mido
import pytest
from fastapi.testclient import TestClient

from playing import play_bar
from pianalytics.inputs import MidiInputSource, NoteEvent, ReplaySource, VirtualSource, list_midi_inputs
from pianalytics.store import DB_NAME, Store
from pianalytics.live import LiveSession
from pianalytics.midigen import GenNote, build_midi
from pianalytics.score import parse_midi
from pianalytics.server import create_app
from pianalytics.simulate import PlayedNote
from pianalytics.takes import Passage

# one 4/4 bar at 240 bpm: four quarter notes, 0.25 s apart, one bar lasts 1 s
NOTES = [GenNote(60 + 2 * i, float(i), 1.0, "R") for i in range(4)]


@pytest.fixture(scope="module")
def score():
    return parse_midi(build_midi(NOTES, bpm=240))


def ev(kind, pitch, t):
    return NoteEvent(kind, pitch, 80, t, 0.0)


def test_session_scores_events_in_take_time(score):
    s = LiveSession(score, Passage(1, 1, lead_in=1.0))
    s.start(t0=100.0)
    # expected at take times 1.0, 1.25, 1.5, 1.75
    assert s.on_event(ev("on", 60, 101.01))[0]["verdict"] == "good"
    assert s.on_event(ev("off", 60, 101.2))[0]["type"] == "note_off"
    assert s.on_event(ev("on", 62, 101.35))[0]["verdict"] == "late"
    assert s.on_event(ev("on", 65, 101.5))[0]["verdict"] == "wrong"
    msgs = s.tick(101.65)  # E4 at 1.5 closed at 1.62
    assert [(m["verdict"], m["pitch"]) for m in msgs] == [("miss", 64)]
    assert not s.due(102.0) and s.due(103.0)
    take = s.finish(103.0)
    assert take["summary"]["expected"] == 4 and take["summary"]["miss"] == 2
    assert [p["verdict"] for p in take["played"]] == ["good", "late", "wrong"]
    assert take["played"][0]["off"] == pytest.approx(1.2)


def test_virtual_source_stamps_and_validates():
    got = []
    src = VirtualSource()
    src.start(got.append, None)
    src.feed("on", 60, 90)
    src.feed("on", 300, 90)  # out of range: ignored
    src.feed("bogus", 60)
    assert len(got) == 1 and got[0].pitch == 60 and got[0].t > 0


def test_replay_source_timing_is_precise():
    async def run():
        loop = asyncio.get_running_loop()
        got: list[tuple[NoteEvent, float]] = []
        t0 = time.perf_counter() + 0.05
        notes = [PlayedNote(60 + i, 0.1 * i, 0.1 * i + 0.05) for i in range(8)]
        src = ReplaySource(notes, t0)
        src.start(lambda e: got.append((e, time.perf_counter())), loop)
        await asyncio.sleep(0.05 + 0.8 + 0.1)
        src.stop()
        return t0, notes, got
    t0, notes, got = asyncio.run(run())
    ons = [e for e, _ in got if e.kind == "on"]
    assert len(ons) == 8
    errors = [abs((e.t - t0) - n.on) * 1000 for e, n in zip(ons, notes)]
    assert max(errors) < 5.0, errors  # stamped within 5 ms of the intended time
    handoff = [(arrived - e.t) * 1000 for e, arrived in got]
    assert max(handoff) < 20.0, handoff  # thread -> loop handoff well inside the latency budget


def test_midi_adapter_converts_messages_from_its_own_thread():
    """Injects mido messages on a foreign thread, as python-rtmidi's callback thread would. No hardware."""
    async def run():
        loop = asyncio.get_running_loop()
        got: list[NoteEvent] = []
        src = MidiInputSource()
        src._sink, src._loop = got.append, loop
        msgs = [mido.Message("note_on", note=60, velocity=70), mido.Message("note_on", note=60, velocity=0),
                mido.Message("control_change", control=64, value=127), mido.Message("note_off", note=62)]
        th = threading.Thread(target=lambda: [src._on_message(m) for m in msgs])
        th.start()
        th.join()
        await asyncio.sleep(0.01)
        return got
    got = asyncio.run(run())
    # a note-off for a key that never went down is dropped
    assert [(e.kind, e.pitch) for e in got] == [("on", 60), ("off", 60), ("pedal", 0)]
    assert got[0].velocity == 70


def test_midi_adapter_without_devices(monkeypatch):
    monkeypatch.setattr(mido, "get_input_names", lambda: [])
    with pytest.raises(RuntimeError, match="no MIDI input devices"):
        MidiInputSource().start(lambda e: None, None)
    assert list_midi_inputs() == {"available": True, "ports": [], "error": None, "suggested": None}


# -- end to end over the WebSocket ---------------------------------------------------------------------
@pytest.fixture
def client_and_piece(tmp_path):
    rec, _ = Store(tmp_path / DB_NAME).import_piece(build_midi(NOTES, bpm=240), "four.mid")
    return TestClient(create_app(tmp_path)), rec.id


def collect_until_result(ws, limit=200):
    msgs = []
    for _ in range(limit):
        m = ws.receive_json()
        msgs.append(m)
        if m["type"] in ("result", "discarded", "error"):
            return msgs
    raise AssertionError("no result")


def test_ws_simulated_perfect_take(client_and_piece):
    client, pid = client_and_piece
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "start", "piece_id": pid, "first_bar": 1, "last_bar": 1, "tempo_percent": 100,
                      "source": "simulator", "profile": "perfect", "lead_in": 0.3})
        msgs = collect_until_result(ws)
    assert msgs[0]["type"] == "started" and msgs[0]["expected"] == 4
    verdicts = [m["verdict"] for m in msgs if m["type"] == "judgement"]
    assert verdicts == ["good"] * 4
    result = msgs[-1]
    assert result["summary"]["good"] == 4
    lat = result["latency_ms"]
    # input stamp -> WebSocket send, server side, for the 4 note-ons and 4 note-offs
    assert lat["count"] == 8 and lat["max"] < 20.0, lat
    # the simulated pianist's playing is a demonstration: nobody practised
    assert result["demo"] is True and result["take_id"] is None and result["reward"]["xp"]["total"] == 0
    assert client.get(f"/api/pieces/{pid}/takes").json()["takes"] == []
    home = client.get("/api/home").json()
    assert home["profile"]["takes"] == 0 and home["profile"]["streak"]["current"] == 0 and home["goal"]["done"] == 0


def test_ws_virtual_keyboard_and_stop(client_and_piece):
    client, pid = client_and_piece
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "start", "piece_id": pid, "source": "virtual", "lead_in": 0.0})
        assert ws.receive_json()["type"] == "started"
        ws.send_json({"type": "note", "kind": "on", "pitch": 61, "velocity": 64})
        m = ws.receive_json()
        assert m["type"] == "judgement" and m["verdict"] == "wrong" and "wall_ms" in m
        time.sleep(0.45)  # the first two notes, a quarter of a second apart, have gone by
        ws.send_json({"type": "stop"})
        msgs = collect_until_result(ws)
    result = msgs[-1]
    assert 1 <= result["summary"]["miss"] <= 3 and result["summary"]["wrong"] == 1  # what came after the stop is not held against anyone
    # one stray key is judged, but it is not practice: nothing is kept, earned or counted as a day
    assert result["too_little"] is True and result["demo"] is False and result["take_id"] is None and result["reward"]["xp"]["total"] == 0
    home = client.get("/api/home").json()
    assert home["days"] == [] and home["profile"]["streak"]["current"] == 0


def test_a_take_that_was_really_played_is_kept_with_the_time_it_took(client_and_piece):
    client, pid = client_and_piece
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "start", "piece_id": pid, "source": "virtual", "lead_in": 0.0})
        assert ws.receive_json()["type"] == "started"
        play_bar(ws, client, pid, 1)
        ws.send_json({"type": "stop"})
        result = collect_until_result(ws)[-1]
    assert result["take_id"] and result["reward"]["xp"]["total"] > 0 and "too_little" not in result
    assert client.get("/api/home").json()["days"][0]["seconds"] < 3.0  # time played, not the passage's length


def test_stopping_after_a_good_start_is_not_a_clean_run(tmp_path):
    client = TestClient(create_app(tmp_path))
    pid = client.post("/api/starters/hot-cross-buns").json()["piece"]["id"]
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "start", "piece_id": pid, "source": "virtual", "lead_in": 0.0})
        assert ws.receive_json()["type"] == "started"
        play_bar(ws, client, pid, 1)
        ws.send_json({"type": "stop"})
        result = collect_until_result(ws)[-1]
    # every note so far was right: the page must still not tick the step off for it
    assert result["summary"]["note_accuracy"] == 1.0 and result["summary"]["stopped_early"] is True
    assert result["progress"]["clean"] is False and result["progress"]["gate"] == ["stopped before the end"]


def test_ws_a_take_nobody_played_is_not_a_take(client_and_piece):
    client, pid = client_and_piece
    with client.websocket_connect("/ws/play") as ws:
        for note in (False, True):  # silence; and a stray key during the count-in
            ws.send_json({"type": "start", "piece_id": pid, "source": "virtual", "lead_in": 5.0})
            assert ws.receive_json()["type"] == "started"
            if note:
                ws.send_json({"type": "note", "kind": "on", "pitch": 61, "velocity": 64})
            ws.send_json({"type": "stop"})
            assert collect_until_result(ws)[-1] == {"type": "discarded", "stopped_early": True, "source": "virtual"}
    home = client.get("/api/home").json()
    assert home["profile"]["takes"] == 0 and home["days"] == []


def test_ws_errors(client_and_piece, monkeypatch):
    client, pid = client_and_piece
    monkeypatch.setattr(mido, "get_input_names", lambda: [])
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "start", "piece_id": "0000000000000000", "source": "virtual"})
        assert ws.receive_json() == {"type": "error", "message": "no such piece"}
        ws.send_json({"type": "start", "piece_id": pid, "source": "midi"})
        err = ws.receive_json()
        assert err["type"] == "error" and "no MIDI input devices" in err["message"]
    assert client.get("/api/midi/ports").json()["ports"] == []


class FakePort:
    """Stands in for mido.open_input: keeps the callback so a test can play notes into it. No hardware."""
    opened: list["FakePort"] = []

    def __init__(self, name, callback):
        self.name, self.callback, self.closed = name, callback, False
        FakePort.opened.append(self)

    def close(self):
        self.closed = True


def test_ws_listen_forwards_raw_notes_and_yields_the_port_to_a_take(client_and_piece, monkeypatch):
    client, pid = client_and_piece
    FakePort.opened = []
    monkeypatch.setattr(mido, "get_input_names", lambda: ["Fake Piano"])
    monkeypatch.setattr(mido, "open_input", lambda name, callback: FakePort(name, callback))
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "listen", "source": "virtual"})
        assert ws.receive_json() == {"type": "listening", "source": "virtual"}  # read in the browser
        ws.send_json({"type": "listen", "source": "midi"})
        assert ws.receive_json() == {"type": "listening", "source": "midi", "port": "Fake Piano"}
        port = FakePort.opened[-1]
        th = threading.Thread(target=lambda: [port.callback(mido.Message("note_on", note=64, velocity=90)),
                                              port.callback(mido.Message("note_off", note=64))])
        th.start()
        th.join()
        assert ws.receive_json() == {"type": "input", "kind": "on", "pitch": 64, "velocity": 90}
        assert ws.receive_json() == {"type": "input", "kind": "off", "pitch": 64, "velocity": 0}
        # a take takes the port over: the listener is closed first
        ws.send_json({"type": "start", "piece_id": pid, "source": "virtual", "lead_in": 5.0})
        assert ws.receive_json()["type"] == "started" and port.closed
        ws.send_json({"type": "listen", "source": "midi"})
        assert ws.receive_json() == {"type": "error", "message": "a take is running", "context": "listen"}
        ws.send_json({"type": "stop"})
        collect_until_result(ws)
        ws.send_json({"type": "listen", "source": "midi"})
        assert ws.receive_json()["type"] == "listening"
        ws.send_json({"type": "unlisten"})
        ws.send_json({"type": "ping", "client": 1})
        assert ws.receive_json()["type"] == "pong"
        end = time.monotonic() + 3  # with nobody listening the port is closed, a moment later
        while not FakePort.opened[-1].closed and time.monotonic() < end:
            time.sleep(0.01)
        assert FakePort.opened[-1].closed


def test_ws_listen_without_a_piano(client_and_piece, monkeypatch):
    client, _ = client_and_piece
    monkeypatch.setattr(mido, "get_input_names", lambda: [])
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "listen", "source": "midi"})
        # it waits, and picks the piano up when it is switched on
        got = [ws.receive_json(), ws.receive_json()]
        assert {m["type"]: m.get("state") for m in got} == {"midi": "waiting", "listening": None}


# -- pausing a take ---------------------------------------------------------------------------------------
def test_live_session_pause_ignores_notes_and_resumes_with_a_preroll(score):
    from pianalytics.live import RESUME_PREROLL
    s = LiveSession(score, Passage(1, 1, 100, 2.0))
    s.start(100.0)
    assert s.on_event(ev("on", 60, 102.0))[0]["verdict"] == "good"  # first note, at take time 2.0
    assert s.pause(102.6) == {"type": "paused", "time": 2.6}
    assert s.paused and s.was_paused
    assert s.on_event(ev("on", 62, 102.7)) == [] and s.tick(150.0) == [] and not s.due(150.0)  # a long pause: nothing happens
    assert s.pause(150.1) is None  # already paused
    r = s.resume(200.0)
    assert r == {"type": "resumed", "time": round(2.6 - RESUME_PREROLL, 6)} and not s.paused
    assert s.take_time(200.0) == pytest.approx(2.6 - RESUME_PREROLL)
    # the second note (take time 2.25) was due during the pre-roll window... it is still pending and can be played
    assert s.on_event(ev("on", 62, 200.0 + (2.25 - (2.6 - RESUME_PREROLL))))[0]["verdict"] == "good"
    assert s.resume(201.0) is None  # not paused


def test_replay_source_pauses_and_resumes():
    got: list[str] = []
    loop = asyncio.new_event_loop()
    t0 = time.perf_counter() + 0.05
    src = ReplaySource([PlayedNote(60, 0.0, 0.05, 80), PlayedNote(62, 0.3, 0.35, 80)], t0)
    src.start(lambda e: got.append(f"{e.kind}{e.pitch}"), loop)
    try:
        deadline = time.perf_counter() + 1.0
        while "off60" not in got and time.perf_counter() < deadline:
            loop.run_until_complete(asyncio.sleep(0.01))
        src.pause()
        loop.run_until_complete(asyncio.sleep(0.5))  # past when 62 was due
        assert got == ["on60", "off60"]
        src.resume(time.perf_counter() - 0.25)  # take time 0.25 now: 62 comes 0.05 s later
        deadline = time.perf_counter() + 1.0
        while "off62" not in got and time.perf_counter() < deadline:
            loop.run_until_complete(asyncio.sleep(0.01))
        assert got == ["on60", "off60", "on62", "off62"]
    finally:
        src.stop()
        loop.close()


def test_replay_source_runs_without_threads(monkeypatch):
    """The Android app runs the server in Pyodide, which has no threads: the simulator uses an asyncio task."""
    import pianalytics.inputs as inputs
    monkeypatch.setattr(inputs, "threads_available", lambda: False)
    got: list[str] = []

    async def main():
        src = ReplaySource([PlayedNote(60, 0.0, 0.05, 80), PlayedNote(62, 0.1, 0.15, 80)], time.perf_counter() + 0.02)
        src.start(lambda e: got.append(f"{e.kind}{e.pitch}"), asyncio.get_running_loop())
        assert src._thread is None
        await asyncio.sleep(0.4)
        src.stop()

    asyncio.run(main())
    assert got == ["on60", "off60", "on62", "off62"]


def test_ws_pause_and_resume_a_take_which_then_does_not_count_for_the_ladder(client_and_piece):
    client, pid = client_and_piece
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "start", "piece_id": pid, "first_bar": 1, "last_bar": 1, "tempo_percent": 100,
                      "source": "simulator", "profile": "perfect", "lead_in": 0.8})
        assert ws.receive_json()["type"] == "started"
        ws.send_json({"type": "pause"})
        paused = ws.receive_json()
        assert paused["type"] == "paused" and paused["time"] < 0.8
        time.sleep(1.2)  # the whole bar would have been played by now
        ws.send_json({"type": "resume"})
        resumed = ws.receive_json()
        assert resumed == {"type": "resumed", "time": 0.0}  # paused within the pre-roll of the start: back to zero
        msgs = collect_until_result(ws)
    verdicts = [m["verdict"] for m in msgs if m["type"] == "judgement"]
    assert verdicts == ["good"] * 4  # the simulator paused with the take
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "start", "piece_id": pid, "source": "virtual", "lead_in": 0.0})
        ws.send_json({"type": "pause"})
        ws.send_json({"type": "resume"})
        while ws.receive_json()["type"] != "resumed":
            pass
        play_bar(ws, client, pid, 1)
        result = collect_until_result(ws)[-1]
    assert result["progress"]["gated_run"] is False  # a paused run is practice
    take = client.get(f"/api/pieces/{pid}/takes/{result['take_id']}").json()
    assert take["paused"] is True
