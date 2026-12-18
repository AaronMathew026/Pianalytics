import json
import subprocess
from datetime import date, timedelta
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from pianalytics.analysis import build_fallback_guide
from pianalytics.claude_worker import ClaudeError, ClaudeReply, guide_output_schema, guide_prompt, run_claude
from pianalytics.analysis import bar_features
from pianalytics.library import Library
from pianalytics.midigen import generate_test_piece
from pianalytics.progress import ProgressStore
from pianalytics.score import parse_midi
from pianalytics.server import create_app
from pianalytics.simulate import PerformerProfile, simulate_performance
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
    assert seen["args"][:7] == ["claude", "-p", "--output-format", "json", "--tools", "", "--no-session-persistence"]
    assert "--json-schema" in seen["args"] and seen["kw"]["input"] == "prompt"
    assert SECRETISH not in repr(reply)


@pytest.mark.parametrize("proc, message", [
    (fake_proc("", 1), "exited with code 1"),
    (fake_proc("not json " + SECRETISH), "did not return JSON"),
    (fake_proc(json.dumps({"subtype": "error_max_turns", "is_error": True, "credential_expires_at": SECRETISH})), "error_max_turns"),
])
def test_run_claude_errors_do_not_leak_output(proc, message):
    with pytest.raises(ClaudeError, match=message) as exc:
        run_claude("p", None, 30, binary="claude", runner=lambda *a, **k: proc)
    assert SECRETISH not in str(exc.value)


def test_run_claude_timeout_and_missing_binary(monkeypatch):
    def slow(*a, **k):
        raise subprocess.TimeoutExpired("claude", 1)
    with pytest.raises(ClaudeError, match="timed out"):
        run_claude("p", None, 1, binary="claude", runner=slow)
    with pytest.raises(ClaudeError, match="not available"):
        run_claude("p", None, 1)  # PIANALYTICS_CLAUDE=0 in tests


def test_prompt_and_schema():
    score = parse_midi(generate_test_piece(minutes=0.5)[0])
    draft = build_fallback_guide(score, "e" * 64, "x.mid")
    prompt = guide_prompt(score, bar_features(score), draft)
    assert "bar 1 [4/4 120bpm]" in prompt and "R: " in prompt and "4 to 16 bars" in prompt
    schema = guide_output_schema()
    assert schema["required"] == ["sections", "hardest_bars"] and "Section" in schema["$defs"]


# -- teacher: guides in the background ------------------------------------------------------------------
@pytest.fixture
def lib_and_piece(tmp_path):
    lib = Library(tmp_path)
    rec, score, _ = lib.import_midi(generate_test_piece(minutes=1)[0], "study.mid")
    return lib, rec, score


def claude_on(monkeypatch):
    monkeypatch.setenv("PIANALYTICS_CLAUDE", "1")
    monkeypatch.setenv("PIANALYTICS_CLAUDE_BIN", "fake-claude")


def test_fallback_guide_when_claude_unavailable(lib_and_piece, tmp_path):
    lib, rec, _ = lib_and_piece
    t = Teacher(lib, ProgressStore(tmp_path / "p.sqlite"))
    g = t.ensure_guide(rec.id)
    assert g.generator.kind == "fallback"
    assert t.guide_status(rec.id)["claude"].startswith("unavailable")


def test_claude_guide_replaces_fallback(lib_and_piece, tmp_path, monkeypatch):
    claude_on(monkeypatch)
    lib, rec, score = lib_and_piece
    better = build_fallback_guide(score, rec.sha256, rec.source_file)
    out = {"sections": [s.model_dump() for s in better.sections], "hardest_bars": [h.model_dump() for h in better.hardest_bars]}
    out["sections"][0]["summary"] = "Claude's summary."
    calls = []
    t = Teacher(lib, ProgressStore(tmp_path / "p.sqlite"),
                claude_runner=lambda prompt, schema, timeout: calls.append(prompt) or ClaudeReply(out, None, "claude-test", 0.5, 10))
    assert t.ensure_guide(rec.id).generator.kind == "fallback"  # returned at once
    t.wait_idle()
    g = t.ensure_guide(rec.id)
    assert g.generator.kind == "claude" and g.generator.model == "claude-test" and g.sections[0].summary == "Claude's summary."
    assert g.piece.sha256 == rec.sha256  # piece facts come from the app, not the model
    assert t.guide_status(rec.id)["active"] == "claude" and len(calls) == 1


