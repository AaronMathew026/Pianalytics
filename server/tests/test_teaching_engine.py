import json
import time
import subprocess
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from playing import play_bar
from pianalytics.analysis import bar_features, build_fallback_guide
from pianalytics.claude_worker import (ClaudeError, ClaudeReply, guide_output_schema, guide_prompt, plan_output_schema, plan_prompt,
                                      run_claude)
from pianalytics.course_plan import build_fallback_plan
from pianalytics.midigen import generate_test_piece
from pianalytics.score import parse_midi
from pianalytics.server import create_app
from pianalytics.mastery import SectionState
from pianalytics.simulate import PerformerProfile, simulate_performance
from pianalytics.starters import starter_midi
from pianalytics.store import DB_NAME, Store
from pianalytics.takes import Passage, align_performance
from pianalytics.teaching import Teacher

SECRETISH = "credential_expires_at-SHOULD-NOT-LEAK"


def fake_proc(stdout="", returncode=0):
    return SimpleNamespace(stdout=stdout, stderr="", returncode=returncode)


# -- the subprocess wrapper -----------------------------------------------------------------------------
def test_run_claude_reads_only_what_it_needs():
    seen = {}

    def runner(args, **kw):
        seen["args"], seen["kw"] = args, kw
        return fake_proc(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": "{}",
                                     "structured_output": {"n": 7}, "modelUsage": {"claude-x": {}}, "total_cost_usd": 0.1,
                                     "duration_ms": 900, "credential_expires_at": SECRETISH, "session_id": "abc"}))
    reply = run_claude("prompt", {"type": "object"}, 30, binary="claude", runner=runner)
    assert reply == ClaudeReply({"n": 7}, "{}", "claude-x", 0.1, 900)
    assert seen["args"][:9] == ["claude", "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
                                "--tools", "", "--no-session-persistence"]
    assert "--json-schema" in seen["args"] and "--model" not in seen["args"] and seen["kw"]["input"] == "prompt"
    assert SECRETISH not in repr(reply)
    run_claude("p", None, 30, model="claude-sonnet-5-5", binary="claude", runner=runner)
    assert seen["args"][-2:] == ["--model", "claude-sonnet-5-5"]


@pytest.mark.parametrize("proc, message", [
    (fake_proc("", 1), "exited with code 1"),
    (fake_proc("not json " + SECRETISH), "did not return a result"),
    (fake_proc(json.dumps({"type": "result", "subtype": "error_max_turns", "is_error": True, "credential_expires_at": SECRETISH})), "error_max_turns"),
    (fake_proc(json.dumps({"type": "system", "subtype": "init", "session_id": SECRETISH})), "did not return a result"),
])
def test_run_claude_errors_do_not_leak_output(proc, message):
    with pytest.raises(ClaudeError, match=message) as exc:
        run_claude("p", None, 30, binary="claude", runner=lambda *a, **k: proc)
    assert SECRETISH not in str(exc.value)


def test_run_claude_timeout_and_missing_binary():
    def slow(*a, **k):
        raise subprocess.TimeoutExpired("claude", 1)
    with pytest.raises(ClaudeError, match="timed out"):
        run_claude("p", None, 1, binary="claude", runner=slow)
    with pytest.raises(ClaudeError, match="not available"):
        run_claude("p", None, 1)  # PIANALYTICS_CLAUDE=0 in tests


