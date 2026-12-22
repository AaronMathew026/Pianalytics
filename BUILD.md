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
2. **Switch the piano on.** The app waits for it, and connects again when it is unplugged or switched off and on.
3. In Pianalytics: open a lesson and choose **USB MIDI piano** at the top right, or set it for good in
   **Settings > Piano and MIDI**, where you can also pick the port and press a key to check it. The port list
   comes from `GET /api/midi/ports`. With no port chosen, the first input port is used.
4. **Sound.** The piano makes its own sound. The app can also play what you play: **Settings > Sound**.

If the list says "No MIDI inputs found": check the cable and that the piano is on, close any other
program that might hold the port (on Windows a MIDI input can usually be open in only one program at a
time: DAWs, other piano apps), and on Linux check that `aconnect -l` (from `alsa-utils`) lists the piano. WSL cannot see USB
MIDI devices without extra USB passthrough; run the server natively on Windows instead.

Notes and the sustain pedal are used; other controllers are ignored. `pianalytics/inputs.py` cleans the notes up
before they are judged: a key that bounces (the same key again within 30 ms) and touches softer than
the chosen floor are left out, a note that never ends is ended, and running status and note-on with velocity 0
are read as they should be. The limits are in **Settings > Piano and MIDI**. The pedal is shown and heard, and
kept with the take, but not judged. **Measure the delay** there times your setup, and scoring allows for it.

## Tests

```sh
cd server && ../.venv/bin/python -m pytest     # Python: 278 tests
cd web && npm test                             # TypeScript (vitest): 60 tests
cd web && npm run typecheck                    # tsc, strict
```

Results for the final commit of this build:

| Suite | Platform | Result |
|---|---|---|
| pytest, 285 tests | Linux, Python 3.11; and Python 3.14 with the FastAPI, Starlette and pydantic versions the Android app ships | all passed on both, except one that is only for Windows and is skipped here |
| vitest, 65 tests; `tsc -b`; `vite build` | Linux, Node 24 | all passed |

`server/tests/conftest.py` turns Claude Code off for every test (`PIANALYTICS_CLAUDE=0`); the Claude tests use a
fake runner. The test suite never calls the real CLI and costs nothing.

Older evidence scripts, kept for their measurements: they drive the screens of the first version and do not run
against the 3.0 interface as they are (need `pip install playwright` and a Chromium-based browser; each starts its own server
on a temporary data folder):

```sh
python server/scripts/capture_visualiser.py --full   # screenshots, replay recording, frame timing of the 5-min piece
python server/scripts/measure_live_latency.py        # input-to-frame latency of the live loop
python server/scripts/capture_teaching.py            # the teaching loop: plan, hints, demo, recap
```

Their output, with notes on how to read it, is in [docs/evidence](docs/evidence/README.md).

## How it fits together

