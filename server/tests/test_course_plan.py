import json

import pytest

from pianalytics.analysis import build_fallback_guide
from pianalytics.course_plan import (SCHEMA_PATH, PlanError, build_fallback_plan, check_guide_follows_plan, json_schema,
                                     validate_plan)
from pianalytics.guide import GuideError
from pianalytics.midigen import generate_test_piece
from pianalytics.score import parse_midi


@pytest.fixture(scope="module")
def guide():
    score = parse_midi(generate_test_piece(minutes=1)[0])
    return build_fallback_guide(score, "a" * 64, "study.mid")


def test_fallback_plan_mirrors_the_quick_guide_and_validates(guide):
    plan = build_fallback_plan(guide)
    assert plan.generator.kind == "fallback"
    assert [(s.first_bar, s.last_bar) for s in plan.sections] == [(s.first_bar, s.last_bar) for s in guide.sections]
    for ps, gs in zip(plan.sections, guide.sections):
        assert [(c.first_bar, c.last_bar) for c in ps.chunks] == [(c.first_bar, c.last_bar) for c in gs.chunks]
        assert ps.tempo_ladder == [50, 70, 100] and 1 <= len(ps.focus) <= 3 and ps.drill_outlines
    again = validate_plan(plan.model_dump(mode="json"), sha256="a" * 64, bars=guide.piece.bars)
    assert again == plan
    check_guide_follows_plan(guide, plan)  # the quick guide follows its own plan


def _plan(guide):
    return build_fallback_plan(guide).model_dump(mode="json")


def test_plan_rules(guide):
    with pytest.raises(PlanError, match="sha256"):
        validate_plan(_plan(guide), sha256="b" * 64)
    gap = _plan(guide)
    del gap["sections"][1]
    for i, sec in enumerate(gap["sections"]):
        sec["id"] = f"s{i + 1}"
    with pytest.raises(PlanError, match="contiguous"):
        validate_plan(gap)
    long_chunk = _plan(guide)
    s = long_chunk["sections"][0]
    s["chunks"] = [{"first_bar": s["first_bar"], "last_bar": s["last_bar"], "focus": "all of it"}]  # 8 bars
    with pytest.raises(PlanError, match="longer than 4 bars"):
        validate_plan(long_chunk)
    ladder = _plan(guide)
    ladder["sections"][0]["tempo_ladder"] = [50, 100, 70]
    with pytest.raises(PlanError, match="tempo_ladder"):
        validate_plan(ladder)
    no_focus = _plan(guide)
    no_focus["sections"][0]["focus"] = []
    with pytest.raises(PlanError):
        validate_plan(no_focus)


def test_a_guide_must_keep_the_plans_structure(guide):
    plan = _plan(guide)
    s = plan["sections"][0]
    s["chunks"] = [{"first_bar": b, "last_bar": b, "focus": f"bar {b}"} for b in range(s["first_bar"], s["last_bar"] + 1)]
    with pytest.raises(GuideError, match="s1: the mini-sections must be exactly the plan's"):
        check_guide_follows_plan(guide, validate_plan(plan))
    merged = _plan(guide)
    a, b = merged["sections"][0], merged["sections"].pop(1)
    a["last_bar"] = b["last_bar"]
    a["chunks"] += b["chunks"]
    for i, sec in enumerate(merged["sections"]):
        sec["id"] = f"s{i + 1}"
    with pytest.raises(GuideError, match="sections must be exactly the plan's"):
        check_guide_follows_plan(guide, validate_plan(merged))


def test_schema_file_is_current():
    assert json.loads(SCHEMA_PATH.read_text(encoding="utf-8")) == json_schema()