def test_invalid_claude_guide_is_retried_once_then_rejected(lib_and_piece, tmp_path, monkeypatch):
    claude_on(monkeypatch)
    lib, rec, _ = lib_and_piece
    prompts = []
    bad = {"sections": [], "hardest_bars": []}
    t = Teacher(lib, ProgressStore(tmp_path / "p.sqlite"),
                claude_runner=lambda p, s, to: prompts.append(p) or ClaudeReply(bad, None, "m", None, None))
    t.ensure_guide(rec.id)
    t.wait_idle()
    assert len(prompts) == 2 and "previous answer was rejected" in prompts[1]
    assert t.ensure_guide(rec.id).generator.kind == "fallback"
    assert t.guide_status(rec.id)["claude"].startswith("rejected")


def test_claude_failure_keeps_fallback(lib_and_piece, tmp_path, monkeypatch):
    claude_on(monkeypatch)
    lib, rec, _ = lib_and_piece

    def boom(*a):
        raise ClaudeError("claude reported error_during_execution")
    t = Teacher(lib, ProgressStore(tmp_path / "p.sqlite"), claude_runner=boom)
    t.ensure_guide(rec.id)
    t.wait_idle()
    assert t.guide_status(rec.id)["claude"].startswith("failed: claude reported")
    assert t.ensure_guide(rec.id).generator.kind == "fallback"


# -- the whole loop: takes -> coach -> ladder -> mastery -> unlock -> review -> plan -> recap ----------------
class Today:
    def __init__(self, d):
        self.d = d

    def __call__(self):
        return self.d


def play(t: Teacher, lib, rec, score, passage: Passage, profile: PerformerProfile):
    take = align_performance(score, passage, simulate_performance(passage.timed_notes(score), profile))
    take["id"] = lib.save_take(rec.id, take)
    return t.after_take(rec.id, passage, take, {"session_step": "run"})


def test_mastery_journey(lib_and_piece, tmp_path):
    lib, rec, score = lib_and_piece
    today = Today(date(2026, 12, 1))
    t = Teacher(lib, ProgressStore(tmp_path / "p.sqlite"), today=today)
    guide = t.ensure_guide(rec.id)
    s1 = guide.sections[0]
    perfect = PerformerProfile.perfect()
    run = lambda pct: Passage(s1.first_bar, s1.last_bar, pct)  # noqa: E731

    # a sloppy run: feedback, no progress
    r = play(t, lib, rec, score, run(50), PerformerProfile(timing_sd=0.0, miss_rate=0.3, seed=2))
    assert not r["progress"]["clean"] and r["feedback"]["focus_bar"] is not None
    assert r["feedback"]["diagnosis"].startswith(f"Bar {r['feedback']['focus_bar']}")
    # clean runs climb the ladder
    assert play(t, lib, rec, score, run(50), perfect)["progress"]["events"] == ["climbed to 70%"]
    assert play(t, lib, rec, score, run(70), perfect)["progress"]["events"] == ["climbed to 100%"]
    assert "one more clean run" in play(t, lib, rec, score, run(100), perfect)["progress"]["events"][0]
    assert t.states(rec.id)[0].status == "learning"  # same day: not mastered
    today.d = date(2026, 12, 2)
    events = play(t, lib, rec, score, run(100), perfect)["progress"]["events"]
    assert events[0].startswith("mastered") and "s2 unlocked" in events
    states = t.states(rec.id)
    assert [s.status for s in states[:3]] == ["mastered", "learning", "locked"]

    # next day: the review is due and comes first in the plan, before s2's drill and run
    today.d = date(2026, 12, 3)
    plan = t.plan(rec.id)
    kinds = [s["kind"] for s in plan["steps"]]
    assert kinds[-2:] == ["drill", "run"] and "review" in kinds and plan["current_section"] == "s2"
    assert plan["steps"][-1]["tempo_percent"] == 50

    # a practice run of part of a section is coached but not gated
    r = play(t, lib, rec, score, Passage(s1.first_bar, s1.first_bar + 1, 70, hands="R"), perfect)
    assert r["progress"]["gated_run"] is False

    recap = t.recap(rec.id)
    assert recap["attempts"] == 6 and recap["mastered"] == ["s1"] and "Next week" in recap["text"]


