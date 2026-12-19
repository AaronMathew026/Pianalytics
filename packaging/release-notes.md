Pianalytics {VERSION}: a piece-based piano tutor. Upload a MIDI file, learn it a section at a time with
falling notes, and get scored takes from your USB MIDI piano.

## New in {VERSION}

- **Tick a section as already complete.** On a course page, tick a section you can already play, from its
  number or its card. It counts as mastered and the next section opens. Untick it to put its earlier
  progress back.
- A new README with animated diagrams of how courses, teaching modes and the tempo ladder work.

## Install

**Windows 10 and 11:** download `Pianalytics-{VERSION}-windows-x64-setup.exe` and run it. It installs for
your user only (no administrator rights) and adds Pianalytics to the Start menu. Windows SmartScreen may say
"Windows protected your PC", because the installer is not code-signed: choose **More info**, then **Run
anyway**. Your pieces and progress are kept in `%LOCALAPPDATA%\Pianalytics`. The app opens in its own
window using Microsoft Edge, which every Windows 10 and 11 PC has.
`Pianalytics-{VERSION}-windows-x64-portable.zip` is the same app without an installer: unzip it and run
`Pianalytics.exe`.

**Android 8 and later:** download `Pianalytics-{VERSION}-android.apk` on the phone or tablet and open it.
Android asks you to allow installs from your browser or file manager ("Install unknown apps") the first
time. The app needs no permissions and works offline. A USB MIDI piano connects with a USB OTG cable or
adapter.

`SHA256SUMS.txt` lists the checksum of every file.

## What works where

| | Windows | Android |
| --- | --- | --- |
| Courses, lessons (note by note, in time), the play bar, the player, recap | yes | yes |
| USB MIDI piano | yes | yes (Android's MIDI service) |
| Full AI course (Claude Code plans and writes the course) | yes, with Claude Code installed and signed in | no: courses use the quick guide |

## Known limits of this release

- The Android app was built and its page was tested in Chromium, but it has not yet been run on a phone,
  tablet or emulator, and USB MIDI on Android has not been tried with a real piano.
- The Windows installer was built and smoke-tested (install, start, uninstall) on a GitHub Windows runner,
  not on a person's PC.
- The installer and the APK are not signed by a recognised publisher, so Windows and Android warn before
  installing.
