"""Real-time note aligner: matches played notes against the expected notes and scores them.

Pure and synchronous: no I/O, no clocks, no UI. The caller feeds note-on events with timestamps in
the take's own timeline (seconds since the take started) and periodically calls :meth:`Aligner.advance`
with the current time so notes nobody played are declared missed once their window closes.

Rules (teaching plan, "Live listen"):
  * a played note matches an unmatched expected note of the same pitch whose time is within the
    outer window (default 120 ms either side); the closest such note wins, ties go to the earlier;
  * |offset| <= 60 ms -> GOOD; 60 ms < |offset| <= 120 ms -> EARLY (played before) or LATE (after);
  * a note that matches nothing (wrong pitch, or right pitch outside 120 ms, or a second press of an
    already-matched note) -> WRONG;
  * an expected note never matched becomes MISS when its window closes, i.e. once time passes
    expected + 120 ms.

Note-offs are not scored. Each method is O(log n + k) where k is the number of same-pitch notes in
the window, so a few thousand events per minute cost microseconds each.
"""
from __future__ import annotations

import bisect
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from enum import Enum

EPS = 1e-9


class Verdict(str, Enum):
    GOOD = "good"
    EARLY = "early"
    LATE = "late"
    WRONG = "wrong"
    MISS = "miss"


HITS = (Verdict.GOOD, Verdict.EARLY, Verdict.LATE)


@dataclass(frozen=True, slots=True)
class ExpectedNote:
    id: int
    pitch: int
    time: float  # seconds in the take's timeline
    hand: str = "R"
    bar: int = 1


@dataclass(frozen=True, slots=True)
class Judgement:
    verdict: Verdict
    pitch: int
    time: float  # when it was played (or, for MISS, when it was expected)
    expected_id: int | None = None
    offset: float | None = None  # played - expected, seconds; None for WRONG and MISS
    bar: int | None = None
    hand: str | None = None

    def to_dict(self) -> dict:
        return {
            "verdict": self.verdict.value, "pitch": self.pitch, "time": round(self.time, 6),
            "expected_id": self.expected_id,
            "offset": None if self.offset is None else round(self.offset, 6),
            "bar": self.bar, "hand": self.hand,
        }


@dataclass(frozen=True)
class AlignerConfig:
    good_window: float = 0.060
    outer_window: float = 0.120
    wrong_note_context: float = 0.5  # how far to look for the bar/hand a wrong note belongs to


