import random
import time

import pytest

from pianalytics.aligner import Aligner, AlignerConfig, ExpectedNote, Verdict, expected_from_notes, summarize
from pianalytics.midigen import generate_test_piece
from pianalytics.score import parse_midi

G, E, L, W, M = Verdict.GOOD, Verdict.EARLY, Verdict.LATE, Verdict.WRONG, Verdict.MISS


def one(pitch=60, t=1.0, **kw):
    return Aligner([ExpectedNote(0, pitch, t, **kw)])


@pytest.mark.parametrize("offset_ms, verdict", [
    (0, G), (30, G), (-30, G), (59, G), (60, G), (-60, G),
    (61, L), (100, L), (120, L), (-61, E), (-120, E),
    (121, W), (-121, W), (500, W),
])
def test_timing_windows(offset_ms, verdict):
    a = one()
    js = a.note_on(60, 1.0 + offset_ms / 1000)
    assert js[-1].verdict is verdict
    if verdict in (G, E, L):
        assert js[-1].offset == pytest.approx(offset_ms / 1000)
        assert js[-1].expected_id == 0


def test_right_pitch_too_early_is_wrong_then_miss():
    a = one()
    assert [j.verdict for j in a.note_on(60, 0.85)] == [W]  # 150 ms early
    assert a.advance(1.1) == []
    assert [j.verdict for j in a.advance(1.13)] == [M]
    assert [j.verdict for j in a.judgements] == [W, M]


def test_wrong_pitch_then_miss_when_window_closes():
    a = one()
    assert [j.verdict for j in a.note_on(61, 1.0)] == [W]
    assert a.advance(1.119) == []  # window still open
    js = a.advance(1.121)
    assert [j.verdict for j in js] == [M]
    assert js[0].time == 1.0 and js[0].expected_id == 0


def test_never_played_is_a_miss_only_after_its_window():
    a = Aligner([ExpectedNote(0, 60, 1.0), ExpectedNote(1, 62, 2.0)])
    assert a.advance(1.12) == []  # exactly at the window edge: not yet closed
    assert [j.expected_id for j in a.advance(1.13)] == [0]
    assert [j.expected_id for j in a.finish()] == [1]
    assert a.done


def test_late_note_after_window_reports_miss_before_wrong():
    a = one()
    js = a.note_on(60, 1.5)
    assert [j.verdict for j in js] == [M, W]


def test_double_press_second_is_wrong():
    a = one()
    assert a.note_on(60, 1.0)[-1].verdict is G
    assert a.note_on(60, 1.05)[-1].verdict is W


def test_repeated_notes_match_in_order():
    a = Aligner([ExpectedNote(0, 60, 1.0), ExpectedNote(1, 60, 1.2), ExpectedNote(2, 60, 1.4)])
    got = [a.note_on(60, t)[-1] for t in (1.03, 1.24, 1.39)]
    assert [j.expected_id for j in got] == [0, 1, 2]
    assert [j.verdict for j in got] == [G, G, G]


def test_closest_candidate_wins():
    a = Aligner([ExpectedNote(0, 60, 1.0), ExpectedNote(1, 60, 1.1)])
    j = a.note_on(60, 1.08)[-1]
    assert j.expected_id == 1 and j.verdict is G
    # the earlier note can still be claimed... but only within its window
    j2 = a.note_on(60, 1.11)[-1]
    assert j2.expected_id == 0 and j2.verdict is L


def test_chord_any_order():
    a = Aligner([ExpectedNote(i, p, 2.0, bar=3) for i, p in enumerate((60, 64, 67))])
    verdicts = [a.note_on(p, t)[-1].verdict for p, t in ((67, 1.99), (60, 2.01), (64, 2.03))]
    assert verdicts == [G, G, G]
    assert a.finish() == []


def test_wrong_note_gets_bar_and_hand_of_nearest_expected():
    a = Aligner([ExpectedNote(0, 40, 1.0, hand="L", bar=2), ExpectedNote(1, 76, 1.0, hand="R", bar=2)])
    j = a.note_on(78, 1.0)[-1]
    assert (j.verdict, j.hand, j.bar) == (W, "R", 2)


def test_custom_windows():
    a = Aligner([ExpectedNote(0, 60, 1.0)], AlignerConfig(good_window=0.03, outer_window=0.08))
    assert a.note_on(60, 1.05)[-1].verdict is L


def test_expected_from_notes_scales_tempo_and_lead_in():
    score = parse_midi(generate_test_piece(minutes=0.5)[0])
    bar3 = score.bar(3)
    notes = score.notes_in_bars(3, 4)
    exp = expected_from_notes(notes, start=bar3.start, tempo_percent=50, lead_in=2.0)
    assert exp[0].time == pytest.approx(2.0 + (notes[0].start - bar3.start) * 2)
    assert exp[-1].time == pytest.approx(2.0 + (notes[-1].start - bar3.start) * 2)
    assert {e.bar for e in exp} == {3, 4}


def test_summary_counts_accuracy_timing_tempo():
    exp = [ExpectedNote(i, 60 + i % 5, 0.5 * i, hand="R", bar=1 + i // 8) for i in range(16)]
    a = Aligner(exp)
    for e in exp[:14]:
        if e.id == 3:
            a.note_on(61 if e.pitch != 61 else 62, e.time)  # wrong note instead of id 3
        else:
            a.note_on(e.pitch, e.time + (0.08 if e.id == 5 else 0.02))
    a.finish()
    s = summarize(exp, a.judgements, take_bpm=120, beat_seconds=0.5)
    assert (s.expected, s.hits, s.wrong, s.miss, s.late) == (16, 13, 1, 3, 1)
    assert s.note_accuracy == pytest.approx(13 / 17)
    assert s.timing_error_beats == pytest.approx((12 * 0.02 + 0.08) / 13 / 0.5)
    assert s.bars[1].miss == 1 and s.bars[2].miss == 2
    assert s.bars[1].wrong_hands == {"R": 1}
    assert s.tempo_ratio == pytest.approx(1.0, abs=0.01)


def test_tempo_ratio_detects_dragging():
    exp = [ExpectedNote(i, 40 + i, 0.5 * i) for i in range(40)]  # distinct pitches: unambiguous pairing
    a = Aligner(exp, AlignerConfig(outer_window=5.0, good_window=5.0))  # wide windows so all match
    for e in exp:
        a.note_on(e.pitch, e.time * 1.1)  # 10% slower
    s = summarize(exp, a.judgements, take_bpm=100, beat_seconds=0.6)
    assert s.tempo_ratio == pytest.approx(1 / 1.1, rel=1e-3)
    assert s.played_bpm == pytest.approx(100 / 1.1, rel=1e-3)


def test_perfect_take_of_five_minute_piece_and_speed():
    score = parse_midi(generate_test_piece(minutes=5)[0])
    exp = expected_from_notes(score.notes, start=0.0)
    rng = random.Random(1)
    a = Aligner(exp)
    t0 = time.perf_counter()
    for e in sorted(exp, key=lambda e: e.time):
        a.note_on(e.pitch, e.time + rng.uniform(-0.04, 0.04))
    a.finish()
    elapsed = time.perf_counter() - t0
    assert all(j.verdict is G for j in a.judgements) and len(a.judgements) == len(exp)
    # thousands of notes: the per-event cost must be far below the 20 ms latency budget
    assert elapsed / len(exp) < 0.0005, f"{elapsed / len(exp) * 1e6:.1f} us per note"
