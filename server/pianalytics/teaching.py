"""The teaching engine: glues the guide, the store and the pure rules together.

* on import: write the rule-based guide at once; if the generator role is switched on in Settings, queue
  one background model run for a better one (the rule-based guide stays if it fails);
* after every live take: coach, apply the mastery gate (for a whole-section, both-hands run at a ladder
  tempo), score it, award XP, extend the streak, and store the take with all of that;
* plan and recap on request; the recap's wording may be redone by one background model run per week.

Background model work runs on a single worker thread, one job at a time, and never blocks a request.
"""
from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

from .analysis import bar_features, bar_heat, build_fallback_guide
from .claude_worker import (GUIDE_TIMEOUT_S, RECAP_SCHEMA, RECAP_TIMEOUT_S, ClaudeError, claude_binary, guide_output_schema,
                            guide_prompt, recap_prompt, run_claude)
from .coach import coach, update_streaks
from .gamify import take_score, xp_for_take
from .guide import Guide, GuideError, validate_guide
from .mastery import LADDER, Thresholds, apply_run, check_run, initial_states, unlock_next
from .planner import plan_session
from .recap import weekly_recap
from .store import Store
from .takes import Passage

log = logging.getLogger("pianalytics.teaching")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Teacher:
    def __init__(self, store: Store, today: Callable[[], date] = date.today, claude_runner: Callable = run_claude):
        self.store = store
        self.today = today
        self._run_claude = claude_runner
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pianalytics-model")
        self._lock = threading.Lock()  # guards the job queue
        self._guide_lock = threading.RLock()  # first-guide creation: concurrent requests and the background job
        self._take_lock = threading.Lock()  # mastery and streak updates are read-modify-write
        self._queued: set[str] = set()
        self._requested: dict[str, str | None] = {}  # piece -> model asked for by a queued or running guide run

    # -- model routing -------------------------------------------------------------------------------------
    def _role(self, role: str):
        """(enabled, model) for a role: on only if switched on in Settings and a CLI is available."""
        r = getattr(self.store.settings().routing, role)
        return bool(r.enabled and claude_binary()), (r.model or None)

    def _call_model(self, role: str, prompt: str, schema: dict | None, timeout: float, model: str | None = None):
        if model is None:
            _, model = self._role(role)
        return self._run_claude(prompt, schema, timeout, model=model)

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
                    return validate_guide(row["content"], sha256=piece.sha256, bars=piece.bars)
                except GuideError:
                    log.warning("stored guide for %s is invalid; rebuilding", piece_id)
            guide = build_fallback_guide(self.store.score(piece_id), piece.sha256, piece.source_file)
            self.store.set_guide(piece_id, "done", guide=guide.model_dump(mode="json"), generator="fallback", model=None)
            self._store_sections(piece_id, guide)
        if queue_model:
            self.queue_model_guide(piece_id)
        return guide

    def _store_sections(self, piece_id: str, guide: Guide) -> None:
        self.store.set_sections(piece_id, [{"id": s.id, "first_bar": s.first_bar, "last_bar": s.last_bar,
                                            "title": s.summary, "difficulty": s.difficulty} for s in guide.sections])

    def generation_status(self, piece_id: str) -> dict:
        row = self.store.guide(piece_id) or {}
        enabled, model = self._role("generator")
        return {"status": row.get("status", "pending"), "generator": row.get("generator"), "model": row.get("model"),
                "error": row.get("error"), "cost_usd": row.get("cost_usd"), "updated_at": row.get("updated_at"),
                "model_role_enabled": enabled, "queued": piece_id in self._queued,
                "routed_model": self._requested.get(piece_id, model) if piece_id in self._queued else model,
                "claude_available": self.claude_available()}

    def queue_model_guide(self, piece_id: str, force: bool = False, model: str | None = None) -> str:
        """Queue one background Claude Code run for the piece's guide.

        Without ``force`` it runs only if the generator role is switched on in Settings (imports do this). With
        ``force`` (the person chose "Claude Code writes the course" for this piece) it runs whenever a CLI is
        available, with ``model`` if given, else the generator role's model. Returns off | unavailable |
        already queued | queued.
        """
        enabled, routed = self._role("generator")
        if not enabled:
            if not force:
                return "off"
            if not self.claude_available():
                return "unavailable"
        with self._lock:
            if piece_id in self._queued:
                return "already queued"
            self._queued.add(piece_id)
        use = model or routed
        self._requested[piece_id] = use
        self.store.set_guide(piece_id, "pending")
        self._pool.submit(self._model_guide_job, piece_id, use)
        return "queued"

    def _model_guide_job(self, piece_id: str, model: str | None = None) -> None:
        try:
            self.store.set_guide(piece_id, "running")
            piece = self.store.piece(piece_id)
            score = self.store.score(piece_id)
            draft = build_fallback_guide(score, piece.sha256, piece.source_file)
            prompt = guide_prompt(score, bar_features(score), draft)
            error = None
            for _ in range(2):  # one retry, told what was wrong
                reply = self._call_model("generator", prompt if error is None else
                                         prompt + f"\n\nYour previous answer was rejected: {error}\nFix it.",
                                         guide_output_schema(), GUIDE_TIMEOUT_S, model=model)
                data = {"schema_version": "1.0", "piece": draft.piece.model_dump(),
                        "generator": {"kind": "claude", "model": reply.model, "created_at": _now(),
                                      "notes": "headless claude -p, generator role"},
                        **(reply.structured or {})}
                try:
                    guide = validate_guide(data, sha256=piece.sha256, bars=piece.bars)
                except GuideError as exc:
                    error = str(exc)[:1500]
                    continue
                with self._guide_lock:
                    self.store.set_guide(piece_id, "done", guide=guide.model_dump(mode="json"), generator="model",
                                         model=reply.model, cost_usd=reply.cost_usd)
                    self._store_sections(piece_id, guide)
                return
            self.store.set_guide(piece_id, "failed", error="the model's guide failed validation twice; keeping the rule-based guide")
        except ClaudeError as exc:
            self.store.set_guide(piece_id, "failed", error=f"{exc}; keeping the rule-based guide")
        except Exception as exc:  # never let a background job take the app down
            log.exception("model guide job failed")
            self.store.set_guide(piece_id, "failed", error=f"{type(exc).__name__}; keeping the rule-based guide")
        finally:
            with self._lock:
                self._queued.discard(piece_id)
                self._requested.pop(piece_id, None)

    # -- section states ------------------------------------------------------------------------------------
    def states(self, piece_id: str, guide: Guide | None = None):
        guide = guide or self.guide(piece_id)
        states = self.store.mastery(piece_id)
        if [s.section_id for s in states] != [s.id for s in guide.sections]:  # first use, or a new section map
            self._store_sections(piece_id, guide)
            states = initial_states([s.id for s in guide.sections])
            self.store.save_mastery(piece_id, states)
        return states

    def _thresholds(self) -> Thresholds:
        t = self.store.settings().thresholds()
        return Thresholds(note_accuracy=t["note_accuracy"], tempo_tolerance=t["tempo_tolerance"],
                          timing_tolerance=t["timing_tolerance"])

    # -- after a take ------------------------------------------------------------------------------------
    def after_take(self, piece_id: str, passage: Passage, take: dict, meta: dict) -> dict:
        """Coach, gate, score and store one finished take. Returns the fields for the client's result message."""
        guide = self.guide(piece_id)
        score = self.store.score(piece_id)
        today = self.today()
        summary = take["summary"]
        th = self._thresholds()
        try:
            section = guide.section_for_bar(passage.first_bar)
            if passage.last_bar > section.last_bar:
                section = None  # spans sections: practice, but not a gated run
        except KeyError:
            section = None
        whole = (section is not None and passage.first_bar == section.first_bar and passage.last_bar == section.last_bar
                 and passage.hands == "both" and int(passage.tempo_percent) in LADDER)
        target_bpm = passage.take_bpm(score)
        check = check_run(summary, target_bpm, th)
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
            profile = self.store.record_practice(today, points, award.total)
            self.store.mark_played(piece_id)
        return {"take_id": take_id, "feedback": feedback.to_dict(),
                "progress": {"clean": check.clean, "gate": check.reasons, "events": events, "gated_run": whole,
                             "section_id": section.id if section else None},
                "reward": {"score": points, "xp": award.to_dict(), "level_before": profile["level_before"],
                           "level_after": profile["level_after"], "streak": profile["streak"]}}

    # -- plan and recap ----------------------------------------------------------------------------------
    def plan(self, piece_id: str) -> dict:
        guide = self.guide(piece_id)
        return plan_session(guide, self.states(piece_id, guide), self.store.takes(piece_id), self.today())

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
