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

No piano yet? Choose **Computer keyboard** as the input (keys `A` to `;` play the white notes, the row
above the black notes, `Z`/`X` change octave, or click the keys), or **Simulated pianist**, which plays
the passage from the file with human-like timing and a few mistakes.

To connect a real piano, see [BUILD.md](BUILD.md#connecting-a-midi-piano).

## Using it

1. **Library → Upload MIDI.** Pick a `.mid` file and choose how its course is built:
   - **Claude Code writes the course** (recommended when the `claude` CLI is installed). Claude reads every
     bar, splits the piece at phrase endings, names the hard spots, and writes fingering, drills and a tip
     for every mini-section. It runs in the background. A quick guide is ready at once, so you can start
     while you wait.
   - **Quick guide.** Built on this computer from the notes alone (density, runs, leaps, stretches). No AI
     and no cost. You can ask Claude to rewrite it later from the course page.
2. **The course page** (click a piece) lists its sections the way a course lists topics. Each section card
   opens to show its steps, with a tick on each one you have done, plus your recent takes. **Continue**
   picks up where you stopped.
3. **The lesson** goes through one section in small steps while it listens to your piano. The first time,
   you choose how to learn, and you can change it at any time with ⚙:
   - **Guided:** each mini-section (1 to 4 bars) note by note, then in time, then the whole section.
   - **Mini-sections:** each mini-section in time, then the whole section.
   - **Whole section:** straight to the full section on the tempo ladder.
   - **Notes only:** note by note through every mini-section, with no timing.

   You can also set the mini-section size, whether to learn hands separately first, and the tempo for the
   in-time steps.

   In **note by note**, the music waits: the next keys light up and nothing moves until you play them. Each
   right chord glides the next one down to the line, and a wrong key turns red.

   **In time** is a scored take with a count-in. The hit line judges each note as good (within 60 ms),
   early or late (60 to 120 ms), wrong or missed. Then the coach names the weakest bar and a drill. If the
   same bar keeps failing, the hints escalate up to a slow demo.

   `Enter` continues, `Space` listens or plays, `B` goes back a step, and `Esc` saves and exits.
4. **Tempo ladder and mastery.** A clean run of the whole section (95% of notes, steady timing, at the
   tempo) moves it up a rung: 50%, 70%, then 100%. The first clean run also opens the next section. Clean
   runs at 100% on two different days master it, and it comes back for review after 1, 3 and 7 days.
5. **Play** (on every piece in the Library) plays the file on the sampled grand with the falling notes:
   play, pause, restart, scrub, tempo 25 to 150%, either hand alone, loop a section. You can also replay
   any saved take over the score.
6. **Recap** summarises the last seven days: hardest bars, accuracy trend, what was mastered, and what to
   do next week.

Every screen has a back button that returns to where you came from.

## Claude Code

If the `claude` command line is installed and signed in, Pianalytics can run it headless (`claude -p`, no
tools, no saved session, JSON output checked against `server/schema/guide.schema.json`):

- when you choose **Claude Code writes the course** on upload,
- when you press **Ask Claude Code to write it** or **Rewrite with Claude** on a course page,
- on every upload with no choice made (for example through the API), but only if Settings turns that on,
- and once when you open the weekly recap, if you have practised since its last wording.

It never runs during play. If it is missing, fails, or returns a guide that does not validate (after one
retry), the quick guide stays and the app carries on. Each run costs money on your Claude account; see
[BUILD.md](BUILD.md#claude-code-runs). Set `PIANALYTICS_CLAUDE=0` to turn it off entirely.

## Status

Built and tested against simulated input; **not yet tested with a real piano.** See
[BUILD.md](BUILD.md#what-has-and-has-not-been-tested) for exactly what is and is not verified.
