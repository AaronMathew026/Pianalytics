from datetime import date, timedelta

import pytest

from pianalytics.analysis import build_fallback_guide
from pianalytics.coach import LEVEL_DEMO, LEVEL_NAME, LEVEL_NUDGE, coach, update_streaks
from pianalytics.mastery import (RunCheck, SectionState, Thresholds, apply_run, check_run, current_section,
                                 initial_states, unlock_next)
from pianalytics.midigen import generate_test_piece
from pianalytics.planner import plan_session, weak_bars
from pianalytics.recap import weekly_recap
from pianalytics.score import parse_midi

D0 = date(2026, 12, 1)
CLEAN = RunCheck(True, [])
DIRTY = RunCheck(False, ["notes 80%"])


def summary(acc=1.0, timing=0.0, bpm=120.0, bars=()):
    return {"note_accuracy": acc, "timing_error_beats": timing, "played_bpm": bpm, "bars": list(bars)}


def bar(n, expected=8, good=8, early=0, late=0, wrong=0, miss=0, mean_offset=0.0, by_hand=None, wrong_hands=None, miss_hands=None):
    hits = good + early + late
    return {"bar": n, "expected": expected, "good": good, "early": early, "late": late, "wrong": wrong, "miss": miss,
            "accuracy": hits / (expected + wrong) if expected + wrong else 1.0, "mean_offset": mean_offset,
            "mean_abs_offset": abs(mean_offset), "wrong_hands": wrong_hands or {}, "miss_hands": miss_hands or {},
            "mean_offset_by_hand": by_hand or {}}


# -- the gate ------------------------------------------------------------------------------------------
@pytest.mark.parametrize("acc, timing, bpm, clean", [
    (0.95, 0.08, 120, True), (0.949, 0.0, 120, False), (1.0, 0.081, 120, False),
    (1.0, 0.0, 110.5, True), (1.0, 0.0, 110.3, False), (1.0, 0.0, 129.5, True), (1.0, 0.0, 129.7, False),
])
def test_clean_run_thresholds(acc, timing, bpm, clean):
    assert check_run(summary(acc, timing, bpm), target_bpm=120).clean is clean


def test_gate_reasons_are_specific():
    r = check_run(summary(0.8, 0.2, 90), 120)
    assert len(r.reasons) == 3 and "notes 80%" in r.reasons[0]


# -- ladder, mastery on separate days, reviews ------------------------------------------------------------
def test_ladder_climbs_with_clean_runs_only():
    s = initial_states(["s1", "s2"])[0]
    assert s.status == "learning" and s.rung == 50
    s = apply_run(s, 50, DIRTY, D0).state
    assert s.rung == 50
    out = apply_run(s, 50, CLEAN, D0)
    assert out.state.rung == 70 and out.events == ["climbed to 70%"]
    s = apply_run(out.state, 70, CLEAN, D0).state
    assert s.rung == 100


def test_two_clean_runs_same_day_do_not_master():
    s = SectionState("s1", "learning", rung=100)
    s = apply_run(s, 100, CLEAN, D0).state
    s = apply_run(s, 100, CLEAN, D0).state
    assert s.status == "learning" and s.clean_days == (D0.isoformat(),)
    out = apply_run(s, 100, CLEAN, D0 + timedelta(days=2))
    assert out.state.status == "mastered" and out.state.mastered_on == (D0 + timedelta(days=2)).isoformat()
    assert "mastered" in out.events[0]


def test_review_schedule_1_3_7_days_from_mastery():
    s = SectionState("s1", "mastered", 100, ("2026-12-01", "2026-12-02"), "2026-12-02", "2026-12-02", 0)
    assert s.next_review == "2026-12-03"
    assert not s.review_due(date(2026, 12, 2)) and s.review_due(date(2026, 12, 3))
    s = apply_run(s, 100, CLEAN, date(2026, 12, 3)).state
    assert s.next_review == "2026-12-05"
    # not due yet: a run on the 4th changes nothing
    assert apply_run(s, 100, CLEAN, date(2026, 12, 4)).state == s
    s = apply_run(s, 100, CLEAN, date(2026, 12, 5)).state
    assert s.next_review == "2026-12-09"
    s = apply_run(s, 100, CLEAN, date(2026, 12, 10)).state
    assert s.status == "retained" and s.next_review is None


def test_failed_review_restarts_the_schedule():
    s = SectionState("s1", "mastered", 100, (), "2026-12-02", "2026-12-02", 1)
    assert s.next_review == "2026-12-05"
    s = apply_run(s, 100, DIRTY, date(2026, 12, 6)).state
    assert s.status == "mastered" and s.lapses == 1 and s.next_review == "2026-12-07"


