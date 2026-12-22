"""Pieces that come with the app, so there is something to play before the first upload.

Traditional and public-domain music in our own simple arrangements, written out below: bars between ``|``, notes as
``name+octave[:beats]`` (a quarter note is one beat and the default), ``+`` for notes struck together, ``r`` a rest.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from functools import lru_cache

from .midigen import GenNote, build_midi

_STEP = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
_NOTE = re.compile(r"([A-G])([#b]?)(\d)$")


@dataclass(frozen=True)
class Starter:
    id: str
    title: str
    composer: str
    level: int  # 1 five fingers, one note at a time ... 5
    about: str
    key: str
    bpm: float  # quarter notes a minute
    right: str = field(repr=False)
    left: str = field(repr=False)
    time: tuple[int, int] = (4, 4)

    def to_dict(self) -> dict:
        return {"id": self.id, "title": self.title, "composer": self.composer, "level": self.level, "about": self.about,
                "key": self.key, "bars": self.right.count("|") + 1, "fits": self.fits()}

    def fits(self) -> bool:
        """Whether the computer keyboard (18 keys from a C) reaches every note, without moving."""
        p = [n.pitch for text in (self.right, self.left) for n in _read(text, "R", self.time[0] * 4 / self.time[1], 80)]
        return any(c <= min(p) and max(p) <= c + 17 for c in range(24, 97, 12))


def _pitch(name: str) -> int:
    m = _NOTE.match(name)
    if not m:
        raise ValueError(f"not a note: {name}")
    return 12 * (int(m[3]) + 1) + _STEP[m[1]] + {"#": 1, "b": -1, "": 0}[m[2]]


def _read(text: str, hand: str, bar_beats: float, velocity: int) -> list[GenNote]:
    out = []
    for i, bar in enumerate(text.split("|")):
        t = 0.0
        for token in bar.split():
            names, _, beats = token.partition(":")
            dur = float(beats or 1)
            if names != "r":
                out += [GenNote(_pitch(n), i * bar_beats + t, dur * 0.95, hand, velocity) for n in names.split("+")]
            t += dur
        if abs(t - bar_beats) > 1e-6:
            raise ValueError(f"bar {i + 1} ({hand}) has {t} beats, not {bar_beats}")
    return out


def _bach_prelude() -> tuple[str, str]:
    chords = """C4 E4 G4 C5 E5|C4 D4 A4 D5 F5|B3 D4 G4 D5 F5|C4 E4 G4 C5 E5|C4 E4 A4 E5 A5|C4 D4 F#4 A4 D5|B3 D4 G4 D5 G5|B3 C4 E4 G4 C5|
    A3 C4 E4 G4 C5|D3 A3 D4 F#4 C5|G3 B3 D4 G4 B4|G3 Bb3 E4 G4 C#5|F3 A3 D4 A4 D5|F3 Ab3 D4 F4 B4|E3 G3 C4 G4 C5|E3 F3 A3 C4 F4|
    D3 F3 A3 C4 F4|G2 D3 G3 B3 F4|C3 E3 G3 C4 E4"""
    right, left = [], []
    for bar in chords.split("|"):
        a, b, c, d, e = bar.split()
        right.append(" ".join([f"r:.5 {c}:.25 {d}:.25 {e}:.25 {c}:.25 {d}:.25 {e}:.25"] * 2))
        left.append(" ".join([f"{a}:.25 {b}:1.75"] * 2))
    return "|".join(right + ["E4+G4+C5:4"]), "|".join(left + ["C3:4"])


_PRELUDE = _bach_prelude()

STARTERS = (
    Starter("hot-cross-buns", "Hot Cross Buns", "Traditional", 1, "Three notes for the right hand alone. A good first piece.", "C", 90,
            "E4 D4 C4:2 | E4 D4 C4:2 | C4:.5 C4:.5 C4:.5 C4:.5 D4:.5 D4:.5 D4:.5 D4:.5 | E4 D4 C4:2",
            "r:4 | r:4 | r:4 | r:4"),
    Starter("ode-to-joy", "Ode to Joy", "Ludwig van Beethoven", 1, "The tune alone, for the right hand. It moves by step, so the fingers hardly travel.", "C", 100,
            "E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | E4:1.5 D4:.5 D4:2 | E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | D4:1.5 C4:.5 C4:2 |"
            "D4 D4 E4 C4 | D4 E4:.5 F4:.5 E4 C4 | D4 E4:.5 F4:.5 E4 D4 | C4 D4 G3:2 | E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | D4:1.5 C4:.5 C4:2",
            " | ".join(["r:4"] * 16)),
    Starter("twinkle", "Twinkle, Twinkle, Little Star", "Traditional", 1, "Repeated notes, and a left hand that moves twice a bar.", "C", 96,
            "C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4 D4 C4:2 | G4 G4 F4 F4 | E4 E4 D4:2 | G4 G4 F4 F4 | E4 E4 D4:2 | C4 C4 G4 G4 | A4 A4 G4:2 |"
            "F4 F4 E4 E4 | D4 D4 C4:2",
            "C3:2 E3:2 | F3:2 E3:2 | D3:2 C3:2 | G2:2 C3:2 | E3:2 D3:2 | C3:2 G2:2 | E3:2 D3:2 | C3:2 G2:2 | C3:2 E3:2 | F3:2 E3:2 | D3:2 C3:2 | G2:2 C3:2"),
    Starter("frere-jacques", "Frère Jacques", "Traditional", 2, "Every bar comes twice: play the second time without looking.", "F", 104,
            "F4 G4 A4 F4 | F4 G4 A4 F4 | A4 Bb4 C5:2 | A4 Bb4 C5:2 | C5:.5 D5:.5 C5:.5 Bb4:.5 A4 F4 | C5:.5 D5:.5 C5:.5 Bb4:.5 A4 F4 | F4 C4 F4:2 | F4 C4 F4:2",
            "F3 C3 F3:2 | F3 C3 F3:2 | F3 C3 F3:2 | F3 C3 F3:2 | F3 C3 F3:2 | F3 C3 F3:2 | F3 C3 F3:2 | F3 C3 F3:2"),
    Starter("jingle-bells", "Jingle Bells", "James Lord Pierpont", 2, "The chorus, over two-note chords in the left hand.", "C", 120,
            "E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:.5 | E4:4 | F4 F4 F4:1.5 F4:.5 | F4 E4 E4 E4:.5 E4:.5 | E4 D4 D4 E4 | D4:2 G4:2 |"
            "E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:.5 | E4:4 | F4 F4 F4:1.5 F4:.5 | F4 E4 E4 E4:.5 E4:.5 | G4 G4 F4 D4 | C4:4",
            "C3+G3:4 | C3+G3:4 | C3+G3:4 | C3+G3:4 | F3+A3:4 | C3+G3:4 | B2+G3:4 | B2+G3:4 | C3+G3:4 | C3+G3:4 | C3+G3:4 | C3+G3:4 | F3+A3:4 | C3+G3:4 |"
            "B2+G3:4 | C3+G3:4"),
    Starter("canon", "Canon in D", "Johann Pachelbel", 2, "Eight bass notes that repeat all the way through. Simplified.", "D", 92,
            "F#5:2 E5:2 | D5:2 C#5:2 | B4:2 A4:2 | B4:2 C#5:2 | D5:2 C#5:2 | B4:2 A4:2 | G4:2 F#4:2 | G4:2 E4:2 |"
            "D4 F#4 A4 G4 | F#4 D4 F#4 E4 | D4 B3 D4 A4 | G4 B4 A4 G4 | F#4+D5:4",
            "D3:2 A2:2 | B2:2 F#2:2 | G2:2 D2:2 | G2:2 A2:2 | D3:2 A2:2 | B2:2 F#2:2 | G2:2 D2:2 | G2:2 A2:2 |"
            "D3:2 A2:2 | B2:2 F#2:2 | G2:2 D2:2 | G2:2 A2:2 | D3:4"),
    Starter("amazing-grace", "Amazing Grace", "Traditional", 3, "A slow tune over a waltz bass: low note, then the chord.", "G", 84,
            "r:2 D4 | G4:2 B4:.5 G4:.5 | B4:2 A4 | G4:2 E4 | D4:2 D4 | G4:2 B4:.5 G4:.5 | B4:2 A4 | D5:3 | r:2 B4 | D5:2 B4:.5 G4:.5 | B4:2 A4 | G4:2 E4 |"
            "D4:2 D4 | G4:2 B4:.5 G4:.5 | B4:2 A4 | G4:3",
            "r:3 | G2 B2+D3:2 | G2 B2+D3:2 | C3 E3+G3:2 | G2 B2+D3:2 | G2 B2+D3:2 | D3 F#3+A3:2 | D3 F#3+A3:2 | D3 F#3+A3:2 | G2 B2+D3:2 | G2 B2+D3:2 |"
            "C3 E3+G3:2 | G2 B2+D3:2 | G2 B2+D3:2 | D3 F#3+A3:2 | G2+B2+D3:3", (3, 4)),
    Starter("greensleeves", "Greensleeves", "Traditional", 3, "A dotted, swaying rhythm in two groups of three.", "Am", 84,
            "r:2.5 A4:.5 | C5:1 D5:.5 E5:.75 F5:.25 E5:.5 | D5:1 B4:.5 G4:.75 A4:.25 B4:.5 | C5:1 A4:.5 A4:.75 G#4:.25 A4:.5 | B4:1 G#4:.5 E4:1 A4:.5 |"
            "C5:1 D5:.5 E5:.75 F5:.25 E5:.5 | D5:1 B4:.5 G4:.75 A4:.25 B4:.5 | C5:.75 B4:.25 A4:.5 G#4:.75 F#4:.25 G#4:.5 | A4:3 |"
            "G5:1.5 G5:.75 F#5:.25 E5:.5 | D5:1 B4:.5 G4:.75 A4:.25 B4:.5 | C5:1 A4:.5 A4:.75 G#4:.25 A4:.5 | B4:1 G#4:.5 E4:1.5 |"
            "G5:1.5 G5:.75 F#5:.25 E5:.5 | D5:1 B4:.5 G4:.75 A4:.25 B4:.5 | C5:.75 B4:.25 A4:.5 G#4:.75 F#4:.25 G#4:.5 | A4:3",
            "r:3 | A2:1.5 E3:1.5 | G2:1.5 D3:1.5 | A2:1.5 E3:1.5 | E2:1.5 B2:1.5 | A2:1.5 E3:1.5 | G2:1.5 D3:1.5 | A2:1.5 E2:1.5 | A2:3 |"
            "C3:1.5 G3:1.5 | G2:1.5 D3:1.5 | A2:1.5 E3:1.5 | E2:1.5 B2:1.5 | C3:1.5 G3:1.5 | G2:1.5 D3:1.5 | A2:1.5 E2:1.5 | A2:3", (6, 8)),
    Starter("minuet", "Minuet in G", "Christian Petzold", 3, "Two independent hands. The first sixteen bars.", "G", 108,
            "D5 G4:.5 A4:.5 B4:.5 C5:.5 | D5 G4 G4 | E5 C5:.5 D5:.5 E5:.5 F#5:.5 | G5 G4 G4 | C5 D5:.5 C5:.5 B4:.5 A4:.5 | B4 C5:.5 B4:.5 A4:.5 G4:.5 |"
            "F#4 G4:.5 A4:.5 B4:.5 G4:.5 | A4:3 | D5 G4:.5 A4:.5 B4:.5 C5:.5 | D5 G4 G4 | E5 C5:.5 D5:.5 E5:.5 F#5:.5 | G5 G4 G4 |"
            "C5 D5:.5 C5:.5 B4:.5 A4:.5 | B4 C5:.5 B4:.5 A4:.5 G4:.5 | A4 B4:.5 A4:.5 G4:.5 F#4:.5 | G4:3",
            "G3+B3+D4:2 A3 | B3:3 | C4:3 | B3:3 | A3:3 | G3:3 | D4 B3 G3 | D4 D3:.5 C4:.5 B3:.5 A3:.5 | B3:2 A3 | G3 B3 G3 | C4:3 | B3 C4:.5 B3:.5 A3:.5 G3:.5 |"
            "A3:2 F#3 | G3:2 B3 | C4 D4 D3 | G3:2 G2", (3, 4)),
    Starter("gymnopedie", "Gymnopédie No. 1", "Erik Satie", 4, "Slow and quiet, with wide steps in the left hand. The opening.", "D", 72,
            "r:3 | r:3 | r:3 | r:3 | r F#5 A5 | G5 F#5 C#5 | B4 C#5 D5 | A4:3 | F#4:3 | r:3 | r:3 | r:3",
            "G2 B3+D4+F#4:2 | D2 A3+C#4+F#4:2 | G2 B3+D4+F#4:2 | D2 A3+C#4+F#4:2 | G2 B3+D4+F#4:2 | D2 A3+C#4+F#4:2 | G2 B3+D4+F#4:2 | D2 A3+C#4+F#4:2 |"
            "G2 B3+D4:2 | D2 A3+C#4+F#4:2 | G2 B3+D4+F#4:2 | D2+A3+C#4+F#4:3", (3, 4)),
    Starter("prelude-c", "Prelude in C", "Johann Sebastian Bach", 4, "One pattern through nineteen harmonies. The first part of BWV 846.", "C", 66, *_PRELUDE),
    Starter("fur-elise", "Für Elise", "Ludwig van Beethoven", 4, "The theme, passed between the hands.", "Am", 60,
            "r:1 E5:.25 D#5:.25 | E5:.25 D#5:.25 E5:.25 B4:.25 D5:.25 C5:.25 | A4:.5 r:.25 C4:.25 E4:.25 A4:.25 | B4:.5 r:.25 E4:.25 G#4:.25 B4:.25 |"
            "C5:.5 r:.25 E4:.25 E5:.25 D#5:.25 | E5:.25 D#5:.25 E5:.25 B4:.25 D5:.25 C5:.25 | A4:.5 r:.25 C4:.25 E4:.25 A4:.25 |"
            "B4:.5 r:.25 E4:.25 C5:.25 B4:.25 | A4:1.5",
            "r:1.5 | r:1.5 | A2:.25 E3:.25 A3:.25 r:.75 | E2:.25 E3:.25 G#3:.25 r:.75 | A2:.25 E3:.25 A3:.25 r:.75 | r:1.5 | A2:.25 E3:.25 A3:.25 r:.75 |"
            "E2:.25 E3:.25 G#3:.25 r:.75 | A2:.25 E3:.25 A3:1", (3, 8)),
)
BY_ID = {s.id: s for s in STARTERS}


@lru_cache(maxsize=None)
def starter_midi(starter_id: str) -> bytes:
    s = BY_ID[starter_id]
    beats = s.time[0] * 4 / s.time[1]
    return build_midi(_read(s.right, "R", beats, 84) + _read(s.left, "L", beats, 66), bpm=s.bpm, time_signature=s.time, key=s.key, title=s.title)
