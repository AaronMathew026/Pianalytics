"""How far a Full AI course has got, for the course page's AI plan tab and the Library cards.

A course is two model runs (Plan, then Generate). While a run streams its answer (see
:func:`pianalytics.claude_worker.run_claude`), :class:`StepProgress` reads the partial JSON as it grows and
counts the sections written so far, with their titles. :class:`CourseProgress` keeps both steps and a short
log of what happened (started, retried, failed, done) for the person to read.

Everything here is in memory: it is a view of a run in progress or just finished, not stored with the piece.
"""
from __future__ import annotations

import math
import re
import threading
import time
from datetime import datetime, timezone

# a section opens with its id ("s3"); its label is the plan's title or the guide's summary
_SECTION_ID = re.compile(r'"id"\s*:\s*"s(\d+)"')
_STRING = r'"((?:[^"\\]|\\.)*)"'
_LABELS = {"plan": re.compile(r'"title"\s*:\s*' + _STRING), "generate": re.compile(r'"summary"\s*:\s*' + _STRING)}
MAX_LOG = 40

# the share of the whole course each step stands for in the progress bar (the guide is about twice the text)
STEP_WEIGHT = {"plan": 0.35, "generate": 0.65}
# characters of answer per section, until the first section is finished and the real figure is known
# (measured with claude-haiku-5-5 on a small study: about 1.6k per plan section, 3.4k per guide section)
CHARS_PER_SECTION = {"plan": 1600, "generate": 3400}
# while the model thinks nothing arrives; the bar creeps towards this share of the step, on a time estimate
THINK_SHARE, THINK_SECONDS = 0.3, 45.0


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _unescape(s: str) -> str:
    return s.replace('\\"', '"').replace("\\n", " ").replace("\\\\", "\\")


class StepProgress:
    """One model run (one attempt of one step)."""

    def __init__(self, step: str, sections_expected: int, model: str | None, attempt: int = 1):
        self.step = step
        self.expected = max(1, sections_expected)
        self.model = model
        self.attempt = attempt
        self.started = time.monotonic()
        self.started_at = _now_iso()
        self.phase = "waiting"  # waiting -> thinking -> writing -> checking
        self.chars = 0
        self._think_started: float | None = None
        self._think_part = 0.0  # the share of the bar reached when writing began
        self._buf = ""  # the answer so far
        self._ids_from = 0  # where the next search for a section id starts
        self._labels_from = 0
        self.sections: list[dict] = []  # {"id": "s1", "label": str | None}

    def feed(self, kind: str, text: str) -> None:
        if kind in ("start", "thinking") and self.phase == "waiting":
            self.phase = "thinking"
            self._think_started = time.monotonic()
        elif kind == "text":
            if self.phase != "writing":
                self._think_part = self._thinking_fraction()
            self.phase = "writing"
            self.chars += len(text)
            self._buf += text
            self._read_sections()
        elif kind == "result":
            self.phase = "checking"

    def _read_sections(self) -> None:
        """New section ids and labels since the last look. A match needs its closing quote, so a key split across
        two pieces is found once the second arrives; each search resumes after the last match."""
        for m in _SECTION_ID.finditer(self._buf, self._ids_from):
            self._ids_from = m.end()
            sid = f"s{m.group(1)}"
            if not any(s["id"] == sid for s in self.sections):
                self.sections.append({"id": sid, "label": None, "_pos": m.start()})
        label = _LABELS.get(self.step)
        if label is None:
            return
        for m in label.finditer(self._buf, self._labels_from):
            owner = next((s for s in reversed(self.sections) if s["_pos"] < m.start()), None)
            if owner is None:  # the label came before its id: wait for the id
                break
            self._labels_from = m.end()
            if owner["label"] is None:
                owner["label"] = _unescape(m.group(1))[:120]

    def _thinking_fraction(self) -> float:
        if self._think_started is None:
            return 0.0
        return THINK_SHARE * (1 - math.exp(-(time.monotonic() - self._think_started) / THINK_SECONDS))

    def fraction(self) -> float:
        """0..1 for this step: a time estimate while thinking, then the answer's length against the length
        expected for the sections (learnt from the first finished section); below 1 until it is checked."""
        if self.phase == "waiting":
            return 0.0
        if self.phase == "thinking":
            return self._thinking_fraction()
        if self.phase == "checking":
            return 0.97
        n = len(self.sections)
        per = self.sections[-1]["_pos"] / (n - 1) if n >= 2 else CHARS_PER_SECTION.get(self.step, 2000)
        written = min(1.0, self.chars / (max(self.expected, n) * max(per, 1)))
        return min(0.95, self._think_part + (1 - self._think_part) * written)

    def snapshot(self) -> dict:
        return {"step": self.step, "attempt": self.attempt, "model": self.model, "phase": self.phase,
                "started_at": self.started_at, "elapsed_s": round(time.monotonic() - self.started, 1),
                "chars": self.chars, "sections_expected": self.expected,
                "sections": [{"id": x["id"], "label": x["label"]} for x in self.sections],
                "fraction": round(self.fraction(), 3)}


