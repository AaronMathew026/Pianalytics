Pianalytics {VERSION}: a piece-based piano tutor. Upload a MIDI file, learn it a section at a time with
falling notes, and get scored takes from your USB MIDI piano.

## Fixed in {VERSION}

- **The Windows app could open on "127.0.0.1 refused to connect".** When Windows gave the app a compatibility
  setting, Edge restarted itself as it opened the window; the app took that for the window closing and
  stopped. It now starts Edge without that setting and stays running for as long as its window is open.
  Pianalytics 2.3.0 could not update itself past this, so install this version by hand once; later versions
  arrive automatically.

## New in 2.3

- **Watch Claude build your course.** A course page now has two tabs: **Quick guide** (or **Full AI course**
  once it has arrived) and **AI plan**. The AI plan tab shows both steps live while Claude Code works: a
  progress bar, each section as Claude writes it, how long each step took and what it cost, and a log of what
  happened. When step 1 is done the plan itself appears: the teaching approach, and for every section why it
  starts and ends where it does, what it works on, the drills and the mini-sections. Library cards show a
  progress bar too.
- **Automatic updates.** The Windows app downloads new versions in the background and installs them when you
  close it, or straight away with **Restart to update** (switch this off in Settings > Updates). The Android
  app downloads a new version when it opens and asks you to install it. From this version on, you will not
  need to download Pianalytics by hand again.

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
time. The app works offline; it uses the network only to check for updates, and asks before installing
one. A USB MIDI piano connects with a USB OTG cable or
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
  tablet or emulator, and USB MIDI on Android has not been tried with a real piano. Its updater is built and
  unit-tested but has not been run on a device either.
- Copies of Pianalytics 2.3.0 and earlier cannot update to this version themselves: install it by hand once.
- The Windows installer was built and smoke-tested (install, start, update in place, uninstall) on a GitHub
  Windows runner, not on a person's PC. The updater's download and checksum check were tried against the real
  GitHub release.
- The installer and the APK are not signed by a recognised publisher, so Windows and Android warn before
  installing.
