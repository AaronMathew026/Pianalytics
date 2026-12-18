"""The teaching engine: glues the guide, the progress store and the pure rules together.

* on import: write the rule-based guide at once, then queue one background Claude run for a better one;
* after every live take: record the attempt, update the per-bar streaks, coach, and (for a whole-section,
  both-hands run at a ladder tempo) apply the mastery gate and unlock the next section;
* plan and recap on request; the recap's wording may be redone by one background Claude run per week.

Background Claude work runs on a single worker thread, one job at a time, and never blocks a request.
"""
from __future__ import annotations

import json
import logging
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

from .analysis import bar_features, bar_heat, build_fallback_guide
from .claude_worker import (GUIDE_TIMEOUT_S, RECAP_SCHEMA, RECAP_TIMEOUT_S, ClaudeError, claude_binary, guide_output_schema,
                            guide_prompt, recap_prompt, run_claude)
from .coach import coach, update_streaks
from .guide import Guide, GuideError, validate_guide
from .library import Library, atomic_write_text
from .mastery import LADDER, apply_run, check_run, initial_states, unlock_next
from .planner import plan_session
from .progress import ProgressStore
from .recap import weekly_recap
from .takes import Passage

log = logging.getLogger("pianalytics.teaching")


class Teacher:
    def __init__(self, library: Library, store: ProgressStore, today: Callable[[], date] = date.today,
                 claude_runner: Callable = run_claude):
        self.library = library
        self.store = store
        self.today = today
        self._run_claude = claude_runner
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pianalytics-claude")
        self._lock = threading.Lock()  # guards the job queue
        self._io = threading.RLock()  # guards guide/status files: concurrent requests and the background job
        self._queued: set[str] = set()

    # -- guides --------------------------------------------------------------------------------------------
    def _status_path(self, piece_id: str):
        return self.library.folder(piece_id) / "guide_status.json"

    def guide_status(self, piece_id: str) -> dict:
        with self._io:
            try:
                return json.loads(self._status_path(piece_id).read_text(encoding="utf-8"))
            except FileNotFoundError:
                return {"claude": "not run"}

    def _set_status(self, piece_id: str, **kw) -> None:
        with self._io:
            st = self.guide_status(piece_id) | kw | {"updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
            atomic_write_text(self._status_path(piece_id), json.dumps(st, indent=2))

    def ensure_guide(self, piece_id: str, queue_claude: bool = True) -> Guide:
        """The cached guide, or a fresh rule-based one (written at once) plus a queued Claude run."""
        rec = self.library.get(piece_id)
        score = self.library.score(piece_id)
        with self._io:
            text = self.library.read_guide_text(piece_id)
            if text is not None:
                try:
                    return validate_guide(text, sha256=rec.sha256, bars=len(score.bars))
                except GuideError:
                    log.warning("cached guide for %s is invalid; rebuilding", piece_id)
            guide = build_fallback_guide(score, rec.sha256, rec.source_file)
            self.library.write_guide_text(piece_id, guide.model_dump_json(indent=2))
            self._set_status(piece_id, active="fallback")
        if queue_claude:
            self.queue_claude_guide(piece_id)
        return guide

    def queue_claude_guide(self, piece_id: str) -> str:
        if not claude_binary():
            self._set_status(piece_id, claude="unavailable: claude not found or PIANALYTICS_CLAUDE=0; using the rule-based guide")
            return "unavailable"
        with self._lock:
            if piece_id in self._queued:
                return "already queued"
            self._queued.add(piece_id)
        self._set_status(piece_id, claude="queued")
        self._pool.submit(self._claude_guide_job, piece_id)
        return "queued"

    def _claude_guide_job(self, piece_id: str) -> None:
        try:
            self._set_status(piece_id, claude="running")
            rec = self.library.get(piece_id)
            score = self.library.score(piece_id)
            draft = build_fallback_guide(score, rec.sha256, rec.source_file)
            prompt = guide_prompt(score, bar_features(score), draft)
            error = None
            for attempt in range(2):  # one retry, told what was wrong
                reply = self._run_claude(prompt if error is None else prompt + f"\n\nYour previous answer was rejected: {error}\nFix it.",
                                         guide_output_schema(), GUIDE_TIMEOUT_S)
                data = {"schema_version": "1.0", "piece": draft.piece.model_dump(),
                        "generator": {"kind": "claude", "model": reply.model,
                                      "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                      "notes": "headless claude -p, one run per import"},
                        **(reply.structured or {})}
                try:
                    guide = validate_guide(data, sha256=rec.sha256, bars=len(score.bars))
                except GuideError as exc:
                    error = str(exc)[:1500]
                    continue
                with self._io:
                    self.library.write_guide_text(piece_id, guide.model_dump_json(indent=2))
                cost = f", ${reply.cost_usd:.2f}" if reply.cost_usd is not None else ""
                self._set_status(piece_id, active="claude", claude=f"done ({reply.model or 'unknown model'}{cost})")
                return
            self._set_status(piece_id, claude="rejected: Claude's guide failed validation twice; keeping the rule-based guide",
                             last_error=error[:300] if error else None)
        except ClaudeError as exc:
            self._set_status(piece_id, claude=f"failed: {exc}; keeping the rule-based guide")
        except Exception as exc:  # never let a background job take the app down
            log.exception("claude guide job failed")
            self._set_status(piece_id, claude=f"failed: {type(exc).__name__}; keeping the rule-based guide")
        finally:
            with self._lock:
                self._queued.discard(piece_id)

    # -- section states ------------------------------------------------------------------------------------
    @staticmethod
    def _layout(guide: Guide) -> list[tuple[str, int, int]]:
        return [(s.id, s.first_bar, s.last_bar) for s in guide.sections]

    def states(self, piece_id: str, guide: Guide | None = None):
        guide = guide or self.ensure_guide(piece_id)
        layout = self._layout(guide)
        states = self.store.section_states(piece_id, layout)
        if states is None:  # first use, or the guide's sections changed (e.g. Claude's guide arrived)
            states = initial_states([s.id for s in guide.sections])
            self.store.save_section_states(piece_id, layout, states)
        return states

    # -- after a take ------------------------------------------------------------------------------------
    def after_take(self, piece_id: str, passage: Passage, take: dict, meta: dict) -> dict:
        guide = self.ensure_guide(piece_id)
        score = self.library.score(piece_id)
        today = self.today()
        summary = take["summary"]
        try:
            section = guide.section_for_bar(passage.first_bar)
            if passage.last_bar > section.last_bar:
                section = None  # spans sections: practice, but not a gated run
        except KeyError:
            section = None
        whole = (section is not None and passage.first_bar == section.first_bar and passage.last_bar == section.last_bar
                 and passage.hands == "both" and int(passage.tempo_percent) in LADDER)
        target_bpm = passage.take_bpm(score)
        check = check_run(summary, target_bpm)
        streaks = update_streaks(self.store.streaks(piece_id), summary, passage.beat_seconds(score))
        self.store.save_streaks(piece_id, streaks)
        feedback = coach(summary, section=section, streaks=streaks, beat_seconds=passage.beat_seconds(score),
                         take_tempo_percent=passage.tempo_percent, clean_run=check.clean, clean_reasons=check.reasons)
        events: list[str] = []
        if whole:
            states = self.states(piece_id, guide)
            i = next(k for k, s in enumerate(states) if s.section_id == section.id)
            outcome = apply_run(states[i], int(passage.tempo_percent), check, today)
            states[i] = outcome.state
            events += outcome.events
            before = [s.status for s in states]
            states = unlock_next(states)
            for s, b in zip(states, before):
                if b == "locked" and s.status == "learning":
                    events.append(f"{s.section_id} unlocked")
            self.store.save_section_states(piece_id, self._layout(guide), states)
        self.store.add_attempt(piece_id, {
            "section_id": section.id if section else None, "day": today.isoformat(),
            "at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "step": meta.get("session_step"),
            "first_bar": passage.first_bar, "last_bar": passage.last_bar, "tempo_percent": passage.tempo_percent,
            "hands": passage.hands, "whole_section": whole, "note_accuracy": summary["note_accuracy"],
            "timing_error_beats": summary["timing_error_beats"], "played_bpm": summary["played_bpm"], "target_bpm": target_bpm,
            "clean": check.clean, "take_id": take.get("id"), "bars": summary["bars"], "feedback": feedback.to_dict(),
        })
        return {"feedback": feedback.to_dict(), "progress": {"clean": check.clean, "gate": check.reasons, "events": events,
                                                             "gated_run": whole, "section_id": section.id if section else None}}

    # -- plan and recap ----------------------------------------------------------------------------------
    def plan(self, piece_id: str) -> dict:
        guide = self.ensure_guide(piece_id)
        return plan_session(guide, self.states(piece_id, guide), self.store.attempts(piece_id), self.today())

    def _recap_path(self, piece_id: str, week_end: str):
        return self.library.folder(piece_id) / "recaps" / f"{week_end}.json"

    def recap(self, piece_id: str, voice: bool = False) -> dict:
        guide = self.ensure_guide(piece_id)
        r = weekly_recap(guide, self.states(piece_id, guide), self.store.attempts(piece_id), self.today())
        path = self._recap_path(piece_id, r["week_end"])
        try:
            cached = json.loads(path.read_text(encoding="utf-8"))
            if cached.get("attempts") == r["attempts"] and cached.get("voice") == "claude":
                r["text"], r["voice"] = cached["text"], "claude"
                return r
        except (FileNotFoundError, json.JSONDecodeError):
            pass
        r["voice_status"] = "off"
        if voice and r["attempts"]:
            r["voice_status"] = self._queue_recap_voice(piece_id, r)
        return r

    def _queue_recap_voice(self, piece_id: str, r: dict) -> str:
        if not claude_binary():
            return "unavailable"
        key = f"recap:{piece_id}:{r['week_end']}:{r['attempts']}"
        with self._lock:
            if key in self._queued:
                return "running"
            self._queued.add(key)

        def job():
            try:
                reply = self._run_claude(recap_prompt(r), RECAP_SCHEMA, RECAP_TIMEOUT_S)
                text = (reply.structured or {}).get("text") or reply.text
                if text:
                    atomic_write_text(self._recap_path(piece_id, r["week_end"]),
                                      json.dumps({"attempts": r["attempts"], "voice": "claude", "text": text.strip()}))
            except Exception as exc:  # the rule-based text stays
                log.info("recap voice not available: %s", type(exc).__name__)
            finally:
                with self._lock:
                    self._queued.discard(key)
        self._pool.submit(job)
        return "queued"

    def overview_extras(self, piece_id: str) -> dict:
        return {"heat": bar_heat(self.library.score(piece_id))}

    def wait_idle(self, timeout: float = 10.0) -> None:
        """Tests: wait for queued background jobs."""
        self._pool.submit(lambda: None).result(timeout=timeout)

    def shutdown(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)