class CourseProgress:
    """Both steps of one Full AI course run, and its log. Thread-safe: the worker writes, requests read."""

    def __init__(self):
        self._lock = threading.Lock()
        self.started_at = _now_iso()
        self.started = time.monotonic()
        self.finished_at: str | None = None
        self.state = "queued"  # queued -> running -> done | failed
        self.current: StepProgress | None = None
        self.steps: dict[str, dict] = {}  # step -> {"status", "model", "elapsed_s", "cost_usd", "sections", "attempts"}
        self.log: list[dict] = []

    def note(self, text: str, tone: str = "info") -> None:
        with self._lock:
            self.log.append({"at": _now_iso(), "text": text, "tone": tone})
            del self.log[:-MAX_LOG]

    def begin(self, step: str, sections_expected: int, model: str | None, attempt: int = 1) -> StepProgress:
        with self._lock:
            self.state = "running"
            self.current = StepProgress(step, sections_expected, model, attempt)
            self.steps[step] = {"status": "running", "model": model, "elapsed_s": None, "cost_usd": None,
                                "sections": None, "attempts": attempt}
            return self.current

    def feed(self, kind: str, text: str) -> None:
        with self._lock:
            if self.current is not None:
                self.current.feed(kind, text)

    def end_step(self, step: str, status: str, *, model: str | None = None, cost_usd: float | None = None,
                 sections: int | None = None) -> None:
        with self._lock:
            info = self.steps.setdefault(step, {"attempts": 1})
            run = self.current if self.current is not None and self.current.step == step else None
            info.update(status=status, cost_usd=cost_usd, sections=sections,
                        elapsed_s=round(time.monotonic() - run.started, 1) if run else info.get("elapsed_s"))
            if model:
                info["model"] = model
            if run is not None:
                self.current = None

    def finish(self, state: str) -> None:
        with self._lock:
            self.state = state
            self.current = None
            self.finished_at = _now_iso()

    def snapshot(self) -> dict:
        with self._lock:
            cur = self.current.snapshot() if self.current else None
            steps = {k: dict(v) for k, v in self.steps.items()}
            done = sum(STEP_WEIGHT[k] for k, v in steps.items() if v.get("status") in ("done", "fallback", "failed")
                       and k in STEP_WEIGHT and (cur is None or cur["step"] != k))
            fraction = 1.0 if self.state == "done" else min(0.99, done + (STEP_WEIGHT[cur["step"]] * cur["fraction"] if cur else 0))
            return {"state": self.state, "started_at": self.started_at, "finished_at": self.finished_at,
                    "elapsed_s": round(time.monotonic() - self.started, 1), "fraction": round(fraction, 3),
                    "current": cur, "steps": steps, "log": list(self.log)}
