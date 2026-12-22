"""User settings: model routing per role, audio, MIDI, look, the falling notes, practice, updates and strictness.

Stored by :class:`pianalytics.store.Store` (one JSON value per section). Every model role starts **off**:
a fresh install never spends money on model runs until the user switches a role on in Settings, and the
rule-based fallback does the job meanwhile.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from .pictures import Art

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
    play_input: bool = Field(False, description="No longer used (see MidiSettings.muted); devices on 3.0 still send it.")


class MidiSettings(_Strict):
    input_port: str | None = Field(None, max_length=200, description="None: the first input port found.")
    default_source: Literal["virtual", "simulator", "midi"] = "virtual"
    latency_ms: float = Field(0.0, ge=0.0, le=250.0, description="The setup's delay, measured by the calibration.")
    min_velocity: int = Field(1, ge=1, le=40, description="Softer touches are ignored.")
    debounce_ms: float = Field(30.0, ge=0.0, le=80.0, description="A second strike of a key this soon is key bounce.")
    follow: bool = Field(True, description="Matching drifts with the player and lets chords be rolled.")
    muted: bool = Field(False, description="Your own playing is not sounded by the app.")
    volume: float = Field(0.8, ge=0.0, le=1.0, description="How loud the app sounds your own playing.")
    buffer: Literal["short", "steady"] = Field("short", description="The sound buffer: the shortest delay, or no crackling on a slow computer.")


class UpdateSettings(_Strict):
    auto: bool = Field(True, description="Download new versions in the background and install them when the app closes (Windows).")


COLOUR = r"^#[0-9a-f]{6}$"


class AppearanceSettings(_Strict):
    surface: Literal["graphite", "warm", "ink", "midnight"] = "graphite"
    accent: str = Field("#d0a85c", pattern=COLOUR)
    text_size: float = Field(1.0, ge=0.85, le=1.3)
    density: Literal["comfortable", "compact"] = "comfortable"
    motion: Literal["full", "calm", "off"] = "full"
    widgets: list[Literal["plan", "goal", "week", "reviews", "recent"]] = Field(
        ["plan", "goal", "week", "reviews", "recent"], max_length=5, description="Today's panels, in order.")


class StageSettings(_Strict):
    """The falling notes and the keyboard."""
    right: str = Field("#d9a75a", pattern=COLOUR)
    left: str = Field("#6f9fd8", pattern=COLOUR)
    names: Literal["off", "letters", "solfege"] = "off"
    key_names: bool = True
    key_letters: bool = Field(True, description="The computer keyboard's letters on the keys they play.")
    shape: Literal["rounded", "square", "pill"] = "rounded"
    lookahead: float = Field(3.0, ge=1.0, le=8.0, description="Seconds of music on screen: fewer falls faster.")
    beat_lines: bool = True


class SavedTheme(_Strict):
    """A look kept under a name: colours, headings and corners."""
    name: str = Field(min_length=1, max_length=40)
    theme: Literal["dark", "light", "system"]
    surface: Literal["graphite", "warm", "ink", "midnight"]
    accent: str = Field(pattern=COLOUR)
    right: str = Field(pattern=COLOUR)
    left: str = Field(pattern=COLOUR)
    headings: Literal["serif", "sans"]
    corners: Literal["sharp", "soft", "round"]


MenuItem = Literal["library", "skills", "progress", "community"]


class LookSettings(_Strict):
    """More of the look (a section of its own, so that 3.1 devices keep syncing ``appearance`` and ``stage``)."""
    headings: Literal["serif", "sans"] = "serif"
    corners: Literal["sharp", "soft", "round"] = "soft"
    menu: list[MenuItem] = Field(["library", "skills", "progress", "community"], max_length=4, description="After Today, in order.")
    page_dim: float = Field(0.8, ge=0.6, le=0.95, description="How far a page background picture is faded.")
    page_blur: int = Field(0, ge=0, le=24)
    backdrop: Literal["plain", "cover"] = Field("plain", description="Behind the falling notes: nothing, or the piece's cover picture.")
    backdrop_dim: float = Field(0.75, ge=0.4, le=0.95)
    themes: list[SavedTheme] = Field([], max_length=12)


class LibrarySettings(_Strict):
    layout: Literal["cards", "covers", "list"] = "cards"
    art: Art = Field("notes", description="The cover of a piece that has none of its own.")
    art_colour: str | None = Field(None, pattern=COLOUR)
    show: list[Literal["details", "progress", "tags", "buttons"]] = Field(["details", "progress", "tags", "buttons"], max_length=4)


class DeviceSettings(_Strict):
    same_look: bool = Field(True, description="This device's look is shared with the account's other devices.")
    start: Literal["home", "library", "skills"] = "home"


class PracticeSettings(_Strict):
    goal: Literal["minutes", "xp"] = "minutes"
    goal_amount: int = Field(15, ge=1, le=1000)
    metronome: bool = False
    metronome_volume: float = Field(0.6, ge=0.0, le=1.0)
    count_in: int = Field(1, ge=0, le=2, description="Bars counted before the player starts.")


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
    appearance: AppearanceSettings = AppearanceSettings()
    stage: StageSettings = StageSettings()
    look: LookSettings = LookSettings()
    library: LibrarySettings = LibrarySettings()
    practice: PracticeSettings = PracticeSettings()
    device: DeviceSettings = DeviceSettings()
    theme: Literal["dark", "light", "system"] = "dark"
    strictness: StrictnessPreset = "standard"

    def thresholds(self) -> dict[str, float]:
        return dict(STRICTNESS[self.strictness])


SECTIONS = tuple(Settings.model_fields)
DEVICE_SECTIONS = ("midi", "updates", "routing", "device")  # belong to one computer: never synced
LOOK_SECTIONS = ("theme", "appearance", "stage", "look", "library")  # synced unless this device keeps its own look


def known_fields(section: str, value: dict) -> dict:
    """What this version understands of a section written by a later one."""
    fields = getattr(Settings.model_fields[section].annotation, "model_fields", None)
    return {k: v for k, v in value.items() if k in fields} if fields else value
