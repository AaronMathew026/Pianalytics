"""Reading a real player: key bounce, port names, unplugging, drifting, rolled chords and slips."""
import asyncio
import time

import mido
import pytest

from pianalytics.aligner import Aligner, AlignerConfig, ExpectedNote, Verdict, summarize
from pianalytics.coach import coach
from pianalytics.inputs import MidiInputSource, MidiOptions, NoteEvent, NoteFilter, pick_port
from pianalytics.live import LiveSession
from pianalytics.mastery import check_run
from pianalytics.midigen import GenNote, build_midi
from pianalytics.score import parse_midi
from pianalytics.takes import Passage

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


# -- what the review found ------------------------------------------------------------------------------------
def _run(lag_ms, *, latency_ms=0, tick=0.005, notes=48):
    """A player ``lag_ms`` off the beat, on a setup that delivers every note ``latency_ms`` after it was played."""
    score = parse_midi(build_midi([GenNote([60, 62, 64, 65, 67, 69, 71, 72][i % 8], i * 0.5, 0.4, "R") for i in range(notes)], bpm=120))
    session = LiveSession(score, Passage(1, len(score.bars)), AlignerConfig.live(), latency_ms / 1000)
    session.start(0.0)
    clock = [0.0]
    keys = NoteFilter(MidiOptions(latency_ms=latency_ms), clock=lambda k, p, v: NoteEvent(k, p, v, clock[0]))
    due = [(e.time + (lag_ms + latency_ms) / 1000, e.pitch) for e in session.expected]
    t = 0.0
    while not session.due(t):
        while due and due[0][0] <= t:
            clock[0], pitch = due.pop(0)
            for ev in keys.message(0x90, pitch, 80) + keys.message(0x80, pitch, 0):
                session.on_event(ev)
        session.tick(t)
        t += tick
    return session.finish(t)


@pytest.mark.parametrize("latency", [0, 100, 150, 250])
def test_a_calibrated_delay_costs_nothing(latency):
    s = _run(0, latency_ms=latency)["summary"]
    assert (s["good"], s["wrong"], s["miss"]) == (48, 0, 0)
    late = _run(100, latency_ms=latency)["summary"]
    assert late["note_accuracy"] == 1.0 and late["late"] == 48  # and the late window is all there


@pytest.mark.parametrize("lag", [-180, 150, 200])
def test_someone_off_the_beat_from_the_first_note_is_followed(lag):
    s = _run(lag)["summary"]
    assert s["note_accuracy"] > 0.9 and s["good"] == 0


def test_a_run_judged_good_is_not_refused_for_its_timing():
    s = _run(45)["summary"]
    assert s["good"] == 48 and check_run(s, 120).clean
    r = check_run(_run(100)["summary"], 120)
    assert not r.clean and r.reasons == ["a steady 100 ms late (need within 60)"]
