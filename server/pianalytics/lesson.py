"""Lesson progress: how the person chose to learn a piece, and where they are in each section's steps.

The steps themselves (intro, each mini-section note by note and then in time, the whole section, done) are
built by the web app from the guide and these preferences; the server only keeps which steps are done and
where the learner stopped, so a lesson carries on from the same step on the next visit. Step ids name what
the step plays, not its position, so changing the path or the mini-section size keeps whatever still applies:

    intro | done | notes:<first>-<last>:<L|R|both> | time:<first>-<last>
"""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

STEP_ID = r"^(intro|done|notes:\d{1,4}-\d{1,4}:(L|R|both)|time:\d{1,4}-\d{1,4})$"
StepId = Annotated[str, Field(pattern=STEP_ID, max_length=24)]
SectionId = Annotated[str, Field(pattern=r"^s\d{1,3}$")]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LessonPrefs(_Strict):
    # guided: note by note, then each mini-section in time, then the whole section
    # chunks: each mini-section in time, then the whole section
    # section: the whole section on the tempo ladder
    # notes: note by note through each mini-section, then the whole section note by note; no timing
    path: Literal["guided", "chunks", "section", "notes"] = "guided"
    chunk_bars: Literal[0, 1, 2, 4] = Field(0, description="0: the course's own mini-sections")
    hands: Literal["together", "separate"] = Field("together", description="separate: right, left, then both, note by note")
    tempo: Literal[50, 70, 100] = Field(50, description="tempo-ladder rung for the mini-sections played in time")


class SectionLesson(_Strict):
    done: list[StepId] = Field(default_factory=list, max_length=300)
    at: StepId | None = None
    updated_at: str | None = None


class LessonState(_Strict):
    prefs: LessonPrefs | None = None  # None until the person has chosen how to learn this piece
    sections: dict[SectionId, SectionLesson] = Field(default_factory=dict)


class ProgressUpdate(_Strict):
    section_id: SectionId
    at: StepId | None = None
    done: list[StepId] = Field(default_factory=list, max_length=50)
    reset: bool = False  # start the section's lesson again


def apply_progress(state: LessonState, update: ProgressUpdate, now: str) -> LessonState:
    sec = SectionLesson() if update.reset else state.sections.get(update.section_id, SectionLesson())
    done = list(sec.done)
    for step in update.done:
        if step not in done:
            done.append(step)
    sec = SectionLesson(done=done, at=update.at if update.at is not None else sec.at, updated_at=now)
    return state.model_copy(update={"sections": {**state.sections, update.section_id: sec}})
