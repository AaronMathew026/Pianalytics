"""One live take: note events in, aligner verdicts out, as plain messages. No I/O and no clock of its own.

The WebSocket handler owns the transport; this class owns the take timeline. Time zero of the take is
``t0`` (a perf_counter value); the first expected note comes ``passage.lead_in`` seconds later.
"""
from __future__ import annotations

from .aligner import Aligner
from .inputs import NoteEvent
from .score import Score
from .simulate import PlayedNote
from .takes import Passage, take_record

TAIL = 0.6  # seconds after the last bar before a take ends on its own


class LiveSession:
    def __init__(self, score: Score, passage: Passage):
        self.score = score
        self.passage = passage
        self.expected = passage.expected(score)
        self.aligner = Aligner(self.expected)
        self.t0: float | None = None
        self.end_time = passage.end_time(score) + TAIL
        self._played: list[list] = []  # [pitch, on, off, velocity] in note-on order (the order fed to the aligner)
        self._open: dict[int, int] = {}  # pitch -> index in _played of the still-held note
        self.finished = False
        self.latencies_ms: list[float] = []

    def start(self, t0: float) -> dict:
        self.t0 = t0
        return {"type": "started", "passage": self.passage.to_dict(self.score), "end_time": self.end_time,
                "expected": len(self.expected)}

    def take_time(self, perf: float) -> float:
        return perf - self.t0

    def on_event(self, ev: NoteEvent) -> list[dict]:
        if self.t0 is None or self.finished:
            return []
        t = ev.t - self.t0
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
        if self.t0 is None or self.finished:
            return []
        t = perf - self.t0
        return [self._judgement_msg(j) for j in self.aligner.advance(t)]

    def due(self, perf: float) -> bool:
        return self.t0 is not None and perf - self.t0 >= self.end_time

    def finish(self, perf: float) -> dict:
        """End the take: remaining notes become misses; returns the take record (played, judgements, summary)."""
        self.finished = True
        t_end = perf - self.t0 if self.t0 is not None else 0.0
        self.aligner.finish()
        played = [PlayedNote(p, on, off if off is not None else max(on + 0.05, t_end), vel) for p, on, off, vel in self._played]
        return take_record(self.score, self.passage, self.expected, self.aligner, played)

    def _judgement_msg(self, j, ev: NoteEvent | None = None) -> dict:
        msg = {"type": "judgement", **j.to_dict()}
        if ev is not None:
            msg["wall_ms"] = round(ev.wall_ms, 3)  # when the note reached the app, for end-to-end latency
            msg["velocity"] = ev.velocity
        return msg
