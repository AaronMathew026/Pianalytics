# Piano samples

These are derived from **Salamander Grand Piano V3** by **Alexander Holm**, a Yamaha C5 recorded with two
AKG C414 microphones, licensed under the
[Creative Commons Attribution 3.0 Unported licence](https://creativecommons.org/licenses/by/3.0/)
(full text: `LICENSE-Salamander.txt`).

Source: <https://archive.org/details/SalamanderGrandPianoV3>, via the sfz remap at
<https://github.com/sfzinstruments/SalamanderGrandPiano> (files `Samples/<note>v<layer>.flac`).

**Changes made** (by `server/scripts/build_piano_samples.py` in this repository): 4 of the 16 velocity
layers (4, 8, 12, 16) of the 30 sampled notes; mixed to mono; silence before the hammer strike trimmed;
shortened by register (10 s at A0 down to 2.5 s at C8) with a 0.4 s fade-out; one common gain so the
loudest sample peaks at -1 dBFS; encoded as Ogg Vorbis. The release noise, pedal noise and string
resonance samples of the original are not used.

These samples are not CC0: reuse them under CC BY 3.0, crediting Alexander Holm as above.
