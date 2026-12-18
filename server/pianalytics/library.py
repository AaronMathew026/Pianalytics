"""On-disk piece library: one folder per imported MIDI file, keyed by the file's hash.

    <data>/pieces/<id>/source.mid   the uploaded bytes
                       score.json   the parsed Score (cache)
                       guide.json   the learning guide, cached next to the file (teaching plan)
                       meta.json    title, original file name, import time

The library does blocking file I/O; the server calls it from a worker thread, never from the play loop.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from .score import Score, parse_midi

MAX_MIDI_BYTES = 8 * 1024 * 1024
_ID = re.compile(r"^[0-9a-f]{16}$")
_TAKE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


@dataclass
class PieceRecord:
    id: str
    sha256: str
    title: str
    source_file: str
    imported_at: str
    folder: Path

    def to_dict(self) -> dict:
        return {"id": self.id, "sha256": self.sha256, "title": self.title,
                "source_file": self.source_file, "imported_at": self.imported_at}


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        for attempt in range(5):  # Windows refuses to replace a file another thread has open; retry briefly
            try:
                os.replace(tmp, path)
                break
            except PermissionError:
                if attempt == 4:
                    raise
                time.sleep(0.02 * (attempt + 1))
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


class Library:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.pieces_dir = self.root / "pieces"
        self.pieces_dir.mkdir(parents=True, exist_ok=True)

    def folder(self, piece_id: str) -> Path:
        if not _ID.match(piece_id):
            raise KeyError(piece_id)
        return self.pieces_dir / piece_id

    def import_midi(self, data: bytes, filename: str) -> tuple[PieceRecord, Score, bool]:
        """Parse and store a MIDI file. Returns (record, score, created). Re-importing the same bytes is a no-op."""
        if len(data) > MAX_MIDI_BYTES:
            raise ValueError(f"MIDI file larger than {MAX_MIDI_BYTES // (1024 * 1024)} MB")
        sha = hashlib.sha256(data).hexdigest()
        piece_id = sha[:16]
        folder = self.pieces_dir / piece_id
        if (folder / "meta.json").exists():
            return self.get(piece_id), self.score(piece_id), False
        safe_name = os.path.basename(filename or "piece.mid")[:120] or "piece.mid"
        score = parse_midi(data, title=os.path.splitext(safe_name)[0])  # raises MidiParseError
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "source.mid").write_bytes(data)
        atomic_write_text(folder / "score.json", json.dumps(score.to_dict()))
        meta = {"id": piece_id, "sha256": sha, "title": score.title, "source_file": safe_name,
                "imported_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        atomic_write_text(folder / "meta.json", json.dumps(meta, indent=2))
        return self.get(piece_id), score, True

    def get(self, piece_id: str) -> PieceRecord:
        folder = self.folder(piece_id)
        try:
            meta = json.loads((folder / "meta.json").read_text(encoding="utf-8"))
        except FileNotFoundError:
            raise KeyError(piece_id) from None
        return PieceRecord(meta["id"], meta["sha256"], meta["title"], meta["source_file"], meta["imported_at"], folder)

    def list(self) -> list[PieceRecord]:
        out = []
        for d in sorted(self.pieces_dir.iterdir()):
            if d.is_dir() and _ID.match(d.name) and (d / "meta.json").exists():
                out.append(self.get(d.name))
        return sorted(out, key=lambda r: r.imported_at, reverse=True)

    def score(self, piece_id: str) -> Score:
        folder = self.folder(piece_id)
        try:
            return Score.from_dict(json.loads((folder / "score.json").read_text(encoding="utf-8")))
        except FileNotFoundError:
            raise KeyError(piece_id) from None

    def guide_path(self, piece_id: str) -> Path:
        return self.folder(piece_id) / "guide.json"

    def read_guide_text(self, piece_id: str) -> str | None:
        try:
            return self.guide_path(piece_id).read_text(encoding="utf-8")
        except FileNotFoundError:
            return None

    def write_guide_text(self, piece_id: str, text: str) -> None:
        atomic_write_text(self.guide_path(piece_id), text)

    # -- takes (recorded or simulated attempts, for replay) ---------------------------------------------
    def save_take(self, piece_id: str, take: dict, take_id: str | None = None) -> str:
        take_id = take_id or datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%f")
        if not _TAKE_ID.match(take_id):
            raise ValueError("bad take id")
        take = {"id": take_id, "piece_id": piece_id, **take}
        atomic_write_text(self.folder(piece_id) / "takes" / f"{take_id}.json", json.dumps(take))
        return take_id

    def list_takes(self, piece_id: str) -> list[dict]:
        d = self.folder(piece_id) / "takes"
        if not d.exists():
            return []
        out = []
        for f in sorted(d.glob("*.json"), reverse=True):
            t = json.loads(f.read_text(encoding="utf-8"))
            out.append({"id": t["id"], "passage": t["passage"], "note_accuracy": t["summary"]["note_accuracy"],
                        "label": t.get("label")})
        return out

    def get_take(self, piece_id: str, take_id: str) -> dict:
        if not _TAKE_ID.match(take_id):
            raise KeyError(take_id)
        try:
            return json.loads((self.folder(piece_id) / "takes" / f"{take_id}.json").read_text(encoding="utf-8"))
        except FileNotFoundError:
            raise KeyError(take_id) from None
