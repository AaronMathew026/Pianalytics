"""Lesson progress: the teaching mode of each section, and where the learner is in each section's steps.

The teaching mode (Guided, Mini-sections, Whole section or Notes only, plus mini-section size, hands and tempo)
is chosen per section inside Learn, not on upload: a hard section can be taken note by note while an easy one
goes straight to the tempo ladder. The piece keeps the last mode chosen only to offer it first for the next
section. The steps themselves (intro, each mini-section note by note and then in time, the whole section, done)
are built by the web app from the guide and the section's mode; the server only keeps which steps are done and
where the learner stopped, so a lesson carries on from the same step on the next visit. Step ids name what
the step plays, not its position, so changing the path or the mini-section size keeps whatever still applies:

    intro | done | notes:<first>-<last>:<L|R|both> | time:<first>-<last>
"""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

STEP_ID = r"^(intro|done|notes:\d{1,4}-\d{1,4}:(L|R|both)|time:\d{1,4}-\d{1,4})$"
StepId = Annotated[str, Field(pattern=STEP_ID, max_length=24)]
SECTION_ID = r"^s\d{1,3}$"
SectionId = Annotated[str, Field(pattern=SECTION_ID)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LessonPrefs(_Strict):
    # guided: note by note, then each mini-section in time, then the whole section
    # chunks: each mini-section in time, then the whole section
    # section: the whole section on the tempo ladder
    # notes: note by note through each mini-section, then the whole section note by note; no timing
    path: Literal["guided", "chunks", "section", "notes"] = "guided"
    chunk_bars: Literal[0, 1, 2, 4] = Field(0, description="0: the course's own mini-sections")
    hands: Literal["together", "separate"] = Field("separate", description="separate: right, left, then both, note by note")
    tempo: Literal[50, 70, 100] = Field(50, description="tempo-ladder rung for the mini-sections played in time")


class SectionLesson(_Strict):
    mode: LessonPrefs | None = None  # None until the learner has chosen how to learn this section
    done: list[StepId] = Field(default_factory=list, max_length=300)
    at: StepId | None = None
    updated_at: str | None = None
    # ticked as already complete: when, and the section's mastery state before, so the tick can be undone
    known_on: str | None = None
    known_before: dict | None = None


class LessonState(_Strict):
    last_mode: LessonPrefs | None = None  # the mode chosen most recently in any section: offered first for the next
    sections: dict[SectionId, SectionLesson] = Field(default_factory=dict)


def load_state(raw: dict | None) -> LessonState:
    """A stored state, migrating the old shape (one ``prefs`` for the whole piece) to per-section modes:
    sections already started keep the mode they were being learnt in. Unreadable states start afresh."""
    if not raw:
        return LessonState()
    raw = dict(raw)
    if "prefs" in raw:
        old = raw.pop("prefs")
        raw.setdefault("last_mode", old)
        if old is not None:
            raw["sections"] = {sid: {"mode": old, **sec} for sid, sec in (raw.get("sections") or {}).items()}
    try:
        return LessonState.model_validate(raw)
    except ValueError:
        return LessonState()


class ProgressUpdate(_Strict):
    section_id: SectionId
    at: StepId | None = None
    done: list[StepId] = Field(default_factory=list, max_length=50)
    reset: bool = False  # start the section's lesson again


def apply_progress(state: LessonState, update: ProgressUpdate, now: str) -> LessonState:
    old = state.sections.get(update.section_id, SectionLesson())
    # starting again keeps the section's mode, and its tick if it was ticked as already complete
    sec = SectionLesson(mode=old.mode, known_on=old.known_on, known_before=old.known_before) if update.reset else old
    done = list(sec.done)
    for step in update.done:
        if step not in done:
            done.append(step)
    sec = sec.model_copy(update={"done": done, "at": update.at if update.at is not None else sec.at, "updated_at": now})
    return state.model_copy(update={"sections": {**state.sections, update.section_id: sec}})


def set_section_mode(state: LessonState, section_id: str, mode: LessonPrefs, now: str) -> LessonState:
    """Choose how one section is taught; the steps already done that still apply stay done."""
    old = state.sections.get(section_id, SectionLesson())
    sec = old.model_copy(update={"mode": mode, "updated_at": now})
    return state.model_copy(update={"sections": {**state.sections, section_id: sec}, "last_mode": mode})
