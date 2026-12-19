"""The course plan (``plan.json``): step 1 of the two-step Full AI course.

The design note (2026-12-18 teaching plan, "Generation pipeline") splits a Claude-written course in two runs:

1. **Plan** (role ``planner``): the parsed piece in, ``plan.json`` out. Section boundaries of 4 to 16 bars at
   phrase endings, why each boundary and teaching order, the problems to teach, drill outlines, the
   mini-sections each section is learnt in, and the tempo ladder. This is the thinking step.
2. **Generate** (role ``generator``): the plan and the piece in, ``guide.json`` out, with exactly the plan's
   sections and mini-sections (:func:`check_guide_follows_plan`).

Each step has a deterministic fallback, so the app works with every model switched off:
:func:`build_fallback_plan` turns the rule-based guide into a plan, and the rule-based guide stays in use
when the Generate step fails.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from .guide import (LADDER_PERCENTS, MAX_CHUNK_BARS, MAX_SECTION_BARS, MIN_SECTION_BARS, Generator, Guide, GuideError,
                    PieceInfo, ProblemType)

SCHEMA_VERSION = "1.0"


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PlanChunk(_Model):
    """A mini-section of the plan: which bars, and what they are for. The guide adds the tip."""
    first_bar: int = Field(ge=1)
    last_bar: int = Field(ge=1)
    focus: str = Field(min_length=1, max_length=160, description="what the learner gets right in these bars")


class PlanSection(_Model):
    id: str = Field(pattern=r"^s\d+$")
    first_bar: int = Field(ge=1)
    last_bar: int = Field(ge=1)
    title: str = Field(min_length=1, max_length=120, description="what the section is, in a few words")
    rationale: str = Field(min_length=1, max_length=400,
                           description="why the section starts and ends here, and why it is taught this way")
    difficulty: int = Field(ge=1, le=5)
    focus: list[ProblemType] = Field(min_length=1, max_length=3, description="the technical problems to teach")
    drill_outlines: list[str] = Field(min_length=1, max_length=4, description="one line each; the guide turns them into drills")
    chunks: list[PlanChunk] = Field(min_length=1, max_length=16, description="mini-sections of 1-4 bars tiling the section")
    tempo_ladder: list[Literal[50, 70, 100]] = Field(default=list(LADDER_PERCENTS), min_length=3, max_length=3)

    @model_validator(mode="after")
    def _consistent(self):
        if self.last_bar < self.first_bar:
            raise ValueError(f"{self.id}: last_bar before first_bar")
        if list(self.tempo_ladder) != list(LADDER_PERCENTS):
            raise ValueError(f"{self.id}: tempo_ladder must be [50, 70, 100]")
        if any(len(d) > 200 or not d.strip() for d in self.drill_outlines):
            raise ValueError(f"{self.id}: each drill outline is one line of at most 200 characters")
        expected = self.first_bar
        for c in self.chunks:
            if c.first_bar != expected or c.last_bar < c.first_bar:
                raise ValueError(f"{self.id}: mini-section {c.first_bar}-{c.last_bar} should start at bar {expected}")
            if c.last_bar - c.first_bar + 1 > MAX_CHUNK_BARS:
                raise ValueError(f"{self.id}: mini-section {c.first_bar}-{c.last_bar} is longer than {MAX_CHUNK_BARS} bars")
            expected = c.last_bar + 1
        if expected != self.last_bar + 1:
            raise ValueError(f"{self.id}: mini-sections end at bar {expected - 1}, the section at {self.last_bar}")
        return self


class CoursePlan(_Model):
    schema_version: Literal["1.0"] = SCHEMA_VERSION
    piece: PieceInfo
    generator: Generator
    overview: str = Field(min_length=1, max_length=600, description="the teaching approach for the whole piece")
    sections: list[PlanSection] = Field(min_length=1)

    @model_validator(mode="after")
    def _sections_tile_the_piece(self):
        n = self.piece.bars
        expected = 1
        for s in self.sections:
            if s.first_bar != expected:
                raise ValueError(f"{s.id}: starts at bar {s.first_bar}, expected {expected} (sections must be contiguous)")
            count = s.last_bar - s.first_bar + 1
            if n >= MIN_SECTION_BARS and not MIN_SECTION_BARS <= count <= MAX_SECTION_BARS:
                raise ValueError(f"{s.id}: {count} bars; sections are {MIN_SECTION_BARS} to {MAX_SECTION_BARS} bars")
            expected = s.last_bar + 1
        if expected != n + 1:
            raise ValueError(f"sections end at bar {expected - 1} but the piece has {n} bars")
        if [s.id for s in self.sections] != [f"s{i + 1}" for i in range(len(self.sections))]:
            raise ValueError("section ids must be s1, s2, ... in order")
        return self


class PlanError(ValueError):
    pass


def validate_plan(data: dict | str, *, sha256: str | None = None, bars: int | None = None) -> CoursePlan:
    try:
        plan = CoursePlan.model_validate_json(data) if isinstance(data, str) else CoursePlan.model_validate(data)
    except ValidationError as exc:
        raise PlanError(str(exc)) from exc
    if sha256 is not None and plan.piece.sha256 != sha256:
        raise PlanError("plan belongs to a different MIDI file (sha256 mismatch)")
    if bars is not None and plan.piece.bars != bars:
        raise PlanError(f"plan covers {plan.piece.bars} bars but the score has {bars}")
    return plan


def check_guide_follows_plan(guide: Guide, plan: CoursePlan) -> None:
    """Step 2 must keep step 1's structure: the same sections and the same mini-sections."""
    want = [(s.id, s.first_bar, s.last_bar) for s in plan.sections]
    got = [(s.id, s.first_bar, s.last_bar) for s in guide.sections]
    if got != want:
        raise GuideError("the guide's sections must be exactly the plan's: "
                         + ", ".join(f"{i} bars {a}-{b}" for i, a, b in want))
    for ps, gs in zip(plan.sections, guide.sections):
        want_c = [(c.first_bar, c.last_bar) for c in ps.chunks]
        got_c = [(c.first_bar, c.last_bar) for c in gs.chunks]
        if got_c != want_c:
            raise GuideError(f"{ps.id}: the mini-sections must be exactly the plan's: "
                             + ", ".join(f"{a}-{b}" for a, b in want_c))


