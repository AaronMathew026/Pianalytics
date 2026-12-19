<p align="center">
  <img src="docs/readme/hero.svg" width="100%" alt="Pianalytics: falling notes landing on a piano keyboard">
</p>

<p align="center">
  <a href="https://github.com/AaronMathew026/Pianalytics/releases/latest"><img src="docs/readme/download-windows.svg" height="56" alt="Download for Windows"></a>
  &nbsp;
  <a href="https://github.com/AaronMathew026/Pianalytics/releases/latest"><img src="docs/readme/download-android.svg" height="56" alt="Download for Android"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#learning-a-piece">Learning a piece</a> ·
  <a href="#run-it-from-source">Run from source</a> ·
  <a href="#claude-code">Claude Code</a> ·
  <a href="BUILD.md">Build and test</a>
</p>

---

Pianalytics is a piano teacher for the computer or phone next to your digital piano. You import a MIDI
file. Pianalytics splits the piece into sections, finds the hard bars and says why they are hard. Then it
teaches the piece one section at a time:

- falling notes to watch
- live play-along scoring from the piano's USB MIDI output
- a coach that names the bar that went wrong and what to drill
- a tempo ladder (50%, 70%, then 100%)
- spaced reviews, so mastered sections stay mastered

## How it works

<p align="center"><img src="docs/readme/how-it-works.svg" width="100%" alt="Upload a MIDI file, get a course, learn each section, master it"></p>

<table>
  <tr>
    <td width="50%"><img src="docs/readme/screens/course.png" alt="A course page: three sections, the first ticked as already complete"></td>
    <td width="50%"><img src="docs/readme/screens/lesson.png" alt="A lesson step: note by note, with the play bar above the falling notes"></td>
  </tr>
  <tr>
    <td><b>The course page.</b> Each section is listed like a topic in a course, with its steps, its takes and its progress. Already know a section? Tick it as complete.</td>
    <td><b>The lesson.</b> In note by note, the music waits for the lit keys. The play bar on top pauses, rewinds and scrubs.</td>
  </tr>
</table>

## Install