def test_sections_unlock_one_at_a_time():
    states = initial_states(["s1", "s2", "s3"])
    assert [s.status for s in states] == ["learning", "locked", "locked"]
    assert unlock_next(states) == states  # s1 never played through cleanly yet
    states[0] = SectionState("s1", "learning", 70)  # one clean run at 50%: the next section opens
    states = unlock_next(states)
    assert [s.status for s in states] == ["learning", "learning", "locked"]
    assert current_section(states).section_id == "s1"  # the planner keeps s1 first until it is mastered
    assert unlock_next(states) == states  # s2 has not been played through: s3 stays locked
    states[0] = SectionState("s1", "mastered", 100, (), "2026-12-02", "2026-12-02")
    assert current_section(states).section_id == "s2"
    assert apply_run(states[2], 100, CLEAN, D0).events == ["section is locked"]


def test_custom_thresholds():
    lenient = Thresholds(note_accuracy=0.9, clean_days_needed=1)
    assert check_run(summary(0.91), 120, lenient).clean
    s = apply_run(SectionState("s1", "learning", 100), 100, CLEAN, D0, lenient).state
    assert s.status == "mastered"


# -- coach and hint ladder ---------------------------------------------------------------------------------
@pytest.fixture(scope="module")
def guide():
    score = parse_midi(generate_test_piece(minutes=1)[0])
    return build_fallback_guide(score, "d" * 64, "study.mid")


def test_diagnoses_are_specific(guide):
    sec = guide.section("s2")  # runs
    rush = summary(0.97, 0.1, bars=[bar(9), bar(10, early=6, good=2, mean_offset=-0.07, by_hand={"R": -0.08, "L": -0.01})])
    streaks = update_streaks({}, rush, 0.5)
    fb = coach(rush, section=sec, streaks=streaks, beat_seconds=0.5, take_tempo_percent=100, clean_run=False)
    assert fb.focus_bar == 10 and "rush" in fb.diagnosis and "right hand" in fb.diagnosis and "80 ms" in fb.diagnosis
    assert fb.drill and fb.hint_level == 0 and fb.demo is None
    wrong = summary(0.8, bars=[bar(11, good=6, wrong=2, wrong_hands={"L": 2})])
    fb = coach(wrong, section=sec, streaks=update_streaks({}, wrong, 0.5), beat_seconds=0.5, take_tempo_percent=70, clean_run=False)
    assert "wrong notes in the left hand" in fb.diagnosis
    miss = summary(0.7, bars=[bar(12, good=5, miss=3, miss_hands={"R": 3})])
    fb = coach(miss, section=sec, streaks=update_streaks({}, miss, 0.5), beat_seconds=0.5, take_tempo_percent=70, clean_run=False)
    assert "drops notes (3 of 8 missing)" in fb.diagnosis and "right hand" in fb.diagnosis


def test_hint_ladder_escalates_and_never_demos_first(guide):
    sec = guide.section("s2")
    bad = summary(0.7, bars=[bar(10, good=5, miss=3, miss_hands={"R": 3})])
    streaks: dict[int, int] = {}
    levels, demos = [], []
    for _ in range(6):
        streaks = update_streaks(streaks, bad, 0.5)
        fb = coach(bad, section=sec, streaks=streaks, beat_seconds=0.5, take_tempo_percent=70, clean_run=False)
        levels.append(fb.hint_level)
        demos.append(fb.demo)
    assert levels == [0, 0, LEVEL_NUDGE, LEVEL_NAME, LEVEL_DEMO, LEVEL_DEMO]
    assert demos[:4] == [None] * 4
    assert demos[4] == {"first_bar": 9, "last_bar": 11, "tempo_percent": 50, "hands": ["R", "L"]}
    # a clean bar resets the streak
    streaks = update_streaks(streaks, summary(1.0, bars=[bar(10)]), 0.5)
    assert streaks[10] == 0


def test_named_technique_comes_from_the_guide_problem(guide):
    sec = guide.section("s2")  # fast runs in bars 9-15
    bad = summary(0.7, bars=[bar(10, good=5, miss=3, miss_hands={"R": 3})])
    fb = coach(bad, section=sec, streaks={10: 4}, beat_seconds=0.5, take_tempo_percent=70, clean_run=False)
    assert fb.hint_level == LEVEL_NAME and "even, not swung" in fb.hint


def test_clean_take_feedback(guide):
    fb = coach(summary(1.0, bars=[bar(9), bar(10)]), section=guide.section("s2"), streaks={}, beat_seconds=0.5,
               take_tempo_percent=70, clean_run=True)
    assert fb.clean and fb.focus_bar is None and "100%" in fb.drill


