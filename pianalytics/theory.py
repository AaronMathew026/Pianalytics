"""Music-theory helpers.

Reused from Pianalytics v1 (``MIDI_reader.py``): the note-name table, ``midi_note_to_name`` and the
root-position triad dictionary used by chord practice. New in v2: key estimation for MIDI files that
carry no key-signature meta event.
"""
from __future__ import annotations

from collections.abc import Iterable

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]


def midi_note_to_name(note: int | None, octave: bool = False) -> str:
    """Name of a MIDI note number ("C", or "C4" with ``octave``). Returns "" for invalid input (v1 behaviour)."""
    if note is None:
        return ""
    try:
        n = int(note)
    except (TypeError, ValueError):
        return ""
    if not 0 <= n <= 127:
        return ""
    name = NOTE_NAMES[n % 12]
    return f"{name}{n // 12 - 1}" if octave else name


# Root-position triads around middle C, exactly as v1 used them for chord practice.
CHORDS: dict[tuple[int, ...], str] = {
    (69, 73, 76): "A Major", (69, 72, 76): "A Minor",
    (71, 75, 78): "B Major", (71, 74, 78): "B Minor",
    (60, 64, 67): "C Major", (60, 63, 67): "C Minor",
    (62, 66, 69): "D Major", (62, 65, 69): "D Minor",
    (64, 68, 71): "E Major", (64, 67, 71): "E Minor",
    (65, 69, 72): "F Major", (65, 68, 72): "F Minor",
    (67, 71, 74): "G Major", (67, 70, 74): "G Minor",
    (68, 72, 75): "Ab Major", (68, 71, 75): "Ab Minor",
    (70, 74, 77): "Bb Major", (70, 73, 77): "Bb Minor",
    (61, 65, 68): "Db Major", (61, 64, 68): "Db Minor",
    (63, 67, 70): "Eb Major", (63, 66, 70): "Eb Minor",
    (66, 70, 73): "Gb Major", (66, 69, 73): "Gb Minor",
}


def identify_chord(pitches: Iterable[int]) -> str | None:
    """v1 ``check_chord``: name the exact root-position triad being held, if any."""
    key = tuple(sorted(set(pitches)))
    return CHORDS.get(key)


# Krumhansl-Kessler key profiles (major, minor), index 0 = tonic.
_MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
_MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

# Spelling per tonic: flats for the keys conventionally written with flats.
_MAJOR_TONICS = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
_MINOR_TONICS = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"]


def _correlation(a: list[float], b: list[float]) -> float:
    n = len(a)
    ma, mb = sum(a) / n, sum(b) / n
    num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    da = sum((x - ma) ** 2 for x in a) ** 0.5
    db = sum((y - mb) ** 2 for y in b) ** 0.5
    return num / (da * db) if da and db else 0.0


def estimate_key(weighted_pitches: Iterable[tuple[int, float]]) -> str:
    """Estimate the key from (pitch, weight) pairs, weight usually the note duration.

    Returns names like "C major" or "F# minor". Krumhansl-Schmuckler correlation; with no notes, "C major".
    """
    hist = [0.0] * 12
    for pitch, weight in weighted_pitches:
        hist[pitch % 12] += weight
    if not any(hist):
        return "C major"
    best = ("C major", -2.0)
    for tonic in range(12):
        rotated = hist[tonic:] + hist[:tonic]
        for profile, names, mode in ((_MAJOR_PROFILE, _MAJOR_TONICS, "major"), (_MINOR_PROFILE, _MINOR_TONICS, "minor")):
            r = _correlation(rotated, profile)
            if r > best[1]:
                best = (f"{names[tonic]} {mode}", r)
    return best[0]


# mido key-signature names ("C", "Am", "F#m", "Bb") to our "<tonic> <mode>" form.
def key_from_mido(key: str) -> str:
    if key.endswith("m"):
        return f"{key[:-1]} minor"
    return f"{key} major"
