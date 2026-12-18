"""Generate MIDI files for tests and demos (no hardware, no copyrighted material).

``build_midi`` writes arbitrary notes; ``generate_test_piece`` writes a long two-hand practice piece
with phrase structure (8-bar phrases ending on a held note), fast right-hand runs, left-hand jumps
and a triplet-against-eighths passage, so the analyser and the visualiser have realistic material.
"""
from __future__ import annotations

import io
import random
from dataclasses import dataclass

import mido


@dataclass(frozen=True)
class GenNote:
    pitch: int
    start: float  # in quarter-note beats
    dur: float  # in quarter-note beats
    hand: str = "R"
    velocity: int = 80


def build_midi(
    notes: list[GenNote],
    bpm: float = 120.0,
    time_signature: tuple[int, int] = (4, 4),
    layout: str = "tracks",
    key: str | None = None,
    tempo_changes: list[tuple[float, float]] | None = None,
    ticks_per_beat: int = 480,
    title: str = "Test piece",
) -> bytes:
    """Return the bytes of a MIDI file.

    layout: "tracks" (type 1: conductor track + RH track + LH track), "channels" (one track, RH on
    channel 0 and LH on channel 1) or "single" (one track, one channel: hands must be inferred by pitch).
    tempo_changes: extra (beat, bpm) pairs after the initial tempo.
    """
    tpb = ticks_per_beat
    meta = [
        (0, mido.MetaMessage("track_name", name=title)),
        (0, mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(bpm))),
        (0, mido.MetaMessage("time_signature", numerator=time_signature[0], denominator=time_signature[1])),
    ]
    if key:
        meta.append((0, mido.MetaMessage("key_signature", key=key)))
    for beat, tbpm in tempo_changes or []:
        meta.append((int(round(beat * tpb)), mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(tbpm))))

    def events(ns: list[GenNote], channel_of) -> list[tuple[int, mido.Message]]:
        out = []
        for n in ns:
            ch = channel_of(n)
            on = int(round(n.start * tpb))
            off = int(round((n.start + n.dur) * tpb))
            out.append((on, mido.Message("note_on", note=n.pitch, velocity=n.velocity, channel=ch)))
            out.append((off, mido.Message("note_off", note=n.pitch, velocity=0, channel=ch)))
        return out

    def to_track(evts: list[tuple[int, mido.Message]]) -> mido.MidiTrack:
        # note_off before note_on at the same tick, so repeated notes re-strike cleanly
        evts.sort(key=lambda e: (e[0], 0 if e[1].type == "note_off" or e[1].is_meta else 1))
        track = mido.MidiTrack()
        last = 0
        for tick, msg in evts:
            track.append(msg.copy(time=tick - last))
            last = tick
        track.append(mido.MetaMessage("end_of_track", time=0))
        return track

    mf = mido.MidiFile(type=1 if layout == "tracks" else 0, ticks_per_beat=tpb)
    if layout == "tracks":
        mf.tracks.append(to_track(list(meta)))
        mf.tracks.append(to_track(events([n for n in notes if n.hand == "R"], lambda n: 0)))
        mf.tracks.append(to_track(events([n for n in notes if n.hand == "L"], lambda n: 0)))
    elif layout == "channels":
        mf.tracks.append(to_track(list(meta) + events(notes, lambda n: 0 if n.hand == "R" else 1)))
    elif layout == "single":
        mf.tracks.append(to_track(list(meta) + events(notes, lambda n: 0)))
    else:
        raise ValueError(f"unknown layout {layout!r}")
    buf = io.BytesIO()
    mf.save(file=buf)
    return buf.getvalue()


# C major / A minor material for the generated piece.
_PROGRESSION = [  # (bass root, chord tones) per bar, 8-bar phrase
    (48, (60, 64, 67)), (45, (57, 60, 64)), (41, (57, 60, 65)), (43, (59, 62, 67)),
    (48, (60, 64, 67)), (41, (57, 60, 65)), (43, (59, 62, 67)), (48, (60, 64, 67)),
]
_SCALE = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84]


def generate_test_piece(minutes: float = 5.0, bpm: float = 120.0, seed: int = 7) -> tuple[bytes, list[GenNote]]:
    """A two-hand piece of about ``minutes`` length in 4/4, C major.

    Phrases are 8 bars; the 8th bar of each phrase holds a whole note in both hands (a phrase ending).
    Phrase types rotate: lyrical quarters/eighths, sixteenth runs, left-hand octave jumps, and
    right-hand triplets against left-hand eighths (polyrhythm).
    """
    rng = random.Random(seed)
    bars = int(round(minutes * bpm / 4))
    bars = -(-bars // 8) * 8  # round up to whole 8-bar phrases
    notes: list[GenNote] = []
    for bar in range(bars):
        phrase, pos = divmod(bar, 8)
        kind = ("lyrical", "runs", "jumps", "triplets")[phrase % 4]
        root, chord = _PROGRESSION[pos]
        t0 = bar * 4.0
        if pos == 7:  # phrase ending: held chord in both hands
            notes += [GenNote(p + 12, t0, 4.0, "R", 70) for p in chord]
            notes.append(GenNote(root, t0, 4.0, "L", 70))
            notes.append(GenNote(root - 12, t0, 4.0, "L", 70))
            continue
        # right hand
        if kind == "lyrical":
            t = 0.0
            while t < 4.0:
                d = rng.choice((1.0, 0.5, 0.5)) if t <= 3.0 else 4.0 - t
                d = min(d, 4.0 - t)
                notes.append(GenNote(rng.choice([p + 12 for p in chord] + _SCALE[4:11]), t0 + t, d, "R", rng.randint(64, 90)))
                t += d
        elif kind == "runs":
            start = rng.randrange(0, 6)
            direction = 1 if bar % 2 == 0 else -1
            idx = start if direction == 1 else start + 8
            for i in range(16):
                notes.append(GenNote(_SCALE[max(0, min(len(_SCALE) - 1, idx))], t0 + i * 0.25, 0.25, "R", rng.randint(70, 95)))
                idx += direction
                if idx >= len(_SCALE) - 1 or idx <= 0:
                    direction = -direction
        else:  # jumps / triplets: right hand plays triplets in "triplets", broken chords in "jumps"
            if kind == "triplets":
                tones = [p + 12 for p in chord]
                for i in range(12):
                    notes.append(GenNote(tones[i % 3], t0 + i / 3.0, 1 / 3.0, "R", rng.randint(66, 88)))
            else:
                for i in range(8):
                    notes.append(GenNote(chord[i % 3] + 12 * (i // 4 + 1) - 12, t0 + i * 0.5, 0.5, "R", rng.randint(66, 88)))
        # left hand
        if kind == "jumps":
            for i in range(4):  # bass note then chord an octave-plus above: a stride jump
                if i % 2 == 0:
                    notes.append(GenNote(root - 12, t0 + i, 1.0, "L", 85))
                else:
                    notes += [GenNote(p - 12, t0 + i, 1.0, "L", 70) for p in chord]
        else:
            pattern = (root, root + 7, root + 12, root + 7)
            for i in range(8):
                notes.append(GenNote(pattern[i % 4], t0 + i * 0.5, 0.5, "L", rng.randint(60, 78)))
    data = build_midi(notes, bpm=bpm, key="C", title="Generated study in C (test piece)")
    return data, notes