def test_run_claude_streams_the_answer():
    events = [{"type": "system", "subtype": "init", "session_id": SECRETISH},
              {"type": "stream_event", "event": {"type": "message_start"}},
              {"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "thinking_delta", "thinking": "hm"}}},
              {"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "input_json_delta", "partial_json": '{"n": '}}},
              {"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "input_json_delta", "partial_json": "7}"}}},
              {"type": "result", "subtype": "success", "is_error": False, "structured_output": {"n": 7}, "modelUsage": {"m": {}}}]
    heard = []
    reply = run_claude("p", {"type": "object"}, 30, binary="claude", on_event=lambda k, t: heard.append((k, t)),
                       runner=lambda *a, **k: fake_proc("\n".join(json.dumps(e) for e in events)))
    assert reply.structured == {"n": 7}
    assert heard == [("start", ""), ("thinking", ""), ("text", '{"n": '), ("text", "7}"), ("result", "")]
    assert SECRETISH not in repr(heard)


def test_run_claude_real_process_streaming(tmp_path):
    """The Popen path, with a stand-in CLI (a Python script) that prints the stream line by line."""
    fake = tmp_path / "fake_claude.py"
    fake.write_text("""import json, sys
sys.stdin.read()
for piece in ['{"sections": [{"id": "s1", "title": "Open', 'ing"}, {"id": "s2"', ', "title": "Close"}]}']:
    print(json.dumps({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "input_json_delta", "partial_json": piece}}}), flush=True)
print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "structured_output": {"ok": True}, "modelUsage": {"m": {}}}))
""", encoding="utf-8")
    import sys
    from pianalytics import claude_worker
    from pianalytics.progress import StepProgress
    step = StepProgress("plan", 2, "m")
    real = claude_worker._popen_lines
    def popen(args, prompt, timeout, cwd, on_event):  # run the script with this Python instead of the binary
        return real([sys.executable, str(fake)] + args[1:], prompt, timeout, cwd, on_event)
    claude_worker._popen_lines = popen
    try:
        reply = run_claude("x" * 200_000, {"type": "object"}, 30, binary="claude", on_event=step.feed)
    finally:
        claude_worker._popen_lines = real
    assert reply.structured == {"ok": True}
    assert [(s["id"], s["label"]) for s in step.snapshot()["sections"]] == [("s1", "Opening"), ("s2", "Close")]
    assert step.phase == "checking"


def test_step_progress_counts_sections_from_partial_json():
    from pianalytics.progress import CourseProgress, StepProgress
    step = StepProgress("generate", 3, "haiku")
    assert step.fraction() == 0
    text = json.dumps({"sections": [{"id": "s1", "summary": 'The "opening" phrase'}, {"id": "s2", "summary": "Runs"}]})
    for i in range(0, len(text), 3):  # keys split across pieces
        step.feed("text", text[i:i + 3])
    snap = step.snapshot()
    assert [(s["id"], s["label"]) for s in snap["sections"]] == [("s1", 'The "opening" phrase'), ("s2", "Runs")]
    assert 0.3 < snap["fraction"] < 0.95 and snap["phase"] == "writing"
    run = CourseProgress()
    run.begin("plan", 2, None)
    run.end_step("plan", "done", sections=2)
    run.begin("generate", 2, None)
    run.feed("text", '{"sections": [{"id": "s1"')
    s = run.snapshot()
    assert s["current"]["step"] == "generate" and 0.35 < s["fraction"] < 1 and s["steps"]["plan"]["status"] == "done"
    run.end_step("generate", "done")
    run.finish("done")
    assert run.snapshot()["fraction"] == 1.0 and run.snapshot()["current"] is None


def test_prompt_and_schema():
    score = parse_midi(generate_test_piece(minutes=0.5)[0])
    draft = build_fallback_guide(score, "e" * 64, "x.mid")
    prompt = guide_prompt(score, bar_features(score), draft)
    assert "bar 1 [4/4 120bpm]" in prompt and "R: " in prompt and "4 to 16 bars" in prompt
    schema = guide_output_schema()
    assert schema["required"] == ["sections", "hardest_bars"] and "Section" in schema["$defs"]
    assert {"intro", "chunks"} <= set(schema["$defs"]["Section"]["required"])  # asked of the model, optional when stored
    assert "intro" not in build_fallback_guide.__globals__["Guide"].model_json_schema()["$defs"]["Section"]["required"]
    assert "mini-sections of 1 to 4 bars" in prompt and "draft" in prompt
    plan = build_fallback_plan(draft)
    with_plan = guide_prompt(score, bar_features(score), draft, plan)
    assert "step 2 of 2" in with_plan and plan.overview in with_plan and "Improve it" not in with_plan
    p = plan_prompt(score, bar_features(score), plan)
    assert "step 1 of 2" in p and "4 to 16 bars" in p and "bar 1 [4/4 120bpm]" in p
    ps = plan_output_schema()
    assert ps["required"] == ["overview", "sections"] and "PlanSection" in ps["$defs"]


# -- teacher: guides in the background ------------------------------------------------------------------
@pytest.fixture
def setup(tmp_path):
    store = Store(tmp_path / DB_NAME)
    piece, _ = store.import_piece(generate_test_piece(minutes=1)[0], "study.mid")
    return store, piece, store.score(piece.id)


def models_on(monkeypatch, store, **roles):
    """Pretend a claude binary exists and switch the given roles on (role=model name, '' for the default)."""
    monkeypatch.setenv("PIANALYTICS_CLAUDE", "1")
    monkeypatch.setenv("PIANALYTICS_CLAUDE_BIN", "fake-claude")
    store.update_settings({"routing": {r: {"enabled": True, "model": m} for r, m in roles.items()}})


class Recorder:
    """A fake model runner: returns (or raises) the queued replies and records each call."""
    def __init__(self, *replies):
        self.replies, self.calls = list(replies), []

    def __call__(self, prompt, schema, timeout, model=None, on_event=None):
        self.calls.append({"prompt": prompt, "model": model, "step": "plan" if "overview" in (schema or {}).get("properties", {}) else "generate"})
        r = self.replies.pop(0)
        if isinstance(r, Exception):
            raise r
        if on_event is not None:  # stream the answer in small pieces, as the CLI does
            on_event("start", "")
            text = json.dumps(r.structured or {})
            for i in range(0, len(text), 7):
                on_event("text", text[i:i + 7])
            on_event("result", "")
        return r


def test_no_model_runs_while_roles_are_off(setup, monkeypatch):
    store, piece, _ = setup
    monkeypatch.setenv("PIANALYTICS_CLAUDE", "1")
    monkeypatch.setenv("PIANALYTICS_CLAUDE_BIN", "fake-claude")  # a CLI is "available", but Settings say off
    runner = Recorder()
    t = Teacher(store, claude_runner=runner)
    assert t.guide(piece.id).generator.kind == "fallback"
    t.wait_idle()
    st = t.generation_status(piece.id)
    assert runner.calls == [] and st["status"] == "done" and st["generator"] == "fallback" and not st["model_role_enabled"]
    assert t.queue_course(piece.id) == "off"


def test_model_guide_replaces_fallback(setup, monkeypatch):
    store, piece, score = setup
    models_on(monkeypatch, store, generator="claude-opus-5-5")
    better = build_fallback_guide(score, piece.sha256, piece.source_file)
    out = {"sections": [s.model_dump() for s in better.sections], "hardest_bars": [h.model_dump() for h in better.hardest_bars]}
    out["sections"][0]["summary"] = "The model's summary."
    runner = Recorder(ClaudeReply(out, None, "claude-opus-5-5", 0.5, 10))
    t = Teacher(store, claude_runner=runner)
    assert t.guide(piece.id).generator.kind == "fallback"  # returned at once
    t.wait_idle()
    g = t.guide(piece.id)
    assert g.generator.kind == "claude" and g.generator.model == "claude-opus-5-5" and g.sections[0].summary == "The model's summary."
    assert g.piece.sha256 == piece.sha256  # piece facts come from the app, not the model
    assert runner.calls[0]["model"] == "claude-opus-5-5"  # the routed model reaches the CLI
    assert [c["step"] for c in runner.calls] == ["generate"]  # planner role off: the rule-based plan, no model run
    assert "step 2 of 2" in runner.calls[0]["prompt"]
    st = t.generation_status(piece.id)
    assert (st["status"], st["generator"], st["model"], st["cost_usd"]) == ("done", "model", "claude-opus-5-5", 0.5)
    assert st["plan"]["status"] == "done" and st["plan"]["generator"] == "fallback" and st["step"] is None
    assert store.sections(piece.id)[0]["title"] == "The model's summary."


def test_invalid_model_guide_is_retried_once_then_rejected(setup, monkeypatch):
    store, piece, _ = setup
    models_on(monkeypatch, store, generator="")
    bad = ClaudeReply({"sections": [], "hardest_bars": []}, None, "m", None, None)
    runner = Recorder(bad, bad)
    t = Teacher(store, claude_runner=runner)
    t.guide(piece.id)
    t.wait_idle()
    assert len(runner.calls) == 2 and "previous answer was rejected" in runner.calls[1]["prompt"] and runner.calls[0]["model"] is None
    assert t.guide(piece.id).generator.kind == "fallback"
    st = t.generation_status(piece.id)
    assert st["status"] == "failed" and "validation twice" in st["error"] and st["generator"] == "fallback"
    assert "quick guide" in st["error"]


def test_model_failure_keeps_fallback(setup, monkeypatch):
    store, piece, _ = setup
    models_on(monkeypatch, store, generator="")
    t = Teacher(store, claude_runner=Recorder(ClaudeError("claude reported error_during_execution")))
    t.guide(piece.id)
    t.wait_idle()
    st = t.generation_status(piece.id)
    assert st["status"] == "failed" and st["error"].startswith("claude reported")
    assert t.guide(piece.id).generator.kind == "fallback"


def _guide_out(guide):
    return {"sections": [s.model_dump() for s in guide.sections], "hardest_bars": [h.model_dump() for h in guide.hardest_bars]}


def _plan_out(plan):
    return {"overview": plan.overview, "sections": [s.model_dump() for s in plan.sections]}


def test_full_course_plans_then_generates_with_a_model_for_each_step(setup, monkeypatch):
    store, piece, score = setup
    t = Teacher(store, claude_runner=Recorder())
    assert t.queue_course(piece.id, force=True) == "unavailable"  # PIANALYTICS_CLAUDE=0: no CLI
    monkeypatch.setenv("PIANALYTICS_CLAUDE", "1")
    monkeypatch.setenv("PIANALYTICS_CLAUDE_BIN", "fake-claude")  # a CLI, but every role is off
    quick = build_fallback_guide(score, piece.sha256, piece.source_file)
    plan = _plan_out(build_fallback_plan(quick))
    plan["overview"] = "Claude's teaching approach."
    plan["sections"][0]["rationale"] = "Ends on the half cadence in its last bar."
    out = _guide_out(quick)
    out["sections"][0]["chunks"][0]["tip"] = "Claude's tip."
    runner = Recorder(ClaudeReply(plan, None, "claude-opus-5-5", 0.4, 10), ClaudeReply(out, None, "claude-sonnet-5-5", 0.2, 10))
    t = Teacher(store, claude_runner=runner)
    t.guide(piece.id, queue_model=False)
    assert t.queue_course(piece.id) == "off"  # not asked for: Settings decide
    assert t.queue_course(piece.id, force=True, plan_model="opus", generate_model="sonnet") == "queued"
    t.wait_idle()
    assert [(c["step"], c["model"]) for c in runner.calls] == [("plan", "opus"), ("generate", "sonnet")]
    assert "step 1 of 2" in runner.calls[0]["prompt"]
    assert "step 2 of 2" in runner.calls[1]["prompt"] and "Claude's teaching approach." in runner.calls[1]["prompt"]
    stored = t.course_plan(piece.id)
    assert stored["generator"]["kind"] == "claude" and stored["overview"] == "Claude's teaching approach."
    assert stored["piece"]["sha256"] == piece.sha256  # piece facts come from the app
    g = t.guide(piece.id)
    assert g.generator.kind == "claude" and g.sections[0].chunks[0].tip == "Claude's tip." and "plan (claude)" in g.generator.notes
    st = t.generation_status(piece.id)
    assert st["claude_available"] is True and (st["status"], st["generator"]) == ("done", "model")
    assert st["plan"] | {"updated_at": None} == {"status": "done", "generator": "model", "model": "claude-opus-5-5", "error": None,
                                                 "cost_usd": 0.4, "updated_at": None}
    prog = st["progress"]  # what the AI plan tab shows: both steps, the sections as they were written, the log
    assert prog["state"] == "done" and prog["fraction"] == 1.0 and prog["current"] is None
    assert prog["steps"]["plan"] | {"elapsed_s": None} == {"status": "done", "model": "claude-opus-5-5", "elapsed_s": None,
                                                           "cost_usd": 0.4, "sections": len(plan["sections"]), "attempts": 1}
    assert prog["steps"]["generate"]["status"] == "done" and prog["steps"]["generate"]["sections"] == len(out["sections"])
    texts = [e["text"] for e in prog["log"]]
    assert texts[0].startswith("Queued") and any(x.startswith("Step 1 done") for x in texts) and texts[-1].startswith("Step 2 done")


def test_a_failed_plan_falls_back_to_the_rule_based_plan_and_still_generates(setup, monkeypatch):
    store, piece, score = setup
    models_on(monkeypatch, store)
    out = _guide_out(build_fallback_guide(score, piece.sha256, piece.source_file))
    bad_plan = ClaudeReply({"overview": "x", "sections": []}, None, "m", None, None)
    runner = Recorder(bad_plan, bad_plan, ClaudeReply(out, None, "m", 0.1, 10))
    t = Teacher(store, claude_runner=runner)
    t.guide(piece.id, queue_model=False)
    assert t.queue_course(piece.id, force=True) == "queued"
    t.wait_idle()
    assert [c["step"] for c in runner.calls] == ["plan", "plan", "generate"]
    assert "previous answer was rejected" in runner.calls[1]["prompt"]
    st = t.generation_status(piece.id)
    assert st["plan"]["status"] == "failed" and st["plan"]["generator"] == "fallback" and "rule-based plan" in st["plan"]["error"]
    assert st["status"] == "done" and st["generator"] == "model"
    assert t.course_plan(piece.id)["generator"]["kind"] == "fallback"


def test_a_guide_that_ignores_the_plan_is_rejected(setup, monkeypatch):
    store, piece, score = setup
    models_on(monkeypatch, store)
    quick = build_fallback_guide(score, piece.sha256, piece.source_file)
    plan = _plan_out(build_fallback_plan(quick))
    s1 = plan["sections"][0]
    s1["chunks"] = [{"first_bar": b, "last_bar": b, "focus": f"bar {b}"} for b in range(s1["first_bar"], s1["last_bar"] + 1)]
    off_plan = ClaudeReply(_guide_out(quick), None, "m", None, None)  # keeps the quick guide's mini-sections
    runner = Recorder(ClaudeReply(plan, None, "m", None, None), off_plan, off_plan)
    t = Teacher(store, claude_runner=runner)
    t.guide(piece.id, queue_model=False)
    t.queue_course(piece.id, force=True)
    t.wait_idle()
    assert "mini-sections must be exactly the plan's" in runner.calls[2]["prompt"]
    st = t.generation_status(piece.id)
    assert st["status"] == "failed" and st["generator"] == "fallback" and "quick guide" in st["error"]
    assert t.guide(piece.id).generator.kind == "fallback"


def test_upload_choice_and_forced_regenerate_endpoints(tmp_path, monkeypatch):
    data, _ = generate_test_piece(minutes=0.5)
    client = TestClient(create_app(tmp_path / "a"))
    off = {"enabled": False, "model": None}
    assert client.get("/api/claude").json() == {"available": False, "planner": off, "generator": off}
    up = client.post("/api/pieces?build=full", files={"file": ("study.mid", data)}).json()
    assert up["course"] == "unavailable" and up["generation"]["generator"] == "fallback" and up["generation"]["plan"] is None
    assert client.get(f"/api/pieces/{up['piece']['id']}/course-plan").json() == {"plan": None}  # quick guide only
    assert client.post("/api/pieces?build=claude", files={"file": ("study.mid", data)}).status_code == 422
    assert client.post("/api/pieces?build=full&plan_model=rm%20-rf", files={"file": ("study.mid", data)}).status_code == 422

    monkeypatch.setenv("PIANALYTICS_CLAUDE", "1")
    monkeypatch.setenv("PIANALYTICS_CLAUDE_BIN", "fake-claude")
    score = parse_midi(data)
    quick = build_fallback_guide(score, "0" * 64, "study.mid")
    replies = [ClaudeReply(_plan_out(build_fallback_plan(quick)), None, "claude-opus-5-5", 0.3, 10),
               ClaudeReply(_guide_out(quick), None, "claude-sonnet-5-5", 0.1, 10)]
    runner = Recorder(*replies)
    app = create_app(tmp_path / "b", claude_runner=runner)
    client = TestClient(app)
    assert client.get("/api/claude").json()["available"] is True
    q = client.post("/api/pieces?build=quick", files={"file": ("study.mid", data)}).json()
    app.state.teacher.wait_idle()
    assert q["course"] is None and runner.calls == []  # quick guide: no generation at all
    pid = q["piece"]["id"]
    assert client.post(f"/api/pieces/{pid}/guide/regenerate").json() == {"course": "off"}  # no body: Settings decide
    body = {"force": True, "plan_model": "opus", "generate_model": "sonnet"}
    assert client.post(f"/api/pieces/{pid}/guide/regenerate", json=body).json() == {"course": "queued"}
    app.state.teacher.wait_idle()
    assert [(c["step"], c["model"]) for c in runner.calls] == [("plan", "opus"), ("generate", "sonnet")]
    st = client.get(f"/api/pieces/{pid}/guide").json()
    assert st["generation"]["generator"] == "model" and st["generation"]["plan"]["generator"] == "model"
    assert client.get(f"/api/pieces/{pid}/course-plan").json()["plan"]["generator"]["kind"] == "claude"
    again = client.post("/api/pieces?build=full", files={"file": ("study.mid", data)}).json()
    assert again["created"] is False and again["course"] == "already written" and len(runner.calls) == 2


# -- the whole loop: takes -> coach -> ladder -> mastery -> unlock -> review -> plan -> recap -> XP -----------
class Today:
    def __init__(self, d):
        self.d = d

    def __call__(self):
        return self.d


def play(t: Teacher, score, piece_id, passage: Passage, profile: PerformerProfile, step="run"):
    take = align_performance(score, passage, simulate_performance(passage.timed_notes(score), profile))
    return t.after_take(piece_id, passage, take, {"session_step": step, "source": "midi"})


def test_mastery_journey(setup):
    store, piece, score = setup
    today = Today(date(2026, 12, 1))
    t = Teacher(store, today=today)
    s1 = t.guide(piece.id).sections[0]
    perfect = PerformerProfile.perfect()
    run = lambda pct: Passage(s1.first_bar, s1.last_bar, pct)  # noqa: E731

    # a sloppy run: feedback, no progress, still some XP for the notes it got
    r = play(t, score, piece.id, run(50), PerformerProfile(timing_sd=0.0, miss_rate=0.3, seed=2))
    assert not r["progress"]["clean"] and r["feedback"]["focus_bar"] is not None
    assert r["feedback"]["diagnosis"].startswith(f"Bar {r['feedback']['focus_bar']}")
    assert r["reward"]["score"] > 0 and "first take today" in [p["reason"] for p in r["reward"]["xp"]["parts"]]
    # clean runs climb the ladder, with the bonuses
    r = play(t, score, piece.id, run(50), perfect)
    assert r["progress"]["events"] == ["climbed to 70%", "s2 unlocked"]  # played through cleanly: on to the next
    assert {p["reason"] for p in r["reward"]["xp"]["parts"]} == {"notes played", "clean run", "tempo rung climbed"}
    assert play(t, score, piece.id, run(70), perfect)["progress"]["events"] == ["climbed to 100%"]
    assert "one more clean run" in play(t, score, piece.id, run(100), perfect)["progress"]["events"][0]
    assert t.states(piece.id)[0].status == "learning"  # same day: not mastered
    today.d = date(2026, 12, 2)
    r = play(t, score, piece.id, run(100), perfect)
    assert r["progress"]["events"] == ["mastered: two clean runs on separate days"]
    assert "section mastered" in [p["reason"] for p in r["reward"]["xp"]["parts"]]
    assert [s.status for s in t.states(piece.id)[:3]] == ["mastered", "learning", "locked"]

    # next day: the review is due and comes first in the plan, before s2's drill and run
    today.d = date(2026, 12, 3)
    plan = t.plan(piece.id)
    kinds = [s["kind"] for s in plan["steps"]]
    assert kinds[-2:] == ["drill", "run"] and "review" in kinds and plan["current_section"] == "s2"
    assert plan["steps"][-1]["tempo_percent"] == 50
    assert [q["section_id"] for q in store.review_queue(today.d)] == ["s1"]
    r = play(t, score, piece.id, run(100), perfect, step="review")
    assert "review passed" in [p["reason"] for p in r["reward"]["xp"]["parts"]]
    assert store.reviews(piece.id)[0] | {"id": 0} == {"id": 0, "piece_id": piece.id, "section_id": "s1", "due_on": "2026-12-03",
                                                     "taken_on": "2026-12-03", "passed": True, "take_id": r["take_id"]}
    assert store.review_queue(today.d) == []

    # a practice run of part of a section is coached but not gated
    r = play(t, score, piece.id, Passage(s1.first_bar, s1.first_bar + 1, 70, hands="R"), perfect)
    assert r["progress"]["gated_run"] is False

    recap = t.recap(piece.id)
    assert recap["attempts"] == 7 and recap["mastered"] == ["s1"] and "Next week" in recap["text"]
    takes = store.takes(piece.id)
    assert len(takes) == 7 and all(tk["xp"] > 0 for tk in takes) and takes[1]["clean"] and takes[1]["session_step"] == "run"
    prof = store.profile(today.d)
    assert prof["takes"] == 7 and prof["level"]["xp"] == sum(tk["xp"] for tk in takes)
    assert prof["lifetime_score"] == sum(tk["score"] for tk in takes) and prof["streak"]["current"] == 3
    assert prof["level"]["level"] >= 2


def test_strictness_changes_the_gate(setup):
    store, piece, score = setup
    t = Teacher(store, today=Today(date(2026, 12, 1)))
    s1 = t.guide(piece.id).sections[0]
    p = Passage(s1.first_bar, s1.last_bar, 50)
    take = align_performance(score, p, simulate_performance(p.timed_notes(score), PerformerProfile(timing_sd=0.0, miss_rate=0.07, seed=4)))
    acc = take["summary"]["note_accuracy"]
    assert 0.90 <= acc < 0.95, acc  # between the gentle and standard note thresholds
    assert t.after_take(piece.id, p, take, {})["progress"]["clean"] is False
    store.update_settings({"strictness": "gentle"})
    assert t.after_take(piece.id, p, take, {})["progress"]["clean"] is True


def test_hint_ladder_through_the_engine(setup):
    store, piece, score = setup
    t = Teacher(store, today=Today(date(2026, 12, 1)))
    s1 = t.guide(piece.id).sections[0]
    p = Passage(s1.first_bar, s1.last_bar, 50)
    timed = p.timed_notes(score)
    bar1 = {n.id for n in timed if n.bar == s1.first_bar}  # always skip the first bar: it fails every time

    def take():
        played = [x for x, n in zip(simulate_performance(timed, PerformerProfile.perfect()), timed) if n.id not in bar1]
        return t.after_take(piece.id, p, align_performance(score, p, played), {})["feedback"]
    assert [take()["hint_level"] for _ in range(5)] == [0, 0, 1, 2, 3]
    assert take()["demo"]["tempo_percent"] == 50


def test_server_endpoints_and_ws_feedback(tmp_path):
    client = TestClient(create_app(tmp_path, today=lambda: date(2026, 12, 1)))
    home = client.get("/api/home").json()
    assert home["pieces"] == 0 and home["recent"] == [] and home["profile"]["level"]["level"] == 1 and home["week"]["takes"] == 0
    assert client.get("/api/library").json() == {"pieces": []}
    data, _ = generate_test_piece(minutes=0.5)
    up = client.post("/api/pieces", files={"file": ("study.mid", data)}).json()
    pid = up["piece"]["id"]
    assert up["sections"] >= 1 and up["generation"]["generator"] == "fallback"
    g = client.get(f"/api/pieces/{pid}/guide").json()
    assert g["guide"]["generator"]["kind"] == "fallback"
    assert len(client.get(f"/api/pieces/{pid}").json()["overview"]["heat"]) == g["guide"]["piece"]["bars"]
    prog = client.get(f"/api/pieces/{pid}/progress").json()
    assert prog["sections"][0]["status"] == "learning" and prog["counts"]["learning"] == 1
    lib = client.get("/api/library").json()["pieces"]
    assert lib[0]["piece"]["id"] == pid and lib[0]["generation"]["status"] == "done"
    assert [s["kind"] for s in client.get(f"/api/pieces/{pid}/plan").json()["steps"]] == ["drill", "run"]
    s1 = g["guide"]["sections"][0]
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "start", "piece_id": pid, "first_bar": s1["first_bar"], "last_bar": s1["first_bar"],
                      "tempo_percent": 100, "source": "virtual", "lead_in": 0.0})
        assert ws.receive_json()["type"] == "started"
        play_bar(ws, client, pid, s1["first_bar"])
        ws.send_json({"type": "note", "kind": "on", "pitch": 21})
        time.sleep(0.3)
        ws.send_json({"type": "stop"})
        while (m := ws.receive_json())["type"] != "result":
            pass
    assert m["feedback"]["diagnosis"].startswith(f"Bar {s1['first_bar']}") and "progress" in m and "reward" in m
    assert client.get(f"/api/pieces/{pid}/takes").json()["takes"][0]["id"] == m["take_id"]
    recap = client.get(f"/api/pieces/{pid}/recap").json()
    assert recap["attempts"] == 1 and recap["voice"] == "rules"
    assert client.post(f"/api/pieces/{pid}/guide/regenerate").json() == {"course": "off"}
    home = client.get("/api/home").json()
    assert home["recent"][0]["piece"]["id"] == pid and home["week"]["takes"] == 1 and home["profile"]["takes"] == 1
    assert client.delete(f"/api/pieces/{pid}").json() == {"deleted": pid}
    assert client.get(f"/api/pieces/{pid}").status_code == 404


