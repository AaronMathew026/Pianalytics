"""Achievements: milestones worked out from what the person has done. Nothing is stored, so they can never be out of
step with the takes and sections they are about, and a new one counts for work already done."""
from __future__ import annotations

# id, name, what it takes, which number it counts, how many
_ALL = (
    ("first-take", "First notes", "Play a take", "takes", 1),
    ("takes-100", "Hundred takes", "Play 100 takes", "takes", 100),
    ("takes-1000", "Thousand takes", "Play 1,000 takes", "takes", 1000),
    ("clean-1", "Clean run", "Play a passage cleanly", "clean", 1),
    ("clean-50", "Fifty clean runs", "Play 50 clean runs", "clean", 50),
    ("perfect", "Note-perfect", "Hit every note of a section at full tempo", "perfect", 1),
    ("section-1", "First section", "Master a section", "sections", 1),
    ("section-10", "Ten sections", "Master 10 sections", "sections", 10),
    ("section-50", "Fifty sections", "Master 50 sections", "sections", 50),
    ("piece-1", "Whole piece", "Master every section of a piece", "pieces", 1),
    ("piece-5", "Recital programme", "Master five whole pieces", "pieces", 5),
    ("review-10", "It stuck", "Pass 10 spaced reviews", "reviews", 10),
    ("streak-7", "One week", "Practise 7 days in a row", "streak", 7),
    ("streak-30", "One month", "Practise 30 days in a row", "streak", 30),
    ("streak-100", "Hundred days", "Practise 100 days in a row", "streak", 100),
    ("hours-10", "Ten hours", "Practise for 10 hours", "hours", 10),
    ("hours-100", "Hundred hours", "Practise for 100 hours", "hours", 100),
    ("sight-200", "Sight reader", "Read 200 notes correctly", "sight", 200),
    ("ear-100", "Good ear", "Name 100 sounds correctly", "ear", 100),
    ("scales-500", "Up and down", "Play 500 scale and chord notes correctly", "scales", 500),
)


def achievements(counts: dict[str, float]) -> list[dict]:
    """Every achievement with how far along it is; ``counts`` missing a number counts it as 0."""
    out = []
    for id_, name, how, key, target in _ALL:
        n = counts.get(key, 0)
        out.append({"id": id_, "name": name, "how": how, "current": min(int(n), target), "target": target, "earned": n >= target})
    return out
