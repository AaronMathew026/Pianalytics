import copy
import json
from pathlib import Path

import pytest

from pianalytics.guide import SCHEMA_PATH, GuideError, json_schema, validate_guide

EXAMPLE = Path(__file__).resolve().parent.parent / "schema" / "guide.example.json"
SHA = "a" * 64


def section(i, first, last, bpm=120.0):
    return {
        "id": f"s{i}",
        "first_bar": first,
        "last_bar": last,
        "summary": "Opening phrase: right-hand sixteenth runs over a broken-chord bass.",
        "difficulty": 3,
        "problems": [
            {"type": "fast_run", "first_bar": first, "last_bar": first + 1, "hand": "R",
             "description": "Even sixteenths up the C major scale; keep the thumb crossing quiet."},
            {"type": "jumps", "first_bar": last - 1, "last_bar": last, "hand": "L",
             "description": "Bass octave leap on beat 3; look ahead one beat early."},
        ],
        "fingering": [{"bar": first, "hand": "R", "pitches": [60, 62, 64, 65], "fingers": [1, 2, 3, 1]}],
        "tempo_ladder": [{"percent": 50, "bpm": bpm / 2}, {"percent": 70, "bpm": bpm * 0.7}, {"percent": 100, "bpm": bpm}],
        "drills": [{"id": f"s{i}-run", "problem": 0, "instruction": "Right hand alone, bars in a loop, accent every 4th note.",
                    "first_bar": first, "last_bar": first + 1, "hands": "R", "tempo_percent": 50}],
    }


def guide(bars=16, splits=((1, 8), (9, 16))):
    return {
        "schema_version": "1.0",
        "piece": {"title": "Test", "source_file": "test.mid", "sha256": SHA, "key": "C major",
                  "time_signature": "4/4", "tempo_bpm": 120.0, "bars": bars, "duration_s": bars * 2.0, "note_count": 100},
        "generator": {"kind": "fallback", "created_at": "2026-12-18T12:00:00+00:00"},
        "sections": [section(i + 1, a, b) for i, (a, b) in enumerate(splits)],
        "hardest_bars": [{"bar": 2, "score": 1.0, "reasons": ["fast run"]}],
    }


def test_valid_guide_and_lookups():
    g = validate_guide(guide(), sha256=SHA, bars=16)
    assert g.section_for_bar(9).id == "s2"
    assert g.section("s1").bpm_at(70) == pytest.approx(84.0)


def test_example_file_is_valid():
    validate_guide(EXAMPLE.read_text(encoding="utf-8"))


def test_committed_schema_matches_models():
    assert json.loads(SCHEMA_PATH.read_text(encoding="utf-8")) == json_schema()


@pytest.mark.parametrize("mutate, message", [
    (lambda g: g["sections"].pop(), "piece has 16 bars"),
    (lambda g: g["sections"].__setitem__(1, section(2, 10, 16)), "contiguous"),
    (lambda g: g["sections"][0]["problems"].pop(), "at least 2"),
    (lambda g: g["sections"][0]["problems"].extend([g["sections"][0]["problems"][0]] * 2), "at most 3"),
    (lambda g: g["sections"][0]["tempo_ladder"].reverse(), "50%, 70%, 100%"),
    (lambda g: g["sections"][0]["tempo_ladder"][1].update(bpm=90), "70% rung"),
    (lambda g: g["sections"][0]["problems"][0].update(last_bar=12), "outside the section"),
    (lambda g: g["sections"][0]["fingering"][0].update(fingers=[1, 2]), "same length"),
    (lambda g: g["sections"][0]["fingering"][0].update(fingers=[1, 2, 3, 6]), "1 to 5"),
    (lambda g: g["sections"][0]["drills"][0].update(problem=5), "missing problem"),
    (lambda g: g["sections"][0].update(difficulty=9), "less than or equal to 5"),
    (lambda g: g["sections"][0].update(extra="x"), "Extra inputs"),
    (lambda g: g["hardest_bars"][0].update(bar=40), "beyond the last bar"),
])
def test_rejects_invalid(mutate, message):
    g = copy.deepcopy(guide())
    mutate(g)
    with pytest.raises(GuideError, match=message):
        validate_guide(g)


def test_section_length_limits():
    with pytest.raises(GuideError, match="4 to 16 bars"):
        validate_guide(guide(bars=19, splits=((1, 2), (3, 19))) | {})
    with pytest.raises(GuideError, match="4 to 16 bars"):
        validate_guide(guide(bars=20, splits=((1, 17), (18, 20))))
    validate_guide(guide(bars=20, splits=((1, 4), (5, 20))))


def test_short_piece_may_have_one_short_section():
    g = guide(bars=3, splits=((1, 3),))
    for p in g["sections"][0]["problems"]:
        p.update(first_bar=1, last_bar=3)
    g["sections"][0]["drills"][0].update(first_bar=1, last_bar=2)
    validate_guide(g)


def test_guide_must_match_piece():
    with pytest.raises(GuideError, match="sha256"):
        validate_guide(guide(), sha256="b" * 64)
    with pytest.raises(GuideError, match="covers 16 bars"):
        validate_guide(guide(), bars=12)


def test_mini_sections_are_optional_and_must_tile_their_section():
    g = guide()
    validate_guide(g)  # guides written before mini-sections existed stay valid
    g["sections"][0]["intro"] = "A bright opening; keep the runs even."
    g["sections"][0]["chunks"] = [{"first_bar": 1, "last_bar": 2, "tip": "Thumb under on F."},
                                  {"first_bar": 3, "last_bar": 6, "tip": "Bass leaps: look first."},
                                  {"first_bar": 7, "last_bar": 8, "tip": "Hold the last chord."}]
    assert [c.last_bar for c in validate_guide(g).sections[0].chunks] == [2, 6, 8]
    for chunks, message in (
        ([{"first_bar": 1, "last_bar": 2, "tip": "x"}, {"first_bar": 4, "last_bar": 8, "tip": "x"}], "should start at bar 3"),
        ([{"first_bar": 1, "last_bar": 5, "tip": "x"}, {"first_bar": 6, "last_bar": 8, "tip": "x"}], "longer than 4 bars"),
        ([{"first_bar": 1, "last_bar": 4, "tip": "x"}], "end at bar 4"),
    ):
        bad = copy.deepcopy(g)
        bad["sections"][0]["chunks"] = chunks
        with pytest.raises(GuideError, match=message):
            validate_guide(bad)