class Aligner:
    def __init__(self, expected: Iterable[ExpectedNote], config: AlignerConfig | None = None):
        self.config = config or AlignerConfig()
        self.expected: list[ExpectedNote] = sorted(expected, key=lambda e: (e.time, e.pitch, e.id))
        self._times = [e.time for e in self.expected]
        self._matched = [False] * len(self.expected)
        self._by_pitch: dict[int, tuple[list[float], list[int]]] = {}
        for i, e in enumerate(self.expected):
            times, idxs = self._by_pitch.setdefault(e.pitch, ([], []))
            times.append(e.time)
            idxs.append(i)
        self._sweep = 0  # every expected note before this index is matched or already declared missed
        self.judgements: list[Judgement] = []

    # -- feeding -------------------------------------------------------------------------------------
    def note_on(self, pitch: int, t: float) -> list[Judgement]:
        """Score one played note at time ``t``. Returns misses closed by ``t`` first, then its verdict."""
        out = self.advance(t)
        w = self.config.outer_window
        best: int | None = None
        best_dist = 0.0
        entry = self._by_pitch.get(pitch)
        if entry:
            times, idxs = entry
            j = bisect.bisect_left(times, t - w - EPS)
            while j < len(times) and times[j] <= t + w + EPS:
                i = idxs[j]
                if not self._matched[i]:
                    dist = abs(t - times[j])
                    if best is None or dist < best_dist - EPS:
                        best, best_dist = i, dist
                j += 1
        if best is None:
            bar, hand = self._context(pitch, t)
            j_ = Judgement(Verdict.WRONG, pitch, t, bar=bar, hand=hand)
        else:
            self._matched[best] = True
            e = self.expected[best]
            offset = t - e.time
            if abs(offset) <= self.config.good_window + EPS:
                v = Verdict.GOOD
            else:
                v = Verdict.EARLY if offset < 0 else Verdict.LATE
            j_ = Judgement(v, pitch, t, e.id, offset, e.bar, e.hand)
        self.judgements.append(j_)
        out.append(j_)
        return out

    def advance(self, t: float) -> list[Judgement]:
        """Declare MISS for every unmatched expected note whose window closed before ``t``."""
        out: list[Judgement] = []
        w = self.config.outer_window
        while self._sweep < len(self.expected) and self._times[self._sweep] + w < t - EPS:
            i = self._sweep
            if not self._matched[i]:
                self._matched[i] = True
                e = self.expected[i]
                j = Judgement(Verdict.MISS, e.pitch, e.time, e.id, None, e.bar, e.hand)
                self.judgements.append(j)
                out.append(j)
            self._sweep += 1
        return out

    def finish(self) -> list[Judgement]:
        """End of take: every expected note still unmatched is a miss."""
        return self.advance(float("inf"))

    @property
    def done(self) -> bool:
        return self._sweep >= len(self.expected)

    @property
    def end_time(self) -> float:
        """Time after which nothing more can be matched."""
        return (self._times[-1] if self._times else 0.0) + self.config.outer_window

    # -- helpers -------------------------------------------------------------------------------------
    def _context(self, pitch: int, t: float) -> tuple[int | None, str | None]:
        """Bar and hand a wrong note most plausibly belongs to: the nearest expected note in pitch among
        those close in time, else the nearest in time."""
        if not self.expected:
            return None, None
        c = self.config.wrong_note_context
        lo = bisect.bisect_left(self._times, t - c)
        hi = bisect.bisect_right(self._times, t + c)
        if lo < hi:
            e = min(self.expected[lo:hi], key=lambda e: (abs(e.pitch - pitch), abs(e.time - t)))
        else:
            k = bisect.bisect_left(self._times, t)
            cands = [self.expected[i] for i in (k - 1, k) if 0 <= i < len(self.expected)]
            e = min(cands, key=lambda e: abs(e.time - t))
        return e.bar, e.hand


def expected_from_notes(notes: Iterable, start: float, tempo_percent: float = 100.0, lead_in: float = 0.0) -> list[ExpectedNote]:
    """Map score notes (anything with id, pitch, start, hand, bar) into a take timeline.

    ``start`` is the score time (seconds) that the take begins at, ``tempo_percent`` stretches time
    (50 -> twice as long) and ``lead_in`` shifts everything later to leave a count-in.
    """
    scale = 100.0 / tempo_percent
    return [ExpectedNote(n.id, n.pitch, lead_in + (n.start - start) * scale, n.hand, n.bar) for n in notes]


# -- take summary ----------------------------------------------------------------------------------
@dataclass
class BarStats:
    bar: int
    expected: int = 0
    good: int = 0
    early: int = 0
    late: int = 0
    wrong: int = 0
    miss: int = 0
    offsets: list[float] = field(default_factory=list)
    wrong_hands: dict[str, int] = field(default_factory=dict)
    miss_hands: dict[str, int] = field(default_factory=dict)
    offsets_by_hand: dict[str, list[float]] = field(default_factory=dict)

    @property
    def hits(self) -> int:
        return self.good + self.early + self.late

    @property
    def accuracy(self) -> float:
        """Hits over expected notes plus extra wrong notes, so extra notes cannot be free."""
        denom = self.expected + self.wrong
        return self.hits / denom if denom else 1.0

    @property
    def mean_offset(self) -> float:
        return sum(self.offsets) / len(self.offsets) if self.offsets else 0.0

    @property
    def mean_abs_offset(self) -> float:
        return sum(abs(o) for o in self.offsets) / len(self.offsets) if self.offsets else 0.0

    def to_dict(self) -> dict:
        return {
            "bar": self.bar, "expected": self.expected, "good": self.good, "early": self.early,
            "late": self.late, "wrong": self.wrong, "miss": self.miss,
            "accuracy": round(self.accuracy, 4), "mean_offset": round(self.mean_offset, 4),
            "mean_abs_offset": round(self.mean_abs_offset, 4),
            "wrong_hands": dict(self.wrong_hands), "miss_hands": dict(self.miss_hands),
            "mean_offset_by_hand": {h: round(sum(o) / len(o), 4) for h, o in self.offsets_by_hand.items() if o},
        }