```
MIDI file ──► score.py (bars, hands, key, tempo map) ──► analysis.py (quick guide) ───────────────────┐
                                                       └► Full AI course (background, optional):          │
                                                          claude -p Plan ─► plan.json ─► claude -p Generate ┴► guide.json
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
  starts. **In-time** steps are ordinary scored takes of a bar range. Each section's teaching mode and where
  you are in it are kept per piece (`lessons` table; `GET /api/pieces/{id}/lesson`,
  `PUT .../lesson/sections/{section}/mode`, `POST .../lesson/progress`). States saved before modes were per
  section are migrated on load: sections already started keep the mode they were being learnt in.

- **Fingering** (`fingering.py`). The quick guide's fingering is the cheapest path through what is comfortable
  for each pair of fingers (after Parncutt and others, 1997). It reproduces the printed fingering of the common
  scales and chords in `tests/test_fingering.py`, and where it is unsure it says nothing. When these rules change
  (`analysis.RULES`), quick guides made by older rules are made again; the sections and the progress stay.
- **Exercises** (`web/src/skills`). Made up and judged in the browser; the server keeps the result (`activity`
  table, `gamify.py`). Reading in time is judged by the browser's clock, less the measured delay.
- **What counts.** The simulated pianist's takes, and takes with only a few stray notes, are shown but never kept
  or rewarded (`gamify.enough`). A take stopped before the end is kept, but is never a clean run.
- **Accounts** (`cloud.py`). Optional. The app talks to a Pianalytics Server over HTTPS: records that only ever
  grow (takes, reviews, exercises) are joined, documents (titles, settings, lessons) go by the latest change, and
  mastery is merged section by section. The password is never stored; the token is kept in the app's database. The
  server is a separate program that answers only on a tailnet, and is not part of this repository.

The thresholds are starting values from the design note, meant to be tuned on the real piano:
`pianalytics/mastery.py` (`Thresholds`: 95% notes, tempo within 8%, timing within 8% of a beat, 2 clean
days; reviews after 1, 3, 7 days) and `pianalytics/aligner.py` (`AlignerConfig`: 60 ms / 120 ms).

## Claude Code runs

A course is generated only when you ask: choose **Full AI course** in the upload dialog
(`POST /api/pieces?build=full&plan_model=...&generate_model=...`), or press **Build the Full AI course** on a
course page (`POST /api/pieces/{id}/guide/regenerate` with `{"force": true, "plan_model": ..., "generate_model": ...}`).
**Quick guide** (`build=quick`) never runs a model. An upload with no choice (`build` left out) builds the
course only if the generator role is on in Settings. `GET /api/claude` says whether the CLI was found and which
models the planner and generator roles use. The quick guide is always written at once; a Full AI course is one
background job with two runs, each:

```sh
claude -p --output-format json --tools "" --no-session-persistence [--model <model>] --json-schema '<schema>' < prompt
```

from an empty temporary directory.

1. **Plan** (`planner` role, 10-minute timeout). The prompt holds the piece's bar-by-bar note list, the
   analyser's measurements and a rule-based draft plan. The answer must validate as `plan.json`
   (`pianalytics/course_plan.py`, `server/schema/plan.schema.json`): 4 to 16 bar sections covering every bar,
   each with a rationale, focus problems, drill outlines, mini-sections of 1 to 4 bars that tile it, and the
   50/70/100 ladder. If it fails validation twice, or the run fails, a rule-based plan is used instead and the
   plan's status records why. With no forced choice and the planner role off, the rule-based plan is used
   without a run.
2. **Generate** (`generator` role, 15-minute timeout). The prompt holds the same bars and the plan. The answer
   must validate as `guide.json` **and** keep the plan's sections and mini-sections exactly. If it fails twice,
   or the run fails, the quick guide stays.

Each step is retried once with the validation error. Both files and their status (who wrote them, model, cost,
error) are stored in SQLite (`plans` and `guides` tables), at `GET /api/pieces/{id}/course-plan` and
`GET /api/pieces/{id}/guide`. The course page shows which step is running and who planned and wrote the course.

**Progress.** The CLI runs with `--output-format stream-json --verbose --include-partial-messages`, so the
answer arrives as it is written (partial JSON of the structured output). `pianalytics/progress.py` counts the
sections in it as they appear, with their titles, and keeps a short log of each step (started, retried, failed,
done, cost). `GET /api/pieces/{id}/generation` returns that with the status; the course page's **AI plan** tab
polls it every 1.5 s and shows both steps, the sections being written, a progress bar and the log, then the plan
itself. Library cards show a one-line progress bar. While the model thinks, nothing arrives, so the bar creeps on
a time estimate; while it writes, it follows the characters written against the length expected for the
sections. The progress is kept in memory only, for runs since the app started.

Only the structured answer, model name, cost and duration are read from the CLI's events. The events themselves
are never logged or stored, because they carry session metadata.

The weekly recap can ask Claude to reword the rule-based recap (4-minute timeout). That is cached per week
and only redone after new practice.

**Cost.** Each run is billed to the signed-in Claude account. Earlier one-step guide runs on the CLI's default
model cost between $0.09 and $1.30 each for the small pieces the test suite generates; a Full AI course is two
runs, and a long piece costs more. On 2026-12-19 the two-step pipeline was run against the real CLI with
`claude-haiku-5-5` for both steps on an 8-bar generated study: about 1 min 40 s and $0.02-$0.17 per course
(plan 35-44 s, guide 48-68 s), both steps valid at the first attempt.
Set `PIANALYTICS_CLAUDE=0` to turn the integration off, or choose cheaper models per role in Settings.

## The installable apps

A version tag (`git tag v3.2.0 && git push origin v3.2.0`, matching `version` in `server/pyproject.toml`) runs
`.github/workflows/release.yml`, which tests, builds both apps and publishes them as a GitHub release with
`SHA256SUMS.txt`. Running the workflow by hand builds the files as artifacts without a release.

**Windows** (`packaging/windows`). `pianalytics.desktop` is the app: it starts the server on a free local
port, keeps data in `%LOCALAPPDATA%\Pianalytics` (log in `desktop.log`), opens Edge or Chrome in app mode on
it, and stops the server when that window closes. Starting it again while open just opens another window. On
first run it adds a one-minute practice piece. PyInstaller (`pianalytics.spec`) bundles Python, the server
and `web/dist` into one folder; Inno Setup (`pianalytics.iss`) makes a per-user installer of it. The workflow
smoke-tests the built exe (`Pianalytics.exe --smoke` checks the API, the page and the play WebSocket), then
installs it silently, checks the Start menu entry, smoke-tests the installed copy, installs it again over
itself with `/relaunch=1` (the update path) and checks that the app opens again, and uninstalls it.

**Updates (Windows).** The installed app updates itself (`pianalytics/updater.py`). About 5 s after it opens,
and every 6 hours, it reads the latest release's `SHA256SUMS.txt`, whose file names say which version is out (an
ordinary download address, without the API's limit of 60 requests an hour for each internet address). A check that
failed is tried again after 1, 5, 15 and 60 minutes. HTTPS trusts Mozilla's certificates (`certifi`) as well as
those of Windows (`net.py`). A newer version's `Pianalytics-<version>-windows-x64-setup.exe` is downloaded into `%LOCALAPPDATA%\Pianalytics\updates`
and checked against the release's `SHA256SUMS.txt`; a file that does not match is deleted. The verified
installer runs silently (`/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS`) when the window is
closed, or at once from the banner's **Restart to update**, which adds `/relaunch=1` so the installer opens the
app again (`[Run]` in `pianalytics.iss`). Settings > About switches this off (`updates.auto`) and has
**Check now**. `--smoke` runs the check too, so a build that cannot find updates fails (set `PIANALYTICS_OFFLINE=1`
to allow that without a network). The portable zip (no `unins000.exe` beside the exe) and runs from source never install anything;
they only show that a new version is out, with a link. Copies of 2.2.0 and earlier have no updater, and 2.3.0
stopped before its first check (the Edge relaunch fixed in 2.3.1): install the newest release by hand once.

```sh
cd web && npm ci && npm run build && cd ..
pip install "./server[midi]" "pyinstaller==6.*"
python packaging/version.py --win-resource      # Windows only: the exe's version resource
pyinstaller packaging/windows/pianalytics.spec --noconfirm   # -> dist/Pianalytics
iscc /DAppVersion=3.2.0 packaging\windows\pianalytics.iss   # -> dist/Pianalytics-3.2.0-windows-x64-setup.exe
```

**Android** (`packaging/android`). A Kotlin app that is one WebView. The page is the web app plus Python:
`build_bundle.py` puts together `app/src/main/assets/www` from `web/dist`, the Pyodide release (Python 3.14
compiled to WebAssembly), its pydantic, Starlette and anyio packages, FastAPI, mido and python-multipart, and
`server/pianalytics`. Every download is checked against a fixed hash. In the page, `web/shim.js` starts
Python and answers the app's `fetch('/api/...')` calls and its `/ws/play` WebSocket by calling the FastAPI app
directly (`pianalytics/embedded.py`); nothing listens on a port. Pyodide has
no threads, so sync endpoints run inline and the simulated pianist plays from an asyncio task. The database
is in `/data`, kept in IndexedDB and saved after every change. USB MIDI comes from Android's MIDI service:
`MidiBridge.kt` lists and opens devices for the page (`window.PianalyticsAndroid`) and passes every note on
and off, and the sustain pedal, through `MidiParser.kt`. Claude Code is off on Android.

```sh
cd web && npm ci && npm run build && cd ..
python packaging/android/build_bundle.py        # needs network the first time; cached in packaging/android/.cache
python packaging/android/test_bundle.py         # the page in headless Chromium (pip install ./server playwright)
cd packaging/android && ./gradlew testReleaseUnitTest assembleRelease -PappVersion=3.2.0   # JDK 17, Android SDK 34
```

Release signing reads `ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and
`ANDROID_KEY_PASSWORD`; the workflow fills them from the repository secrets `ANDROID_KEYSTORE_B64` (the
keystore, base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. Without them
the APK is signed with the debug key, and the workflow keeps it as a build artifact but does not publish it.
Keep the keystore: an update installs over an earlier version only if it is signed with the same key.

The release key is not in the repository secrets: each release APK is signed locally from a clean checkout of
the tag, with the keystore kept outside the repository, and added to the release with `gh release upload`:

```sh
export ANDROID_KEYSTORE_FILE=~/.config/pianalytics-release/pianalytics-release.jks ANDROID_KEY_ALIAS=pianalytics
export ANDROID_KEYSTORE_PASSWORD="$(cat ~/.config/pianalytics-release/keystore-password.txt)" ANDROID_KEY_PASSWORD="$ANDROID_KEYSTORE_PASSWORD"
cd packaging/android && ./gradlew assembleRelease -PappVersion=3.2.0
```

**Updates (Android).** `Updater.kt` reads the latest release's `SHA256SUMS.txt` when the app opens or comes back into
view (at most every 6 hours; 2 minutes after a check that failed), and at once from Settings > About > **Check now**
(`window.PianalyticsUpdates`, see `web/src/updates.ts`). If it lists a newer `Pianalytics-<version>-android.apk`, the
APK is downloaded into the app's cache, checked against that checksum, and checked to be this package, a higher version code and
signed with the same certificate as the installed app (otherwise Android could not install it over this copy).
The app then offers **Install**; it installs through a `PackageInstaller` session, after Android's own
confirmation (and, the first time, permission to install unknown apps). These are the app's only permissions:
`INTERNET` for the check and `REQUEST_INSTALL_PACKAGES`. Since the release APK is signed locally and uploaded
after the release is published, Android copies see an update only once that APK is on the release **and listed in
its `SHA256SUMS.txt`**: an APK that is not listed is not found. Debug builds never check.

To let the workflow sign and publish the APK itself, add those four secrets to the repository.

`python packaging/make_icons.py` redraws the app icons (Windows `.ico`, Android launcher icons).

## What has and has not been tested

| Area | Status |
|---|---|
| MIDI file parsing, guide schema, aligner, simulator, teaching rules, storage, API, WebSocket loop | Unit and integration tests, Windows and Linux. |
| Visualiser at 60 fps with the 5-minute piece | Measured in headless Edge: draw time p99 0.4 ms per frame. **Not** measured in a visible window on a vsync-locked display, and both whole-piece runs had other heavy load on the machine (see docs/evidence). |
| Live input to visualiser under 20 ms | Measured with the simulator and the virtual keyboard: p95 4.6-7.6 ms in the first measurement (machine load not recorded); p95 13-16 ms with a game running, with a few notes over 20 ms. **The USB and driver part of a real MIDI path is not included.** |
| Lesson flow in the browser (upload choice, Full AI course status through Plan and Generate, course page, per-section teaching modes, note-by-note, in-time takes, section done, player, replay, back buttons, play bars with pause, rewind and scrub in the player and every lesson step, a paused take, phone width) | Driven end to end in headless Chromium with the simulated pianist and the virtual keyboard; no console errors. Claude was replaced by a stand-in during those runs (a stub binary, or an injected runner returning valid plan and guide answers), so no real Claude run happened for the new flow. |
| Note-by-note listening on a real piano (`listen` over USB MIDI) | **Not tested on hardware.** Tested with a fake MIDI port (`tests/test_live.py`). |
| USB MIDI input (`MidiInputSource`) | **Not tested on hardware.** No MIDI device was connected during the build. Tested only by feeding mido messages to its callback from another thread and by the no-device error path. Unverified: port naming and selection on a real device, behaviour when the piano is switched off or unplugged mid-take, running status and note-on-velocity-0 handling from a real piano, real MIDI latency on Windows. |
| The sound of the piano (`/ws/midi`, `web/src/audio/live.ts`) | With a fake USB piano and headless Chromium, from the key press reaching the server to the first sounding sample leaving the page's audio graph, 30 notes each: median 2 ms, maximum 5 ms, also with the page's main thread kept busy 12 ms of every frame (3.0.0, in a lesson: 6 and 12 ms; busy: 10 and 17 ms). **Not included, and not measured on hardware:** the USB and driver part, and the sound device's own buffer, for which the shortest one on offer is asked. On Android the direct route from the shell to the audio thread was tested with a stand-in for the shell only. |
| Which piano and cable will be used | Unknown (the design note lists it as unverified). |
| Claude-written guides | Four real one-step runs happened earlier in development (all produced valid guides). The two-step Full AI course (Plan then Generate) is tested with fake runners in pytest, and was run twice against the real CLI on 2026-12-19 with `claude-haiku-5-5` for both steps on an 8-bar generated study: both runs produced a valid plan and a guide that kept to it at the first attempt, and the second run was watched in the browser (the AI plan tab's live sections, progress, log and plan; the Library card's progress). Longer pieces, other models and the retry path have not been run for real. |
| Updates | Windows: the updater is tested with a fake GitHub in pytest (download, checksum, tampered and unlisted files, restart, portable copies, switched off, offline), and its check, download and checksum were run against the real v3.1.0 release, also with no system certificates; the release workflow installs over an installed copy with `/relaunch=1` and checks that the app opens again. The full cycle on a person's PC (an installed 2.3.1 updating itself to a later release) has not happened yet, since 3.0 is the first release after it. Android: the rules are JVM unit-tested, the app compiles and passes lint, and Settings and the notice were tested with a stand-in for the shell; **the updater has not run on a device**. |
| Linux run script | `run.sh --demo` on a fresh tree in WSL Ubuntu 26.04 with uv: installed, imported, served the UI and API. ALSA was missing there, so the port list reported the error instead of ports. macOS: not tried. |
| Browsers other than Edge and headless Chromium | Not tried. |
| Windows app (PyInstaller build, installer) | The same spec was built with PyInstaller on Linux and the frozen app passed `--smoke` and the full browser drive (lessons, play bars, a paused take). The Windows build, the installer, a silent install, the installed app's smoke test and the uninstall run on the GitHub Windows runner in the release workflow. **Not run on a person's Windows PC**, and the app-mode window (Edge `--app`) was not seen on screen. |
| Accounts and sync | Two devices against a fake server in pytest, and the app against a real Pianalytics Server on one machine. **Not yet used from a second real device.** |
| The 3.0 interface | Driven in headless Chromium at phone, tablet and desktop sizes, dark and light by scripts, and reviewed on screenshots. Not tried in Firefox or Safari, nor with a real screen reader. |
| Android app | The page (`assets/www`) was tested in headless Chromium, at desktop and phone size with touch: Python starts in about 3.5 s, uploads, lessons, two-finger chords on the on-screen keys, a simulated take, a paused take, the data surviving a reload, and USB MIDI through a stand-in for the Android shell (`test_bundle.py`). The APK was built and inspected (package, version, no permissions, assets, signature), and the MIDI byte parser has JVM unit tests. **The APK has not been run on a phone, tablet or emulator** (no emulator could run on the build machine), so the WebView shell, the file picker, IndexedDB in the WebView and Android MIDI with a real piano are unverified. |
