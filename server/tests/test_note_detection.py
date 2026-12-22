"""Reading a real player: key bounce, port names, unplugging, drifting, rolled chords and slips."""
import asyncio
import time

import mido
import pytest

from pianalytics.aligner import Aligner, AlignerConfig, ExpectedNote, Verdict, summarize
from pianalytics.coach import coach
from pianalytics.inputs import MidiInputSource, MidiOptions, NoteEvent, NoteFilter, pick_port

LIVE = AlignerConfig.live()


def feed(options, *msgs):
    """(ms, status, d1, d2) messages through a filter with a hand-driven clock."""
    now = [0.0]
    f = NoteFilter(options, clock=lambda kind, pitch, vel: NoteEvent(kind, pitch, vel, now[0], 0.0))
    out = []
    for ms, *m in msgs:
        now[0] = ms / 1000
        out += f.message(*m)
    return [(e.kind, e.pitch, round(e.t * 1000)) for e in out]


def test_key_bounce_is_one_note_but_a_fast_repeat_is_two():
    bounce = feed(MidiOptions(), (0, 0x90, 60, 80), (8, 0x80, 60, 0), (15, 0x90, 60, 40), (400, 0x80, 60, 0))
    assert [k for k, *_ in bounce].count("on") == 1 and bounce[-1] == ("off", 60, 400)
    repeat = feed(MidiOptions(), (0, 0x90, 60, 80), (50, 0x80, 60, 0), (75, 0x90, 60, 80))  # 13 a second
    assert [k for k, *_ in repeat] == ["on", "off", "on"]


def test_brushed_keys_latency_and_pedal():
    o = MidiOptions(latency_ms=20, min_velocity=10)
    assert feed(o, (100, 0x90, 60, 5), (200, 0x91, 62, 60), (300, 0x91, 62, 0)) == [("on", 62, 180), ("off", 62, 280)]
    # a half-pedal's stream of values is one press and one release; "all notes off" releases what hangs
    assert feed(MidiOptions(), (0, 0xB0, 64, 30), (1, 0xB0, 64, 70), (2, 0xB0, 64, 127), (3, 0xB0, 64, 10)) == [("pedal", 0, 1), ("pedal", 0, 3)]
    assert feed(MidiOptions(), (0, 0x90, 60, 80), (9, 0xB0, 123, 0)) == [("on", 60, 0), ("off", 60, 9)]


def test_the_port_that_is_a_piano():
    linux = ["Midi Through:Midi Through Port-0 14:0", "Digital Piano:Digital Piano MIDI 1 28:0"]
    assert pick_port(linux, None) == linux[1]
    assert pick_port(linux, "Digital Piano:Digital Piano MIDI 1 32:0") == linux[1]  # another USB socket
    assert pick_port(["Microsoft GS Wavetable Synth 0"], None) is None
    assert pick_port(["USB MIDI 1"], "USB MIDI 0") == "USB MIDI 1"


def test_unplugging_releases_the_keys_and_plugging_in_reconnects(monkeypatch):
    class Port:
        def close(self): pass
    names = [["Piano 1"]]
    monkeypatch.setattr(mido, "get_input_names", lambda: names[0])
    monkeypatch.setattr(mido, "open_input", lambda name, callback: Port())
    monkeypatch.setattr(MidiInputSource, "WATCH_S", 0.02)

    async def run():
        got, states = [], []
        src = MidiInputSource()
        src.on_status = lambda s, port: states.append(s)
        src.start(lambda e: got.append((e.kind, e.pitch)), asyncio.get_running_loop())
        src._on_message(mido.Message("note_on", note=60, velocity=70))

        async def until(state):
            t = time.monotonic()
            while state not in states and time.monotonic() - t < 3:
                await asyncio.sleep(0.01)
        names[0] = []
        await until("disconnected")
        names[0] = ["Piano 2"]
        await until("connected")
        src.stop()
        return got, states, src.port_name
    got, states, port = asyncio.run(run())
    assert got == [("on", 60), ("off", 60)] and states == ["disconnected", "connected"] and port == "Piano 2"


# matching ---------------------------------------------------------------------------------------------------------
def line(n=16, step=0.5):
    return [ExpectedNote(i, 60 + i % 5, 1 + i * step, "R", 1 + i // 4) for i in range(n)]


def verdicts(expected, plays, config):
    a = Aligner(expected, config)
    for pitch, t in plays:
        a.note_on(pitch, t)
    a.finish()
    return a, [j.verdict for j in a.judgements]


def test_a_player_who_slowly_falls_behind_is_late_not_wrong():
    notes = line()
    plays = [(n.pitch, n.time + min(0.18, 0.015 * i)) for i, n in enumerate(notes)]
    _, fixed = verdicts(notes, plays, AlignerConfig())
    a, live = verdicts(notes, plays, LIVE)
    assert Verdict.WRONG in fixed and Verdict.MISS in fixed
    assert set(live) == {Verdict.GOOD, Verdict.LATE} and live[-1] is Verdict.LATE
    s = summarize(notes, a.judgements, take_bpm=120, beat_seconds=0.5).to_dict()
    assert s["bias_ms"] > 60 and s["note_accuracy"] == 1.0


def test_following_never_turns_a_late_note_good_and_has_a_limit():
    notes = line()
    _, v = verdicts(notes, [(n.pitch, n.time + 0.11) for n in notes], LIVE)
    assert set(v) == {Verdict.LATE}
    _, far = verdicts(notes, [(n.pitch, n.time + 0.3) for n in notes], LIVE)
    assert Verdict.GOOD not in far and Verdict.LATE not in far


def test_a_rolled_chord_is_the_chord():
    chord = [ExpectedNote(i, p, 1.0, "R", 1) for i, p in enumerate((60, 64, 67, 72))]
    roll = [(60, 1.0), (64, 1.06), (67, 1.11), (72, 1.15)]
    assert Verdict.WRONG in verdicts(chord, roll, AlignerConfig())[1]
    assert Verdict.WRONG not in verdicts(chord, roll, LIVE)[1] and Verdict.MISS not in verdicts(chord, roll, LIVE)[1]


@pytest.mark.parametrize("played,says", [(65, "you play F where E is written"), (76, "E in the wrong octave")])
def test_a_wrong_note_says_what_was_written(played, says):
    notes = [ExpectedNote(0, 64, 1.0, "R", 1)]
    a, _ = verdicts(notes, [(played, 1.01)], LIVE)
    assert a.judgements[0].written == 64
    summary = summarize(notes, a.judgements, take_bpm=120, beat_seconds=0.5).to_dict()
    # the miss that goes with it is the same slip, so the coach should talk about the slip
    f = coach(summary, section=None, streaks={1: 1}, beat_seconds=0.5, take_tempo_percent=50, clean_run=False)
    assert says in f.diagnosis
