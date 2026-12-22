"""Gamification maths: take score, XP awards, levels and the daily streak. Pure functions, no storage.

The work order fixes *that* XP, levels, a lifetime score and streaks exist; the numbers below are this
build's choices (documented in BUILD.md), chosen so that:

* the take score rewards accuracy and tempo, and cannot be farmed by mashing keys (it is scaled by note
  accuracy, which counts wrong notes against you);
* most XP comes from playing well and from teaching milestones (a clean run, a rung climbed, a section
  mastered, a review passed), with a small bonus for showing up each day;
* early levels come quickly (level 2 after one or two good sessions) and later ones take longer.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta

POINTS_GOOD = 10
POINTS_TIMING = 6  # early or late, right pitch

XP_PER_SCORE = 0.1  # 10 score points -> 1 XP
XP_CLEAN_RUN = 25
XP_RUNG_CLIMBED = 20
XP_SECTION_MASTERED = 100
XP_REVIEW_PASSED = 40
XP_FIRST_TAKE_OF_DAY = 15

# practice away from a piece: XP per right answer (or note), and the most one session can earn
DRILL_XP: dict[str, tuple[float, int]] = {
    "sight": (1.0, 60),  # sight reading
    "ear": (2.0, 60),  # ear training
    "scales": (0.5, 60),  # scales, chords and arpeggios
    "notes": (0.25, 40),  # a lesson step played note by note
    "free": (0.0, 15),  # free play earns by the minute
}
XP_FREE_PER_MINUTE = 1.0

LEVEL_BASE = 100
LEVEL_EXPONENT = 1.6


def take_score(summary: dict, tempo_percent: float) -> int:
    """Points for one take: good and early/late hits, scaled by tempo (50% -> x0.75, 100% -> x1) and accuracy."""
    points = POINTS_GOOD * summary["good"] + POINTS_TIMING * (summary["early"] + summary["late"])
    tempo = 0.5 + 0.5 * max(0.0, min(tempo_percent, 100.0)) / 100.0
    return max(0, round(points * tempo * max(0.0, min(summary["note_accuracy"], 1.0))))


@dataclass(frozen=True)
class XpAward:
    total: int
    parts: list[tuple[str, int]] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {"total": self.total, "parts": [{"reason": r, "xp": x} for r, x in self.parts]}


def enough(summary: dict) -> bool:
    """Whether a take was practice at all: eight right notes, or half of a short passage. Less than that (a few stray
    keys, a take left to run) is judged and shown, but it is not kept, does not earn and does not make a practice day."""
    hits = summary.get("hits", 0)
    return hits >= 8 or (hits >= 2 and summary["note_accuracy"] >= 0.5) or (summary.get("expected", 0) <= 2 and hits >= 1)


def xp_for_take(score: int, *, clean: bool = False, climbed: bool = False, mastered: bool = False,
                review_passed: bool = False, first_take_today: bool = False) -> XpAward:
    parts: list[tuple[str, int]] = []
    base = round(score * XP_PER_SCORE)
    if base:
        parts.append(("notes played", base))
    for flag, reason, xp in ((clean, "clean run", XP_CLEAN_RUN), (climbed, "tempo rung climbed", XP_RUNG_CLIMBED),
                             (mastered, "section mastered", XP_SECTION_MASTERED), (review_passed, "review passed", XP_REVIEW_PASSED),
                             (first_take_today, "first take today", XP_FIRST_TAKE_OF_DAY)):
        if flag:
            parts.append((reason, xp))
    return XpAward(sum(x for _, x in parts), parts)


def xp_for_drill(kind: str, correct: int, total: int, seconds: float, *, first_today: bool = False) -> XpAward:
    """XP for one drill session, scaled by accuracy so that guessing does not pay."""
    each, cap = DRILL_XP[kind]
    accuracy = correct / total if total else 1.0
    earned = correct * each * accuracy if each else seconds / 60 * XP_FREE_PER_MINUTE
    parts = [(reason, xp) for reason, xp in (("practice", min(cap, round(earned))),
                                             ("first practice today", XP_FIRST_TAKE_OF_DAY if first_today else 0)) if xp]
    return XpAward(sum(x for _, x in parts), parts)


# levels ---------------------------------------------------------------------------------------------------
def xp_to_reach(level: int) -> int:
    """Total XP needed to reach ``level`` (level 1 is the start, at 0 XP)."""
    if level <= 1:
        return 0
    return int(round(LEVEL_BASE * (level - 1) ** LEVEL_EXPONENT / 10.0)) * 10


def level_for_xp(xp: int) -> int:
    level = 1
    while xp >= xp_to_reach(level + 1):
        level += 1
    return level


@dataclass(frozen=True)
class LevelInfo:
    level: int
    xp: int
    level_floor: int  # total XP at which this level started
    next_level_at: int  # total XP for the next level

    @property
    def progress(self) -> float:
        span = self.next_level_at - self.level_floor
        return (self.xp - self.level_floor) / span if span else 0.0

    def to_dict(self) -> dict:
        return {"level": self.level, "xp": self.xp, "level_floor": self.level_floor,
                "next_level_at": self.next_level_at, "progress": round(self.progress, 4)}


def level_info(xp: int) -> LevelInfo:
    lv = level_for_xp(xp)
    return LevelInfo(lv, xp, xp_to_reach(lv), xp_to_reach(lv + 1))


# streak ---------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class Streak:
    current: int = 0  # consecutive practice days ending on last_day
    best: int = 0
    last_day: str | None = None  # ISO date of the latest day with a take

    def shown(self, today: date) -> int:
        """The streak as of today: still alive if the last practice was today or yesterday, else 0."""
        if self.last_day is None:
            return 0
        return self.current if date.fromisoformat(self.last_day) >= today - timedelta(days=1) else 0

    def practised(self, today: date) -> "Streak":
        """The streak after a take on ``today``."""
        t = today.isoformat()
        if self.last_day == t:
            return self
        if self.last_day is not None and date.fromisoformat(self.last_day) == today - timedelta(days=1):
            cur = self.current + 1
        else:
            cur = 1
        return Streak(cur, max(self.best, cur), t)


def streak_from_days(days: list[str]) -> Streak:
    """The streak from every practice day (ISO dates, any order)."""
    s = Streak()
    for d in sorted(set(days)):
        s = s.practised(date.fromisoformat(d))
    return s