@dataclass
class TakeSummary:
    expected: int
    hits: int
    good: int
    early: int
    late: int
    wrong: int
    miss: int
    note_accuracy: float  # hits / (expected + wrong)
    timing_error_beats: float  # mean |offset| of hits, in notated beats at the take tempo
    tempo_ratio: float  # played tempo / take tempo, from the slope of played vs expected times
    played_bpm: float
    bars: dict[int, BarStats]

    def to_dict(self) -> dict:
        return {
            "expected": self.expected, "hits": self.hits, "good": self.good, "early": self.early,
            "late": self.late, "wrong": self.wrong, "miss": self.miss,
            "note_accuracy": round(self.note_accuracy, 4),
            "timing_error_beats": round(self.timing_error_beats, 4),
            "tempo_ratio": round(self.tempo_ratio, 4), "played_bpm": round(self.played_bpm, 2),
            "bars": [b.to_dict() for b in sorted(self.bars.values(), key=lambda b: b.bar)],
        }


def summarize(expected: Sequence[ExpectedNote], judgements: Iterable[Judgement], *, take_bpm: float, beat_seconds: float) -> TakeSummary:
    """Per-bar and overall statistics for a finished take.

    ``take_bpm`` is the tempo the take was set at (e.g. the 70% rung) and ``beat_seconds`` the length of
    one notated beat at that tempo.
    """
    exp_by_id = {e.id: e for e in expected}
    bars: dict[int, BarStats] = {}
    for e in expected:
        bars.setdefault(e.bar, BarStats(e.bar)).expected += 1
    pairs: list[tuple[float, float]] = []
    totals = dict.fromkeys(("good", "early", "late", "wrong", "miss"), 0)
    abs_offsets: list[float] = []
    for j in judgements:
        bar = j.bar if j.bar is not None else 0
        bs = bars.setdefault(bar, BarStats(bar))
        name = j.verdict.value
        setattr(bs, name, getattr(bs, name) + 1)
        totals[name] += 1
        hand = j.hand or "?"
        if j.verdict in HITS and j.offset is not None:
            bs.offsets.append(j.offset)
            bs.offsets_by_hand.setdefault(hand, []).append(j.offset)
            abs_offsets.append(abs(j.offset))
            pairs.append((exp_by_id[j.expected_id].time, j.time))
        elif j.verdict is Verdict.WRONG:
            bs.wrong_hands[hand] = bs.wrong_hands.get(hand, 0) + 1
        elif j.verdict is Verdict.MISS:
            bs.miss_hands[hand] = bs.miss_hands.get(hand, 0) + 1
    hits = totals["good"] + totals["early"] + totals["late"]
    n_exp = len(expected)
    denom = n_exp + totals["wrong"]
    ratio = _tempo_ratio(pairs)
    return TakeSummary(
        expected=n_exp, hits=hits, good=totals["good"], early=totals["early"], late=totals["late"],
        wrong=totals["wrong"], miss=totals["miss"],
        note_accuracy=hits / denom if denom else 1.0,
        timing_error_beats=(sum(abs_offsets) / len(abs_offsets) / beat_seconds) if abs_offsets else 0.0,
        tempo_ratio=ratio, played_bpm=take_bpm * ratio, bars=bars,
    )


def _tempo_ratio(pairs: list[tuple[float, float]]) -> float:
    """Least-squares slope of played time against expected time, inverted: >1 means faster."""
    if len(pairs) < 4:
        return 1.0
    n = len(pairs)
    mx = sum(p[0] for p in pairs) / n
    my = sum(p[1] for p in pairs) / n
    sxx = sum((x - mx) ** 2 for x, _ in pairs)
    if sxx < 1.0:  # under ~1 s of spread the slope is noise
        return 1.0
    slope = sum((x - mx) * (y - my) for x, y in pairs) / sxx
    return 1.0 / slope if slope > 0 else 1.0
