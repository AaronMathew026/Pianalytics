"""One live take: note events in, aligner verdicts out, as plain messages. No I/O and no clock of its own.

The WebSocket handler owns the transport; this class owns the take timeline. Time zero of the take is
``t0`` (a perf_counter value); the first expected note comes ``passage.lead_in`` seconds later.
"""
from __future__ import annotations

from .aligner import Aligner, AlignerConfig
from .inputs import NoteEvent
from .score import Score
from .simulate import PlayedNote
from .takes import Passage, take_record

TAIL = 0.6  # seconds after the last bar before a take ends on its own
RESUME_PREROLL = 1.0  # after a pause the take resumes this many seconds earlier, so the music runs back in


class LiveSession:
    def __init__(self, score: Score, passage: Passage, config: AlignerConfig | None = None, delay: float = 0.0):
        """``delay``: how long (s) after it was played a note may still arrive here, already stamped with the
        time it was played. Misses, and the end of the take, wait that long."""
        self.delay = delay
        self.score = score
        self.passage = passage
        self.expected = passage.expected(score)
        self.aligner = Aligner(self.expected, config)
        self.t0: float | None = None
        self.end_time = passage.end_time(score) + TAIL
        self.pedal: list[tuple[float, bool]] = []  # sustain pedal moves, kept with the take (not scored)
        self._played: list[list] = []  # [pitch, on, off, velocity] in note-on order (the order fed to the aligner)
        self._open: dict[int, int] = {}  # pitch -> index in _played of the still-held note
        self.finished = False
        self.latencies_ms: list[float] = []
        self.paused_at: float | None = None  # perf_counter value while paused
        self.was_paused = False  # a paused run is practice: it never counts for the tempo ladder or mastery

    def start(self, t0: float) -> dict:
        self.t0 = t0
        return {"type": "started", "passage": self.passage.to_dict(self.score), "end_time": self.end_time,
                "expected": len(self.expected)}

    def take_time(self, perf: float) -> float:
        return perf - self.t0

    @property
    def paused(self) -> bool:
        return self.paused_at is not None

    def pause(self, perf: float) -> dict | None:
        """Stop the take's clock. Notes played while paused are ignored."""
        if self.t0 is None or self.finished or self.paused:
            return None
        self.paused_at = perf
        self.was_paused = True
        return {"type": "paused", "time": round(perf - self.t0, 6)}

    def resume(self, perf: float) -> dict | None:
        """Start the clock again, ``RESUME_PREROLL`` seconds before where it stopped (never before zero)."""
        if self.t0 is None or self.finished or not self.paused:
            return None
        stopped = self.paused_at - self.t0
        at = max(0.0, stopped - RESUME_PREROLL)
        self.t0 = perf - at
        self.paused_at = None
        return {"type": "resumed", "time": round(at, 6)}

    def on_event(self, ev: NoteEvent) -> list[dict]:
        if self.t0 is None or self.finished or self.paused:
            return []
        t = ev.t - self.t0
        if ev.kind == "pedal":
            down = ev.velocity > 0
            self.pedal.append((round(t, 4), down))
            return [{"type": "pedal", "down": down, "time": round(t, 6)}]
        if ev.kind == "on":
            if ev.pitch in self._open:  # re-strike without a note-off: close the previous one
                self._played[self._open[ev.pitch]][2] = t
            self._open[ev.pitch] = len(self._played)
            self._played.append([ev.pitch, t, None, ev.velocity])
            return [self._judgement_msg(j, ev) for j in self.aligner.note_on(ev.pitch, t)]
        idx = self._open.pop(ev.pitch, None)
        if idx is not None:
            self._played[idx][2] = t
        return [{"type": "note_off", "pitch": ev.pitch, "time": round(t, 6)}]

    def tick(self, perf: float) -> list[dict]:
        """Called every few milliseconds: declares misses whose window closed."""
        if self.t0 is None or self.finished or self.paused:
            return []
        t = perf - self.t0 - self.delay
        return [self._judgement_msg(j) for j in self.aligner.advance(t)]

    def due(self, perf: float) -> bool:
        return self.t0 is not None and not self.paused and perf - self.t0 - self.delay >= self.end_time

    def finish(self, perf: float) -> dict:
        """End the take; returns the take record (played, judgements, summary). Notes left over are misses, unless the
        player stopped before reaching them: then the take is only the part that was played (``stopped_early``)."""
        self.finished = True
        if self.paused:
            perf = self.paused_at
        t_end = perf - self.t0 if self.t0 is not None else 0.0
        expected = self.expected
        early = bool(expected) and t_end < max(e.time for e in expected)
        if early:
            self.aligner.advance(t_end - self.delay)
            reached = {j.expected_id for j in self.aligner.judgements}
            expected = [e for e in expected if e.id in reached]
        else:
            self.aligner.finish()
        played = [PlayedNote(p, on, off if off is not None else max(on + 0.05, t_end), vel) for p, on, off, vel in self._played]
        record = take_record(self.score, self.passage, expected, self.aligner, played)
        record["stopped_early"] = early
        record["summary"]["stopped_early"] = early
        record["seconds"] = round(max(0.0, min(t_end, self.end_time - TAIL) - self.passage.lead_in), 1)
        return record | {"pedal": self.pedal} if self.pedal else record

    def _judgement_msg(self, j, ev: NoteEvent | None = None) -> dict:
        msg = {"type": "judgement", **j.to_dict()}
        if ev is not None:
            msg["wall_ms"] = round(ev.wall_ms, 3)  # when the note reached the app, for end-to-end latency
            msg["velocity"] = ev.velocity
        return msg
