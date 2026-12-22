"""Mastery gate, tempo ladder and spaced review (teaching plan, "Mastery gate").

* A run is *clean* when notes >= 95% correct, the timing is even and on the beat, and the played tempo is within
  8% of the tempo the run was meant to be at. Even: on average within 8% of a beat of the player's own pulse. On
  the beat: that pulse is no further than that from the music's. Neither limit is ever tighter than the window in
  which a note counts as good, so a run whose notes were all judged good is never refused for its timing.
* A section climbs its tempo ladder 50% -> 70% -> 100% with one clean, both-hands run through the whole
  section at the current rung.
* A section is *mastered* after two clean runs at 100% on two different days. It then enters spaced review
  at 1, 3 and 7 days after the day it was mastered; a clean review run moves it to the next interval, a
  failed one restarts the 1/3/7 schedule from that day. After the 7-day review it is *retained*.
* Sections unlock one at a time: the next one opens after the current one's first clean whole-section run
  (it has climbed off the bottom rung), so a learner who can play a section through slowly moves on to the
  next while this one keeps climbing towards mastery and its reviews.

The thresholds are starting values (the plan says to tune them once he has used it), so they live in
:class:`Thresholds`. Everything here is pure: state in, state out.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import date, timedelta

LADDER = (50, 70, 100)
REVIEW_OFFSETS = (1, 3, 7)  # days after mastery (or after a failed review)


@dataclass(frozen=True)
class Thresholds:
    note_accuracy: float = 0.95
    tempo_tolerance: float = 0.08  # fraction of the target tempo
    timing_tolerance: float = 0.08  # fraction of a beat, mean absolute offset
    clean_days_needed: int = 2
    good_ms: float = 60.0  # the window in which a note is judged good


DEFAULT = Thresholds()


@dataclass(frozen=True)
class RunCheck:
    clean: bool
    reasons: list[str]  # why it was not clean (empty when clean)


def check_run(summary: dict, target_bpm: float, th: Thresholds = DEFAULT) -> RunCheck:
    """Judge one take's summary (pianalytics.aligner.TakeSummary.to_dict()) against the gate."""
    reasons = []
    acc = summary["note_accuracy"]
    if acc < th.note_accuracy:
        reasons.append(f"notes {acc:.0%} (need {th.note_accuracy:.0%})")
    timing = summary["timing_error_beats"]
    if summary.get("beat_ms"):
        limit = max(th.good_ms, th.timing_tolerance * summary["beat_ms"])
        spread, bias = summary["spread_ms"], summary["bias_ms"]
        if spread > limit:
            reasons.append(f"timing uneven, {spread:.0f} ms either side of your own pulse (need within {limit:.0f})")
        if abs(bias) > limit:
            reasons.append(f"a steady {abs(bias):.0f} ms {'late' if bias > 0 else 'early'} (need within {limit:.0f})")
    elif timing > th.timing_tolerance:  # a summary without the parts
        reasons.append(f"timing off by {timing:.0%} of a beat on average (need within {th.timing_tolerance:.0%})")
    played = summary["played_bpm"]
    if target_bpm > 0 and abs(played - target_bpm) / target_bpm > th.tempo_tolerance:
        reasons.append(f"tempo {played:.0f} bpm (target {target_bpm:.0f} +/- {th.tempo_tolerance:.0%})")
    return RunCheck(not reasons, reasons)


@dataclass(frozen=True)
class SectionState:
    section_id: str
    status: str = "locked"  # locked | learning | mastered | retained
    rung: int = 50  # current tempo-ladder rung (percent)
    clean_days: tuple[str, ...] = ()  # ISO dates of clean 100% runs while learning
    mastered_on: str | None = None
    review_base: str | None = None  # date the current 1/3/7 schedule counts from
    review_index: int = 0  # which interval is next (0 -> +1 day, 1 -> +3, 2 -> +7)
    last_review: str | None = None
    lapses: int = 0  # failed reviews

    @property
    def next_review(self) -> str | None:
        if self.status != "mastered" or self.review_base is None or self.review_index >= len(REVIEW_OFFSETS):
            return None
        return (date.fromisoformat(self.review_base) + timedelta(days=REVIEW_OFFSETS[self.review_index])).isoformat()

    def review_due(self, today: date) -> bool:
        nr = self.next_review
        return nr is not None and date.fromisoformat(nr) <= today

    def to_dict(self) -> dict:
        return {"section_id": self.section_id, "status": self.status, "rung": self.rung, "clean_days": list(self.clean_days),
                "mastered_on": self.mastered_on, "review_base": self.review_base, "review_index": self.review_index,
                "last_review": self.last_review, "lapses": self.lapses, "next_review": self.next_review}

    @classmethod
    def from_dict(cls, d: dict) -> "SectionState":
        return cls(d["section_id"], d["status"], d["rung"], tuple(d.get("clean_days", ())), d.get("mastered_on"),
                   d.get("review_base"), d.get("review_index", 0), d.get("last_review"), d.get("lapses", 0))


