"""User settings: model routing per role, audio, MIDI device, updates, theme and strictness.

Stored by :class:`pianalytics.store.Store` (one JSON value per section). Every model role starts **off**:
a fresh install never spends money on model runs until the user switches a role on in Settings, and the
rule-based fallback does the job meanwhile.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

ROLES = ("planner", "generator", "coach", "recap")
ROLE_PURPOSE = {
    "planner": "Step 1 of a course: section boundaries, teaching order, drill outlines, tempo ladder (plan.json).",
    "generator": "Step 2 of a course: the full guide written from the plan (guide.json).",
    "coach": "Rephrases the rule-based coach's diagnosis and drill after a take.",
    "recap": "Writes the weekly recap from the week's numbers.",
}
# Model names are passed to the CLI as one argument (never through a shell); this keeps them to the
# characters real model identifiers use.
MODEL_NAME_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,99}$|^$"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RoleRouting(_Strict):
    enabled: bool = False
    model: str = Field("", pattern=MODEL_NAME_PATTERN, description="Empty: the CLI's default model.")
    fallback: bool = Field(True, description="Use the rule-based result when the model run fails.")


class ModelRouting(_Strict):
    planner: RoleRouting = RoleRouting()
    generator: RoleRouting = RoleRouting()
    coach: RoleRouting = RoleRouting()
    recap: RoleRouting = RoleRouting()


class AudioSettings(_Strict):
    volume: float = Field(0.8, ge=0.0, le=1.0)
    reverb: float = Field(0.2, ge=0.0, le=1.0)
    play_target: bool = Field(True, description="Sound the piece in Watch, demos and replays.")
    play_input: bool = Field(False, description="Sound your own notes (for the virtual keyboard or a silent piano).")


class MidiSettings(_Strict):
    input_port: str | None = Field(None, max_length=200, description="None: the first input port found.")
    default_source: Literal["virtual", "simulator", "midi"] = "virtual"


class UpdateSettings(_Strict):
    auto: bool = Field(True, description="Download new versions in the background and install them when the app closes (Windows).")


StrictnessPreset = Literal["gentle", "standard", "strict"]

# good / outer timing windows (ms) and the mastery gate. "standard" is the design note's numbers.
STRICTNESS: dict[str, dict[str, float]] = {
    "gentle": {"good_ms": 80, "outer_ms": 150, "note_accuracy": 0.90, "tempo_tolerance": 0.10, "timing_tolerance": 0.12},
    "standard": {"good_ms": 60, "outer_ms": 120, "note_accuracy": 0.95, "tempo_tolerance": 0.08, "timing_tolerance": 0.08},
    "strict": {"good_ms": 45, "outer_ms": 100, "note_accuracy": 0.97, "tempo_tolerance": 0.05, "timing_tolerance": 0.06},
}


class Settings(_Strict):
    routing: ModelRouting = ModelRouting()
    audio: AudioSettings = AudioSettings()
    midi: MidiSettings = MidiSettings()
    updates: UpdateSettings = UpdateSettings()
    theme: Literal["dark", "light"] = "dark"
    strictness: StrictnessPreset = "standard"

    def thresholds(self) -> dict[str, float]:
        return dict(STRICTNESS[self.strictness])


SECTIONS = tuple(Settings.model_fields)
