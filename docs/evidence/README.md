# Visualiser evidence (step 2 milestone)

Produced by `python scripts/capture_visualiser.py --full` against the generated 5-minute test piece
(`samples/generated-study-5min.mid`: 152 bars, 2549 notes, 5:04 at 120 bpm), in headless Microsoft Edge
(Chromium 159) driven by Playwright, viewport 1600x900, device pixel ratio 1.

| File | What it shows |
|---|---|
| `visualiser-watch.png` | Watch mode at 0:41: right hand blue, left hand orange, darker shades on black keys, hit line over the keyboard strip, keys lit while their notes sound, bar numbers on the bar lines. |
| `visualiser-replay.png` | Replay of a simulated learner take (bars 9-16 at 70%) beside the target: target on the left, the take on the right with early/late notes outlined in yellow and wrong notes in red; a wrong-note flash at the hit line and a missed note dropping through the keys as a dashed ghost. |
| `visualiser-replay.webm` | 12 s screen recording of that replay. |
| `perf.json` | Frame-interval and draw-time histograms over the whole 5-minute piece (watch) and 30 s of side-by-side replay. |

## Reading `perf.json`

Headless Chromium does not wait for a display's vsync, so `requestAnimationFrame` runs as fast as it
can (about 190-250 fps here) instead of at 60 Hz. What matters for 60 fps is therefore the cost of one
frame: **draw time p50 0.1-0.2 ms, p99 0.4 ms** for a frame budget of 16.7 ms, on the whole piece.

Frame-interval spikes (frames over 20 ms) come from the browser and the OS scheduler, not from drawing:
the replay run, which draws two panes, had 3 such frames in 30 s; the 5-minute watch run had 1504 out
of 56469 (2.7%), and was recorded while the test suite was running on the same machine in parallel,
so treat that run's tail figures as measured under CPU contention. A re-run on an idle machine is part
of the final checks (see the final report).

Not measured here: a vsync-locked 60 Hz display in a visible window. The app shows live fps and draw
time in the top-right corner; check it on the real machine.