# -- planner and recap ------------------------------------------------------------------------------------
def attempt(day, first, last, tempo, bars_, acc=0.9, clean=False, bpm=84.0, section="s2"):
    return {"day": day, "first_bar": first, "last_bar": last, "tempo_percent": tempo, "bars": bars_, "note_accuracy": acc,
            "clean": clean, "played_bpm": bpm, "section_id": section}


def test_weak_bars_from_one_day():
    atts = [attempt("2026-12-01", 9, 16, 70, [bar(10, good=5, miss=3), bar(11, good=7, wrong=1), bar(12)]),
            attempt("2026-12-02", 9, 16, 70, [bar(13, good=1, miss=7)])]
    assert [b for b, _, _ in weak_bars(atts, "2026-12-01")] == [10, 11]


def test_plan_order_retrieval_review_drill_run(guide):
    states = initial_states([s.id for s in guide.sections])
    states[0] = SectionState("s1", "mastered", 100, ("2026-11-28", "2026-11-30"), "2026-11-30", "2026-11-30", 0)
    states[1] = SectionState("s2", "learning", 70)
    atts = [attempt("2026-11-30", 9, 16, 70, [bar(10, good=5, miss=3), bar(11, good=6, miss=2), bar(14, good=7, wrong=1)])]
    plan = plan_session(guide, states, atts, date(2026, 12, 1))
    kinds = [s["kind"] for s in plan["steps"]]
    assert kinds == ["retrieval", "retrieval", "review", "drill", "run"]
    r = plan["steps"][0]
    assert (r["first_bar"], r["last_bar"], r["tempo_percent"], r["cold"]) == (10, 11, 70, True)
    assert plan["steps"][2]["section_id"] == "s1"
    run = plan["steps"][-1]
    assert (run["first_bar"], run["last_bar"], run["tempo_percent"], run["hands"]) == (9, 16, 70, "both")
    drill = plan["steps"][3]
    assert drill["section_id"] == "s2" and 9 <= drill["first_bar"] <= 16


def test_plan_first_day_and_all_mastered(guide):
    states = initial_states([s.id for s in guide.sections])
    plan = plan_session(guide, states, [], date(2026, 12, 1))
    assert [s["kind"] for s in plan["steps"]] == ["drill", "run"]
    assert plan["steps"][-1]["tempo_percent"] == 50
    done = [SectionState(s.id, "retained", 100) for s in guide.sections]
    plan = plan_session(guide, done, [], date(2026, 12, 1))
    assert plan["steps"] == [] and "mastered" in plan["message"]


def test_weekly_recap(guide):
    states = initial_states([s.id for s in guide.sections])
    states[0] = SectionState("s1", "mastered", 100, (), "2026-12-03", "2026-12-03", 0)
    states[1] = SectionState("s2", "learning", 100, ("2026-12-06",))
    atts = [
        attempt("2026-12-02", 9, 16, 70, [bar(10, good=4, miss=4), bar(12, good=7, miss=1)], acc=0.75),
        attempt("2026-12-04", 9, 16, 70, [bar(10, good=6, miss=2), bar(12, good=8)], acc=0.9, clean=False, bpm=84),
        attempt("2026-12-06", 9, 16, 100, [bar(10, good=8), bar(12, good=8)], acc=0.98, clean=True, bpm=119),
        attempt("2026-11-20", 9, 16, 50, [bar(10, good=0, miss=8)], acc=0.0),  # outside the week
    ]
    r = weekly_recap(guide, states, atts, date(2026, 12, 7))
    assert r["attempts"] == 3 and r["practice_days"] == ["2026-12-02", "2026-12-04", "2026-12-06"]
    assert r["hardest_bars"][0]["bar"] == 10 and r["hardest_bars"][0]["accuracy"] == pytest.approx(18 / 24, abs=1e-3)
    assert r["accuracy_trend"] == "improving"
    assert r["per_day"][-1]["best_clean_bpm"] == 119
    assert any("1 more clean run" in g for g in r["next_week"])
    assert any("Reviews coming up: s1 on 2026-12-04" in g for g in r["next_week"])  # overdue review listed
    assert "Hardest bars: 10" in r["text"] and r["mastered"] == ["s1"]


def test_plan_works_on_each_hand_first_and_never_asks_for_the_same_thing_twice(guide):
    states = initial_states([s.id for s in guide.sections])
    for two in (True, False):
        steps = plan_session(guide, states, [], date(2026, 12, 1), lambda first, last: two)["steps"]
        keys = [(s["first_bar"], s["last_bar"], s["tempo_percent"], s["hands"]) for s in steps]
        assert len(set(keys)) == len(keys) and steps[-1]["kind"] == "run"
        assert max(s["tempo_percent"] for s in steps) == steps[-1]["tempo_percent"]
        if two and any(d.hands == "both" for d in guide.sections[0].drills[:1]):
            assert [s["hands"] for s in steps[:2]] == ["R", "L"]
