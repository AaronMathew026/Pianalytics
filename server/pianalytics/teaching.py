"""The teaching engine: glues the guide, the store and the pure rules together.

* on import: write the rule-based guide (the quick guide) at once. A Full AI course, asked for in the upload
  dialog or on the course page (or on every import if the generator role is on in Settings), is two background
  model runs: Plan (role planner, ``plan.json``) then Generate (role generator, ``guide.json`` written from the
  plan). Each step falls back to rules: a rule-based plan if planning fails, the quick guide if generating fails;
* after every live take: coach, apply the mastery gate (for a whole-section, both-hands run at a ladder
  tempo), score it, award XP, extend the streak, and store the take with all of that;
* plan and recap on request; the recap's wording may be redone by one background model run per week.

Background model work runs on a single worker thread, one job at a time, and never blocks a request.
"""
from __future__ import annotations

import logging
import threading
from collections import deque
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

from .analysis import RULES, bar_features, bar_heat, build_fallback_guide
from .claude_worker import (GUIDE_TIMEOUT_S, PLAN_TIMEOUT_S, RECAP_SCHEMA, RECAP_TIMEOUT_S, ClaudeError, claude_binary,
                            guide_output_schema, guide_prompt, plan_output_schema, plan_prompt, recap_prompt, run_claude)
from .course_plan import CoursePlan, PlanError, build_fallback_plan, check_guide_follows_plan, validate_plan
from .coach import coach, update_streaks
from .gamify import enough, take_score, xp_for_take
from .guide import Guide, GuideError, validate_guide
from .lesson import SectionLesson, load_state
from .mastery import LADDER, RunCheck, SectionState, Thresholds, apply_run, check_run, initial_states, mark_known, unlock_next
from .planner import plan_session
from .progress import CourseProgress
from .recap import weekly_recap
from .store import Store
from .takes import Passage

log = logging.getLogger("pianalytics.teaching")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _first_line(text: str, limit: int = 160) -> str:
    line = (text or "").strip().splitlines()[0] if (text or "").strip() else "invalid"
    return line if len(line) <= limit else line[: limit - 1] + "…"


def _cost_text(cost: float | None) -> str:
    return f" (${cost:.3f})" if cost is not None else ""