def test_hint_ladder_through_the_engine(lib_and_piece, tmp_path):
    lib, rec, score = lib_and_piece
    t = Teacher(lib, ProgressStore(tmp_path / "p.sqlite"), today=Today(date(2026, 12, 1)))
    s1 = t.ensure_guide(rec.id).sections[0]
    p = Passage(s1.first_bar, s1.last_bar, 50)
    timed = p.timed_notes(score)
    # always skip every note of the first bar: same bar fails every time
    bar1 = {n.id for n in timed if n.bar == s1.first_bar}

    def take():
        played = [x for x in simulate_performance(timed, PerformerProfile.perfect()) if True]
        played = [x for x, n in zip(played, timed) if n.id not in bar1]
        tk = align_performance(score, p, played)
        return t.after_take(rec.id, p, tk, {})["feedback"]
    levels = [take()["hint_level"] for _ in range(5)]
    assert levels == [0, 0, 1, 2, 3]
    assert take()["demo"]["tempo_percent"] == 50


def test_server_endpoints_and_ws_feedback(tmp_path):
    client = TestClient(create_app(tmp_path, today=lambda: date(2026, 12, 1)))
    data, _ = generate_test_piece(minutes=0.5)
    up = client.post("/api/pieces", files={"file": ("study.mid", data)}).json()
    pid = up["piece"]["id"]
    assert up["sections"] >= 1 and up["guide_status"]["claude"].startswith("unavailable")
    g = client.get(f"/api/pieces/{pid}/guide").json()
    assert g["guide"]["generator"]["kind"] == "fallback"
    assert len(client.get(f"/api/pieces/{pid}").json()["overview"]["heat"]) == g["guide"]["piece"]["bars"]
    prog = client.get(f"/api/pieces/{pid}/progress").json()["sections"]
    assert prog[0]["status"] == "learning"
    plan = client.get(f"/api/pieces/{pid}/plan").json()
    assert [s["kind"] for s in plan["steps"]] == ["drill", "run"]
    s1 = g["guide"]["sections"][0]
    with client.websocket_connect("/ws/play") as ws:
        ws.send_json({"type": "start", "piece_id": pid, "first_bar": s1["first_bar"], "last_bar": s1["first_bar"],
                      "tempo_percent": 100, "source": "virtual", "lead_in": 0.2})
        assert ws.receive_json()["type"] == "started"
        ws.send_json({"type": "stop"})
        while True:
            m = ws.receive_json()
            if m["type"] == "result":
                break
    assert m["feedback"]["diagnosis"].startswith(f"Bar {s1['first_bar']}") and "progress" in m
    recap = client.get(f"/api/pieces/{pid}/recap").json()
    assert recap["attempts"] == 1 and recap["voice"] == "rules"
    assert client.post(f"/api/pieces/{pid}/guide/regenerate").json() == {"claude": "unavailable"}


def test_recap_voice_with_fake_claude(lib_and_piece, tmp_path, monkeypatch):
    claude_on(monkeypatch)
    lib, rec, score = lib_and_piece
    replies = iter([ClaudeError("skip the guide run"), ClaudeReply({"text": "Nice week. Bar 3 next."}, None, "m", None, None)])

    def runner(*a):
        r = next(replies)
        if isinstance(r, Exception):
            raise r
        return r
    today = Today(date(2026, 12, 1))
    t = Teacher(lib, ProgressStore(tmp_path / "p.sqlite"), today=today, claude_runner=runner)
    s1 = t.ensure_guide(rec.id).sections[0]
    t.wait_idle()
    play(t, lib, rec, score, Passage(s1.first_bar, s1.last_bar, 50), PerformerProfile.perfect())
    first = t.recap(rec.id, voice=True)
    assert first["voice"] == "rules" and first["voice_status"] == "queued"
    t.wait_idle()
    again = t.recap(rec.id, voice=True)
    assert again["voice"] == "claude" and again["text"] == "Nice week. Bar 3 next."
    today.d = today.d + timedelta(days=1)  # a different week end: back to the rule text until asked again
    assert t.recap(rec.id)["voice"] == "rules"


def test_concurrent_first_requests_do_not_race(lib_and_piece, tmp_path):
    """The UI asks for guide, progress and plan at once on a fresh piece (regression: Windows replace race)."""
    from concurrent.futures import ThreadPoolExecutor
    lib, rec, _ = lib_and_piece
    t = Teacher(lib, ProgressStore(tmp_path / "p.sqlite"))
    calls = [lambda: t.ensure_guide(rec.id), lambda: t.states(rec.id), lambda: t.plan(rec.id), lambda: t.guide_status(rec.id)] * 6
    with ThreadPoolExecutor(8) as pool:
        results = [f.result(timeout=30) for f in [pool.submit(c) for c in calls]]
    assert len(results) == 24 and t.ensure_guide(rec.id).generator.kind == "fallback"
