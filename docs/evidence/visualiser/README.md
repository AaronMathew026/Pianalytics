# Visualiser and piano evidence (step 3)

Made by `server/scripts/capture_visualiser.py`: headless Edge (Chromium 159) via Playwright, against the app
serving `web/dist`, with data from simulated takes run through the real teaching engine. No person played
these takes, and no MIDI hardware was involved.

- `learn-watch.png`: the 5-minute generated study (2549 notes, 152 bars) in Watch mode at 100%, with the
  sampled grand playing.
- `learn-replay.png` and `learn-replay.webm`: a simulated learner take (83% of notes) overlaid on the
  target. The image shows a coral wrong-note flash at the hit line and a dashed 25% ghost for a missed note.
  The recording has no sound, because Playwright does not record audio.
- `perf.json`: 60 s of the piece (from the 60 s mark), played with sound.
  - Frames: 14407 frames, none over 20 ms. Draw time per frame was p50 0.1 ms, p99 0.3 ms.
  - Audio, counted by the AudioWorklet itself: 498 of the 498 notes due before the stop started. There
    were 0 late events, 0 missing samples and 0 stolen voices, with a peak of 19 voices.

What these numbers do not show:
- **Not at a display's refresh rate.** Headless Chromium does not lock frames to a display's vsync, so it
  ran at about 250 fps. The draw cost is the meaningful figure: it leaves a 60 fps frame (16.7 ms) almost
  entirely free.
- **Not the whole piece.** The `--full` run, which times the entire 5-minute piece, was skipped. The 60 s
  window was taken from the densest part of the piece.
- **Nothing was listened to.** No sound was checked by ear on real speakers in this run.
