"""The coach: one specific diagnosis and ONE drill after every attempt, with a hint ladder on repeat failures.

Deterministic rules (teaching plan, "Feedback, hint-ladder style"):
  * find the weakest bar of the take and say exactly what went wrong there, by hand: wrong notes, dropped
    notes, rushing or dragging (with the average offset in ms);
  * give one drill for that problem, preferring the guide's drill for the problem in that bar;
  * keep a per-bar streak of failed attempts. The 1st and 2nd failures get the plain diagnosis and drill.
    On the 3rd the coach escalates: 3rd = nudge ("bar 12 again, slower"), 4th = name the technique,
    5th and later = a demo at 50%, hands separate, as the worked example. The demo can only be reached
    through the nudge and the named technique: never the demo first.
  * a clean bar resets its streak.
An optional LLM voice may rephrase the text later; the decisions stay here.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass

from .guide import Section
from .theory import midi_note_to_name

ESCALATE_AT = 3  # failures in a row at one bar before the hint ladder starts
LEVEL_NUDGE, LEVEL_NAME, LEVEL_DEMO = 1, 2, 3
BAR_OK_ACCURACY = 0.95
OFFSET_MS = 40  # mean offset beyond this (and beyond 8% of a beat) counts as rushing/dragging

TECHNIQUE = {
    "fast_run": "Runs are even, not swung: every note gets the same length and weight. Dotted rhythms train that.",
    "jumps": "For a jump, look at the landing note before you leave and travel in a low arc; the hand arrives early and waits.",
    "polyrhythm": "Three against two: only the beat lines up. The second triplet note falls between the two eighths.",
    "chords": "Shape the chord before it lands: the fingers take the shape in the air, the arm drops once.",
    "hand_coordination": "Independence: one hand leads, the other follows its own rhythm. Practise each until it runs on autopilot.",
    "repeated_notes": "Repeated notes: change fingers (3-2-1) and let the key rise only halfway.",
    "wide_stretch": "Wide spans: rotate the hand towards the far note instead of stretching flat, or roll the chord.",
    "tempo_change": "Tempo changes: hear the new pulse in your head a bar before it arrives.",
    "syncopation": "Syncopation: keep counting the beat; the off-beat note pushes against it.",
    "other": "Listen to the line as one phrase: lean into the longest note and let the short ones lead to it.",
}


@dataclass
class Feedback:
    diagnosis: str
    drill: str
    focus_bar: int | None
    hint_level: int = 0  # 0 = none, 1 = nudge, 2 = named technique, 3 = demo
    hint: str | None = None
    demo: dict | None = None  # {"first_bar", "last_bar", "tempo_percent": 50, "hands": ["R", "L"]}
    clean: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


def _bar_failed(bar: dict, beat_seconds: float) -> bool:
    if not bar["expected"]:
        return bar["wrong"] > 0
    off_ms = abs(bar["mean_offset"]) * 1000
    return bar["accuracy"] < BAR_OK_ACCURACY or (off_ms > OFFSET_MS and abs(bar["mean_offset"]) > 0.08 * beat_seconds)


def update_streaks(streaks: dict[int, int], summary: dict, beat_seconds: float) -> dict[int, int]:
    """Per-bar consecutive-failure counts after this take (bars not played keep their count)."""
    out = dict(streaks)
    for bar in summary["bars"]:
        if bar["bar"] <= 0:
            continue
        out[bar["bar"]] = out.get(bar["bar"], 0) + 1 if _bar_failed(bar, beat_seconds) else 0
    return out


def _hand_word(h: str | None) -> str:
    return {"R": "right hand", "L": "left hand"}.get(h or "", "hands")


def _worst_bar(summary: dict, beat_seconds: float) -> dict | None:
    failed = [b for b in summary["bars"] if b["bar"] > 0 and _bar_failed(b, beat_seconds)]
    if not failed:
        return None
    return min(failed, key=lambda b: (b["accuracy"], -(b["miss"] + b["wrong"]), -abs(b["mean_offset"]), b["bar"]))


def _problem_for_bar(section: Section | None, bar: int):
    if section is None:
        return None
    hits = [p for p in section.problems if p.first_bar <= bar <= p.last_bar]
    return hits[0] if hits else None


def _guide_drill(section: Section | None, bar: int, problem) -> str | None:
    if section is None or problem is None:
        return None
    idx = section.problems.index(problem)
    for d in section.drills:
        if d.problem == idx:
            return d.instruction
    return None


def coach(summary: dict, *, section: Section | None, streaks: dict[int, int], beat_seconds: float,
          take_tempo_percent: float, clean_run: bool, clean_reasons: list[str] | None = None) -> Feedback:
    """Feedback for one take. ``streaks`` must already include this take (see :func:`update_streaks`)."""
    worst = _worst_bar(summary, beat_seconds)
    if worst is None:
        if clean_run:
            nxt = {50: "70%", 70: "100%"}.get(int(take_tempo_percent))
            drill = f"Play it once more at {nxt} tomorrow, straight through." if nxt else "Play it straight through again on another day to lock it in."
            return Feedback("Clean run: every bar was right and in time.", drill, None, clean=True)
        why = "; ".join(clean_reasons or []) or "overall timing"
        return Feedback(f"Every bar was close, but the run as a whole missed the gate: {why}.",
                        "Straight through with the metronome at the target tempo, no stopping.", None)

    b = worst["bar"]
    off_by_hand = worst.get("mean_offset_by_hand", {})
    wrong_h = max(worst["wrong_hands"], key=worst["wrong_hands"].get) if worst["wrong_hands"] else None
    miss_h = max(worst["miss_hands"], key=worst["miss_hands"].get) if worst["miss_hands"] else None
    timing_h = max(off_by_hand, key=lambda h: abs(off_by_hand[h])) if off_by_hand else None
    off_ms = (off_by_hand.get(timing_h, worst["mean_offset"]) if timing_h else worst["mean_offset"]) * 1000

    # a wrong note in place of a written one is counted wrong *and* missed: that is one slip, not a dropped note
    dropped = worst["miss"] - sum(s["count"] for s in worst.get("slips", []))
    if dropped > 0 and dropped >= worst["wrong"]:
        diagnosis = f"Bar {b}: your {_hand_word(miss_h)} drops notes ({worst['miss']} of {worst['expected']} missing)."
        kind = "miss"
    elif worst["wrong"]:
        slip = next(iter(worst.get("slips", [])), None)
        if slip:
            played, written = slip["played"], slip["written"]
            octave = abs(played - written) == 12
            times = f", {slip['count']} times" if slip["count"] > 1 else ""
            diagnosis = (f"Bar {b}: {midi_note_to_name(written)} in the wrong octave in the {_hand_word(wrong_h)}{times}." if octave else
                         f"Bar {b}: you play {midi_note_to_name(played)} where {midi_note_to_name(written)} is written ({_hand_word(wrong_h)}{times}).")
        else:
            diagnosis = f"Bar {b}: wrong notes in the {_hand_word(wrong_h)} ({worst['wrong']}); the right pitch came too early or not at all."
        kind = "wrong"
    elif off_ms < 0:
        diagnosis = f"Bar {b}: you rush; the {_hand_word(timing_h)} lands about {abs(off_ms):.0f} ms early."
        kind = "rush"
    else:
        diagnosis = f"Bar {b}: you drag; the {_hand_word(timing_h)} comes in about {off_ms:.0f} ms late."
        kind = "drag"

    problem = _problem_for_bar(section, b)
    hand = {"miss": miss_h, "wrong": wrong_h}.get(kind, timing_h)
    who = {"R": "Right hand alone", "L": "Left hand alone"}.get(hand or "", "Hands separately")
    if kind in ("rush", "drag"):
        metronome = 70 if take_tempo_percent > 70 else 50  # one rung down, never below 50%
        drill = f"Bar {b} with a metronome at {metronome}%: {who.lower()}, say the subdivisions aloud, three times without a slip."
    elif kind == "miss":
        drill = f"Bar {b}, {who.lower()}, at 50%: three clean repetitions in a row, then add the bar before it."
    else:
        drill = f"Bar {b}, {who.lower()}, at 50%: say each note's name before you play it, then play it without stopping."
    guide_drill = _guide_drill(section, b, problem)
    if guide_drill and (problem.type in ("fast_run", "polyrhythm", "jumps") or kind in ("rush", "drag")):
        drill = guide_drill

    streak = streaks.get(b, 1)
    level = 0 if streak < ESCALATE_AT else min(LEVEL_DEMO, streak - ESCALATE_AT + 1)
    hint, demo = None, None
    if level == LEVEL_NUDGE:
        hint = f"Bar {b} again, slower: 50% and only that bar."
    elif level == LEVEL_NAME:
        ptype = problem.type if problem is not None else "other"
        hint = TECHNIQUE.get(ptype, TECHNIQUE["other"])
    elif level == LEVEL_DEMO:
        first = max(section.first_bar, b - 1) if section else max(1, b - 1)
        last = min(section.last_bar, b + 1) if section else b + 1
        demo = {"first_bar": first, "last_bar": last, "tempo_percent": 50, "hands": ["R", "L"]}
        hint = f"Watch the demo of bars {first}-{last} at 50%, right hand then left hand, then copy it."
    return Feedback(diagnosis, drill, b, level, hint, demo)