def test_settings_endpoints(tmp_path):
    client = TestClient(create_app(tmp_path))
    s = client.get("/api/settings").json()
    assert s["settings"]["routing"]["planner"] == {"enabled": False, "model": "", "fallback": True}
    assert [r["id"] for r in s["meta"]["roles"]] == ["planner", "generator", "coach", "recap"]
    assert s["thresholds"]["good_ms"] == 60
    r = client.patch("/api/settings", json={"routing": {"coach": {"enabled": True, "model": "claude-haiku-5-5"}}, "strictness": "strict"})
    assert r.status_code == 200 and r.json()["settings"]["routing"]["coach"]["model"] == "claude-haiku-5-5"
    assert r.json()["thresholds"]["good_ms"] == 45
    bad = client.patch("/api/settings", json={"audio": {"volume": 3}})
    assert bad.status_code == 422 and bad.json()["detail"][0]["loc"] == ["audio", "volume"]
    assert client.patch("/api/settings", json={"nope": 1}).status_code == 422
    assert client.get("/api/settings").json()["settings"]["audio"]["volume"] == 0.8


def test_recap_wording_with_fake_model(setup, monkeypatch):
    store, piece, score = setup
    models_on(monkeypatch, store, recap="claude-haiku-5-5")  # generator stays off: no guide run
    runner = Recorder(ClaudeReply({"text": "Nice week. Bar 3 next."}, None, "claude-haiku-5-5", None, None))
    today = Today(date(2026, 12, 1))
    t = Teacher(store, today=today, claude_runner=runner)
    s1 = t.guide(piece.id).sections[0]
    play(t, score, piece.id, Passage(s1.first_bar, s1.last_bar, 50), PerformerProfile.perfect())
    first = t.recap(piece.id, voice=True)
    assert first["voice"] == "rules" and first["voice_status"] == "queued"
    t.wait_idle()
    again = t.recap(piece.id, voice=True)
    assert again["voice"] == "model" and again["text"] == "Nice week. Bar 3 next."
    assert [c["model"] for c in runner.calls] == ["claude-haiku-5-5"]
    today.d = today.d + timedelta(days=1)  # a different week end: back to the rule text until asked again
    assert t.recap(piece.id)["voice"] == "rules"


