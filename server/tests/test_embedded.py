"""The in-page server of the Android app (pianalytics.embedded), driven the way the page's shim drives it."""
import asyncio
import json

import pytest

from pianalytics import embedded, inputs
from pianalytics.midigen import GenNote, build_midi

NOTES = [GenNote(60 + 2 * i, float(i), 1.0, "R") for i in range(4)]  # one bar at 240 bpm


@pytest.fixture
def app(tmp_path, monkeypatch):
    for k in ("PIANALYTICS_DATA", "PIANALYTICS_CLAUDE", "PIANALYTICS_WEB"):
        monkeypatch.setenv(k, "x")  # restored after the test: boot() sets them
    monkeypatch.setattr(inputs, "midi_backend", inputs.midi_backend)
    monkeypatch.setattr(embedded.AndroidMidiSource, "current", None)
    return embedded.boot(str(tmp_path))


def multipart(name: str, data: bytes) -> tuple[list, bytes]:
    b = "----pianalytics"
    body = (f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
            "Content-Type: audio/midi\r\n\r\n").encode() + data + f"\r\n--{b}--\r\n".encode()
    return [["content-type", f"multipart/form-data; boundary={b}"]], body


def test_http_calls_reach_the_app_and_uploads_get_the_quick_guide(app):
    async def main():
        status, headers, body = await embedded.http("GET", "/api/claude", "", [], b"")
        assert status == 200 and json.loads(body)["available"] is False  # no Claude Code on a phone
        assert ["content-type", "application/json"] in headers
        h, data = multipart("four.mid", build_midi(NOTES, bpm=240))
        status, _, body = await embedded.http("POST", "/api/pieces", "build=full", h, data)
        up = json.loads(body)
        assert status == 201 and up["course"] == "unavailable", up
        status, _, body = await embedded.http("GET", "/api/pieces", "", [], b"")
        assert [p["id"] for p in json.loads(body)["pieces"]] == [up["piece"]["id"]]
        status, _, body = await embedded.http("GET", "/api/nope", "", [], b"")
        assert status == 404

    asyncio.run(main())


def test_the_play_socket_runs_a_simulated_take_without_threads(app, monkeypatch):
    monkeypatch.setattr(inputs, "threads_available", lambda: False)  # as in Pyodide

    async def main():
        h, data = multipart("four.mid", build_midi(NOTES, bpm=240))
        pid = json.loads((await embedded.http("POST", "/api/pieces", "", h, data))[2])["piece"]["id"]
        got: list = []
        done = asyncio.Event()

        def emit(kind, data):
            got.append((kind, json.loads(data) if kind == "message" else data))
            if kind == "message" and json.loads(data)["type"] == "result":
                done.set()

        sock = embedded.open_socket("/ws/play", "", emit)
        await asyncio.sleep(0.05)
        assert got[0] == ("open", None)
        sock.send(json.dumps({"type": "start", "piece_id": pid, "first_bar": 1, "last_bar": 1, "tempo_percent": 100,
                              "source": "simulator", "profile": "perfect", "lead_in": 0.2}))
        await asyncio.wait_for(done.wait(), 10)
        verdicts = [m["verdict"] for k, m in got if k == "message" and m["type"] == "judgement"]
        assert verdicts == ["good"] * 4
        sock.close()
        await asyncio.sleep(0.05)
        assert got[-1] == ("close", 1000)

    asyncio.run(main())


class FakeShell:
    """Stands in for the Android shell's JavaScript interface."""

    def __init__(self):
        self.opened: list = []

    def midiInputs(self):
        return json.dumps(["Digital Piano MIDI 1"])

    def openMidi(self, name):
        self.opened.append(name)
        return ""

    def closeMidi(self):
        self.opened.append(None)


def test_usb_midi_comes_from_the_android_shell(app, monkeypatch):
    assert inputs.list_midi_inputs()["available"] is False  # no shell: a plain browser
    shell = FakeShell()
    monkeypatch.setattr(embedded, "_android", lambda: shell)
    assert inputs.list_midi_inputs() == {"available": True, "ports": ["Digital Piano MIDI 1"], "error": None,
                                         "suggested": "Digital Piano MIDI 1"}
    src = inputs.open_midi_source(None)
    events = []
    src.start(events.append, None)
    assert shell.opened == ["Digital Piano MIDI 1"]
    embedded.midi_message(0x90, 60, 100)  # note on
    embedded.midi_message(0x90, 60, 0)  # note on with velocity 0 is a note off
    embedded.midi_message(0xB0, 64, 127)  # the sustain pedal
    assert [(e.kind, e.pitch, e.velocity) for e in events] == [("on", 60, 100), ("off", 60, 0), ("pedal", 0, 127)]
    src.stop()
    embedded.midi_message(0x90, 62, 100)
    assert len(events) == 3 and shell.opened[-1] is None
