import pytest

from pianalytics.analysis import bar_features, bar_heat, build_fallback_guide, scale_fingering, split_sections
from pianalytics.guide import validate_guide
from pianalytics.midigen import GenNote, build_midi, generate_test_piece
from pianalytics.score import parse_midi

SHA = "c" * 64


@pytest.fixture(scope="module")
def piece():
    return parse_midi(generate_test_piece(minutes=2)[0])  # 64 bars of 8-bar phrases


def test_scale_fingering_c_major():
    c_major = [60, 62, 64, 65, 67, 69, 71, 72]
    assert scale_fingering(c_major, "R") == [1, 2, 3, 1, 2, 3, 4, 5]
    assert scale_fingering(c_major[::-1], "R") == [5, 4, 3, 2, 1, 3, 2, 1]
    assert scale_fingering([48, 47, 45, 43, 41, 40, 38, 36], "L") == [1, 2, 3, 1, 2, 3, 4, 5]


def test_thumb_never_on_black_key_in_outward_lines():
    line = [66, 68, 70, 71, 73, 75, 77, 78]  # F# major, all but two black keys
    for p, f in zip(line, scale_fingering(line, "R")):
        assert not (f == 1 and p % 12 in (1, 3, 6, 8, 10))


def test_features_find_the_generated_material(piece):
    feats = bar_features(piece)
    # phrase kinds rotate every 8 bars: lyrical, runs, jumps, triplets; bar 8 of each phrase is held
    assert any(f.run_notes["R"] for f in feats[8:15])
    assert any(f.leaps["L"] for f in feats[16:23])
    assert all(f.polyrhythm for f in feats[24:31])
    assert feats[7].end_hold >= 3.9 and not feats[7].polyrhythm


def test_sections_follow_phrases(piece):
    sections = split_sections(bar_features(piece))
    assert sections[0][0] == 1 and sections[-1][1] == 64
    assert all(4 <= b - a + 1 <= 16 for a, b in sections)
    # the generated piece is 8-bar phrases ending on a held chord: the split should find them
    assert sections == [(i, i + 7) for i in range(1, 65, 8)]


def test_sections_for_awkward_lengths():
    for n in (3, 4, 5, 17, 33):
        notes = [GenNote(60 + i % 5, i * 1.0, 1.0) for i in range(4 * n)]
        score = parse_midi(build_midi(notes, layout="single"))
        secs = split_sections(bar_features(score))
        assert secs[0][0] == 1 and secs[-1][1] == n
        if n >= 4:
            assert all(4 <= b - a + 1 <= 16 for a, b in secs)


def test_fallback_guide_is_valid_and_specific(piece):
    guide = build_fallback_guide(piece, SHA, "study.mid")
    validate_guide(guide.model_dump(), sha256=SHA, bars=64)
    s2 = guide.section("s2")  # the runs phrase
    assert s2.problems[0].type == "fast_run" and s2.problems[0].hand == "R"
    assert any(d.hands == "R" and d.tempo_percent == 50 for d in s2.drills)
    s3 = guide.section("s3")
    assert "jumps" in [p.type for p in s3.problems]
    s4 = guide.section("s4")
    assert s4.problems[0].type == "polyrhythm"
    assert all(2 <= len(s.problems) <= 3 for s in guide.sections)
    assert [t.percent for t in s2.tempo_ladder] == [50, 70, 100] and s2.bpm_at(100) == 120.0
    assert guide.generator.kind == "fallback"
    assert guide.hardest_bars and guide.hardest_bars[0].score == 1.0


def test_fallback_guide_for_trivial_piece():
    notes = [GenNote(60, i * 4.0, 4.0) for i in range(2)]  # two bars of whole notes
    guide = build_fallback_guide(parse_midi(build_midi(notes, layout="single")), SHA, "tiny.mid")
    assert len(guide.sections) == 1 and len(guide.sections[0].problems) == 2


def test_bar_heat(piece):
    heat = bar_heat(piece)
    assert len(heat) == 64 and max(heat) == 1.0 and min(heat) >= 0


def test_fallback_guide_has_mini_sections_with_tips(piece):
    guide = build_fallback_guide(piece, SHA, "study.mid")
    for s in guide.sections:
        assert s.intro and s.chunks and s.chunks[0].first_bar == s.first_bar and s.chunks[-1].last_bar == s.last_bar
        assert all(1 <= c.last_bar - c.first_bar + 1 <= 4 and c.tip for c in s.chunks)
    s2 = guide.section("s2")  # the runs phrase: its tips name the runs
    assert any("runs" in c.tip for c in s2.chunks)


def test_split_chunks_prefers_two_bars_and_isolates_a_spike(piece):
    from pianalytics.analysis import split_chunks
    feats = bar_features(piece)
    chunks = split_chunks(feats, 1, 8)
    assert chunks[0][0] == 1 and chunks[-1][1] == 8 and all(b - a + 1 <= 4 for a, b in chunks)
    for f in feats[:8]:
        f.score = 1.0
    feats[4].score = 10.0  # bar 5 is far harder than the rest of the section
    assert (5, 5) in split_chunks(feats, 1, 8)