class Teacher:
    def __init__(self, store: Store, today: Callable[[], date] = date.today, claude_runner: Callable = run_claude):
        self.store = store
        self.today = today
        self._run_claude = claude_runner
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pianalytics-model")
        self._lock = threading.Lock()  # guards the job queue
        self._guide_lock = threading.RLock()  # first-guide creation: concurrent requests and the background job
        self.lesson_lock = threading.RLock()  # a lesson is read, changed and written whole
        self._take_lock = threading.Lock()  # mastery and streak updates are read-modify-write
        self._offsets: deque[tuple[float, float]] = deque(maxlen=3)  # (bias, spread) of the latest takes on the piano
        self._queued: set[str] = set()
        self._requested: dict[str, dict] = {}  # piece -> {"plan": model, "generate": model} of a queued or running course
        self._step: dict[str, str] = {}  # piece -> "plan" | "generate" while its course is being written
        self._progress: dict[str, CourseProgress] = {}  # piece -> the latest Full AI course run (this session)

    # -- model routing -------------------------------------------------------------------------------------
    def _role(self, role: str):
        """(enabled, model) for a role: on only if switched on in Settings and a CLI is available."""
        r = getattr(self.store.settings().routing, role)
        return bool(r.enabled and claude_binary()), (r.model or None)

    def _call_model(self, role: str, prompt: str, schema: dict | None, timeout: float, model: str | None = None,
                    on_event=None):
        if model is None:
            _, model = self._role(role)
        if on_event is None:
            return self._run_claude(prompt, schema, timeout, model=model)
        return self._run_claude(prompt, schema, timeout, model=model, on_event=on_event)

    @staticmethod
    def claude_available() -> bool:
        return claude_binary() is not None

    # -- guides --------------------------------------------------------------------------------------------
    def guide(self, piece_id: str, queue_model: bool = True) -> Guide:
        """The stored guide, or a fresh rule-based one (stored at once) plus a queued model run if switched on."""
        piece = self.store.piece(piece_id)
        if piece is None:
            raise KeyError(piece_id)
        with self._guide_lock:
            row = self.store.guide(piece_id)
            if row is not None and row["content"] is not None:
                try:
                    stored = validate_guide(row["content"], sha256=piece.sha256, bars=piece.bars)
                    if row["generator"] != "fallback" or row["status"] != "done" or row["model"] == RULES:
                        return stored
                    # a quick guide by an older version: its tips and fingering are worked out again; its sections
                    # must be the same ones, or the progress in them would be lost
                    guide = build_fallback_guide(self.store.score(piece_id), piece.sha256, piece.source_file)
                    layout = [[(s.id, s.first_bar, s.last_bar) for s in g.sections] for g in (stored, guide)]
                    guide = guide if layout[0] == layout[1] else stored
                    self.store.set_guide(piece_id, "done", guide=guide.model_dump(mode="json"), generator="fallback", model=RULES)
                    self._store_sections(piece_id, guide)
                    return guide
                except GuideError:
                    log.warning("stored guide for %s is invalid; rebuilding", piece_id)
            guide = build_fallback_guide(self.store.score(piece_id), piece.sha256, piece.source_file)
            self.store.set_guide(piece_id, "done", guide=guide.model_dump(mode="json"), generator="fallback", model=RULES)
            self._store_sections(piece_id, guide)
        if queue_model:
            self.queue_course(piece_id)
        return guide

    def _store_sections(self, piece_id: str, guide: Guide) -> None:
        self.store.set_sections(piece_id, [{"id": s.id, "first_bar": s.first_bar, "last_bar": s.last_bar,
                                            "title": s.summary, "difficulty": s.difficulty} for s in guide.sections])

    def generation_status(self, piece_id: str) -> dict:
        row = self.store.guide(piece_id) or {}
        plan = self.store.plan(piece_id)
        enabled, model = self._role("generator")
        planner_on, planner_model = self._role("planner")
        queued = piece_id in self._queued
        req = self._requested.get(piece_id, {})
        return {"status": row.get("status", "pending"), "generator": row.get("generator"), "model": row.get("model"),
                "error": row.get("error"), "cost_usd": row.get("cost_usd"), "updated_at": row.get("updated_at"),
                "model_role_enabled": enabled, "queued": queued,
                "step": self._step.get(piece_id) if queued else None,
                "routed_model": req.get("generate", model) if queued else model,
                "routed_plan_model": req.get("plan", planner_model) if queued else planner_model,
                "plan": None if plan is None else {k: plan.get(k) for k in ("status", "generator", "model", "error", "cost_usd", "updated_at")},
                "progress": self.course_progress(piece_id),
                "claude_available": self.claude_available()}

    def course_progress(self, piece_id: str) -> dict | None:
        """The latest Full AI course run of this session: steps, live section count, log. None if there was none."""
        run = self._progress.get(piece_id)
        return None if run is None else run.snapshot()

    def course_plan(self, piece_id: str) -> dict | None:
        """The stored plan.json (step 1 of a Full AI course), or None if the piece only has the quick guide."""
        row = self.store.plan(piece_id)
        return None if row is None else row.get("content")

    def queue_course(self, piece_id: str, force: bool = False, plan_model: str | None = None,
                     generate_model: str | None = None) -> str:
        """Queue a Full AI course for the piece: Plan, then Generate, in one background job.

        Without ``force`` it runs only if the generator role is switched on in Settings (imports with no choice do
        this), and the Plan step uses the model only if the planner role is on too. With ``force`` (the person chose
        "Full AI course") both steps run whenever a CLI is available, each with the model given, else its role's.
        Returns off | unavailable | already queued | queued.
        """
        enabled, routed = self._role("generator")
        _, routed_plan = self._role("planner")
        if not enabled:
            if not force:
                return "off"
            if not self.claude_available():
                return "unavailable"
        with self._lock:
            if piece_id in self._queued:
                return "already queued"
            self._queued.add(piece_id)
        models = {"plan": plan_model or routed_plan, "generate": generate_model or routed}
        self._requested[piece_id] = models
        run = self._progress[piece_id] = CourseProgress()
        run.note("Queued: Claude Code plans the course, then writes it")
        self.store.set_guide(piece_id, "pending")
        self._pool.submit(self._course_job, piece_id, force, models["plan"], models["generate"])
        return "queued"

    def _plan_step(self, piece, score, feats, draft, model: str | None,
                   run: CourseProgress | None = None) -> tuple[CoursePlan | None, str | None, float | None]:
        """Step 1. Returns (plan, error, cost); plan is None when the model failed twice or could not run."""
        fallback = build_fallback_plan(draft)
        prompt = plan_prompt(score, feats, fallback)
        run = run or CourseProgress()
        error = None
        try:
            for attempt in (1, 2):  # one retry, told what was wrong
                run.begin("plan", len(fallback.sections), model, attempt)
                run.note(f"Step 1: planning the course with {model or 'the default model'}" if attempt == 1 else
                         "Step 1: asking Claude to fix its plan")
                reply = self._call_model("planner", prompt if error is None else
                                         prompt + f"\n\nYour previous answer was rejected: {error}\nFix it.",
                                         plan_output_schema(), PLAN_TIMEOUT_S, model=model, on_event=run.feed)
                data = {"schema_version": "1.0", "piece": draft.piece.model_dump(),
                        "generator": {"kind": "claude", "model": reply.model, "created_at": _now(),
                                      "notes": "headless claude -p, planner role"},
                        **(reply.structured or {})}
                try:
                    plan = validate_plan(data, sha256=piece.sha256, bars=piece.bars)
                except PlanError as exc:
                    error = str(exc)[:1500]
                    run.note(f"The plan was rejected: {_first_line(error)}", "warn")
                    continue
                run.end_step("plan", "done", model=reply.model, cost_usd=reply.cost_usd, sections=len(plan.sections))
                run.note(f"Step 1 done: {len(plan.sections)} sections planned by {reply.model or 'Claude'}"
                         + _cost_text(reply.cost_usd), "good")
                return plan, None, reply.cost_usd
            run.end_step("plan", "failed")
            return None, "the model's plan failed validation twice", None
        except ClaudeError as exc:
            run.end_step("plan", "failed")
            run.note(f"Step 1 failed: {exc}", "bad")
            return None, str(exc), None

    def _course_job(self, piece_id: str, force: bool, plan_model: str | None, generate_model: str | None) -> None:
        run = self._progress.get(piece_id) or self._progress.setdefault(piece_id, CourseProgress())
        try:
            self.store.set_guide(piece_id, "running")
            piece = self.store.piece(piece_id)
            score = self.store.score(piece_id)
            feats = bar_features(score)
            draft = build_fallback_guide(score, piece.sha256, piece.source_file)

            # step 1: Plan
            self._step[piece_id] = "plan"
            plan_with_model = force or self._role("planner")[0]
            plan = None
            if plan_with_model:
                self.store.set_plan(piece_id, "running", generator="model", model=plan_model)
                plan, error, cost = self._plan_step(piece, score, feats, draft, plan_model, run)
                if plan is not None:
                    self.store.set_plan(piece_id, "done", plan=plan.model_dump(mode="json"), generator="model",
                                        model=plan.generator.model, cost_usd=cost)
            if plan is None:
                why = f"planning failed ({error}); using the rule-based plan" if plan_with_model else None
                plan = build_fallback_plan(draft, notes=why or "the planner role is off; rule-based plan")
                self.store.set_plan(piece_id, "failed" if why else "done", plan=plan.model_dump(mode="json"),
                                    generator="fallback", model=None, error=why)
                run.end_step("plan", "fallback", sections=len(plan.sections))
                run.note("Using the rule-based plan" + (" instead" if why else " (the planner role is off)"),
                         "warn" if why else "info")

            # step 2: Generate, from the plan
            self._step[piece_id] = "generate"
            prompt = guide_prompt(score, feats, draft, plan)
            error = None
            for attempt in (1, 2):  # one retry, told what was wrong
                run.begin("generate", len(plan.sections), generate_model, attempt)
                run.note(f"Step 2: writing the course from the plan with {generate_model or 'the default model'}"
                         if attempt == 1 else "Step 2: asking Claude to fix the course")
                reply = self._call_model("generator", prompt if error is None else
                                         prompt + f"\n\nYour previous answer was rejected: {error}\nFix it.",
                                         guide_output_schema(), GUIDE_TIMEOUT_S, model=generate_model, on_event=run.feed)
                data = {"schema_version": "1.0", "piece": draft.piece.model_dump(),
                        "generator": {"kind": "claude", "model": reply.model, "created_at": _now(),
                                      "notes": f"headless claude -p: plan ({plan.generator.kind}), then generate"},
                        **(reply.structured or {})}
                try:
                    guide = validate_guide(data, sha256=piece.sha256, bars=piece.bars)
                    check_guide_follows_plan(guide, plan)
                except GuideError as exc:
                    error = str(exc)[:1500]
                    run.note(f"The course was rejected: {_first_line(error)}", "warn")
                    continue
                with self._guide_lock:
                    self.store.set_guide(piece_id, "done", guide=guide.model_dump(mode="json"), generator="model",
                                         model=reply.model, cost_usd=reply.cost_usd)
                    self._store_sections(piece_id, guide)
                run.end_step("generate", "done", model=reply.model, cost_usd=reply.cost_usd, sections=len(guide.sections))
                run.note(f"Step 2 done: the Full AI course is ready, {len(guide.sections)} sections written by "
                         f"{reply.model or 'Claude'}" + _cost_text(reply.cost_usd), "good")
                run.finish("done")
                return
            self.store.set_guide(piece_id, "failed", error="the model's guide failed validation twice; keeping the quick guide")
            run.end_step("generate", "failed")
            run.note("Step 2 failed: the course failed its checks twice, so the quick guide stays in use", "bad")
            run.finish("failed")
        except ClaudeError as exc:
            self.store.set_guide(piece_id, "failed", error=f"{exc}; keeping the quick guide")
            run.end_step(self._step.get(piece_id) or "generate", "failed")
            run.note(f"Failed: {exc}. The quick guide stays in use", "bad")
            run.finish("failed")
        except Exception as exc:  # never let a background job take the app down
            log.exception("course job failed")
            self.store.set_guide(piece_id, "failed", error=f"{type(exc).__name__}; keeping the quick guide")
            run.note(f"Failed: {type(exc).__name__}. The quick guide stays in use", "bad")
            run.finish("failed")
        finally:
            with self._lock:
                self._queued.discard(piece_id)
                self._requested.pop(piece_id, None)
                self._step.pop(piece_id, None)

    # -- section states ------------------------------------------------------------------------------------
    def states(self, piece_id: str, guide: Guide | None = None):
        guide = guide or self.guide(piece_id)
        states = self.store.mastery(piece_id)
        if [s.section_id for s in states] != [s.id for s in guide.sections]:  # first use, or a new section map
            self._store_sections(piece_id, guide)
            states = initial_states([s.id for s in guide.sections])
            self.store.save_mastery(piece_id, states)
        return states

    def next_section(self, piece_id: str, sections: list[dict]) -> str | None:
        """Where to carry on, the same on every screen: a review that is due; else the lesson left part-way last;
        else the first open section whose lesson is unfinished; else the first being learnt; else the first."""
        lessons = load_state(self.store.lesson(piece_id)).sections
        today = self.today().isoformat()

        def finished(sid: str) -> bool:
            return sid in lessons and "done" in lessons[sid].done

        def started(sid: str) -> bool:
            s = lessons.get(sid)
            return s is not None and bool(set(s.done) - {"intro"} or s.at not in (None, "intro", "done"))
        due = [s["id"] for s in sections if s["status"] == "mastered" and s.get("next_review") and s["next_review"] <= today]
        part_way = sorted((s["id"] for s in sections if started(s["id"]) and not finished(s["id"]) and s["status"] not in ("mastered", "retained")),
                          key=lambda sid: lessons[sid].updated_at or "", reverse=True)
        learning = [s["id"] for s in sections if s["status"] == "learning"]
        return next(iter(due + part_way + [sid for sid in learning if not finished(sid)] + learning + [s["id"] for s in sections]), None)

    def set_known(self, piece_id: str, section_id: str, known: bool) -> None:
        """Tick a section as already complete (it counts as finished and opens the next one), or untick it,
        which puts back the state it had. Sections finished by playing them cannot be ticked or unticked."""
        with self._take_lock, self.lesson_lock:
            guide = self.guide(piece_id, queue_model=False)
            states = self.states(piece_id, guide)
            i = next((k for k, st in enumerate(states) if st.section_id == section_id), None)
            if i is None:
                raise KeyError(section_id)
            lesson = load_state(self.store.lesson(piece_id))
            sec = lesson.sections.get(section_id, SectionLesson())
            now = datetime.now(timezone.utc).isoformat(timespec="seconds")
            if known:
                if sec.known_on is not None or states[i].status in ("mastered", "retained"):
                    return
                before = states[i].to_dict()
                before.pop("next_review", None)
                states[i] = mark_known(states[i], self.today().isoformat())
                sec = sec.model_copy(update={"known_on": self.today().isoformat(), "known_before": before, "updated_at": now})
            else:
                if sec.known_on is None:
                    return
                states[i] = SectionState.from_dict(sec.known_before) if sec.known_before else SectionState(section_id, "learning")
                sec = sec.model_copy(update={"known_on": None, "known_before": None, "updated_at": now})
            self.store.save_mastery(piece_id, unlock_next(states))
            lesson = lesson.model_copy(update={"sections": {**lesson.sections, section_id: sec}})
            self.store.save_lesson(piece_id, lesson.model_dump())

    def _thresholds(self) -> Thresholds:
        t = self.store.settings().thresholds()
        return Thresholds(note_accuracy=t["note_accuracy"], tempo_tolerance=t["tempo_tolerance"],
                          timing_tolerance=t["timing_tolerance"], good_ms=t["good_ms"])

    # -- after a take ------------------------------------------------------------------------------------
    def after_take(self, piece_id: str, passage: Passage, take: dict, meta: dict) -> dict:
        """Coach, gate, score and store one finished take. Returns the fields for the client's result message."""
        guide = self.guide(piece_id)
        score = self.store.score(piece_id)
        today = self.today()
        summary = take["summary"]
        if meta.get("source") == "simulator":
            return self._demo(guide, passage, score, summary)
        if not enough(summary):
            return self._demo(guide, passage, score, summary) | {"demo": False, "too_little": True}
        th = self._thresholds()
        try:
            section = guide.section_for_bar(passage.first_bar)
            if passage.last_bar > section.last_bar:
                section = None  # spans sections: practice, but not a gated run
        except KeyError:
            section = None
        # a gated run: the whole section, both hands, at a ladder tempo, played straight through (never paused)
        whole = (section is not None and passage.first_bar == section.first_bar and passage.last_bar == section.last_bar
                 and passage.hands == "both" and int(passage.tempo_percent) in LADDER and not meta.get("paused") and not take.get("stopped_early"))
        target_bpm = passage.take_bpm(score)
        check = check_run(summary, target_bpm, th)
        if take.get("stopped_early"):
            check = RunCheck(False, [*check.reasons, "stopped before the end"])
        with self._take_lock:
            streaks = update_streaks(self.store.coach_streaks(piece_id), summary, passage.beat_seconds(score))
            self.store.save_coach_streaks(piece_id, streaks)
            feedback = coach(summary, section=section, streaks=streaks, beat_seconds=passage.beat_seconds(score),
                             take_tempo_percent=passage.tempo_percent, clean_run=check.clean, clean_reasons=check.reasons)
            events: list[str] = []
            climbed = mastered = review_passed = False
            review: tuple[str, str] | None = None  # (section, due date) when this run was a review
            if whole:
                states = self.states(piece_id, guide)
                i = next(k for k, s in enumerate(states) if s.section_id == section.id)
                before_state = states[i]
                outcome = apply_run(before_state, int(passage.tempo_percent), check, today, th)
                states[i] = outcome.state
                events += outcome.events
                climbed = outcome.state.rung > before_state.rung
                mastered = before_state.status == "learning" and outcome.state.status == "mastered"
                was_review = before_state.status == "mastered" and before_state.review_due(today)
                if was_review:
                    review_passed = check.clean
                    review = (section.id, before_state.next_review)
                before = [s.status for s in states]
                states = unlock_next(states)
                for s, b in zip(states, before):
                    if b == "locked" and s.status == "learning":
                        events.append(f"{s.section_id} unlocked")
                self.store.save_mastery(piece_id, states)
            points = take_score(summary, passage.tempo_percent)
            award = xp_for_take(points, clean=check.clean and whole, climbed=climbed, mastered=mastered,
                                review_passed=review_passed, first_take_today=self.store.is_first_take_today(today))
            take_id = self.store.add_take(piece_id, take | {
                "day": today.isoformat(), "section_id": section.id if section else None, "session_step": meta.get("session_step"),
                "source": meta.get("source"), "whole_section": whole, "clean": check.clean, "target_bpm": target_bpm,
                "score": points, "xp": award.total, "feedback": feedback.to_dict()})
            if review is not None:
                self.store.add_review(piece_id, review[0], review[1], today.isoformat(), check.clean, take_id)
            seconds = take.get("seconds", max(0.0, passage.end_time(score) - passage.lead_in))
            profile = self.store.record_practice(today, points, award.total, seconds=seconds, piece_id=piece_id, take_id=take_id)
            self.store.mark_played(piece_id)
        return {"take_id": take_id, "feedback": feedback.to_dict(), "steady_offset_ms": self._steady_offset(meta.get("source"), summary),
                "progress": {"clean": check.clean, "gate": check.reasons, "events": events, "gated_run": whole,
                             "section_id": section.id if section else None},
                "reward": {"score": points, "xp": award.to_dict(), "level_before": profile["level_before"],
                           "level_after": profile["level_after"], "streak": profile["streak"]}}

    def _demo(self, guide, passage: Passage, score, summary: dict) -> dict:
        """The simulated pianist's take: what the coach would say, and nothing kept, earned or unlocked."""
        check = check_run(summary, passage.take_bpm(score), self._thresholds())
        feedback = coach(summary, section=None, streaks={}, beat_seconds=passage.beat_seconds(score), take_tempo_percent=passage.tempo_percent,
                         clean_run=check.clean, clean_reasons=check.reasons)
        profile = self.store.profile(self.today())
        level = profile["level"]["level"]
        return {"take_id": None, "demo": True, "feedback": feedback.to_dict(), "steady_offset_ms": None,
                "progress": {"clean": check.clean, "gate": check.reasons, "events": [], "gated_run": False, "section_id": None},
                "reward": {"score": 0, "xp": {"total": 0, "parts": []}, "level_before": level, "level_after": level,
                           "streak": profile["streak"]["current"]}}

    def _steady_offset(self, source: str | None, summary: dict) -> int | None:
        """The last three takes on the piano were all late (or all early) by about the same, and even: that is the
        setup's delay more often than the player. Returns it in ms, for the app to offer its calibration."""
        if source != "midi" or summary.get("hits", 0) < 8:
            return None
        recent = self._offsets
        recent.append((summary["bias_ms"], summary["spread_ms"]))
        biases = [b for b, _ in recent]
        if len(recent) < 3 or any(abs(b) < 25 or s > 30 for b, s in recent) or max(biases) - min(biases) > 25:
            return None
        return round(sum(biases) / len(biases))

    # -- plan and recap ----------------------------------------------------------------------------------
    def plan(self, piece_id: str) -> dict:
        guide = self.guide(piece_id)
        notes = self.store.score(piece_id).notes

        def two_hands(first: int, last: int) -> bool:
            return len({n.hand for n in notes if first <= n.bar <= last}) > 1
        return plan_session(guide, self.states(piece_id, guide), self.store.takes(piece_id), self.today(), two_hands)

    def recap(self, piece_id: str, voice: bool = False) -> dict:
        guide = self.guide(piece_id)
        r = weekly_recap(guide, self.states(piece_id, guide), self.store.takes(piece_id), self.today())
        cached = self.store.recap_text(piece_id, r["week_end"])
        if cached is not None and cached["takes"] == r["attempts"]:
            r["text"], r["voice"] = cached["text"], "model"
            return r
        r["voice_status"] = "off"
        if voice and r["attempts"]:
            r["voice_status"] = self._queue_recap_voice(piece_id, r)
        return r

    def _queue_recap_voice(self, piece_id: str, r: dict) -> str:
        enabled, _ = self._role("recap")
        if not enabled:
            return "off"
        key = f"recap:{piece_id}:{r['week_end']}:{r['attempts']}"
        with self._lock:
            if key in self._queued:
                return "running"
            self._queued.add(key)

        def job():
            try:
                reply = self._call_model("recap", recap_prompt(r), RECAP_SCHEMA, RECAP_TIMEOUT_S)
                text = (reply.structured or {}).get("text") or reply.text
                if text:
                    self.store.save_recap_text(piece_id, r["week_end"], r["attempts"], text.strip(), reply.model)
            except Exception as exc:  # the rule-based text stays
                log.info("recap wording not available: %s", type(exc).__name__)
            finally:
                with self._lock:
                    self._queued.discard(key)
        self._pool.submit(job)
        return "queued"

    def overview_extras(self, piece_id: str) -> dict:
        return {"heat": bar_heat(self.store.score(piece_id))}

    def wait_idle(self, timeout: float = 10.0) -> None:
        """Tests: wait for queued background jobs."""
        self._pool.submit(lambda: None).result(timeout=timeout)

    def shutdown(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)
