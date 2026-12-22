"""Score model and MIDI-file intake.

Builds on v1's ``MIDIFileInterpreter`` (mido-based, one track per hand) and fixes what it got wrong:
v1 assumed ``tracks[0]`` is the right hand and ``tracks[1]`` the left, but in most type-1 files track 0
is a conductor track with only tempo/meta events, and single-track files have both hands in one track.
Here hands are assigned from the tracks that actually contain notes, then MIDI channels, then a pitch
split with hand continuity. Bars come from the time-signature map and seconds from the tempo map.
"""
from __future__ import annotations

import bisect
import io
import os
from dataclasses import asdict, dataclass, field
from typing import BinaryIO

import mido

from .theory import estimate_key, key_from_mido

DEFAULT_TEMPO_US = 500_000  # 120 bpm, the MIDI default
DRUM_CHANNEL = 9
MIN_NOTE_TICKS = 1

# Pitch-split heuristic for single-stream files: notes at or above SPLIT go right, below go left,
# except inside the ambiguous zone where the hand whose last note is nearer takes it.
SPLIT = 60
AMBIGUOUS = range(53, 68)


@dataclass(frozen=True, slots=True)
class Note:
    id: int
    pitch: int
    start: float  # seconds from the start of the piece at the written tempo
    end: float
    velocity: int
    hand: str  # "L" or "R"
    bar: int  # 1-based bar number
    beat: float  # position inside the bar, in notated beats from 0
    start_tick: int
    end_tick: int
    track: int
    channel: int

    @property
    def duration(self) -> float:
        return self.end - self.start


@dataclass(frozen=True, slots=True)
class Bar:
    number: int  # 1-based
    start: float
    end: float
    start_tick: int
    end_tick: int
    numerator: int
    denominator: int
    bpm: float  # quarter-note tempo in effect at the bar start

    @property
    def beat_seconds(self) -> float:
        """Duration of one notated beat (quarter for x/4, eighth for x/8) at the bar's tempo."""
        return 60.0 / self.bpm * 4.0 / self.denominator


@dataclass(frozen=True, slots=True)
class TempoChange:
    tick: int
    seconds: float
    bpm: float


@dataclass
class Score:
    title: str
    ticks_per_beat: int
    notes: list[Note]
    bars: list[Bar]
    tempo_map: list[TempoChange]
    key: str
    key_source: str  # "midi" (key-signature event) or "estimated"
    hand_split: str  # "tracks", "channels" or "pitch"
    duration: float
    time_signature: str = "4/4"  # the first one
    warnings: list[str] = field(default_factory=list)

    @property
    def initial_bpm(self) -> float:
        return self.tempo_map[0].bpm if self.tempo_map else 120.0

    def bar(self, number: int) -> Bar:
        return self.bars[number - 1]

    def notes_in_bars(self, first: int, last: int) -> list[Note]:
        return [n for n in self.notes if first <= n.bar <= last]

    def to_dict(self) -> dict:
        return {
            "title": self.title,
            "ticks_per_beat": self.ticks_per_beat,
            "key": self.key,
            "key_source": self.key_source,
            "hand_split": self.hand_split,
            "duration": round(self.duration, 4),
            "time_signature": self.time_signature,
            "initial_bpm": round(self.initial_bpm, 3),
            "warnings": list(self.warnings),
            "tempo_map": [asdict(t) for t in self.tempo_map],
            "bars": [asdict(b) for b in self.bars],
            "notes": [asdict(n) for n in self.notes],
        }

    @classmethod
    def from_dict(cls, d: dict) -> "Score":
        return cls(
            title=d["title"],
            ticks_per_beat=d["ticks_per_beat"],
            notes=[Note(**n) for n in d["notes"]],
            bars=[Bar(**b) for b in d["bars"]],
            tempo_map=[TempoChange(**t) for t in d["tempo_map"]],
            key=d["key"],
            key_source=d["key_source"],
            hand_split=d["hand_split"],
            duration=d["duration"],
            time_signature=d.get("time_signature", "4/4"),
            warnings=list(d.get("warnings", [])),
        )