The apps are on the [Releases page](https://github.com/AaronMathew026/Pianalytics/releases/latest).

| | Windows 10 and 11 | Android 8 and later |
|---|---|---|
| **File** | `Pianalytics-<version>-windows-x64-setup.exe` (or the portable zip) | `Pianalytics-<version>-android.apk` |
| **Install** | Run it. It installs for your user (no administrator rights) and adds a Start menu entry. | Open it on the device and allow installs from that app when Android asks. |
| **First run** | The installer is not code-signed, so SmartScreen asks first: **More info**, then **Run anyway**. | Works offline. The only network use is the update check. |
| **Updates** | Automatic: a new version downloads in the background and installs when you close the app (or **Restart to update**). | The app downloads a new version when it opens and asks you to install it. |
| **Piano** | USB MIDI | USB MIDI through an OTG cable |
| **Full AI course** | Yes, if Claude Code is installed | No (Claude Code cannot run on a phone): courses use the quick guide |
| **Your data** | `%LOCALAPPDATA%\Pianalytics` | Kept inside the app |

On Windows, the app runs its server in the background and opens in its own window. On Android, the same
Python server runs inside the app (Pyodide). How the apps are built is in
[BUILD.md](BUILD.md#the-installable-apps).

No piano yet? Pick **Computer keyboard** (on-screen keys on a phone) or **Simulated pianist** as the input.

## Learning a piece

**1. Upload a MIDI file** (Library, then **Upload MIDI**) and choose:

| Full AI course | Quick guide |
|---|---|
| Claude Code builds the course in the background, in two steps. **Plan** splits the piece at phrase endings and decides how to teach each section. **Generate** writes the guide: fingering, drills, an introduction to each section and a tip for every mini-section. | Built on your device from the notes alone (density, runs, leaps and stretches). It is ready at once and costs nothing. You can build the Full AI course later. |

**2. Choose how to learn each section.** Each section has its own teaching mode. You choose it the first
time you open the section, and you can change it at any time with ⚙.

<p align="center"><img src="docs/readme/modes.svg" width="100%" alt="The four teaching modes"></p>

- **Note by note:** the next keys light up and nothing moves until you play them. A wrong key turns red.
- **In time:** a scored take with a count-in. Each note is judged as one of:
  - good (within 60 ms)
  - early or late (60 to 120 ms)
  - wrong or missed

  The coach then names the weakest bar and a drill. If the same bar keeps failing, the hints step up
  until they reach a slow demo.

**3. Climb the tempo ladder.**

<p align="center"><img src="docs/readme/ladder.svg" width="100%" alt="The tempo ladder: 50%, 70%, 100%, then reviews"></p>

A clean run of the whole section (95% of notes, steady timing, at the tempo) moves it up a rung. The
first clean run also opens the next section. Clean runs at 100% on two different days master the
section, and it comes back for review after 1, 3 and 7 days.

If you can already play a section, **tick it as complete** from its number or its card. It counts as
mastered and opens the next section. Untick it to put its earlier progress back.

### The play bar

Every lesson step and the player have a play bar on top of the falling notes. It has these controls:

- restart
- back and forward 5 seconds
- play and pause
- a bar to scrub through the piece

In note by note, scrubbing picks where to practise from.

During a take, the play bar pauses and resumes it:

- When you resume, the music goes back a second before it carries on.
- Notes played while it is paused are not counted.
- A paused run counts as practice only, so it never moves you up the tempo ladder.

| Key | Action | | Key | Action |
|---|---|---|---|---|
| `Space` | listen, play or pause | | `Home` | restart |
| `←` `→` | skip 5 seconds | | `B` | back a step |
| `Enter` | continue | | `Esc` | save and exit |

<p align="center"><img src="docs/readme/screens/player.png" width="80%" alt="The player: the play bar above the falling notes"></p>

**Play** (on every piece in the Library) plays the file on the sampled grand piano, with the falling notes.
You can:

- set the tempo from 25 to 150%
- play either hand alone
- loop a section
- replay any saved take over the score

**Recap** sums up the last seven days: your hardest bars, your accuracy trend, what you mastered, and what
to do next week.

## Run it from source

```sh
./run.sh            # Linux, macOS, Git Bash
.\run.ps1           # Windows PowerShell
```

Then open <http://127.0.0.1:8000>. You need Python 3.11 or newer.

The first run creates `.venv` and installs everything. It uses uv if it is installed, otherwise
`python -m venv` and pip.

`./run.sh --demo` (or `.\run.ps1 -Demo`) first imports a generated 5-minute test piece with two simulated
takes, so there is something to look at straight away.

<details>
<summary><b>Playing without a piano</b></summary>

<br>

- **Computer keyboard:**
  - keys `A` to `;` play the white notes, and the row above plays the black notes
  - `Z` and `X` change the octave
  - you can also click the keys
- **Simulated pianist:** plays the passage from the file with human-like timing and a few mistakes.

To connect a real piano, see [BUILD.md](BUILD.md#connecting-a-midi-piano).
</details>

<details>
<summary><b>How it fits together</b></summary>

<br>

<img src="docs/readme/architecture.svg" width="100%" alt="The piano, the Python server and the app">

The server is Python: FastAPI, a WebSocket for live play, and SQLite for storage. The app is React and
TypeScript. More detail is in [BUILD.md](BUILD.md#how-it-fits-together).
</details>

## Claude Code

If the `claude` command line is installed and signed in, Pianalytics can run it headless (`claude -p`).
It runs with no tools and no saved session, and its JSON output is checked against
`server/schema/plan.schema.json` and `server/schema/guide.schema.json`. It runs:

- twice for a **Full AI course** (Plan, then Generate). You start this on upload, or with **Build the
  Full AI course** on a course page.
- on every upload where no choice is made (for example, through the API), but only if Settings turns the
  generator role on. The Plan step uses a model only if the planner role is on too.
- once when you open the weekly recap, if you have practised since it was last written.

It never runs during play. If the Plan step fails, the course is written from a rule-based plan. If the
Generate step fails, the quick guide stays. Either way the app carries on.

Each run costs money on your Claude account; see [BUILD.md](BUILD.md#claude-code-runs). Set
`PIANALYTICS_CLAUDE=0` to turn it off entirely.

## Status

Built and tested with simulated input. **It has not been tested with a real piano yet.** The Windows app
has been tested on a GitHub Actions runner, not on a real PC. The Android app has been tested in a
browser, not on a phone. See [BUILD.md](BUILD.md#what-has-and-has-not-been-tested) for exactly what is
and is not verified.

<sub>The animated graphics in this README are made by <code>docs/readme/make_svgs.py</code>. They stay still for anyone whose system asks for reduced motion.</sub>
