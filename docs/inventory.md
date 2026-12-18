# Code inventory (step 0 of the v2.1 work order)

## v1 (on `main`)

| File | What it did | Fate |
|---|---|---|
| `MIDI_reader.py` | rtmidi2 live listener; note names; chord and scale tables | **Reused**: note names, `midi_note_to_name` and the chord table, now `server/pianalytics/theory.py`. **Replaced**: the listener, by the mido/python-rtmidi adapter (`inputs.py`). **Deleted**: the scale table (several minor scales mixed harmonic and natural forms). |
| `MIDI_file_interpreter.py` | mido file reading; assumed track 0 is the right hand; ran code on import | **Reused**: mido reading and the one-track-per-hand idea, now `score.py` (handles conductor tracks, channel splits and single-track files). |
| `MIDI_player.py` | pygame MIDI playback | **Deleted**; playback is the browser's (WebAudio, step 3). |
| `game_modes.py`, `main.py` | busy-wait command-line chord and scale practice | **Deleted**. |
| `main_window.py` | Tk window; referenced an image file missing from the repo | **Deleted**. |

## v2 branch modules, carried into `server/pianalytics/`

| Module | Fate in v2.1 |
|---|---|
| `theory.py`, `score.py`, `midigen.py` | Kept as the MIDI parsing base (bars, hands, key, tempo map; test-piece generator). |
| `aligner.py`, `takes.py`, `live.py`, `inputs.py`, `playws.py`, `simulate.py` | Kept for the live play loop (step 5): pure aligner, note sources, simulator, WebSocket loop. |
| `analysis.py` | Kept as the rule-based base of the no-model fallback (step 4). |
| `guide.py`, `claude_worker.py` | Reworked into the two-step Plan then Generate pipeline with per-role model routing (step 4). |
| `mastery.py`, `coach.py`, `planner.py`, `recap.py` | Kept as the teaching rules (step 6). |
| `library.py`, `progress.py` (file store plus a small SQLite file) | Replaced by one SQLite schema (step 1). |
| `teaching.py`, `server.py` | Reworked around the new store, settings and screens. |
| `web/` (vanilla JS) | Moved to `legacy-web/`; replaced by the React app in `web/`. Its canvas visualiser and layout maths are ported to TypeScript in step 3, then `legacy-web/` is deleted. |
