"""Which finger plays which note: the least effort over a whole line.

Every pair of fingers has a span it covers without effort and one it can just reach (after Parncutt, Sloboda, Clarke,
Raekallio and Desain, 1997). A line's fingering is the cheapest path through those, found by dynamic programming, so
it follows the music: a repeated note keeps its finger, five neighbouring notes keep the hand still, and the thumb
passes under where that costs least. The left hand is the right hand in a mirror.
"""
from __future__ import annotations

from itertools import combinations

from .theory import midi_note_to_name

_BLACK = {1, 3, 6, 8, 10}
# (finger, higher finger): semitones that are just reachable, relaxed from, relaxed to, just reachable
_SPAN = {(1, 2): (-5, 1, 5, 10), (1, 3): (-4, 3, 5, 12), (1, 4): (-2, 5, 9, 14), (1, 5): (1, 7, 11, 15), (2, 3): (1, 1, 2, 5),
         (2, 4): (1, 3, 4, 7), (2, 5): (2, 5, 8, 12), (3, 4): (1, 1, 2, 4), (3, 5): (1, 3, 4, 7), (4, 5): (1, 1, 2, 5)}
# what each pair covers with the hand at rest on five neighbouring white keys: ties go to the nearest
_REST = {(1, 2): 2, (1, 3): 4, (1, 4): 5, (1, 5): 7, (2, 3): 2, (2, 4): 3, (2, 5): 5, (3, 4): 1, (3, 5): 3, (4, 5): 2}
_WEAK = {1: 0.0, 2: 0.0, 3: 0.0, 4: 0.3, 5: 0.15}
_TOO_HARD = 4.0  # effort a note, on average, above which a fingering is a guess and is not shown


def _step(p: int, f: int, q: int, g: int) -> float:
    """Effort of finger f on p, then g on q, for a right hand (low to high is thumb to little finger)."""
    if p == q:
        return 0.0 if f == g else 4.0
    if f == g:
        return 7.0 + min(abs(q - p), 6) * 0.5  # the hand has to jump
    interval = q - p
    if f > g:
        f, g, interval = g, f, -interval
    least, low, high, most = _SPAN[f, g]
    out = low - interval if interval < low else max(0, interval - high)
    cost = out * (1.0 if f == 1 else 2.0) + 0.1 * abs(interval - _REST[f, g]) + (3.0 if interval < 0 else 0.0)  # below zero: a finger passes the thumb
    if not least <= interval <= most:
        cost += 10.0
    return cost


def _place(f: int, black: bool, thumb: float = 6.0) -> float:
    """``thumb``: what the thumb on a black key costs; much in a line, little in a chord."""
    return _WEAK[f] + (thumb if black and f == 1 else 1.0 if black and f == 5 else 0.0)


def _still(line: list[int]) -> list[int] | None:
    """One finger a step from the thumb, when the line stays within five neighbouring notes."""
    low = min(line)
    if max(line) - low > 7:
        return None
    finger = {0: 1, 1: 2, 2: 2, 3: 3, 4: 3, 5: 4, 6: 4, 7: 5}
    of = {p: finger[p - low] for p in set(line)}
    if len(set(of.values())) < len(of) or low % 12 in _BLACK:
        return None
    return [of[p] for p in line]


def line_fingering(pitches: list[int], hand: str) -> list[int] | None:
    """A finger for each note of a single line, or None when no fingering is clearly good."""
    if not pitches:
        return []
    black = [p % 12 in _BLACK for p in pitches]
    line = pitches if hand == "R" else [-p for p in pitches]
    if hand == "R" and (still := _still(line)):
        return still
    if hand == "L" and (still := _still_left(pitches)):
        return still
    cost = {f: _place(f, black[0]) for f in range(1, 6)}
    back: list[dict[int, int]] = []
    for i in range(1, len(line)):
        came: dict[int, int] = {}
        now: dict[int, float] = {}
        for g in range(1, 6):
            def total(f: int, g: int = g, i: int = i) -> float:
                # the thumb has more room to pass under a finger that is up on a black key
                eased = 1.0 if g == 1 and f > 1 and black[i - 1] and line[i] > line[i - 1] else 0.0
                eased += 1.0 if f == 1 and g > 1 and black[i] and line[i] < line[i - 1] else 0.0
                return cost[f] + _step(line[i - 1], f, line[i], g) - eased

            came[g] = min(range(1, 6), key=lambda f: (total(f), f))
            now[g] = total(came[g]) + _place(g, black[i])
        back.append(came)
        cost = now
    f = min(cost, key=lambda k: (cost[k], k))
    if cost[f] / len(line) > _TOO_HARD:
        return None
    out = [f]
    for came in reversed(back):
        out.append(f := came[f])
    return out[::-1]


def _still_left(pitches: list[int]) -> list[int] | None:
    """The left hand sits the other way round: the little finger on the lowest note of the five."""
    low = min(pitches)
    if max(pitches) - low > 7 or low % 12 in _BLACK:
        return None
    finger = {0: 5, 1: 4, 2: 4, 3: 3, 4: 3, 5: 2, 6: 2, 7: 1}
    of = {p: finger[p - low] for p in set(pitches)}
    return [of[p] for p in pitches] if len(set(of.values())) == len(of) else None


def chord_fingering(pitches: list[int], hand: str) -> list[int] | None:
    """Fingers for notes struck together, lowest first."""
    line = sorted(pitches) if hand == "R" else sorted(-p for p in pitches)
    n = len(line)
    if not 2 <= n <= 5:
        return None

    def effort(fingers: tuple[int, ...]) -> float:
        spread = sum(_step(line[i], fingers[i], line[j], fingers[j]) for i, j in combinations(range(n), 2))
        return spread + sum(_place(f, abs(p) % 12 in _BLACK, 1.0) for p, f in zip(line, fingers)) \
            + (0.4 if line[-1] - line[0] >= 7 and fingers[-1] != 5 else 0.0)

    best = min(combinations(range(1, 6), n), key=effort)
    if effort(best) / n > _TOO_HARD:
        return None
    return list(best) if hand == "R" else list(best)[::-1]


def pass_tip(pitches: list[int], fingers: list[int], hand: str, still: bool) -> str | None:
    """Where the thumb passes under, or a finger crosses over it; or, when ``still``, that the hand stays where it is."""
    for (p, f), (q, g) in zip(zip(pitches, fingers), zip(pitches[1:], fingers[1:])):
        away = q > p if hand == "R" else q < p
        if f > 1 and g == 1 and away:
            return f"The thumb passes under finger {f} to reach {midi_note_to_name(q)}."
        if f == 1 and g > 1 and p != q and not away:
            return f"Finger {g} crosses over the thumb to reach {midi_note_to_name(q)}."
    if still and len(set(pitches)) > 1:
        return "The hand stays where it is: one finger to each key."
    return None
