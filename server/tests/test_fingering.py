"""Fingering checked against what method books print."""
from pianalytics.fingering import chord_fingering, line_fingering, pass_tip


def line(names: str) -> list[int]:
    step = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
    return [12 * (int(n[-1]) + 1) + step[n[0]] + n.count("#") - n.count("b") for n in names.split()]


def test_scales_as_printed():
    c, f, b_flat = line("C4 D4 E4 F4 G4 A4 B4 C5"), line("F4 G4 A4 Bb4 C5 D5 E5 F5"), line("Bb3 C4 D4 Eb4 F4 G4 A4 Bb4")
    assert line_fingering(c, "R") == [1, 2, 3, 1, 2, 3, 4, 5] and line_fingering(c[::-1], "R") == [5, 4, 3, 2, 1, 3, 2, 1]
    assert line_fingering(c, "L") == [5, 4, 3, 2, 1, 3, 2, 1] and line_fingering(c[::-1], "L") == [1, 2, 3, 1, 2, 3, 4, 5]
    assert line_fingering(f, "R") == [1, 2, 3, 4, 1, 2, 3, 4]
    assert line_fingering(b_flat, "R")[1:] == [1, 2, 3, 1, 2, 3, 4]


def test_a_repeated_note_keeps_its_finger_and_the_hand_stays_still():
    assert line_fingering(line("E4 E4 F4 G4 G4 F4 E4 D4 C4 C4"), "R") == [3, 3, 4, 5, 5, 4, 3, 2, 1, 1]
    assert line_fingering(line("C4 C4 G4 G4 A4 A4 G4"), "R") == [1, 1, 4, 4, 5, 5, 4]  # Twinkle
    assert line_fingering(line("E4 D4 C4"), "R") == [3, 2, 1]
    assert line_fingering(line("G3 F3 E3 D3 C3"), "L") == [1, 2, 3, 4, 5]


def test_the_thumb_keeps_off_black_keys_in_a_line():
    for name in ("D4 E4 F#4 G4 A4 B4 C#5 D5", "A4 B4 C#5 D5 E5 F#5 G#5 A5", "Eb4 F4 G4 Ab4 Bb4 C5 D5 Eb5"):
        notes = line(name)
        assert all(f != 1 for p, f in zip(notes, line_fingering(notes, "R")) if p % 12 in (1, 3, 6, 8, 10)), name


def test_chords():
    assert chord_fingering(line("C4 E4 G4"), "R") == [1, 3, 5] and chord_fingering(line("C3 E3 G3"), "L") == [5, 3, 1]
    assert chord_fingering(line("C3 G3"), "L") == [5, 1] and chord_fingering(line("C4 E4 G4 C5"), "R") == [1, 2, 3, 5]
    assert chord_fingering([40, 50, 60, 70], "R") is None  # out of reach: nothing is better than a guess


def test_the_tip_names_a_pass_only_where_there_is_one():
    up = line("C4 D4 E4 F4 G4")
    assert pass_tip(up, [1, 2, 3, 1, 2], "R", False) == "The thumb passes under finger 3 to reach F."
    assert pass_tip(up[::-1], [2, 1, 3, 2, 1], "R", False) == "Finger 3 crosses over the thumb to reach E."
    assert "stays" in pass_tip(up, [1, 2, 3, 4, 5], "R", True) and pass_tip([64, 64], [3, 3], "R", True) is None
