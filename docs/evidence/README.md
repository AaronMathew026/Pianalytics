# Evidence

Everything here was produced by scripts in `scripts/`, in headless Microsoft Edge (Chromium 159) driven
by Playwright, against the generated 5-minute test piece (`samples/generated-study-5min.mid`: 152 bars,
2549 notes, 5:04 at 120 bpm). No MIDI hardware and no Claude run were involved: input came from the
simulated pianist or the on-screen virtual keyboard, and the guide is the rule-based one.

| File | Script | What it shows |
|---|---|---|
| `visualiser-watch.png` | `capture_visualiser.py` | Watch mode at 0:41: right hand blue, left hand orange, darker shades on black keys, hit line over the keyboard strip, keys lit while their notes sound, bar numbers on the bar lines. |
| `visualiser-replay.png` | `capture_visualiser.py` | Replay of a simulated learner take (bars 9-16 at 70%) beside the target: target on the left, the take on the right with early/late notes outlined in yellow and wrong notes in red; a wrong-note flash at the hit line and a missed note dropping through the keys as a dashed ghost. |
| `visualiser-replay.webm` | `capture_visualiser.py` | 12 s screen recording of that replay. |
| `perf.json` | `capture_visualiser.py --full` | Frame-interval and draw-time histograms over the whole 5-minute piece (watch) and 30 s of side-by-side replay. |
| `perf-under-load.json` | `capture_visualiser.py --full` | The same run repeated later with a game running on the same machine (about 41% CPU load). |
| `practise-live.png` | `measure_live_latency.py` | Practise mode during a live take from the simulated pianist. |
| `live-latency.json` | `measure_live_latency.py` | Input-to-frame latency of the live play loop: simulator take and virtual-keyboard take. |
| `live-latency-under-load.json` | `measure_live_latency.py` | The same, with the game running. |
| `teaching-plan.png` | `capture_teaching.py` | Sidebar after import: bar-difficulty heat map, today's session plan (drill, then a straight-through run), sections with status and rung. |
| `teaching-nudge.png` | `capture_teaching.py` | Third failed run on the same bar: diagnosis, drill, numbers and the first hint ("Nudge"). |
| `teaching-demo.png` | `capture_teaching.py` | Fifth failed run on the same bar: the worked example is offered (bars 1-3 at 50%, right hand then left). |
| `teaching-recap.png` | `capture_teaching.py` | The weekly recap after those five takes. |

## Frame timing (`perf.json`, `perf-under-load.json`)

Headless Chromium does not wait for a display's vsync, so `requestAnimationFrame` runs as fast as it
can (about 165-250 fps here) instead of at 60 Hz. What matters for 60 fps is the cost of one frame:

| Run | Draw time p50 / p99 / max | Frames with an interval over 20 ms |
|---|---|---|
| Watch, whole piece (`perf.json`, test suite running in parallel) | 0.1 / 0.4 ms / under 20 ms bin | 1504 of 56469 (2.7%) |
| Watch, whole piece (`perf-under-load.json`, game running) | 0.1 / 0.4 / under 1.1 ms | 2044 of 49434 (4.1%) |
| Replay, two panes, 30 s (`perf.json`) | 0.2 / 0.4 ms | 3 of 7154 |
| Replay, two panes, 30 s (`perf-under-load.json`) | 0.2 / 0.6 / under 1.0 ms | 35 of 6704 |

Drawing a frame costs well under 1 ms of a 16.7 ms budget, so the frame-interval spikes come from the
browser and the OS scheduler, not from the visualiser's own work. Both whole-piece runs were measured
with other heavy work on the machine; **a run on an otherwise idle machine, in a visible window on a
vsync-locked display, has not been done**. The app shows live fps and draw time in the top-right corner
so it can be checked on the real machine.

## Live latency (`live-latency.json`, `live-latency-under-load.json`)

"Input to frame" is the time from the moment the server stamps a note (on the MIDI or replay thread, or
when a virtual-keyboard message arrives) to the end of the first frame that draws its judgement, using a
clock offset found by ping/pong over the same WebSocket. "Key to frame" is measured entirely in the
browser, from `keydown` to the end of the frame that draws the judgement.

| Run | Simulator input to frame p95 / max | Virtual keyboard key to frame p95 / max |
|---|---|---|
| `live-latency.json` (machine load not recorded) | 4.6 / 11.1 ms (173 notes) | 7.6 / 7.7 ms (24 notes) |
| `live-latency-under-load.json` (game running) | 13.0 / 51.2 ms, 6 of 173 over 20 ms | 16.2 / 22.0 ms, 1 of 24 over 20 ms |

Under load the clock-offset estimate degrades. The virtual-keyboard take's server-to-frame figure came
out larger than its key-to-frame figure, which is impossible, so the offset was off by about 14 ms there.
Read the under-load simulator figures as an upper bound. The server's own share of each note (from the
stamp to the judgement leaving the socket) stays under 1 ms p95 in every run.

None of this includes a real USB MIDI device: the driver and USB part of the path is not measured.
