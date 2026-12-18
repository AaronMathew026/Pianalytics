"""The learning-guide schema (``guide.json``), fixed at milestone M1 of the v2 teaching plan.

The design note (2026-12-18 teaching plan, "Sectioning") asks for: sections of 4 to 16 bars split at
phrase boundaries; per section a difficulty, the two or three technical problems in it (jumps,
polyrhythm, fast runs, ...), fingering suggestions and a target tempo ladder of 50%, 70% and 100%;
plus the piece overview with a hardest-bars heat map. This module is the single source of truth:
the Pydantic models below define the shape, ``schema/guide.schema.json`` is generated from them
(a test keeps the two in step), and :func:`validate_guide` adds the cross-field rules a JSON Schema
cannot express (sections contiguous and covering every bar, ladder tempos consistent, bars in range).
Both the headless Claude run and the fallback analyser must produce a guide that passes it.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

SCHEMA_VERSION = "1.0"
MIN_SECTION_BARS = 4
MAX_SECTION_BARS = 16
MAX_CHUNK_BARS = 4  # mini-sections: the passages a section is learnt in, one at a time
LADDER_PERCENTS = (50, 70, 100)

ProblemType = Literal[
    "jumps",  # leaps a hand must travel (stride bass, octave displacement)
    "fast_run",  # quick stepwise passages
    "polyrhythm",  # hands in different subdivisions (3 against 2, ...)
    "chords",  # dense or wide simultaneous notes
    "hand_coordination",  # independent rhythms or voicing between the hands
    "repeated_notes",
    "wide_stretch",  # spans beyond an octave in one hand
    "tempo_change",
    "syncopation",
    "other",
]
Hand = Literal["L", "R", "both"]


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PieceInfo(_Model):
    title: str
    source_file: str = Field(description="file name of the MIDI the guide was built from")
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$", description="hash of the MIDI bytes; the guide cache key")
    key: str = Field(examples=["C major", "F# minor"])
    time_signature: str = Field(pattern=r"^\d+/\d+$")
    tempo_bpm: float = Field(gt=0, description="written quarter-note tempo at the start: the 100% rung")
    bars: int = Field(ge=1)
    duration_s: float = Field(gt=0)
    note_count: int = Field(ge=1)


class Generator(_Model):
    kind: Literal["claude", "fallback"]
    model: str | None = Field(default=None, description="model name when kind is claude")
    created_at: str = Field(description="ISO-8601 timestamp")
    notes: str | None = Field(default=None, description="e.g. why the fallback was used")


class HardBar(_Model):
    bar: int = Field(ge=1)
    score: float = Field(ge=0, le=1, description="relative difficulty, 1 = hardest bar of the piece")
    reasons: list[str] = Field(default_factory=list, max_length=4)


class Problem(_Model):
    type: ProblemType
    first_bar: int = Field(ge=1)
    last_bar: int = Field(ge=1)
    hand: Hand
    description: str = Field(min_length=1, max_length=240, description="one specific sentence")


class Fingering(_Model):
    bar: int = Field(ge=1)
    hand: Literal["L", "R"]
    pitches: list[int] = Field(min_length=1, description="MIDI pitches in playing order")
    fingers: list[int] = Field(min_length=1, description="1 = thumb ... 5 = little finger, one per pitch")
    tip: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def _one_finger_per_pitch(self):
        if len(self.pitches) != len(self.fingers):
            raise ValueError("fingering: pitches and fingers must have the same length")
        if any(not 1 <= f <= 5 for f in self.fingers):
            raise ValueError("fingering: fingers are numbered 1 to 5")
        if any(not 0 <= p <= 127 for p in self.pitches):
            raise ValueError("fingering: pitches are MIDI note numbers 0 to 127")
        return self


class TempoStep(_Model):
    percent: Literal[50, 70, 100]
    bpm: float = Field(gt=0)


class Drill(_Model):
    id: str = Field(pattern=r"^[a-z0-9_-]+$")
    problem: int = Field(ge=0, description="index into the section's problems")
    instruction: str = Field(min_length=1, max_length=240)
    first_bar: int = Field(ge=1)
    last_bar: int = Field(ge=1)
    hands: Hand
    tempo_percent: Literal[50, 70, 100]


class Chunk(_Model):
    """A mini-section: one to four bars the learner takes note by note, then in time, before joining them up."""
    first_bar: int = Field(ge=1)
    last_bar: int = Field(ge=1)
    tip: str = Field(min_length=1, max_length=200, description="one specific sentence: notes, fingers or the hand movement to watch")


class Section(_Model):
    id: str = Field(pattern=r"^s\d+$")
    first_bar: int = Field(ge=1)
    last_bar: int = Field(ge=1)
    summary: str = Field(min_length=1, max_length=300)
    intro: str | None = Field(default=None, max_length=500,
                              description="two or three sentences to the learner: the section's character and the one thing to get right")
    difficulty: int = Field(ge=1, le=5)
    problems: list[Problem] = Field(min_length=2, max_length=3)
    fingering: list[Fingering] = Field(default_factory=list)
    tempo_ladder: list[TempoStep] = Field(min_length=3, max_length=3)
    drills: list[Drill] = Field(min_length=1, max_length=6)
    chunks: list[Chunk] = Field(default_factory=list, max_length=16,
                                description="mini-sections of 1-4 bars that tile the section, in order")

    @property
    def bar_count(self) -> int:
        return self.last_bar - self.first_bar + 1

    def bpm_at(self, percent: int) -> float:
        return next(s.bpm for s in self.tempo_ladder if s.percent == percent)

    @model_validator(mode="after")
    def _internal_consistency(self):
        if self.last_bar < self.first_bar:
            raise ValueError(f"{self.id}: last_bar before first_bar")
        if [s.percent for s in self.tempo_ladder] != list(LADDER_PERCENTS):
            raise ValueError(f"{self.id}: tempo_ladder must be the 50%, 70%, 100% rungs in that order")
        full = self.tempo_ladder[-1].bpm
        for step in self.tempo_ladder:
            if abs(step.bpm - full * step.percent / 100) > 0.51:
                raise ValueError(f"{self.id}: {step.percent}% rung should be {full * step.percent / 100:.1f} bpm")
        for p in self.problems:
            if not (self.first_bar <= p.first_bar <= p.last_bar <= self.last_bar):
                raise ValueError(f"{self.id}: problem bars {p.first_bar}-{p.last_bar} outside the section")
        for f in self.fingering:
            if not self.first_bar <= f.bar <= self.last_bar:
                raise ValueError(f"{self.id}: fingering for bar {f.bar} outside the section")
        if self.chunks:
            expected = self.first_bar
            for c in self.chunks:
                if c.first_bar != expected or c.last_bar < c.first_bar:
                    raise ValueError(f"{self.id}: mini-section {c.first_bar}-{c.last_bar} should start at bar {expected}"
                                     " (mini-sections tile the section in order)")
                if c.last_bar - c.first_bar + 1 > MAX_CHUNK_BARS:
                    raise ValueError(f"{self.id}: mini-section {c.first_bar}-{c.last_bar} is longer than {MAX_CHUNK_BARS} bars")
                expected = c.last_bar + 1
            if expected != self.last_bar + 1:
                raise ValueError(f"{self.id}: mini-sections end at bar {expected - 1}, the section at {self.last_bar}")
        for d in self.drills:
            if d.problem >= len(self.problems):
                raise ValueError(f"{self.id}: drill {d.id} points at a missing problem")
            if not (self.first_bar <= d.first_bar <= d.last_bar <= self.last_bar):
                raise ValueError(f"{self.id}: drill {d.id} bars outside the section")
        return self


class Guide(_Model):
    schema_version: Literal["1.0"] = SCHEMA_VERSION
    piece: PieceInfo
    generator: Generator
    sections: list[Section] = Field(min_length=1)
    hardest_bars: list[HardBar] = Field(default_factory=list, max_length=16)

    @model_validator(mode="after")
    def _sections_tile_the_piece(self):
        n = self.piece.bars
        expected = 1
        for s in self.sections:
            if s.first_bar != expected:
                raise ValueError(f"{s.id}: starts at bar {s.first_bar}, expected {expected} (sections must be contiguous)")
            if n >= MIN_SECTION_BARS and not MIN_SECTION_BARS <= s.bar_count <= MAX_SECTION_BARS:
                raise ValueError(f"{s.id}: {s.bar_count} bars; sections are {MIN_SECTION_BARS} to {MAX_SECTION_BARS} bars")
            expected = s.last_bar + 1
        if expected != n + 1:
            raise ValueError(f"sections end at bar {expected - 1} but the piece has {n} bars")
        ids = [s.id for s in self.sections]
        if ids != [f"s{i + 1}" for i in range(len(ids))]:
            raise ValueError("section ids must be s1, s2, ... in order")
        for hb in self.hardest_bars:
            if hb.bar > n:
                raise ValueError(f"hardest bar {hb.bar} beyond the last bar {n}")
        return self

    def section(self, section_id: str) -> Section:
        for s in self.sections:
            if s.id == section_id:
                return s
        raise KeyError(section_id)

    def section_for_bar(self, bar: int) -> Section:
        for s in self.sections:
            if s.first_bar <= bar <= s.last_bar:
                return s
        raise KeyError(bar)


class GuideError(ValueError):
    pass


def validate_guide(data: dict | str, *, sha256: str | None = None, bars: int | None = None) -> Guide:
    """Parse and check a guide. Optionally require it to belong to a given piece (hash, bar count)."""
    try:
        guide = Guide.model_validate_json(data) if isinstance(data, str) else Guide.model_validate(data)
    except ValidationError as exc:
        raise GuideError(str(exc)) from exc
    if sha256 is not None and guide.piece.sha256 != sha256:
        raise GuideError("guide belongs to a different MIDI file (sha256 mismatch)")
    if bars is not None and guide.piece.bars != bars:
        raise GuideError(f"guide covers {guide.piece.bars} bars but the score has {bars}")
    return guide


def json_schema() -> dict:
    schema = Guide.model_json_schema()
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["$id"] = "https://github.com/AaronMathew026/Pianalytics/schema/guide.schema.json"
    schema["description"] = (
        "Pianalytics learning guide v" + SCHEMA_VERSION + ". Cross-field rules (contiguous 4-16 bar sections "
        "covering every bar, mini-sections of 1-4 bars tiling their section, ladder bpm = percent x 100% bpm, bars inside their section) are enforced by "
        "pianalytics.guide.validate_guide."
    )
    return schema


SCHEMA_PATH = Path(__file__).resolve().parent.parent / "schema" / "guide.schema.json"


def write_schema(path: Path = SCHEMA_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(json_schema(), indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    write_schema()
    print(f"wrote {SCHEMA_PATH}")
