"""Background Claude Code runs: a Full AI course (two runs: Plan, then Generate) when the person asks for one,
and one per weekly recap wording (redone only after new practice that week).

Never in the play loop. The app writes the rule-based guide first and only replaces it if Claude returns a
guide that passes :func:`pianalytics.guide.validate_guide`; any failure (no ``claude`` binary, not logged in,
timeout, invalid output) leaves the fallback in place, so nothing ever waits on Claude.

The invocation, run from a temporary directory with no tools and no saved session::

    claude -p --output-format stream-json --verbose --include-partial-messages --json-schema '<schema>' \
        --tools "" --no-session-persistence  < prompt

``--json-schema`` makes Claude return the object in ``structured_output`` of the final ``result`` event. The
stream also carries the object as it is written (partial JSON of the StructuredOutput tool call); those pieces
go to ``on_event`` so the app can show how far the run has got (:mod:`pianalytics.progress`). From the result
only that field, the model name, the cost and the duration are read; the raw events (which carry session
metadata) are never logged or stored. Which roles run, and with which model (passed as --model), is set per role in Settings; all start off.
PIANALYTICS_CLAUDE=0 switches the integration off whatever the settings say, and PIANALYTICS_CLAUDE_BIN points
at a specific binary.
Cost: each run is billed to the logged-in Claude account; observed $0.09-$1.30 per guide for tiny test pieces
on the default model, more for long pieces.
"""
from __future__ import annotations

import copy
import json
import os
import shutil
import subprocess
import tempfile
import threading
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from .analysis import BarFeatures
from .course_plan import CoursePlan
from .guide import Guide
from .score import Score
from .theory import midi_note_to_name

PLAN_TIMEOUT_S = 600
GUIDE_TIMEOUT_S = 900
RECAP_TIMEOUT_S = 240
MAX_PROMPT_NOTES = 6000  # beyond this, bars are described by their features only


class ClaudeError(RuntimeError):
    pass


@dataclass
class ClaudeReply:
    structured: dict | None
    text: str | None
    model: str | None
    cost_usd: float | None
    duration_ms: int | None


def claude_binary() -> str | None:
    if os.environ.get("PIANALYTICS_CLAUDE", "1").strip().lower() in ("0", "false", "off", "no"):
        return None
    return os.environ.get("PIANALYTICS_CLAUDE_BIN") or shutil.which("claude")


# on_event(kind, text): kind is "start" (the model began answering), "thinking", "text" (a piece of the answer:
# partial JSON of the structured output, or plain text) or "result" (the run finished; text is empty)
EventHandler = Callable[[str, str], None]


def _stream_events(lines: Iterable[str], on_event: EventHandler | None) -> dict | None:
    """Pass the answer's pieces to ``on_event``; return the final result event (None if there was none)."""
    result = None
    for line in lines:
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            e = json.loads(line)
        except json.JSONDecodeError:
            continue
        kind = e.get("type")
        if kind == "result":
            result = e
            if on_event:
                on_event("result", "")
        elif kind == "stream_event" and on_event:
            ev = e.get("event") or {}
            if ev.get("type") == "message_start":
                on_event("start", "")
            elif ev.get("type") == "content_block_delta":
                d = ev.get("delta") or {}
                if d.get("type") == "input_json_delta":
                    on_event("text", d.get("partial_json") or "")
                elif d.get("type") == "text_delta":
                    on_event("text", d.get("text") or "")
                elif d.get("type") in ("thinking_delta", "signature_delta"):
                    on_event("thinking", "")
    return result


def _popen_lines(args: list[str], prompt: str, timeout: float, cwd: str, on_event: EventHandler | None):
    """Run the CLI, reading its events as they come; returns (result event, exit code). Kills it at the timeout."""
    proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, cwd=cwd,
                            text=True, encoding="utf-8", errors="replace", bufsize=1)
    timed_out = threading.Event()

    def kill():
        timed_out.set()
        proc.kill()

    def feed():  # in its own thread, so a long prompt never blocks reading the events
        try:
            proc.stdin.write(prompt)
            proc.stdin.close()
        except OSError:
            pass

    timer = threading.Timer(timeout, kill)
    timer.daemon = True
    timer.start()
    threading.Thread(target=feed, daemon=True).start()
    try:
        result = _stream_events(proc.stdout, on_event)
        proc.wait()
    finally:
        timer.cancel()
        if proc.poll() is None:
            proc.kill()
        proc.stdout.close()
    if timed_out.is_set():
        raise ClaudeError(f"claude timed out after {timeout:.0f} s")
    return result, proc.returncode