class MidiParseError(ValueError):
    pass


@dataclass
class _RawNote:
    pitch: int
    velocity: int
    start_tick: int
    end_tick: int
    track: int
    channel: int


def parse_midi(source: str | os.PathLike | bytes | BinaryIO, title: str | None = None) -> Score:
    """Parse a standard MIDI file into a :class:`Score`."""
    try:
        if isinstance(source, (bytes, bytearray)):
            mf = mido.MidiFile(file=io.BytesIO(source))
        elif hasattr(source, "read"):
            mf = mido.MidiFile(file=source)
        else:
            mf = mido.MidiFile(os.fspath(source))
            title = title or os.path.splitext(os.path.basename(os.fspath(source)))[0]
    except (OSError, EOFError, ValueError, KeyError, IndexError) as exc:
        raise MidiParseError(f"not a readable MIDI file: {exc}".rstrip(": ")) from exc
    if mf.type == 2:
        raise MidiParseError("MIDI type 2 (independent sequences) is not supported")
    tpb = mf.ticks_per_beat
    if tpb <= 0:
        raise MidiParseError("SMPTE time division is not supported")

    warnings: list[str] = []
    tempos: list[tuple[int, int]] = []
    time_sigs: list[tuple[int, int, int]] = []
    key_sig: str | None = None
    track_name: str | None = None
    raw: list[_RawNote] = []

    for ti, track in enumerate(mf.tracks):
        tick = 0
        open_notes: dict[tuple[int, int], list[tuple[int, int]]] = {}
        for msg in track:
            tick += msg.time
            if msg.type == "set_tempo":
                tempos.append((tick, msg.tempo))
            elif msg.type == "time_signature":
                time_sigs.append((tick, msg.numerator, msg.denominator))
            elif msg.type == "key_signature" and key_sig is None:
                key_sig = msg.key
            elif msg.type == "track_name" and track_name is None and msg.name.strip():
                track_name = msg.name.strip()
            elif msg.type in ("note_on", "note_off"):
                if msg.channel == DRUM_CHANNEL:
                    continue
                k = (msg.channel, msg.note)
                if msg.type == "note_on" and msg.velocity > 0:
                    open_notes.setdefault(k, []).append((tick, msg.velocity))
                elif open_notes.get(k):
                    start, vel = open_notes[k].pop(0)  # FIFO: overlapping same-pitch notes close in order
                    raw.append(_RawNote(msg.note, vel, start, max(tick, start + MIN_NOTE_TICKS), ti, msg.channel))
        for (ch, pitch), starts in open_notes.items():
            for start, vel in starts:
                raw.append(_RawNote(pitch, vel, start, max(tick, start + MIN_NOTE_TICKS), ti, ch))
                warnings.append(f"note {pitch} at tick {start} had no note-off; closed at end of track")

    if not raw:
        raise MidiParseError("the file contains no (non-drum) notes")

    raw.sort(key=lambda n: (n.start_tick, n.pitch))
    tempo_map = _tempo_map(tempos, tpb)
    to_sec = _tick_to_seconds(tempo_map, tpb)
    last_tick = max(n.end_tick for n in raw)
    bars = _bars(time_sigs, tpb, last_tick, to_sec, tempo_map)
    hands, method = _assign_hands(raw)

    bar_starts = [b.start_tick for b in bars]
    notes: list[Note] = []
    for i, (r, hand) in enumerate(zip(raw, hands)):
        bi = bisect.bisect_right(bar_starts, r.start_tick) - 1
        bar = bars[bi]
        beat_ticks = tpb * 4 / bar.denominator
        notes.append(Note(
            id=i, pitch=r.pitch, start=to_sec(r.start_tick), end=to_sec(r.end_tick), velocity=r.velocity,
            hand=hand, bar=bar.number, beat=round((r.start_tick - bar.start_tick) / beat_ticks, 6),
            start_tick=r.start_tick, end_tick=r.end_tick, track=r.track, channel=r.channel,
        ))

    if key_sig is not None:
        key, key_source = key_from_mido(key_sig), "midi"
    else:
        key, key_source = estimate_key((n.pitch, n.duration) for n in notes), "estimated"

    first_ts = bars[0]
    return Score(
        title=title or track_name or "Untitled",
        ticks_per_beat=tpb,
        notes=notes,
        bars=bars,
        tempo_map=tempo_map,
        key=key,
        key_source=key_source,
        hand_split=method,
        duration=bars[-1].end,
        time_signature=f"{first_ts.numerator}/{first_ts.denominator}",
        warnings=warnings,
    )


