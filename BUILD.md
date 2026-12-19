# Building, running and testing Pianalytics

## Requirements

- Python 3.11 or newer.
- For a USB MIDI piano: `python-rtmidi` (installed by the `midi` extra). On Linux it needs ALSA's shared
  library: `sudo apt install libasound2t64` (Ubuntu 24.04 and later; `libasound2` on older releases).
- A Chromium-based browser or Firefox. Development and all measurements used Microsoft Edge.
- Optional: the [Claude Code](https://claude.com/claude-code) CLI, signed in, for Claude-written guides.
- Node.js 20.19+ or 22.12+ (npm) to build the web UI (React + TypeScript + Vite). `run.sh` builds it on
  every start.
- For development: Playwright (evidence scripts only).

## Run

`./run.sh` (or `.\run.ps1` on Windows) creates `.venv` on the first run, installs the package with the
`midi` extra, and starts one process that serves the API, the WebSocket play loop and the web UI on
<http://127.0.0.1:8000>. Pass `--demo` / `-Demo` to import the generated test piece with two simulated
takes first.

By hand:

```sh
uv venv --python 3.11 .venv            # or: python3.11 -m venv .venv
uv pip install --python .venv -e "./server[midi,dev]"
(cd web && npm ci && npm run build)    # the UI is served from web/dist
cd server && ../.venv/bin/python -m uvicorn --factory pianalytics.server:create_app --port 8000
```

### Settings (environment variables)

| Variable | Default | Effect |
|---|---|---|
| `PIANALYTICS_DATA` | `./data` | Where pieces, takes, guides, progress (`progress.sqlite`) and recaps are stored. |
| `PIANALYTICS_HOST`, `PIANALYTICS_PORT` | `127.0.0.1`, `8000` | Address for `run.sh` / `run.ps1`. Keep it on localhost: there is no authentication. |
| `PIANALYTICS_CLAUDE` | on | `0` never runs Claude Code; the rule-based guide is used. |
| `PIANALYTICS_CLAUDE_BIN` | `claude` on `PATH` | Path to a specific Claude Code binary. |
| `PIANALYTICS_CLAUDE_MODEL` | CLI default | Passed as `--model`. |
| `PIANALYTICS_TODAY` | today | Fixed date (`YYYY-MM-DD`) for the teaching rules; used by the evidence scripts. |

## Connecting a MIDI piano

1. **Cable.** Most digital pianos have a USB "to host" port (a square USB-B socket): connect it to the
   computer with a USB-A/C to USB-B cable. Older pianos with only 5-pin DIN sockets need a USB MIDI
   interface: plug the interface's **IN** plug into the piano's **MIDI OUT** socket. Class-compliant
   devices need no driver on Windows, macOS or Linux; some older ones ship their own.
2. **Switch the piano on** before choosing the input. The port list is read when **USB MIDI piano** is
   chosen; if the piano was off, pick another input and then the piano input again to refresh it.
3. In Pianalytics: **Practise**, then **Input: USB MIDI piano**. The port list comes from
   `GET /api/midi/ports` (open it in the browser to see what the server sees). Pick the port and
   **Start take**. With no port chosen, the first input port is used.
4. **Sound.** The piano makes its own sound; tick **Mute** so the browser does not double it.

If the list says "No MIDI inputs found": check the cable and that the piano is on, close any other
program that might hold the port (on Windows a MIDI input can usually be open in only one program at a
time: DAWs, other piano apps), and on Linux check that `aconnect -l` (from `alsa-utils`) lists the piano. WSL cannot see USB
MIDI devices without extra USB passthrough; run the server natively on Windows instead.

Only note-on and note-off messages are used. Sustain pedal, velocity dynamics and other controllers
are ignored for scoring.

## Tests

```sh
cd server && ../.venv/bin/python -m pytest     # Python: 169 tests
cd web && npm test                             # TypeScript (vitest): 35 tests
cd web && npm run typecheck                    # tsc, strict
```

Results for the final commit of this build:

| Suite | Platform | Result |
|---|---|---|
| pytest, 169 tests | Linux, Python 3.11 | 169 passed |
| vitest, 35 tests; `tsc -b`; `vite build` | Linux, Node 24 | all passed |

`server/tests/conftest.py` turns Claude Code off for every test (`PIANALYTICS_CLAUDE=0`); the Claude tests use a
fake runner. The test suite never calls the real CLI and costs nothing.

Evidence scripts (need `pip install playwright` and a Chromium-based browser; each starts its own server
on a temporary data folder):

```sh
python server/scripts/capture_visualiser.py --full   # screenshots, replay recording, frame timing of the 5-min piece
python server/scripts/measure_live_latency.py        # input-to-frame latency of the live loop
python server/scripts/capture_teaching.py            # the teaching loop: plan, hints, demo, recap
```

Their output, with notes on how to read it, is in [docs/evidence](docs/evidence/README.md).

## How it fits together

```
MIDI file ──► score.py (bars, hands, key, tempo map) ──► analysis.py (rule-based guide) ─┐
                                                       └► claude -p (background, optional) ─┴► guide.json
note source ─► playws.py ─► live.py ─► aligner.py ─► judgement ──WebSocket──► viz/visualiser.ts
(MIDI, virtual,     (event loop, 5 ms ticker;               └► takes.py (saved take) ─► teaching.py
 simulator)          blocking work in a thread pool)                  (coach, mastery, plan, recap)
```

- **Scoring is separate from rendering.** `aligner.py` is pure (no I/O, no clock): it matches each played
  note to the nearest expected note of the same pitch within 120 ms (good within 60 ms, otherwise early or
  late; nothing in range is a wrong note) and declares a miss when a note's window closes. The browser
  only draws what the server judged.
- **No blocking in the play loop.** MIDI callbacks run on rtmidi's thread and only stamp the event and hand
  it to the event loop. Saving takes, coaching, the progress database and Claude runs happen in a thread
  pool or a background worker after the take.
- **Visualiser:** canvas 2D, fixed 120 Hz update, draw on `requestAnimationFrame`. Canvas 2D rather than
  WebGL because the scene is a few hundred rectangles per frame: with binary-search culling and per-colour
  batches it draws a frame in well under 1 ms, so WebGL would add complexity (context loss, text, shaders)
  for no measurable gain.
- **Teaching rules** (`mastery.py`, `coach.py`, `planner.py`, `recap.py`) are pure functions of the guide
  and the attempt history, with the date injected; `teaching.py` wires them to storage.
- **Lessons.** The guide splits each section into mini-sections of 1 to 4 bars (`Chunk`: Claude writes
  them, or `analysis.split_chunks` picks them, a bar on its own where one bar is much harder than the rest).
  The web app turns a section, the learner's chosen path and the section's tempo rung into steps
  (`web/src/learn/steps.ts`). **Note-by-note** steps run in the browser (`learn/wait.ts`): the WebSocket's
  `listen` message forwards raw notes from the piano with no scoring, and gives the port back when a take
  starts. **In-time** steps are ordinary scored takes of a bar range. Where you are in each section, and
  the path you chose, are kept per piece (`lessons` table; `GET/PUT/POST /api/pieces/{id}/lesson...`).

The thresholds are starting values from the design note, meant to be tuned on the real piano:
`pianalytics/mastery.py` (`Thresholds`: 95% notes, tempo within 8%, timing within 8% of a beat, 2 clean
days; reviews after 1, 3, 7 days) and `pianalytics/aligner.py` (`AlignerConfig`: 60 ms / 120 ms).

## Claude Code runs

A guide is written by Claude only when you ask: choose **Claude Code writes the course** in the upload
dialog (`POST /api/pieces?build=claude&model=...`), or press the button on a course page
(`POST /api/pieces/{id}/guide/regenerate` with `{"force": true, "model": ...}`). An upload with no choice
(`build` left out) asks Claude only if the "write guides" role is on in Settings. `GET /api/claude` says
whether the CLI was found. The quick guide is always written at once, and one background job runs:

```sh
claude -p --output-format json --tools "" --no-session-persistence --json-schema '<guide schema>' < prompt
```

from an empty temporary directory, with a 15-minute timeout. The prompt holds the piece's bar-by-bar note
list, the analyser's measurements and its draft guide. If the answer fails validation it is retried once
with the error; if that fails too, or the CLI is missing, not signed in or times out, the rule-based guide
stays. The guide's status (`guide_status.json` next to it, also at `GET /api/pieces/{id}/guide`) records
what happened; the Sections card says which generator wrote the guide and when Claude is still working. Only the structured answer, model name, cost and duration are read from the CLI's reply; the
reply itself is never logged or stored, because it carries session metadata.

The weekly recap can ask Claude to reword the rule-based recap (4-minute timeout). That is cached per week
and only redone after new practice.

**Cost.** Each run is billed to the signed-in Claude account. During this build, guide runs on the CLI's
default model cost between $0.09 and $1.30 each, for the small pieces the test suite generates; a long piece costs more.
Set `PIANALYTICS_CLAUDE=0` to turn the integration off, or `PIANALYTICS_CLAUDE_MODEL` to use a cheaper model.

## What has and has not been tested

| Area | Status |
|---|---|
| MIDI file parsing, guide schema, aligner, simulator, teaching rules, storage, API, WebSocket loop | Unit and integration tests, Windows and Linux. |
| Visualiser at 60 fps with the 5-minute piece | Measured in headless Edge: draw time p99 0.4 ms per frame. **Not** measured in a visible window on a vsync-locked display, and both whole-piece runs had other heavy load on the machine (see docs/evidence). |
| Live input to visualiser under 20 ms | Measured with the simulator and the virtual keyboard: p95 4.6-7.6 ms in the first measurement (machine load not recorded); p95 13-16 ms with a game running, with a few notes over 20 ms. **The USB and driver part of a real MIDI path is not included.** |
| Lesson flow in the browser (upload choice, course page, path choice, note-by-note, in-time takes, section done, player, replay, back buttons, phone width) | Driven end to end in headless Chromium with the simulated pianist and the virtual keyboard; no console errors. Claude was replaced by a stub binary during those runs, so no real Claude run happened for the new upload flow. |
| Note-by-note listening on a real piano (`listen` over USB MIDI) | **Not tested on hardware.** Tested with a fake MIDI port (`tests/test_live.py`). |
| USB MIDI input (`MidiInputSource`) | **Not tested on hardware.** No MIDI device was connected during the build. Tested only by feeding mido messages to its callback from another thread and by the no-device error path. Unverified: port naming and selection on a real device, behaviour when the piano is switched off or unplugged mid-take, running status and note-on-velocity-0 handling from a real piano, real MIDI latency on Windows. |
| Which piano and cable will be used | Unknown (the design note lists it as unverified). |
| Claude-written guides | Four real runs happened during development (all produced valid guides). The integration's code paths are tested with a fake runner. |
| Linux run script | `run.sh --demo` on a fresh tree in WSL Ubuntu 26.04 with uv: installed, imported, served the UI and API. ALSA was missing there, so the port list reported the error instead of ports. macOS: not tried. |
| Browsers other than Edge and headless Chromium | Not tried. |
