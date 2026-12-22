Pianalytics {VERSION}: a piano teacher for the computer or phone next to your digital piano. Pick a starter piece or
bring a MIDI file, learn it a section at a time, and get scored takes from your USB MIDI piano.

## New in 3.1

**Your piano, always heard.** While Pianalytics is open, what you play on a connected piano sounds through the app on
every screen, also during takes.

- **A mute button at the top** of every screen (or the M key). It silences your own playing, not the pieces, and is
  remembered on each device.
- **Less delay from key to sound.** Notes now go straight to the audio thread, the app asks for the shortest sound
  buffer, and the piano recordings start at the hammer. If the sound crackles, choose **Steady** in Settings > Sound
  and open the app again. Bluetooth headphones and speakers add a delay of their own.
- Your piano and the pieces each have their own volume, and pausing a piece no longer cuts off notes you hold.
- If another program is using the piano, the app says so and connects when it is free. On Windows usually only one
  program can use a piano at a time.

**Made for tablets.** A slim icon bar in landscape, columns that use the full width in portrait, larger buttons and
lesson keys, and slightly larger text.

## New in 3.0

**A new interface.** Every screen is redrawn: one calm look, clear next steps, smooth motion, and a layout that
works from a small phone to a wide screen, by mouse, touch or keyboard.

- **Today** shows the section to practise next, your daily goal, the week, and a session of reviews and new bars
  that you can start with one button.
- **Library** with search, favourites and tags, and **twelve starter pieces**, from Hot Cross Buns to Für Elise.
- **Lessons** teach each hand on its own first. In time, you can follow **falling notes or sheet music**, and the
  notes take the colour of how you played them.
- **The player** has sheet music, a metronome, transposition, and a loop that gets 5% faster each time.
- **Progress** has a practice calendar, accuracy over time, your hardest bars, and achievements.

**Exercises.** Free play that names your chords and records your ideas; sight reading at your own pace or in time;
ear training; and scales, arpeggios and chords in every key, with fingering.

**Better note detection.** Key bounce and ghost touches are left out, notes that hang are ended, the sustain pedal
is read, the piano connects again by itself, and a short test measures your setup's delay so scoring allows for it.
On a piano, the keys of a chord must now go down together.

**Make it yours.** Theme, background, accent, text size, motion, the colours and shape of the notes, what Today shows,
how strict the scoring is, and a profile with a picture and banner.

**Accounts on your own server (optional).** Pieces, courses, progress, settings and your profile on every device, plus
shared pieces and a practice table. It works with a Pianalytics Server on your own Tailscale network. There is no
public service, and that server program is not published yet. Without an account everything stays on your device.

## Changed

- **Fingering in quick guides was sometimes wrong.** It is worked out anew and checked against the printed fingering
  of common scales and chords; where the app is unsure it now says nothing. Pieces you already have are updated the
  next time you open them, and your progress stays.
- Takes by the simulated pianist, and takes with only a few stray notes, are shown but no longer kept or rewarded.
- A take you stop before the end no longer counts as a clean run.

## Install

**Windows 10 and 11:** download `Pianalytics-{VERSION}-windows-x64-setup.exe` and run it. It installs for
your user only (no administrator rights) and adds Pianalytics to the Start menu. Windows SmartScreen may say
"Windows protected your PC", because the installer is not code-signed: choose **More info**, then **Run
anyway**. Your pieces and progress are kept in `%LOCALAPPDATA%\Pianalytics`. The app opens in its own
window using Microsoft Edge, which every Windows 10 and 11 PC has. Pianalytics 2.3.1 and later update themselves; install
over older versions by hand.
`Pianalytics-{VERSION}-windows-x64-portable.zip` is the same app without an installer: unzip it and run
`Pianalytics.exe`.

**Android 8 and later:** download `Pianalytics-{VERSION}-android.apk` on the phone or tablet and open it.
Android asks you to allow installs from your browser or file manager ("Install unknown apps") the first
time. The app works offline; it uses the network only to check for updates and, if you sign in, to reach your own
server. A USB MIDI piano connects with a USB OTG cable or adapter.

`SHA256SUMS.txt` lists the checksum of every file.

## What works where

| | Windows | Android |
| --- | --- | --- |
| Lessons, sheet music, the player, exercises, progress, accounts | yes | yes |
| USB MIDI piano | yes | yes (Android's MIDI service) |
| Full AI course (Claude Code plans and writes the course) | yes, with Claude Code installed and signed in | no: courses use the quick guide |

## Known limits of this release

- **It has not been tried with a real piano yet.** Note detection and the piano's sound are tested with simulated
  MIDI messages, and the delay has not been measured on real hardware.
- The Android app's page was tested in Chromium, but the app has not been run on a phone, tablet or emulator.
- This version's Windows installer was built and smoke-tested (install, start, update in place, uninstall) on a
  GitHub Windows runner only.
- Sheet music is worked out from the MIDI file. It is not the printed score, and pieces played freely, without a
  steady beat, are shown as falling notes only.
- The installer and the APK are not signed by a recognised publisher, so Windows and Android warn before
  installing.
