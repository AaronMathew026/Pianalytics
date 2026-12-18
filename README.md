# Pianalytics

A piano teacher for the computer next to your digital piano. Import a MIDI file and Pianalytics splits
the piece into sections, finds the hard bars and says why they are hard, then teaches it one section at
a time: falling notes to watch, live play-along scoring from the piano's USB MIDI output, a coach that
names the bar that went wrong and what to drill, a tempo ladder (50%, 70%, 100%), and spaced reviews so
mastered sections stay mastered.

![Practising a section: the coach after a take](docs/evidence/teaching-demo.png)

## Run it

```sh
./run.sh            # Linux, macOS, Git Bash
.\run.ps1           # Windows PowerShell
```

Then open <http://127.0.0.1:8000>. The first run creates `.venv` and installs everything (uv is used
if installed, otherwise `python -m venv` and pip); Python 3.11 or newer is required. `./run.sh --demo`
(or `.\run.ps1 -Demo`) first imports a generated 5-minute test piece with two simulated takes, so
there is something to look at straight away.

No piano yet? Choose **Virtual keyboard** as the input (keys `A` to `;` play the white notes, the row
above the black notes, `Z`/`X` change octave, or click the keys), or **Simulated pianist**, which plays
the passage from the file with human-like timing and a few mistakes.

To connect a real piano, see [BUILD.md](BUILD.md#connecting-a-midi-piano).

## Using it

1. **Import MIDI...** and pick a `.mid` file. Pianalytics reads bars, hands, key and tempo, writes a
   rule-based guide at once, and asks Claude Code in the background for a better one (see below).
2. **Today's session** lists what to do now, in order: cold retrieval of anything you learnt before
   (played straight away, with no preview), reviews that are due, a drill for the weakest bars, then one
   run straight through the current section. Click a step to set it up.
3. **Practise** mode, **Start take**: the notes fall, the hit line judges each note as good (within
   60 ms), early or late (60-120 ms), wrong (red flash) or missed (a ghost note falls through the keys).
   After the take the coach names the weakest bar and a drill. If the same bar fails again and again,
   hints escalate: a nudge, then the technique by name, and only on the fifth miss a 50% demo, right hand
   then left.
4. A section is **mastered** after clean runs on two different days at the target tempo: at least 95% of
   notes right, tempo within 8% of the target, and timing within 8% of a beat. Then the next section
   unlocks, and the mastered one comes back for review after 1, 3 and 7 days.
5. **Replay take** puts any saved take beside the score, with every judgement drawn on it.
6. **Weekly recap** summarises the last seven days: hardest bars, accuracy trend, what was mastered,
   and what to do next week.

## Claude Code

If the `claude` command line is installed and signed in, Pianalytics runs it headless (`claude -p`,
no tools, no saved session, JSON output checked against `schema/guide.schema.json`) **once per
imported piece** (again only if you regenerate it through the API), and once when you open the weekly
recap, if there has been new practice since its last wording. It never runs during
play, and if it is missing, fails, or returns a guide that does not validate (after one retry), the
rule-based guide stays and the app carries on. Each run costs money on your Claude account; see
[BUILD.md](BUILD.md#claude-code-runs). Set `PIANALYTICS_CLAUDE=0` to turn it off.

## Status

Built and tested against simulated input; **not yet tested with a real piano.** See
[BUILD.md](BUILD.md#what-has-and-has-not-been-tested) for exactly what is and is not verified.
