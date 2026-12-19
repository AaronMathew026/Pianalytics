# Pianalytics

A piano teacher for the computer next to your digital piano. Import a MIDI file and Pianalytics splits
the piece into sections, finds the hard bars and says why they are hard, then teaches it one section at
a time: falling notes to watch, live play-along scoring from the piano's USB MIDI output, a coach that
names the bar that went wrong and what to drill, a tempo ladder (50%, 70%, 100%), and spaced reviews so
mastered sections stay mastered.

![Practising a section: the coach after a take](docs/evidence/teaching-demo.png)

## Install

Installable apps are on the [Releases page](https://github.com/AaronMathew026/Pianalytics/releases):

- **Windows 10 and 11:** `Pianalytics-<version>-windows-x64-setup.exe` installs for your user (no
  administrator rights) and adds a Start menu entry. The app runs its server in the background and opens in
  its own window; your data stays in `%LOCALAPPDATA%\Pianalytics`. The installer is not code-signed, so
  SmartScreen asks first (**More info**, then **Run anyway**). A portable zip is there too.
- **Android 8 and later:** `Pianalytics-<version>-android.apk`. Open it on the device and allow installs from
  that app when Android asks. It needs no permissions and works offline: the same Python server runs inside
  the app (Pyodide). A USB MIDI piano connects with an OTG cable. Claude Code cannot run on a phone, so
  Android courses use the quick guide.

How the apps are built is in [BUILD.md](BUILD.md#the-installable-apps).

## Run it from source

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

1. **Library → Upload MIDI.** Pick a `.mid` file and choose one of two options:
   - **Full AI course** (when the `claude` CLI is installed). Claude Code builds the course in two steps in
     the background. **Plan:** it splits the piece at phrase endings and decides how to teach each section
     (the problems, the mini-sections, drill outlines, the tempo ladder), saved as `plan.json`. **Generate:**
     from that plan it writes the full guide (fingering, drills, an introduction to each section, a tip for
     every mini-section), saved as `guide.json`. Each step can use its own model, filled in from Settings.
     The quick guide is ready at once, so you can start while you wait.
   - **Quick guide.** A fast, rough guide built on this computer from the notes alone (density, runs, leaps,
     stretches). No generation and no cost. You can build the Full AI course later from the course page.
2. **The course page** (click a piece) lists its sections the way a course lists topics. Each section card
   opens to show its steps, with a tick on each one you have done, plus your recent takes. **Continue**
   picks up where you stopped.
3. **The lesson** goes through one section in small steps while it listens to your piano. Each section has
   its own teaching mode. You choose it the first time you open the section (the last one you chose is
   picked for you), and you can change it at any time with ⚙ or from the section's card:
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

   Every step has the **play bar** on top of the falling notes: restart, back and forward 5 seconds,
   play/pause, and a bar to scrub through. In note by note, scrubbing chooses where to practise from, and
   pausing a listen puts you on the chord the music had reached. During a take the bar pauses and resumes
   it: the music runs back a second before it carries on, notes played while paused are not counted, and a
   paused run is practice, so it never moves the tempo ladder. Scrubbing is off during a take.

   `Enter` continues, `Space` listens, plays or pauses, `←` / `→` skip 5 seconds, `Home` restarts, `B`
   goes back a step, and `Esc` saves and exits.
4. **Tempo ladder and mastery.** A clean run of the whole section (95% of notes, steady timing, at the
   tempo) moves it up a rung: 50%, 70%, then 100%. The first clean run also opens the next section. Clean
   runs at 100% on two different days master it, and it comes back for review after 1, 3 and 7 days.
5. **Play** (on every piece in the Library) plays the file on the sampled grand with the falling notes:
   the play bar at the top (restart, back and forward 5 seconds, play/pause, scrub), tempo 25 to 150%,
   either hand alone, loop a section. You can also replay
   any saved take over the score.
6. **Recap** summarises the last seven days: hardest bars, accuracy trend, what was mastered, and what to
   do next week.

Every screen has a back button that returns to where you came from.

## Claude Code

If the `claude` command line is installed and signed in, Pianalytics can run it headless (`claude -p`, no
tools, no saved session, JSON output checked against `server/schema/plan.schema.json` and
`server/schema/guide.schema.json`):

- twice for a **Full AI course** (Plan, then Generate), chosen on upload or with **Build the Full AI course**
  on a course page,
- on every upload with no choice made (for example through the API), but only if Settings turns the
  generator role on (and the Plan step uses a model only if the planner role is on too),
- and once when you open the weekly recap, if you have practised since its last wording.

It never runs during play. If the Plan step fails, the course is written from a rule-based plan. If the
Generate step fails, the quick guide stays. Either way the app carries on. Each run costs money on your
Claude account; see [BUILD.md](BUILD.md#claude-code-runs). Set `PIANALYTICS_CLAUDE=0` to turn it off entirely.

## Status

Built and tested against simulated input; **not yet tested with a real piano.** See
[BUILD.md](BUILD.md#what-has-and-has-not-been-tested) for exactly what is and is not verified.