def build_fallback_plan(guide: Guide, notes: str = "rule-based plan from the analyser") -> CoursePlan:
    """The no-model plan: the rule-based guide's structure, written as a plan."""
    sections = []
    for s in guide.sections:
        focus: list[str] = []
        for p in s.problems:
            if p.type not in focus:
                focus.append(p.type)
        sections.append(PlanSection(
            id=s.id, first_bar=s.first_bar, last_bar=s.last_bar, title=s.summary[:120].rstrip(" ."),
            rationale=(f"Bars {s.first_bar}-{s.last_bar}, difficulty {s.difficulty} of 5. The analyser cut the section where the "
                       f"texture changes; it is learnt in {len(s.chunks) or 1} mini-sections, then joined up on the tempo ladder.")[:400],
            difficulty=s.difficulty, focus=focus[:3],
            drill_outlines=[d.instruction[:200] for d in s.drills[:4]],
            chunks=[PlanChunk(first_bar=c.first_bar, last_bar=c.last_bar, focus=c.tip[:160]) for c in s.chunks]
            or [PlanChunk(first_bar=s.first_bar, last_bar=s.last_bar, focus="The whole section.")],
        ))
    return CoursePlan(
        piece=guide.piece,
        generator=Generator(kind="fallback", created_at=datetime.now(timezone.utc).isoformat(timespec="seconds"), notes=notes),
        overview=(f"{len(sections)} sections, learnt one at a time: each mini-section first, then the whole section at "
                  "50%, 70% and 100% of the written tempo."),
        sections=sections,
    )


def json_schema() -> dict:
    schema = CoursePlan.model_json_schema()
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["$id"] = "https://github.com/AaronMathew026/Pianalytics/schema/plan.schema.json"
    schema["description"] = (
        "Pianalytics course plan v" + SCHEMA_VERSION + " (step 1 of the Full AI course). Cross-field rules (contiguous "
        "4-16 bar sections covering every bar, mini-sections of 1-4 bars tiling their section) are enforced by "
        "pianalytics.course_plan.validate_plan.")
    return schema


SCHEMA_PATH = Path(__file__).resolve().parent.parent / "schema" / "plan.schema.json"


def write_schema(path: Path = SCHEMA_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(json_schema(), indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    write_schema()
    print(f"wrote {SCHEMA_PATH}")
