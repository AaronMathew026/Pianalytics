"""Takes: one attempt at a passage, stored as the played notes plus the aligner's judgements.

The take timeline starts at 0 when the take starts; score note n is expected at
``lead_in + (n.start - start) * 100 / tempo_percent``. The visualiser applies the same mapping, so a
take file plus the score is all the replay mode needs.
"""
from __future__ import annotations

from dataclasses import dataclass

from .aligner import Aligner, ExpectedNote, Verdict, expected_from_notes, summarize
from .score import Score
from .simulate import PlayedNote


@dataclass(frozen=True, slots=True)
class TimedNote:
    """An expected note with its duration, in the take timeline (input for the simulator)."""
    id: int
    pitch: int
    time: float
    duration: float
    hand: str
    bar: int


@dataclass(frozen=True)
class Passage:
    first_bar: int
    last_bar: int
    tempo_percent: float = 100.0
    lead_in: float = 2.0
    hands: str = "both"  # "L", "R" or "both"

    def score_notes(self, score: Score):
        notes = score.notes_in_bars(self.first_bar, self.last_bar)
        if self.hands in ("L", "R"):
            notes = [n for n in notes if n.hand == self.hands]
        return notes

    def start(self, score: Score) -> float:
        return score.bar(self.first_bar).start

    def expected(self, score: Score) -> list[ExpectedNote]:
        return expected_from_notes(self.score_notes(score), self.start(score), self.tempo_percent, self.lead_in)

    def timed_notes(self, score: Score) -> list[TimedNote]:
        scale = 100.0 / self.tempo_percent
        start = self.start(score)
        return [TimedNote(n.id, n.pitch, self.lead_in + (n.start - start) * scale, n.duration * scale, n.hand, n.bar)
                for n in self.score_notes(score)]

    def end_time(self, score: Score) -> float:
        return self.lead_in + (score.bar(self.last_bar).end - self.start(score)) * 100.0 / self.tempo_percent

    def take_bpm(self, score: Score) -> float:
        return score.bar(self.first_bar).bpm * self.tempo_percent / 100.0

    def beat_seconds(self, score: Score) -> float:
        return score.bar(self.first_bar).beat_seconds * 100.0 / self.tempo_percent

    def to_dict(self, score: Score) -> dict:
        return {"first_bar": self.first_bar, "last_bar": self.last_bar, "tempo_percent": self.tempo_percent,
                "lead_in": self.lead_in, "hands": self.hands, "start": self.start(score),
                "end_time": self.end_time(score), "take_bpm": self.take_bpm(score)}


def align_performance(score: Score, passage: Passage, played: list[PlayedNote]) -> dict:
    """Run a whole recorded performance through the aligner, in time order, as the live loop would."""
    expected = passage.expected(score)
    aligner = Aligner(expected)
    played = sorted(played, key=lambda p: p.on)
    for p in played:
        aligner.note_on(p.pitch, p.on)
    aligner.finish()
    return take_record(score, passage, expected, aligner, played)


def take_record(score: Score, passage: Passage, expected: list[ExpectedNote], aligner: Aligner, played: list[PlayedNote]) -> dict:
    """``played`` must be in the order the note-ons were fed to the aligner: each note-on produced exactly
    one non-miss judgement, in order, which is attached to the played note for the replay view."""
    summary = summarize(expected, aligner.judgements, take_bpm=passage.take_bpm(score), beat_seconds=passage.beat_seconds(score))
    verdicts = [j for j in aligner.judgements if j.verdict is not Verdict.MISS]
    if len(verdicts) != len(played):
        raise ValueError("played notes and judgements are out of step")
    return {
        "passage": passage.to_dict(score),
        "played": [p.to_dict() | {"verdict": j.verdict.value, "hand": j.hand, "expected_id": j.expected_id, "bar": j.bar}
                   for p, j in zip(played, verdicts)],
        "judgements": [j.to_dict() for j in aligner.judgements],
        "summary": summary.to_dict(),
    }
