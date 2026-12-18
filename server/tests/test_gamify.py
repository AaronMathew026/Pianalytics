from datetime import date

import pytest

from pianalytics.gamify import (LevelInfo, Streak, XP_CLEAN_RUN, XP_FIRST_TAKE_OF_DAY, XP_SECTION_MASTERED, level_for_xp,
                                level_info, take_score, xp_for_take, xp_to_reach)


def summary(good=0, early=0, late=0, wrong=0, miss=0):
    expected = good + early + late + miss
    hits = good + early + late
    return {"good": good, "early": early, "late": late, "wrong": wrong, "miss": miss, "expected": expected,
            "hits": hits, "note_accuracy": hits / (expected + wrong) if expected + wrong else 0.0}


def test_take_score_rewards_accuracy_and_tempo():
    perfect = summary(good=100)
    assert take_score(perfect, 100) == 1000
    assert take_score(perfect, 50) == 750
    assert take_score(summary(good=80, early=10, late=10), 100) == 800 + 120
    # wrong notes cost through accuracy: 100 good plus 100 wrong halves the score
    assert take_score(summary(good=100, wrong=100), 100) == 500
    assert take_score(summary(), 100) == 0


def test_mashing_does_not_pay():
    honest = take_score(summary(good=40, miss=10), 100)
    mash = take_score(summary(good=50, wrong=400), 100)  # every note hit, but buried in wrong ones
    assert mash < honest / 2


def test_xp_award_parts():
    a = xp_for_take(1000, clean=True, mastered=True, first_take_today=True)
    assert a.total == 100 + XP_CLEAN_RUN + XP_SECTION_MASTERED + XP_FIRST_TAKE_OF_DAY
    assert [p[0] for p in a.parts] == ["notes played", "clean run", "section mastered", "first take today"]
    assert xp_for_take(0).total == 0 and xp_for_take(0).parts == []
    assert xp_for_take(4).total == 0  # rounds to no XP rather than a fractional one


@pytest.mark.parametrize("level, xp", [(1, 0), (2, 100), (3, 300), (4, 580), (5, 920), (10, 3360)])
def test_level_thresholds(level, xp):
    assert xp_to_reach(level) == xp


def test_level_curve_is_increasing_and_consistent():
    gaps = [xp_to_reach(n + 1) - xp_to_reach(n) for n in range(1, 60)]
    assert all(b >= a for a, b in zip(gaps, gaps[1:])) and gaps[0] == 100
    for xp in [0, 1, 99, 100, 101, 299, 300, 5000, 123456]:
        lv = level_for_xp(xp)
        assert xp_to_reach(lv) <= xp < xp_to_reach(lv + 1)


def test_level_info():
    info = level_info(200)
    assert info == LevelInfo(2, 200, 100, 300) and info.progress == 0.5
    assert level_info(0).to_dict() == {"level": 1, "xp": 0, "level_floor": 0, "next_level_at": 100, "progress": 0.0}


def test_streak_days():
    s = Streak()
    assert s.shown(date(2026, 12, 1)) == 0
    s = s.practised(date(2026, 12, 1))
    assert (s.current, s.best) == (1, 1)
    assert s.practised(date(2026, 12, 1)) is s  # a second take the same day changes nothing
    s = s.practised(date(2026, 12, 2)).practised(date(2026, 12, 3))
    assert (s.current, s.best, s.last_day) == (3, 3, "2026-12-03")
    assert s.shown(date(2026, 12, 4)) == 3  # yesterday's practice keeps it alive today
    assert s.shown(date(2026, 12, 5)) == 0  # a missed day breaks it
    s = s.practised(date(2026, 12, 6))
    assert (s.current, s.best) == (1, 3)