def test_concurrent_first_requests_do_not_race(setup):
    """The UI asks for guide, progress and plan at once on a fresh piece."""
    store, piece, _ = setup
    t = Teacher(store)
    calls = [lambda: t.guide(piece.id), lambda: t.states(piece.id), lambda: t.plan(piece.id),
             lambda: t.generation_status(piece.id)] * 6
    with ThreadPoolExecutor(8) as pool:
        results = [f.result(timeout=30) for f in [pool.submit(c) for c in calls]]
    assert len(results) == 24 and t.guide(piece.id).generator.kind == "fallback"


def test_a_quick_guide_by_older_rules_is_made_again_and_progress_stays(tmp_path):
    store = Store(tmp_path / DB_NAME)
    pid = store.import_piece(starter_midi("twinkle"), "twinkle.mid")[0].id
    teacher = Teacher(store, lambda: date(2026, 12, 1))
    old = teacher.guide(pid).model_dump(mode="json")
    states = teacher.states(pid)
    states[0] = SectionState(states[0].section_id, "learning", 70)
    store.save_mastery(pid, states)
    old["sections"][0]["fingering"] = []
    store.set_guide(pid, "done", guide=old, generator="fallback", model=None)  # as 2.3 left it
    assert teacher.guide(pid).sections[0].fingering and teacher.states(pid)[0].rung == 70
    # one that Claude wrote is left alone
    store.set_guide(pid, "done", guide=old, generator="model", model="claude")
    assert teacher.guide(pid).sections[0].fingering == []
