import pytest

from pianalytics.midigen import GenNote, build_midi, generate_test_piece
from pianalytics.score import MidiParseError, Score, parse_midi
from pianalytics.theory import estimate_key, identify_chord, midi_note_to_name


def two_hand_notes():
    rh = [GenNote(72 + i % 3, i * 1.0, 1.0, "R") for i in range(8)]  # 2 bars of quarters
    lh = [GenNote(48, i * 2.0, 2.0, "L") for i in range(4)]  # halves
    return rh + lh


@pytest.mark.parametrize("layout", ["tracks", "channels", "single"])
def test_hands_bars_and_seconds(layout):
    score = parse_midi(build_midi(two_hand_notes(), bpm=120, layout=layout))
    assert len(score.notes) == 12
    assert len(score.bars) == 2
    assert {n.hand for n in score.notes if n.pitch >= 72} == {"R"}
    assert {n.hand for n in score.notes if n.pitch == 48} == {"L"}
    # 120 bpm: a quarter note lasts 0.5 s, a 4/4 bar 2 s
    first_lh = next(n for n in score.notes if n.hand == "L")
    assert first_lh.start == pytest.approx(0.0)
    assert first_lh.end == pytest.approx(1.0)
    assert score.bars[1].start == pytest.approx(2.0)
    rh5 = [n for n in score.notes if n.hand == "R"][5]
    assert rh5.bar == 2 and rh5.beat == pytest.approx(1.0)
    assert score.duration == pytest.approx(4.0)


def test_hand_split_method_reported():
    assert parse_midi(build_midi(two_hand_notes(), layout="tracks")).hand_split == "tracks"
    assert parse_midi(build_midi(two_hand_notes(), layout="channels")).hand_split == "channels"
    assert parse_midi(build_midi(two_hand_notes(), layout="single")).hand_split == "pitch"


def test_conductor_track_does_not_count_as_a_hand():
    # v1 assumed tracks[0] = treble; here track 0 is the conductor track (meta only).
    score = parse_midi(build_midi(two_hand_notes(), layout="tracks"))
    assert {n.track for n in score.notes} == {1, 2}


def test_tempo_change_mid_piece():
    notes = [GenNote(60 + i, i * 1.0, 1.0) for i in range(8)]
    score = parse_midi(build_midi(notes, bpm=120, tempo_changes=[(4.0, 60.0)], layout="single"))
    # first 4 beats at 0.5 s, then 1 s per beat
    assert score.notes[4].start == pytest.approx(2.0)
    assert score.notes[5].start == pytest.approx(3.0)
    assert score.bars[1].bpm == pytest.approx(60.0)
    assert score.bars[1].beat_seconds == pytest.approx(1.0)


def test_time_signature_3_4_and_6_8():
    notes = [GenNote(60, i * 1.0, 1.0) for i in range(9)]
    s34 = parse_midi(build_midi(notes, time_signature=(3, 4), layout="single"))
    assert len(s34.bars) == 3 and s34.time_signature == "3/4"
    assert [n.bar for n in s34.notes] == [1, 1, 1, 2, 2, 2, 3, 3, 3]
    s68 = parse_midi(build_midi(notes, time_signature=(6, 8), layout="single"))
    # a 6/8 bar is 3 quarter notes long; beats are counted in eighths
    assert s68.notes[1].beat == pytest.approx(2.0)
    assert s68.bars[0].beat_seconds == pytest.approx(0.25)


def test_key_from_meta_and_estimated():
    notes = [GenNote(p, i * 0.5, 0.5) for i, p in enumerate([57, 59, 60, 62, 64, 65, 68, 69, 64, 57])]
    assert parse_midi(build_midi(notes, key="Am", layout="single")).key == "A minor"
    est = parse_midi(build_midi(notes, layout="single"))
    assert est.key_source == "estimated" and est.key == "A minor"


def test_round_trip_dict():
    score = parse_midi(build_midi(two_hand_notes()))
    again = Score.from_dict(score.to_dict())
    assert again.notes == score.notes and again.bars == score.bars and again.key == score.key


def test_rejects_garbage_and_empty():
    with pytest.raises(MidiParseError):
        parse_midi(b"not a midi file")
    with pytest.raises(MidiParseError):
        parse_midi(build_midi([], layout="single"))


def test_generated_five_minute_piece():
    data, gen = generate_test_piece(minutes=5)
    score = parse_midi(data)
    assert len(score.notes) == len(gen)
    assert 290 <= score.duration <= 310
    assert len(score.bars) % 8 == 0
    assert score.key == "C major" and score.hand_split == "tracks"


def test_v1_theory_helpers_kept():
    assert midi_note_to_name(61) == "C#" and midi_note_to_name(60, octave=True) == "C4"
    assert midi_note_to_name(200) == "" and midi_note_to_name(None) == ""
    assert identify_chord([64, 60, 67]) == "C Major"
    assert identify_chord([60, 61]) is None
    assert estimate_key([(p, 1.0) for p in (60, 64, 67, 65, 62, 71, 60, 67)]) == "C major"
