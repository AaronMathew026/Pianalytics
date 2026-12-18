"""Progress store (SQLite, standard library): attempts, section states and per-bar failure streaks.

Called from worker threads only (after a take, or for plan/recap requests), never in the play loop. Each
call opens its own short-lived connection, so it is safe from any thread.
"""
from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from pathlib import Path

from .mastery import SectionState

SCHEMA = """
CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    piece_id TEXT NOT NULL, section_id TEXT, day TEXT NOT NULL, at TEXT NOT NULL, step TEXT,
    first_bar INTEGER NOT NULL, last_bar INTEGER NOT NULL, tempo_percent REAL NOT NULL, hands TEXT NOT NULL,
    whole_section INTEGER NOT NULL, note_accuracy REAL NOT NULL, timing_error_beats REAL NOT NULL,
    played_bpm REAL NOT NULL, target_bpm REAL NOT NULL, clean INTEGER NOT NULL, take_id TEXT,
    bars TEXT NOT NULL, feedback TEXT
);
CREATE INDEX IF NOT EXISTS attempts_piece_day ON attempts(piece_id, day);
CREATE TABLE IF NOT EXISTS sections (
    piece_id TEXT NOT NULL, layout TEXT NOT NULL, states TEXT NOT NULL, PRIMARY KEY (piece_id)
);
CREATE TABLE IF NOT EXISTS bar_streaks (
    piece_id TEXT NOT NULL, bar INTEGER NOT NULL, streak INTEGER NOT NULL, PRIMARY KEY (piece_id, bar)
);
"""


class ProgressStore:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as db:
            db.executescript(SCHEMA)

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        return db

    # attempts ------------------------------------------------------------------------------------------
    def add_attempt(self, piece_id: str, a: dict) -> int:
        with closing(self._connect()) as db, db:
            cur = db.execute(
                "INSERT INTO attempts (piece_id, section_id, day, at, step, first_bar, last_bar, tempo_percent, hands, whole_section,"
                " note_accuracy, timing_error_beats, played_bpm, target_bpm, clean, take_id, bars, feedback)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (piece_id, a.get("section_id"), a["day"], a["at"], a.get("step"), a["first_bar"], a["last_bar"], a["tempo_percent"],
                 a["hands"], int(a["whole_section"]), a["note_accuracy"], a["timing_error_beats"], a["played_bpm"], a["target_bpm"],
                 int(a["clean"]), a.get("take_id"), json.dumps(a["bars"]), json.dumps(a.get("feedback"))))
            return int(cur.lastrowid)

    def attempts(self, piece_id: str, since_day: str | None = None) -> list[dict]:
        q = "SELECT * FROM attempts WHERE piece_id = ?"
        args: list = [piece_id]
        if since_day:
            q += " AND day >= ?"
            args.append(since_day)
        with closing(self._connect()) as db:
            rows = db.execute(q + " ORDER BY id", args).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["bars"] = json.loads(d["bars"])
            d["feedback"] = json.loads(d["feedback"]) if d["feedback"] else None
            d["clean"] = bool(d["clean"])
            d["whole_section"] = bool(d["whole_section"])
            out.append(d)
        return out

    # section states ------------------------------------------------------------------------------------
    def section_states(self, piece_id: str, layout: list[tuple[str, int, int]]) -> list[SectionState] | None:
        """Stored states if they were saved for this exact section layout, else None."""
        with closing(self._connect()) as db:
            row = db.execute("SELECT layout, states FROM sections WHERE piece_id = ?", (piece_id,)).fetchone()
        if row is None or json.loads(row["layout"]) != [list(x) for x in layout]:
            return None
        return [SectionState.from_dict(d) for d in json.loads(row["states"])]

    def save_section_states(self, piece_id: str, layout: list[tuple[str, int, int]], states: list[SectionState]) -> None:
        with closing(self._connect()) as db, db:
            db.execute("INSERT OR REPLACE INTO sections (piece_id, layout, states) VALUES (?,?,?)",
                       (piece_id, json.dumps([list(x) for x in layout]), json.dumps([s.to_dict() for s in states])))

    # bar streaks ---------------------------------------------------------------------------------------
    def streaks(self, piece_id: str) -> dict[int, int]:
        with closing(self._connect()) as db:
            return {r["bar"]: r["streak"] for r in db.execute("SELECT bar, streak FROM bar_streaks WHERE piece_id = ?", (piece_id,))}

    def save_streaks(self, piece_id: str, streaks: dict[int, int]) -> None:
        with closing(self._connect()) as db, db:
            db.executemany("INSERT OR REPLACE INTO bar_streaks (piece_id, bar, streak) VALUES (?,?,?)",
                           [(piece_id, b, s) for b, s in streaks.items()])
