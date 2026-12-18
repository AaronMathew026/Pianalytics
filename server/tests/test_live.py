import asyncio
import threading
import time

import mido
import pytest
from fastapi.testclient import TestClient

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
    assert [(e.kind, e.pitch) for e in got] == [("on", 60), ("off", 60), ("off", 62)]
    assert got[0].velocity == 70


def test_midi_adapter_without_devices(monkeypatch):
    monkeypatch.setattr(mido, "get_input_names", lambda: [])
    with pytest.raises(RuntimeError, match="no MIDI input devices"):
        MidiInputSource().start(lambda e: None, None)
    assert list_midi_inputs() == {"available": True, "ports": [], "error": None}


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
        if m["type"] in ("result", "error"):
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
    assert client.get(f"/api/pieces/{pid}/takes").json()["takes"][0]["id"] == result["take_id"]


def test_ws_virtual_keyboard_and_stop(client_and_piece):
    client, pid = client_and_piece
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "start", "piece_id": pid, "source": "virtual", "lead_in": 5.0})
        assert ws.receive_json()["type"] == "started"
        ws.send_json({"type": "note", "kind": "on", "pitch": 61, "velocity": 64})
        m = ws.receive_json()
        assert m["type"] == "judgement" and m["verdict"] == "wrong" and "wall_ms" in m
        ws.send_json({"type": "stop"})
        msgs = collect_until_result(ws)
    result = msgs[-1]
    assert result["summary"]["miss"] == 4 and result["summary"]["wrong"] == 1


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
        assert ws.receive_json()["type"] == "pong" and FakePort.opened[-1].closed


def test_ws_listen_without_a_piano(client_and_piece, monkeypatch):
    client, _ = client_and_piece
    monkeypatch.setattr(mido, "get_input_names", lambda: [])
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "listen", "source": "midi"})
        err = ws.receive_json()
        assert err["type"] == "error" and err["context"] == "listen" and "no MIDI input devices" in err["message"]
