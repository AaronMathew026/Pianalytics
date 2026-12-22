"""Session planner (teaching plan, "Session plan").

Each session is, in this order:
  (a) retrieval: the weak bars of the last practice day, played cold - no watching or warm-up first -
      plus any section whose spaced review is due;
  (b) the current section's drill;
  (c) one attempt at the current section straight through, at its current tempo rung.
Testing beats rereading, so retrieval comes first. Pure: guide, states and attempt history in, plan out.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import asdict, dataclass
from datetime import date

from .guide import Guide
from .mastery import SectionState, current_section

MAX_WEAK_BARS = 3
WEAK_ACCURACY = 0.95


@dataclass
class Step:
    kind: str  # "retrieval" | "review" | "drill" | "run"
    title: str
    first_bar: int
    last_bar: int
    tempo_percent: int
    hands: str
    section_id: str | None
    why: str
    cold: bool = False  # start the take directly: no watch mode first

    def to_dict(self) -> dict:
        return asdict(self)


def weak_bars(attempts: list[dict], day: str, limit: int = MAX_WEAK_BARS) -> list[tuple[int, float, int]]:
    """(bar, accuracy, tempo_percent) of the weakest bars played on ``day``, worst first."""
    agg: dict[int, list[int]] = {}
    tempo: dict[int, int] = {}
    for a in attempts:
        if a["day"] != day:
            continue
        for b in a["bars"]:
            if b["bar"] <= 0 or not b["expected"]:
                continue
            acc = agg.setdefault(b["bar"], [0, 0])
            acc[0] += b["good"] + b["early"] + b["late"]
            acc[1] += b["expected"] + b["wrong"]
            tempo[b["bar"]] = max(tempo.get(b["bar"], 0), int(a["tempo_percent"]))
    scored = [(bar, hits / total, tempo[bar]) for bar, (hits, total) in agg.items() if total]
    weak = sorted((s for s in scored if s[1] < WEAK_ACCURACY), key=lambda s: (s[1], s[0]))
    return weak[:limit]


def _group(bars: list[tuple[int, float, int]]) -> list[tuple[int, int, int]]:
    """Merge adjacent weak bars into ranges: (first, last, tempo)."""
    out: list[list[int]] = []
    for bar, _, tempo in sorted(bars):
        if out and bar == out[-1][1] + 1:
            out[-1][1] = bar
            out[-1][2] = min(out[-1][2], tempo)
        else:
            out.append([bar, bar, tempo])
    return [tuple(r) for r in out]


def plan_session(guide: Guide, states: list[SectionState], attempts: list[dict], today: date,
                 two_hands: Callable[[int, int], bool] = lambda first, last: True) -> dict:
    """``two_hands(first, last)``: whether both hands play in those bars."""
    steps: list[Step] = []
    by_id = {s.section_id: s for s in states}

    # (a) retrieval: last practice day before today
    days = sorted({a["day"] for a in attempts if a["day"] < today.isoformat()})
    last_day = days[-1] if days else None
    weak = weak_bars(attempts, last_day) if last_day else []
    for first, last, tempo in _group(weak):
        sec = guide.section_for_bar(first)
        label = f"bar {first}" if first == last else f"bars {first}-{last}"
        steps.append(Step("retrieval", f"Cold: {label} at {tempo}%", first, last, tempo, "both", sec.id,
                          f"weakest on {last_day}; play it from memory first, no watching", cold=True))
    for s in states:
        if s.review_due(today):
            sec = guide.section(s.section_id)
            steps.append(Step("review", f"Review {sec.id}: bars {sec.first_bar}-{sec.last_bar} at 100%", sec.first_bar,
                              sec.last_bar, 100, "both", sec.id, f"spaced review due ({s.next_review})", cold=True))

    # (b) + (c): the current section
    cur = current_section(states)
    if cur is not None:
        sec = guide.section(cur.section_id)
        weak_here = {b for b, _, _ in weak if sec.first_bar <= b <= sec.last_bar}

        def overlap(d) -> int:
            return len(weak_here & set(range(d.first_bar, d.last_bar + 1)))
        drill = max(sec.drills, key=lambda d: (overlap(d), -d.problem))  # weak bars first, else the top problem
        problem = sec.problems[drill.problem]
        why = f"{problem.type.replace('_', ' ')}: {problem.description}"
        tempo = min(drill.tempo_percent, cur.rung)  # no drill is faster than the run it prepares
        same = (drill.first_bar, drill.last_bar, tempo) == (sec.first_bar, sec.last_bar, cur.rung)
        if drill.hands == "both" and two_hands(drill.first_bar, drill.last_bar):
            # playing the hands together is worked on one hand at a time first
            where = f"bars {drill.first_bar}-{drill.last_bar}" if drill.last_bar > drill.first_bar else f"bar {drill.first_bar}"
            steps += [Step("drill", f"Drill: {name} hand alone, {where}", drill.first_bar, drill.last_bar, tempo, h, sec.id, why)
                      for h, name in (("R", "Right"), ("L", "Left"))]
        if not (same and (drill.hands == "both" or not two_hands(drill.first_bar, drill.last_bar))):  # not the run twice over
            steps.append(Step("drill", f"Drill: {drill.instruction}", drill.first_bar, drill.last_bar, tempo,
                              drill.hands, sec.id, why))
        steps.append(Step("run", f"Straight through: {sec.id}, bars {sec.first_bar}-{sec.last_bar} at {cur.rung}%",
                          sec.first_bar, sec.last_bar, cur.rung, "both", sec.id,
                          "one attempt, no stopping" + (f"; {len(cur.clean_days)} of 2 clean days at 100%" if cur.rung == 100 else "")))
    message = None
    if cur is None:
        message = "Every section is mastered. Keep up the reviews, or import the next piece."
    return {"date": today.isoformat(), "current_section": cur.section_id if cur else None,
            "steps": [s.to_dict() for s in steps], "message": message,
            "states": {sid: st.to_dict() for sid, st in by_id.items()}}