def run_claude(prompt: str, schema: dict | None, timeout: float, model: str | None = None, binary: str | None = None,
               runner=None, on_event: EventHandler | None = None) -> ClaudeReply:
    """Blocking: call from a worker thread. ``model`` is the one routed to the role in Settings (None: the CLI's
    default). ``on_event`` hears the answer as it is written. ``runner`` (tests) stands in for
    ``subprocess.run`` and returns the whole stream at once."""
    binary = binary or claude_binary()
    if not binary:
        raise ClaudeError("Claude Code is not available (claude not on PATH, or PIANALYTICS_CLAUDE=0)")
    args = [binary, "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--tools", "",
            "--no-session-persistence"]
    if model:
        args += ["--model", model]
    if schema is not None:
        args += ["--json-schema", json.dumps(schema, separators=(",", ":"))]
    with tempfile.TemporaryDirectory(prefix="pianalytics-claude-") as cwd:
        try:
            if runner is None:
                reply, code = _popen_lines(args, prompt, timeout, cwd, on_event)
            else:
                proc = runner(args, input=prompt, capture_output=True, text=True, encoding="utf-8", timeout=timeout, cwd=cwd)
                reply, code = _stream_events((proc.stdout or "").splitlines(), on_event), proc.returncode
        except subprocess.TimeoutExpired:
            raise ClaudeError(f"claude timed out after {timeout:.0f} s") from None
        except OSError as exc:
            raise ClaudeError(f"could not start claude: {exc.strerror or exc}") from None
    if code != 0 and reply is None:
        raise ClaudeError(f"claude exited with code {code}")
    if reply is None:
        raise ClaudeError("claude did not return a result")
    if reply.get("is_error") or reply.get("subtype") != "success":
        raise ClaudeError(f"claude reported {reply.get('subtype') or 'an error'}")
    models = list((reply.get("modelUsage") or {}).keys())
    return ClaudeReply(reply.get("structured_output"), reply.get("result"), models[0] if models else None,
                       reply.get("total_cost_usd"), reply.get("duration_ms"))


# -- the guide run ------------------------------------------------------------------------------------
def guide_output_schema() -> dict:
    """What Claude writes: sections and hardest bars. Piece facts and generator are filled in by the app."""
    full = copy.deepcopy(Guide.model_json_schema())
    section = full["$defs"]["Section"]
    section["required"] = sorted(set(section.get("required", [])) | {"intro", "chunks"})  # optional in stored guides, asked of the model
    return {
        "type": "object",
        "properties": {"sections": full["properties"]["sections"], "hardest_bars": full["properties"]["hardest_bars"]},
        "required": ["sections", "hardest_bars"],
        "additionalProperties": False,
        "$defs": full["$defs"],
    }


def _bar_line(score: Score, f: BarFeatures, notes_by_bar: dict, with_notes: bool) -> str:
    b = score.bar(f.bar)
    feats = [f"{f.density:.1f} onsets/s"]
    for h in ("R", "L"):
        if f.run_notes[h]:
            feats.append(f"{h} run x{f.run_notes[h]}")
        if f.leaps[h]:
            feats.append(f"{h} leaps x{f.leaps[h]} (max {f.max_leap[h]})")
        if f.chords[h]:
            feats.append(f"{h} chords x{f.chords[h]}")
        if f.stretch[h] > 12:
            feats.append(f"{h} span {f.stretch[h]}")
    if f.polyrhythm:
        feats.append("3:2")
    if f.independence > 0.6:
        feats.append(f"independent hands {f.independence:.1f}")
    if f.end_hold >= 1:
        feats.append(f"ends held {f.end_hold:.1f} beats")
    line = f"bar {f.bar} [{b.numerator}/{b.denominator} {b.bpm:.0f}bpm] " + ", ".join(feats)
    if with_notes:
        for h in ("R", "L"):
            ns = notes_by_bar.get((f.bar, h), [])
            if ns:
                line += f"\n  {h}: " + " ".join(f"{midi_note_to_name(n.pitch, True)}@{n.beat:g}" for n in ns)
    return line


def _bars_text(score: Score, feats: list[BarFeatures]) -> str:
    with_notes = len(score.notes) <= MAX_PROMPT_NOTES
    notes_by_bar: dict = {}
    for n in score.notes:
        notes_by_bar.setdefault((n.bar, n.hand), []).append(n)
    return "\n".join(_bar_line(score, f, notes_by_bar, with_notes) for f in feats)


def _piece_line(score: Score) -> str:
    return (f"Piece: \"{score.title}\", {score.key}, {score.time_signature}, {score.initial_bpm:.0f} bpm, {len(score.bars)} bars, "
            f"{len(score.notes)} notes.\nHands were assigned by {score.hand_split}. Notes are written NAME+OCTAVE@beat-in-bar "
            "(C4 = middle C).")


# -- step 1: the plan -------------------------------------------------------------------------------------
def plan_output_schema() -> dict:
    """What the planner writes: the overview and the sections. Piece facts and generator are filled in by the app."""
    full = copy.deepcopy(CoursePlan.model_json_schema())
    return {
        "type": "object",
        "properties": {"overview": full["properties"]["overview"], "sections": full["properties"]["sections"]},
        "required": ["overview", "sections"],
        "additionalProperties": False,
        "$defs": full["$defs"],
    }