def _tempo_map(tempos: list[tuple[int, int]], tpb: int) -> list[TempoChange]:
    tempos = sorted(tempos)
    if not tempos or tempos[0][0] != 0:
        tempos.insert(0, (0, DEFAULT_TEMPO_US))
    dedup: list[tuple[int, int]] = []
    for tick, us in tempos:
        if dedup and dedup[-1][0] == tick:
            dedup[-1] = (tick, us)  # last tempo at a tick wins
        else:
            dedup.append((tick, us))
    out: list[TempoChange] = []
    seconds = 0.0
    prev_tick, prev_us = 0, dedup[0][1]
    for tick, us in dedup:
        seconds += (tick - prev_tick) * prev_us / 1e6 / tpb
        out.append(TempoChange(tick=tick, seconds=seconds, bpm=60e6 / us))
        prev_tick, prev_us = tick, us
    return out


def _tick_to_seconds(tempo_map: list[TempoChange], tpb: int):
    ticks = [t.tick for t in tempo_map]

    def to_sec(tick: int) -> float:
        i = bisect.bisect_right(ticks, tick) - 1
        t = tempo_map[i]
        return t.seconds + (tick - t.tick) * (60.0 / t.bpm) / tpb

    return to_sec


def _bars(time_sigs, tpb, last_tick, to_sec, tempo_map) -> list[Bar]:
    sigs = sorted(time_sigs) or [(0, 4, 4)]
    if sigs[0][0] != 0:
        sigs.insert(0, (0, 4, 4))
    tempo_ticks = [t.tick for t in tempo_map]
    bars: list[Bar] = []
    tick, si = 0, 0
    num, den = sigs[0][1], sigs[0][2]
    while tick < last_tick or not bars:
        # A time-signature change takes effect at the first bar line at or after its tick.
        while si + 1 < len(sigs) and sigs[si + 1][0] <= tick:
            si += 1
            num, den = sigs[si][1], sigs[si][2]
        length = int(round(num * tpb * 4 / den))
        end = tick + length
        bpm = tempo_map[bisect.bisect_right(tempo_ticks, tick) - 1].bpm
        bars.append(Bar(len(bars) + 1, to_sec(tick), to_sec(end), tick, end, num, den, bpm))
        tick = end
    return bars


def _assign_hands(raw: list[_RawNote]) -> tuple[list[str], str]:
    def split_by(attr: str) -> list[str] | None:
        groups: dict[int, list[int]] = {}
        for n in raw:
            groups.setdefault(getattr(n, attr), []).append(n.pitch)
        if len(groups) < 2:
            return None
        means = {g: sum(p) / len(p) for g, p in groups.items()}
        if len(groups) == 2:
            hi = max(means, key=means.get)
            return ["R" if getattr(n, attr) == hi else "L" for n in raw]
        overall = sum(n.pitch for n in raw) / len(raw)
        return ["R" if means[getattr(n, attr)] >= overall else "L" for n in raw]

    by_track = split_by("track")
    if by_track:
        return by_track, "tracks"
    by_channel = split_by("channel")
    if by_channel:
        return by_channel, "channels"

    hands: list[str] = []
    last = {"L": 48, "R": 72}
    for n in raw:
        if n.pitch in AMBIGUOUS:
            hand = "R" if abs(n.pitch - last["R"]) <= abs(n.pitch - last["L"]) else "L"
        else:
            hand = "R" if n.pitch >= SPLIT else "L"
        last[hand] = n.pitch
        hands.append(hand)
    return hands, "pitch"
