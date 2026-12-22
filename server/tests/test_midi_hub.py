"""One MIDI port, several listeners: the sound of the piano, the lesson and the take. The fake port opens once at a
time, as on Windows."""
from __future__ import annotations

import asyncio
import time

import mido
import pytest
from fastapi.testclient import TestClient

from pianalytics.inputs import MidiHub, MidiInputSource, MidiOptions
from pianalytics.midigen import build_midi
from pianalytics.server import create_app
from pianalytics.store import DB_NAME, Store
from test_live import NOTES


class Piano:
    def __init__(self, monkeypatch, names=("Stage Piano 1",)):
        self.names, self.callback, self.opened, self.taken = list(names), None, [], False
        monkeypatch.setattr(mido, "get_input_names", lambda: list(self.names))
        monkeypatch.setattr(mido, "open_input", self.open)
        monkeypatch.setattr(MidiInputSource, "WATCH_S", 0.02)

    def open(self, name, callback):
        if self.callback is not None or self.taken:
            raise OSError("the port is already open")
        self.callback = callback
        self.opened.append(name)
        return self

    def close(self):
        self.callback = None

    def press(self, pitch, velocity=70):
        self.callback(mido.Message("note_on", note=pitch, velocity=velocity))

    def release(self, pitch):
        self.callback(mido.Message("note_off", note=pitch))


@pytest.fixture
def piano(monkeypatch):
    return Piano(monkeypatch)


async def until(true, seconds=3.0):
    end = time.monotonic() + seconds
    while not true():
        assert time.monotonic() < end, "it did not happen"
        await asyncio.sleep(0.005)


def notes(into):
    return lambda ev: into.append((ev.kind, ev.pitch))


def test_everybody_hears_the_piano_through_one_open_port(piano):
    async def run():
        hub, sound, lesson = MidiHub(), [], []
        a = await hub.listen(None, MidiOptions(), notes(sound))
        piano.press(60)
        await until(lambda: sound)
        b = await hub.listen(None, MidiOptions(), notes(lesson))
        piano.release(60)  # pressed before the lesson joined: none of its business
        piano.press(62)
        await until(lambda: lesson)
        assert sound == [("on", 60), ("off", 60), ("on", 62)] and lesson == [("on", 62)]
        b.stop()
        await asyncio.sleep(0.02)
        piano.release(62)
        await until(lambda: sound[-1] == ("off", 62))
        assert piano.opened == ["Stage Piano 1"] and lesson == [("on", 62)]
        a.stop()
        await until(lambda: piano.callback is None)  # closed with the last listener
    asyncio.run(run())


def test_leaving_and_joining_at_once_leaves_the_port_open(piano):
    async def run():
        hub, got = MidiHub(), []
        a = await hub.listen(None, MidiOptions(), notes([]))
        a.stop()
        b = await hub.listen(None, MidiOptions(), notes(got))
        await asyncio.sleep(0.05)
        piano.press(64)
        await until(lambda: got)
        b.stop()
        await until(lambda: piano.callback is None)
    asyncio.run(run())


def test_another_piano_in_settings_lets_go_of_held_keys(monkeypatch):
    piano = Piano(monkeypatch, ["Stage Piano 1", "Grand 2"])

    async def run():
        hub, got = MidiHub(), []
        a = await hub.listen(None, MidiOptions(), notes(got))
        piano.press(60)
        await until(lambda: got)
        await hub.configure("Grand 2", MidiOptions())
        assert got == [("on", 60), ("off", 60)] and hub.port_name == "Grand 2"
        await hub.configure("Grand 2", MidiOptions())  # nothing changed: nothing is reopened
        assert piano.opened == ["Stage Piano 1", "Grand 2"]
        a.stop()
        await until(lambda: piano.callback is None)
    asyncio.run(run())


def test_a_port_another_program_holds_is_said_to_be_busy_and_taken_when_free(piano):
    piano.taken = True

    async def run():
        hub, states = MidiHub(), []
        a = await hub.listen(None, MidiOptions(), notes([]), lambda s, port: states.append((s, port)))
        assert hub.busy and not a.connected
        with pytest.raises(RuntimeError, match="another program"):
            await hub.listen(None, MidiOptions(), notes([]), wait=False)
        piano.taken = False
        await until(lambda: states)
        assert states == [("connected", "Stage Piano 1")] and not hub.busy
        a.stop()
        await until(lambda: piano.callback is None)
    asyncio.run(run())


def test_the_piano_sounds_during_lessons_and_takes(tmp_path, piano):
    rec, _ = Store(tmp_path / DB_NAME).import_piece(build_midi(NOTES, bpm=240), "four.mid")
    with TestClient(create_app(tmp_path)) as client, client.websocket_connect("/ws/midi") as sound:
        assert sound.receive_json() == {"state": "connected", "port": "Stage Piano 1"}
        with client.websocket_connect("/ws/play") as ws:
            ws.send_json({"type": "listen", "source": "midi"})
            assert ws.receive_json() == {"type": "listening", "source": "midi", "port": "Stage Piano 1"}
            piano.press(60, 90)
            assert ws.receive_json()["pitch"] == 60 and sound.receive_json() == [144, 60, 90]
            piano.release(60)
            assert ws.receive_json()["kind"] == "off" and sound.receive_json() == [128, 60, 0]
            ws.send_json({"type": "start", "piece_id": rec.id, "first_bar": 1, "last_bar": 1, "source": "midi", "lead_in": 0.1})
            assert ws.receive_json()["type"] == "started"
            piano.press(62)
            assert sound.receive_json() == [144, 62, 70]
            assert ws.receive_json()["type"] == "judgement"
            ws.send_json({"type": "cancel"})
        piano.callback(mido.Message("control_change", control=64, value=127))
        assert sound.receive_json() == [176, 64, 127]  # and the pedal
        assert piano.opened == ["Stage Piano 1"]


def test_unplugging_is_told_to_the_sound(tmp_path, piano):
    with TestClient(create_app(tmp_path)) as client, client.websocket_connect("/ws/midi") as sound:
        sound.receive_json()
        piano.press(60)
        assert sound.receive_json() == [144, 60, 70]
        piano.names = []
        assert sound.receive_json() == [128, 60, 0]
        assert sound.receive_json()["state"] == "disconnected"
        piano.names = ["Stage Piano 2"]
        assert sound.receive_json() == {"state": "connected", "port": "Stage Piano 2"}
    end = time.monotonic() + 3  # the server has stopped: so has the piano, although its loop is gone
    while piano.callback is not None and time.monotonic() < end:
        time.sleep(0.01)
    assert piano.callback is None


def test_a_new_choice_of_piano_moves_the_sound(tmp_path, monkeypatch):
    piano = Piano(monkeypatch, ["Stage Piano 1", "Grand 2"])
    with TestClient(create_app(tmp_path)) as client, client.websocket_connect("/ws/midi") as sound:
        sound.receive_json()
        client.patch("/api/settings", json={"midi": {"input_port": "Grand 2", "muted": True}})
        sound.send_text("")
        while (m := sound.receive_json()) != {"state": "connected", "port": "Grand 2"}:
            assert isinstance(m, dict)
    assert piano.opened == ["Stage Piano 1", "Grand 2"]