def plan_prompt(score: Score, feats: list[BarFeatures], draft: CoursePlan) -> str:
    draft_json = json.dumps({"overview": draft.overview, "sections": [s.model_dump() for s in draft.sections]},
                            separators=(",", ":"))
    return f"""You are a piano teacher planning a sectional course for one piece. This is step 1 of 2: decide the
structure and the teaching approach. A second step writes the full guide from your plan. Output only the JSON object.

{_piece_line(score)}

Rules for the plan:
- Split ALL bars 1..{len(score.bars)} into contiguous sections at phrase boundaries (cadences, held notes, texture changes).
  Every section is 4 to 16 bars. Ids are s1, s2, ... in order.
- Per section: a short title; a rationale (why it starts and ends there, and how it should be taught); difficulty 1-5
  relative to this piece; focus: the one to three technical problems to teach (jumps, fast_run, polyrhythm, chords,
  hand_coordination, repeated_notes, wide_stretch, tempo_change, syncopation, other); one to four drill outlines of
  one line each; tempo_ladder exactly [50, 70, 100].
- Per section, chunks: the mini-sections it is learnt in, 1 to 4 bars each, tiling the section exactly in order (the
  first starts at the section's first bar, the last ends at its last bar), cut at sub-phrase boundaries, with a bar on
  its own around the hardest spot. Each chunk has a focus: what the learner gets right in those bars.
- overview: the teaching approach for the whole piece in two or three sentences.
- Be specific to these notes; no generic advice.

A rule-based analyser produced this draft plan. Improve it: better phrase boundaries, a real teaching order.
{draft_json}

Bars (measured features, then the notes):
{_bars_text(score, feats)}
"""


# -- step 2: the guide ------------------------------------------------------------------------------------
def guide_prompt(score: Score, feats: list[BarFeatures], draft: Guide, plan: CoursePlan | None = None) -> str:
    """The Generate step. With a ``plan`` (step 1's output) the guide must keep its sections and mini-sections;
    without one, the rule-based draft guide is offered to improve."""
    if plan is not None:
        plan_json = json.dumps({"overview": plan.overview, "sections": [s.model_dump() for s in plan.sections]},
                               separators=(",", ":"))
        source = f"""This is step 2 of 2. A planning step fixed the course's structure. Follow it exactly: the same sections
(ids and bars) and the same chunks (bars) in the same order. Teach each section's focus problems, turn its drill
outlines into drills, and write each chunk's tip from its focus.
{plan_json}"""
    else:
        draft_json = json.dumps({"sections": [s.model_dump() for s in draft.sections],
                                 "hardest_bars": [h.model_dump() for h in draft.hardest_bars]}, separators=(",", ":"))
        source = f"""A rule-based analyser produced this draft. Improve it: better phrase boundaries, more precise problems,
real fingering, chunk tips a teacher would give.
{draft_json}"""
    return f"""You are a piano teacher writing a sectional learning guide for one piece. Output only the JSON object.

{_piece_line(score)}

Rules for the guide:
- Split ALL bars 1..{len(score.bars)} into contiguous sections at phrase boundaries (cadences, held notes, texture changes).
  Every section is 4 to 16 bars. Ids are s1, s2, ... in order.
- Per section: difficulty 1-5 relative to this piece; a one-sentence summary; the TWO OR THREE most important technical
  problems (types: jumps, fast_run, polyrhythm, chords, hand_coordination, repeated_notes, wide_stretch, tempo_change,
  syncopation, other), each with its bars, hand and one specific sentence; fingering suggestions for the hard spots
  (pitches as MIDI numbers in playing order, fingers 1-5, one per pitch); a tempo ladder of exactly 50%, 70%, 100%
  with bpm = percent x the section's written tempo; one to four drills, each tied to a problem index, at most four
  bars long, with hands and a ladder tempo.
- Per section, for the step-by-step lesson: an intro of two or three sentences to the student (the section's character
  and the one thing to get right); and chunks: mini-sections of 1 to 4 bars that tile the section exactly, in order
  (the first starts at the section's first bar, the last ends at its last bar), cut at sub-phrase boundaries, a bar on
  its own around the hardest spot. The student learns each chunk note by note, then in time, then joins the section up.
  Each chunk has one tip (at most 200 characters) naming the notes, fingers or hand movement to watch in those bars.
- hardest_bars: up to 8 bars, score 1.0 for the hardest, with short reasons.
- Be specific to these notes; no generic advice. Problems, fingering and drills must lie inside their section.

{source}

Bars (measured features, then the notes):
{_bars_text(score, feats)}
"""


def recap_prompt(recap: dict) -> str:
    return ("You are a warm, direct piano teacher. Rewrite this weekly practice recap for the student in at most 120 words, "
            "second person, plain text. Keep every number and bar number exactly; keep the goals concrete; no new advice.\n\n"
            + json.dumps({k: recap[k] for k in ("week_start", "week_end", "attempts", "practice_days", "hardest_bars", "per_day",
                                                 "accuracy_trend", "mastered", "next_week")}, indent=1))


RECAP_SCHEMA = {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"], "additionalProperties": False}