def initial_states(section_ids: list[str]) -> list[SectionState]:
    return [SectionState(sid, status="learning" if i == 0 else "locked") for i, sid in enumerate(section_ids)]


@dataclass(frozen=True)
class Outcome:
    state: SectionState
    events: list[str] = field(default_factory=list)  # human-readable: "climbed to 70%", "mastered", ...


def apply_run(state: SectionState, run_percent: int, check: RunCheck, today: date, th: Thresholds = DEFAULT) -> Outcome:
    """Update a section after a whole-section, both-hands run at a ladder rung."""
    day = today.isoformat()
    events: list[str] = []
    if state.status == "locked":
        return Outcome(state, ["section is locked"])
    if state.status in ("mastered", "retained"):
        if state.status == "mastered" and state.review_due(today) and run_percent == 100:
            if check.clean:
                idx = state.review_index + 1
                new = replace(state, review_index=idx, last_review=day)
                if idx >= len(REVIEW_OFFSETS):
                    new = replace(new, status="retained")
                    events.append("passed the 7-day review: retained")
                else:
                    events.append(f"review passed; next in {REVIEW_OFFSETS[idx]} days from mastery")
                return Outcome(new, events)
            new = replace(state, review_base=day, review_index=0, last_review=day, lapses=state.lapses + 1)
            return Outcome(new, ["review not clean: back to the 1/3/7-day schedule from today"])
        return Outcome(state, events)

    # learning
    if not check.clean:
        return Outcome(state, events)
    if run_percent < state.rung:
        return Outcome(state, ["clean, but below the current rung"])
    new = state
    if run_percent < 100:
        nxt = next((p for p in LADDER if p > run_percent), 100)
        if nxt > state.rung:
            new = replace(new, rung=nxt)
            events.append(f"climbed to {nxt}%")
        return Outcome(new, events)
    # clean at 100%
    days = tuple(sorted(set(state.clean_days) | {day}))
    new = replace(new, rung=100, clean_days=days)
    if len(days) >= th.clean_days_needed:
        new = replace(new, status="mastered", mastered_on=day, review_base=day, review_index=0)
        events.append("mastered: two clean runs on separate days")
    else:
        events.append("clean at full tempo: one more clean run on another day to master it")
    return Outcome(new, events)


_RANK = ("locked", "learning", "mastered", "retained")


def merge_states(a: SectionState, b: SectionState, days_needed: int = DEFAULT.clean_days_needed) -> SectionState:
    """One section practised on two devices that had not spoken: nothing earned on either is lost."""
    days = tuple(sorted(set(a.clean_days) | set(b.clean_days)))
    lapses = max(a.lapses, b.lapses)
    if a.status == b.status == "mastered":  # the schedule of the later review
        top = max(a, b, key=lambda s: (s.last_review or s.mastered_on or "", s.review_index))
    else:
        top = max(a, b, key=lambda s: _RANK.index(s.status))
    out = replace(top, rung=max(a.rung, b.rung), clean_days=days, lapses=lapses)
    if out.status == "learning" and len(days) >= days_needed:
        out = replace(out, status="mastered", rung=100, mastered_on=days[-1], review_base=days[-1], review_index=0)
    return out


def mark_known(state: SectionState, day: str) -> SectionState:
    """The learner ticked the section as already complete: finished, at full tempo, with no reviews to come."""
    return replace(state, status="retained", rung=100, mastered_on=day, review_base=None, review_index=len(REVIEW_OFFSETS))


def can_play_through(s: SectionState) -> bool:
    """Has had a clean whole-section run: climbed off the first rung, or mastered."""
    return s.status in ("mastered", "retained") or (s.status == "learning" and (s.rung > LADDER[0] or bool(s.clean_days)))


def unlock_next(states: list[SectionState]) -> list[SectionState]:
    """Open the first locked section once every section before it has had a clean whole-section run."""
    out = list(states)
    for i, s in enumerate(out):
        if s.status == "locked":
            if all(can_play_through(p) for p in out[:i]):
                out[i] = replace(s, status="learning")
            break
    return out


def current_section(states: list[SectionState]) -> SectionState | None:
    return next((s for s in states if s.status == "learning"), None)
