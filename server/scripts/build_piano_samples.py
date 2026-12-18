"""Build the sampled grand in web/public/piano from Salamander Grand Piano V3 FLACs.

    python server/scripts/build_piano_samples.py SRC_DIR [--license LICENSE_FILE]

SRC_DIR holds ``<Note>v<layer>.flac`` files from https://github.com/sfzinstruments/SalamanderGrandPiano
(Samples/), velocity layers 4, 8, 12 and 16 of the 16, all 30 sampled notes (A0 to C8 in minor thirds).
Salamander Grand Piano by Alexander Holm is licensed CC BY 3.0; see web/public/piano/README.md.

What this does to each sample (the modifications the licence asks us to state):
* mixes the stereo pair to mono;
* trims the silence before the hammer strike (to 2 ms before the first sample above -50 dBFS), so a note
  sounds as soon as it is triggered;
* shortens it by register (10 s at A0 down to 2.5 s at C8) with a 0.4 s cosine fade at the end;
* applies one gain to every sample (the loudest peak lands at -1 dBFS), keeping the layers' relative levels;
* encodes Ogg Vorbis at 48 kHz.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "web" / "public" / "piano"
LAYERS = {4: (1, 44), 8: (45, 74), 12: (75, 100), 16: (101, 127)}  # Salamander layer -> MIDI velocity range
NOTE_INDEX = {"C": 0, "C#": 1, "D": 2, "D#": 3, "E": 4, "F": 5, "F#": 6, "G": 7, "G#": 8, "A": 9, "A#": 10, "B": 11}
NAME = re.compile(r"^([A-G]#?)(\d)v(\d+)\.flac$")
FADE_S = 0.4
ONSET_DB = -50.0
PRE_ONSET_S = 0.002


def midi_of(name: str, octave: int) -> int:
    return 12 * (octave + 1) + NOTE_INDEX[name]


def length_for(midi: int) -> float:
    """Kept length in seconds: long in the bass (where notes ring), short at the top."""
    t = (midi - 21) / (108 - 21)
    return 10.0 * (1 - t) + 2.5 * t


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("src", type=Path)
    ap.add_argument("--license", type=Path, help="the Salamander repository's LICENSE file, copied next to the samples")
    ap.add_argument("--quality", type=float, default=0.35, help="Vorbis compression level 0 (best) to 1")
    args = ap.parse_args()

    found: list[tuple[int, int, Path]] = []
    for f in sorted(args.src.iterdir()):
        m = NAME.match(f.name)
        if m and int(m.group(3)) in LAYERS:
            found.append((midi_of(m.group(1), int(m.group(2))), int(m.group(3)), f))
    notes = sorted({n for n, _, _ in found})
    if len(found) != len(notes) * len(LAYERS) or len(notes) != 30:
        raise SystemExit(f"expected 30 notes x {len(LAYERS)} layers, found {len(found)} files for {len(notes)} notes")

    processed: dict[tuple[int, int], np.ndarray] = {}
    rate = None
    for midi, layer, path in found:
        data, sr = sf.read(path, dtype="float64", always_2d=True)
        rate = rate or sr
        if sr != rate:
            raise SystemExit(f"{path.name}: sample rate {sr}, expected {rate}")
        mono = data.mean(axis=1)
        above = np.flatnonzero(np.abs(mono) > 10 ** (ONSET_DB / 20))
        start = max(0, int(above[0]) - int(PRE_ONSET_S * sr)) if above.size else 0
        keep = int(length_for(midi) * sr)
        x = mono[start:start + keep].copy()
        fade = min(len(x), int(FADE_S * sr))
        x[-fade:] *= 0.5 * (1 + np.cos(np.linspace(0, np.pi, fade)))
        processed[(midi, layer)] = x
    gain = 10 ** (-1 / 20) / max(np.abs(x).max() for x in processed.values())

    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)
    samples = []
    total = 0
    for (midi, layer), x in sorted(processed.items()):
        fname = f"m{midi:03d}v{layer:02d}.ogg"
        sf.write(OUT / fname, (x * gain).astype(np.float32), rate, format="OGG", subtype="VORBIS", compression_level=args.quality)
        total += (OUT / fname).stat().st_size
        samples.append({"file": fname, "midi": midi, "layer": layer, "velocity": list(LAYERS[layer]),
                        "seconds": round(len(x) / rate, 3)})
    manifest = {"name": "Salamander Grand Piano V3 (subset)", "author": "Alexander Holm", "license": "CC BY 3.0",
                "sample_rate": rate, "notes": notes, "layers": {str(k): list(v) for k, v in LAYERS.items()}, "samples": samples}
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    if args.license:
        shutil.copyfile(args.license, OUT / "LICENSE-Salamander.txt")
    (OUT / "README.md").write_text(README, encoding="utf-8")
    print(f"wrote {len(samples)} samples, {total / 1e6:.1f} MB, to {OUT}")


README = """# Piano samples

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
"""

if __name__ == "__main__":
    main()
