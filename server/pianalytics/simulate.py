"""A simulated pianist: turns expected notes into a plausible performance with controllable mistakes.

Used for the replay demo, as the "replayed MIDI file" input source when no USB piano is attached, and
in tests. Deterministic for a given seed.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class PlayedNote:
    pitch: int
    on: float  # seconds in the take timeline
    off: float
    velocity: int = 80

    def to_dict(self) -> dict:
        return {"pitch": self.pitch, "on": round(self.on, 6), "off": round(self.off, 6), "velocity": self.velocity}


@dataclass
class PerformerProfile:
    timing_sd: float = 0.020  # random timing scatter, seconds
    wrong_rate: float = 0.0  # chance a note is played a semitone or tone off
    miss_rate: float = 0.0  # chance a note is skipped
    extra_rate: float = 0.0  # chance of an extra stray note next to a played one
    rush_bars: dict[int, float] = field(default_factory=dict)  # bar -> constant offset (negative = early)
    seed: int = 0

    @classmethod
    def perfect(cls) -> "PerformerProfile":
        return cls(timing_sd=0.0)

    @classmethod
    def learner(cls, seed: int = 0, rush_bars: dict[int, float] | None = None) -> "PerformerProfile":
        return cls(timing_sd=0.03, wrong_rate=0.03, miss_rate=0.03, extra_rate=0.01, rush_bars=rush_bars or {}, seed=seed)


def simulate_performance(notes, profile: PerformerProfile) -> list[PlayedNote]:
    """``notes``: iterable of objects with pitch, time, duration and bar (seconds in the take timeline).

    Returns the played notes sorted by onset.
    """
    rng = random.Random(profile.seed)
    out: list[PlayedNote] = []
    for n in notes:
        if rng.random() < profile.miss_rate:
            continue
        pitch = n.pitch
        if rng.random() < profile.wrong_rate:
            pitch = max(0, min(127, pitch + rng.choice((-2, -1, 1, 2))))
        offset = profile.rush_bars.get(n.bar, 0.0) + (rng.gauss(0.0, profile.timing_sd) if profile.timing_sd else 0.0)
        on = max(0.0, n.time + offset)
        off = on + max(0.05, n.duration * 0.9)
        out.append(PlayedNote(pitch, on, off, rng.randint(55, 100)))
        if rng.random() < profile.extra_rate:
            stray = max(0, min(127, pitch + rng.choice((-1, 1))))
            out.append(PlayedNote(stray, on + 0.01, on + 0.12, rng.randint(30, 60)))
    out.sort(key=lambda p: (p.on, p.pitch))
    return out
