"""The one SQLite database: pieces, plans, guides, sections, mastery, reviews, takes, profile and settings.

Standard library only. Every call opens a short-lived connection (WAL mode, foreign keys on), so the store
can be used from any worker thread; it is never called from the play loop itself.

Same-file rule: a piece's id is the first 16 hex digits of the SHA-256 of its bytes, and ``sha256`` is
unique, so uploading the same file again (under any name) returns the existing piece and its progress.
"""
from __future__ import annotations

import hashlib
import json
import logging
import secrets
import sqlite3
import threading
import time
from contextlib import closing
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from pydantic import ValidationError

from .gamify import level_info, streak_from_days
from .mastery import SectionState
from .pictures import PERSONAL
from .score import MidiParseError, Score, parse_midi
from .settings import SECTIONS, Settings

log = logging.getLogger(__name__)

SCHEMA_VERSION = 3  # 2: lessons; 3: activity ledger, person, piece details, cloud sync
DB_NAME = "pianalytics.sqlite"  # inside the data folder
MAX_MIDI_BYTES = 8 * 1024 * 1024
GEN_STATUS = ("pending", "running", "done", "failed")

SCHEMA = """
CREATE TABLE IF NOT EXISTS pieces (
    id TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    source_file TEXT NOT NULL,
    midi BLOB NOT NULL,
    score_json TEXT NOT NULL,
    bars INTEGER NOT NULL,
    notes INTEGER NOT NULL,
    duration_s REAL NOT NULL,
    key TEXT,
    bpm REAL,
    imported_at TEXT NOT NULL,
    last_played_at TEXT
);
CREATE TABLE IF NOT EXISTS plans (
    piece_id TEXT PRIMARY KEY REFERENCES pieces(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed')),
    generator TEXT CHECK (generator IN ('model', 'fallback')),
    model TEXT,
    plan_json TEXT,
    error TEXT,
    cost_usd REAL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS guides (
    piece_id TEXT PRIMARY KEY REFERENCES pieces(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed')),
    generator TEXT CHECK (generator IN ('model', 'fallback')),
    model TEXT,
    guide_json TEXT,
    error TEXT,
    cost_usd REAL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sections (
    piece_id TEXT NOT NULL REFERENCES pieces(id) ON DELETE CASCADE,
    section_id TEXT NOT NULL,
    ord INTEGER NOT NULL,
    first_bar INTEGER NOT NULL,
    last_bar INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    difficulty INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (piece_id, section_id),
    CHECK (first_bar >= 1 AND last_bar >= first_bar)
);
CREATE TABLE IF NOT EXISTS mastery (
    piece_id TEXT NOT NULL,
    section_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('locked', 'learning', 'mastered', 'retained')),
    rung INTEGER NOT NULL,
    clean_days TEXT NOT NULL DEFAULT '[]',
    mastered_on TEXT,
    review_base TEXT,
    review_index INTEGER NOT NULL DEFAULT 0,
    last_review TEXT,
    lapses INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (piece_id, section_id),
    FOREIGN KEY (piece_id, section_id) REFERENCES sections(piece_id, section_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    piece_id TEXT NOT NULL REFERENCES pieces(id) ON DELETE CASCADE,
    section_id TEXT NOT NULL,
    due_on TEXT NOT NULL,
    taken_on TEXT NOT NULL,
    passed INTEGER NOT NULL,
    take_id TEXT
);
CREATE TABLE IF NOT EXISTS takes (
    id TEXT PRIMARY KEY,
    piece_id TEXT NOT NULL REFERENCES pieces(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    day TEXT NOT NULL,
    section_id TEXT,
    session_step TEXT,
    source TEXT,
    label TEXT,
    first_bar INTEGER NOT NULL,
    last_bar INTEGER NOT NULL,
    tempo_percent REAL NOT NULL,
    hands TEXT NOT NULL,
    whole_section INTEGER NOT NULL DEFAULT 0,
    clean INTEGER NOT NULL DEFAULT 0,
    note_accuracy REAL NOT NULL,
    timing_error_beats REAL NOT NULL,
    played_bpm REAL NOT NULL,
    target_bpm REAL NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    xp INTEGER NOT NULL DEFAULT 0,
    bars_json TEXT NOT NULL DEFAULT '[]',
    feedback_json TEXT,
    record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS takes_piece_day ON takes(piece_id, day);
CREATE INDEX IF NOT EXISTS takes_day ON takes(day);
CREATE TABLE IF NOT EXISTS coach_streaks (
    piece_id TEXT NOT NULL REFERENCES pieces(id) ON DELETE CASCADE,
    bar INTEGER NOT NULL,
    streak INTEGER NOT NULL,
    PRIMARY KEY (piece_id, bar)
);
CREATE TABLE IF NOT EXISTS profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    xp INTEGER NOT NULL DEFAULT 0,
    lifetime_score INTEGER NOT NULL DEFAULT 0,
    takes INTEGER NOT NULL DEFAULT 0,
    streak_current INTEGER NOT NULL DEFAULT 0,
    streak_best INTEGER NOT NULL DEFAULT 0,
    streak_last_day TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS recaps (
    scope TEXT NOT NULL,
    week_end TEXT NOT NULL,
    takes INTEGER NOT NULL,
    text TEXT NOT NULL,
    model TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (scope, week_end)
);
CREATE TABLE IF NOT EXISTS lessons (
    piece_id TEXT PRIMARY KEY REFERENCES pieces(id) ON DELETE CASCADE,
    state_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
    section TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS activity (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    day TEXT NOT NULL,
    created_at TEXT NOT NULL,
    piece_id TEXT,
    xp INTEGER NOT NULL DEFAULT 0,
    score INTEGER NOT NULL DEFAULT 0,
    seconds REAL NOT NULL DEFAULT 0,
    detail_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS activity_day ON activity(day);
CREATE TABLE IF NOT EXISTS person (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    visible INTEGER NOT NULL DEFAULT 0,
    custom_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS person_images (
    kind TEXT PRIMARY KEY CHECK (kind IN ('avatar', 'banner')),
    type TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS pictures (
    key TEXT PRIMARY KEY,
    meta_json TEXT NOT NULL,
    image BLOB,
    source BLOB,
    sha256 TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cloud (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_state (
    collection TEXT NOT NULL,
    key TEXT NOT NULL,
    hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (collection, key)
);
"""
TABLES = ("pieces", "plans", "guides", "sections", "mastery", "reviews", "takes", "coach_streaks", "profile", "recaps", "lessons",
          "settings", "activity", "person", "person_images", "pictures", "cloud", "sync_state")


class PieceError(ValueError):
    """The upload is not a usable MIDI file."""


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def new_take_id() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(3)


@dataclass(frozen=True)
class Piece:
    id: str
    sha256: str
    title: str
    source_file: str
    bars: int
    notes: int
    duration_s: float
    key: str | None
    bpm: float | None
    imported_at: str
    last_played_at: str | None
    composer: str = ""
    tags: tuple[str, ...] = ()
    favourite: bool = False
    updated_at: int = 0  # ms: the last change to the title, composer, tags or star
    cover: dict | None = None  # its own cover: PictureMeta, with "v", a version for the address of its picture (if it has one)

    def to_dict(self) -> dict:
        return self.__dict__ | {"tags": list(self.tags)}


_PIECE_COLS = ("id, sha256, title, source_file, bars, notes, duration_s, key, bpm, imported_at, last_played_at, composer, tags_json,"
               " favourite, updated_at, (SELECT json_object('meta', json(c.meta_json), 'v', CASE WHEN c.image IS NOT NULL THEN substr(c.sha256, 1, 12) END)"
               " FROM pictures c WHERE c.key = pieces.id) AS cover")
# columns added since version 1, for databases that have the tables without them
_ADDED = (("pieces", "composer", "TEXT NOT NULL DEFAULT ''"), ("pieces", "tags_json", "TEXT NOT NULL DEFAULT '[]'"),
          ("pieces", "favourite", "INTEGER NOT NULL DEFAULT 0"), ("pieces", "updated_at", "INTEGER NOT NULL DEFAULT 0"),
          ("settings", "updated_at", "INTEGER NOT NULL DEFAULT 0"))


def _piece(row: sqlite3.Row) -> Piece:
    d = dict(row)
    d["tags"], d["favourite"] = tuple(json.loads(d.pop("tags_json"))), bool(d["favourite"])
    if d["cover"]:
        cover = json.loads(d["cover"])
        d["cover"] = cover["meta"] | {"v": cover["v"]}
    return Piece(**d)


class Store:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._scores: dict[str, Score] = {}
        self._score_lock = threading.Lock()
        with closing(self._connect()) as db, db:
            db.executescript(SCHEMA)
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version > SCHEMA_VERSION:
                raise RuntimeError(f"database {self.path} is from a newer Pianalytics (schema {version})")
            for table, column, decl in _ADDED:
                if column not in {r[1] for r in db.execute(f"PRAGMA table_info({table})")}:
                    db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")
            db.execute("INSERT OR IGNORE INTO profile (id, created_at) VALUES (1, ?)", (now_iso(),))
            db.execute("INSERT OR IGNORE INTO person (id) VALUES (1)")
            if version < 3:
                self._takes_to_activity(db)
            db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    @staticmethod
    def _takes_to_activity(db: sqlite3.Connection) -> None:
        """Version 3 counts XP, score, practice days and streaks from the activity ledger. Fill it from the takes,
        and cover what only the old running totals knew (takes of pieces since deleted) with one baseline row."""
        for r in db.execute("SELECT id, day, created_at, piece_id, xp, score, record_json FROM takes").fetchall():
            p = json.loads(r["record_json"]).get("passage", {})
            seconds = max(0.0, float(p.get("end_time") or 0) - float(p.get("lead_in") or 0))
            db.execute("INSERT OR IGNORE INTO activity (id, kind, day, created_at, piece_id, xp, score, seconds) VALUES (?,'take',?,?,?,?,?,?)",
                       (r["id"], r["day"], r["created_at"], r["piece_id"], r["xp"], r["score"], round(seconds, 1)))
        old = db.execute("SELECT * FROM profile WHERE id = 1").fetchone()
        if not old["streak_last_day"]:
            return
        have = db.execute("SELECT COALESCE(SUM(xp), 0), COALESCE(SUM(score), 0), COUNT(*) FROM activity").fetchone()
        last = date.fromisoformat(old["streak_last_day"])
        days = {r[0] for r in db.execute("SELECT DISTINCT day FROM activity")}
        missing = [d for i in range(old["streak_current"]) if (d := (last - timedelta(days=i)).isoformat()) not in days]
        gap = [max(0, old["xp"] - have[0]), max(0, old["lifetime_score"] - have[1]), max(0, old["takes"] - have[2])]
        if any(gap) and not missing:
            missing = [last.isoformat()]
        for i, d in enumerate(missing):
            xp, score, takes = gap if i == 0 else (0, 0, 0)
            db.execute("INSERT INTO activity (id, kind, day, created_at, xp, score, detail_json) VALUES (?,'earlier',?,?,?,?,?)",
                       (f"earlier-{secrets.token_hex(8)}", d, now_iso(), xp, score, json.dumps({"takes": takes})))

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("PRAGMA journal_mode = WAL")
        return db

    def tables(self) -> list[str]:
        with closing(self._connect()) as db:
            return [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]

    # pieces -----------------------------------------------------------------------------------------------
    def import_piece(self, data: bytes, filename: str, title: str | None = None) -> tuple[Piece, bool]:
        """Parse and store a MIDI file. Returns ``(piece, created)``; the same bytes again give ``created=False``."""
        if not data:
            raise PieceError("the file is empty")
        if len(data) > MAX_MIDI_BYTES:
            raise PieceError(f"the file is larger than {MAX_MIDI_BYTES // (1024 * 1024)} MB")
        sha = hashlib.sha256(data).hexdigest()
        existing = self._piece_where("sha256 = ?", sha)
        if existing is not None:
            return existing, False
        name = Path(filename or "piece.mid").name[:200]
        try:
            score = parse_midi(data, title=(title or Path(name).stem).strip() or "Untitled")
        except Exception as exc:  # MidiParseError, or mido's own errors on a corrupt file
            raise PieceError(str(exc) if isinstance(exc, MidiParseError) and str(exc).rstrip(": ") else "not a readable MIDI file") from exc
        piece_id = sha[:16]
        with closing(self._connect()) as db, db:
            db.execute(
                "INSERT OR IGNORE INTO pieces (id, sha256, title, source_file, midi, score_json, bars, notes, duration_s, key, bpm,"
                " imported_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (piece_id, sha, score.title, name, sqlite3.Binary(data), json.dumps(score.to_dict(), separators=(",", ":")),
                 len(score.bars), len(score.notes), round(score.duration, 3), score.key, round(score.initial_bpm, 2), now_iso()))
        with self._score_lock:
            self._scores[piece_id] = score
        piece = self.piece(piece_id)
        assert piece is not None
        return piece, True

    def _piece_where(self, where: str, *args) -> Piece | None:
        with closing(self._connect()) as db:
            row = db.execute(f"SELECT {_PIECE_COLS} FROM pieces WHERE {where}", args).fetchone()
        return _piece(row) if row else None

    def piece(self, piece_id: str) -> Piece | None:
        return self._piece_where("id = ?", piece_id)

    def pieces(self) -> list[Piece]:
        with closing(self._connect()) as db:
            rows = db.execute(f"SELECT {_PIECE_COLS} FROM pieces ORDER BY COALESCE(last_played_at, imported_at) DESC").fetchall()
        return [_piece(r) for r in rows]

    def update_piece(self, piece_id: str, fields: dict, updated_at: int | None = None) -> Piece | None:
        """Change what the person says about a piece: title, composer, tags, favourite."""
        cols = {k: v for k, v in fields.items() if k in ("title", "composer", "favourite", "source_file", "imported_at", "last_played_at")}
        if "tags" in fields:
            cols["tags_json"] = json.dumps(list(dict.fromkeys(fields["tags"])))
        if "favourite" in cols:
            cols["favourite"] = int(cols["favourite"])
        cols["updated_at"] = now_ms() if updated_at is None else updated_at
        with closing(self._connect()) as db, db:
            db.execute(f"UPDATE pieces SET {', '.join(f'{c} = ?' for c in cols)} WHERE id = ?", (*cols.values(), piece_id))
        return self.piece(piece_id)

    def midi_bytes(self, piece_id: str) -> bytes:
        with closing(self._connect()) as db:
            row = db.execute("SELECT midi FROM pieces WHERE id = ?", (piece_id,)).fetchone()
        if row is None:
            raise KeyError(piece_id)
        return bytes(row[0])

    def score(self, piece_id: str) -> Score:
        with self._score_lock:
            cached = self._scores.get(piece_id)
        if cached is not None:
            return cached
        with closing(self._connect()) as db:
            row = db.execute("SELECT score_json FROM pieces WHERE id = ?", (piece_id,)).fetchone()
        if row is None:
            raise KeyError(piece_id)
        score = Score.from_dict(json.loads(row[0]))
        with self._score_lock:
            self._scores[piece_id] = score
        return score

    def mark_played(self, piece_id: str, when: str | None = None) -> None:
        """Played now, or at ``when`` (a take from another device), which never moves the date back."""
        when = when or now_iso()
        with closing(self._connect()) as db, db:
            db.execute("UPDATE pieces SET last_played_at = ? WHERE id = ? AND (last_played_at IS NULL OR last_played_at < ?)", (when, piece_id, when))

    def delete_piece(self, piece_id: str) -> bool:
        with closing(self._connect()) as db, db:
            n = db.execute("DELETE FROM pieces WHERE id = ?", (piece_id,)).rowcount
            db.execute("DELETE FROM pictures WHERE key = ?", (piece_id,))
        with self._score_lock:
            self._scores.pop(piece_id, None)
        return n > 0

    # plans and guides (generation status + content) -------------------------------------------------------
    def _set_generated(self, table: str, column: str, piece_id: str, status: str, *, content: dict | None,
                       generator: str | None, model: str | None, error: str | None, cost_usd: float | None) -> None:
        if status not in GEN_STATUS:
            raise ValueError(f"bad status {status!r}")
        with closing(self._connect()) as db, db:
            prev = db.execute(f"SELECT {column}, generator, model FROM {table} WHERE piece_id = ?", (piece_id,)).fetchone()
            # a failed or running regeneration keeps the last good content (and who wrote it)
            if content is None and prev is not None:
                body, generator, model = prev[0], generator or prev[1], model if model is not None else prev[2]
            else:
                body = json.dumps(content, separators=(",", ":")) if content is not None else None
            db.execute(f"INSERT OR REPLACE INTO {table} (piece_id, status, generator, model, {column}, error, cost_usd, updated_at)"
                       " VALUES (?,?,?,?,?,?,?,?)", (piece_id, status, generator, model, body, error, cost_usd, now_iso()))

    def _get_generated(self, table: str, column: str, piece_id: str) -> dict | None:
        with closing(self._connect()) as db:
            row = db.execute(f"SELECT * FROM {table} WHERE piece_id = ?", (piece_id,)).fetchone()
        if row is None:
            return None
        d = dict(row)
        d["content"] = json.loads(d.pop(column)) if d[column] else None
        return d

    def set_plan(self, piece_id: str, status: str, *, plan: dict | None = None, generator: str | None = None,
                 model: str | None = None, error: str | None = None, cost_usd: float | None = None) -> None:
        self._set_generated("plans", "plan_json", piece_id, status, content=plan, generator=generator, model=model,
                            error=error, cost_usd=cost_usd)

    def plan(self, piece_id: str) -> dict | None:
        return self._get_generated("plans", "plan_json", piece_id)

    def set_guide(self, piece_id: str, status: str, *, guide: dict | None = None, generator: str | None = None,
                  model: str | None = None, error: str | None = None, cost_usd: float | None = None) -> None:
        self._set_generated("guides", "guide_json", piece_id, status, content=guide, generator=generator, model=model,
                            error=error, cost_usd=cost_usd)

    def guide(self, piece_id: str) -> dict | None:
        return self._get_generated("guides", "guide_json", piece_id)

    # sections and mastery ---------------------------------------------------------------------------------
    def set_sections(self, piece_id: str, sections: list[dict]) -> bool:
        """Store the section map (dicts with id, first_bar, last_bar, title, difficulty).

        If the layout (ids and bar ranges) changed, mastery for the piece starts again and ``True`` is
        returned; the same layout with new titles keeps progress.
        """
        new_layout = [(s["id"], s["first_bar"], s["last_bar"]) for s in sections]
        with closing(self._connect()) as db, db:
            old_layout = [tuple(r) for r in db.execute(
                "SELECT section_id, first_bar, last_bar FROM sections WHERE piece_id = ? ORDER BY ord", (piece_id,))]
            changed = old_layout != new_layout
            if changed:
                db.execute("DELETE FROM sections WHERE piece_id = ?", (piece_id,))  # cascades to mastery
                db.execute("DELETE FROM coach_streaks WHERE piece_id = ?", (piece_id,))
            for i, s in enumerate(sections):
                db.execute("INSERT INTO sections (piece_id, section_id, ord, first_bar, last_bar, title, difficulty)"
                           " VALUES (?,?,?,?,?,?,?) ON CONFLICT (piece_id, section_id) DO UPDATE SET"
                           " ord = excluded.ord, title = excluded.title, difficulty = excluded.difficulty",
                           (piece_id, s["id"], i, s["first_bar"], s["last_bar"], s.get("title", ""), s.get("difficulty", 1)))
        return changed and bool(old_layout)

    def sections(self, piece_id: str) -> list[dict]:
        with closing(self._connect()) as db:
            rows = db.execute("SELECT section_id AS id, ord, first_bar, last_bar, title, difficulty FROM sections"
                              " WHERE piece_id = ? ORDER BY ord", (piece_id,)).fetchall()
        return [dict(r) for r in rows]

    def mastery(self, piece_id: str) -> list[SectionState]:
        """Saved states in section order (sections never saved have none)."""
        with closing(self._connect()) as db:
            rows = db.execute("SELECT m.* FROM mastery m JOIN sections s USING (piece_id, section_id)"
                              " WHERE m.piece_id = ? ORDER BY s.ord", (piece_id,)).fetchall()
        return [SectionState(r["section_id"], r["status"], r["rung"], tuple(json.loads(r["clean_days"])), r["mastered_on"],
                             r["review_base"], r["review_index"], r["last_review"], r["lapses"]) for r in rows]

    def save_mastery(self, piece_id: str, states: list[SectionState], updated_at: str | None = None) -> None:
        """Only the sections that changed are written, so ``updated_at`` says when each one last did."""
        before = {s.section_id: s for s in self.mastery(piece_id)}
        states = [s for s in states if before.get(s.section_id) != s]
        when = updated_at or datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        with closing(self._connect()) as db, db:
            db.executemany(
                "INSERT OR REPLACE INTO mastery (piece_id, section_id, status, rung, clean_days, mastered_on, review_base,"
                " review_index, last_review, lapses, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                [(piece_id, s.section_id, s.status, s.rung, json.dumps(list(s.clean_days)), s.mastered_on, s.review_base,
                  s.review_index, s.last_review, s.lapses, when) for s in states])

    def review_queue(self, today: date) -> list[dict]:
        """Every mastered section whose next review is due by ``today``, across all pieces, most overdue first."""
        out = []
        with closing(self._connect()) as db:
            rows = db.execute("SELECT m.*, s.first_bar, s.last_bar, s.title AS section_title, p.title AS piece_title"
                              " FROM mastery m JOIN sections s USING (piece_id, section_id) JOIN pieces p ON p.id = m.piece_id"
                              " WHERE m.status = 'mastered'").fetchall()
        for r in rows:
            st = SectionState(r["section_id"], r["status"], r["rung"], (), r["mastered_on"], r["review_base"], r["review_index"],
                              r["last_review"], r["lapses"])
            if st.review_due(today):
                out.append({"piece_id": r["piece_id"], "piece_title": r["piece_title"], "section_id": r["section_id"],
                            "section_title": r["section_title"], "first_bar": r["first_bar"], "last_bar": r["last_bar"],
                            "due_on": st.next_review, "review_number": r["review_index"] + 1, "lapses": r["lapses"]})
        return sorted(out, key=lambda x: (x["due_on"], x["piece_title"], x["first_bar"]))

    def add_review(self, piece_id: str, section_id: str, due_on: str, taken_on: str, passed: bool, take_id: str | None) -> None:
        with closing(self._connect()) as db, db:
            db.execute("INSERT INTO reviews (piece_id, section_id, due_on, taken_on, passed, take_id) VALUES (?,?,?,?,?,?)",
                       (piece_id, section_id, due_on, taken_on, int(passed), take_id))

    def reviews(self, piece_id: str | None = None) -> list[dict]:
        q, args = "SELECT * FROM reviews", []
        if piece_id:
            q, args = q + " WHERE piece_id = ?", [piece_id]
        with closing(self._connect()) as db:
            return [dict(r) | {"passed": bool(r["passed"])} for r in db.execute(q + " ORDER BY id", args)]

    # takes ------------------------------------------------------------------------------------------------
    def add_take(self, piece_id: str, take: dict) -> str:
        """Store a take. ``take`` holds the record (passage, played, judgements, summary) plus the teaching fields."""
        tid = take.get("id") or new_take_id()
        s, p = take["summary"], take["passage"]
        with closing(self._connect()) as db, db:
            db.execute(
                "INSERT INTO takes (id, piece_id, created_at, day, section_id, session_step, source, label, first_bar, last_bar,"
                " tempo_percent, hands, whole_section, clean, note_accuracy, timing_error_beats, played_bpm, target_bpm, score,"
                " xp, bars_json, feedback_json, record_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (tid, piece_id, take.get("created_at") or now_iso(), take["day"], take.get("section_id"), take.get("session_step"),
                 take.get("source"), take.get("label"), p["first_bar"], p["last_bar"], p["tempo_percent"], p["hands"], int(take.get("whole_section", False)),
                 int(take.get("clean", False)), s["note_accuracy"], s["timing_error_beats"], s["played_bpm"],
                 take.get("target_bpm", p.get("bpm", 0.0)), int(take.get("score", 0)), int(take.get("xp", 0)),
                 json.dumps(s.get("bars", [])), json.dumps(take.get("feedback")) if take.get("feedback") is not None else None,
                 json.dumps({k: take[k] for k in ("passage", "played", "judgements", "summary", "paused", "pedal") if k in take}, separators=(",", ":"))))
        return tid

    _TAKE_COLS = ("id, piece_id, created_at, day, section_id, session_step, source, label, first_bar, last_bar, tempo_percent, hands,"
                  " whole_section, clean, note_accuracy, timing_error_beats, played_bpm, target_bpm, score, xp, bars_json, feedback_json")

    @staticmethod
    def _take_row(r: sqlite3.Row) -> dict:
        d = dict(r)
        d["whole_section"], d["clean"] = bool(d["whole_section"]), bool(d["clean"])
        d["bars"] = json.loads(d.pop("bars_json"))
        fb = d.pop("feedback_json")
        d["feedback"] = json.loads(fb) if fb else None
        return d

    def takes(self, piece_id: str | None = None, since_day: str | None = None, limit: int | None = None) -> list[dict]:
        """Take summaries (no note-level record), oldest first."""
        where, args = [], []
        if piece_id:
            where.append("piece_id = ?"); args.append(piece_id)  # noqa: E702
        if since_day:
            where.append("day >= ?"); args.append(since_day)  # noqa: E702
        q = f"SELECT {self._TAKE_COLS} FROM takes" + (" WHERE " + " AND ".join(where) if where else "")
        q += " ORDER BY created_at DESC, rowid DESC" + (" LIMIT ?" if limit else "")
        with closing(self._connect()) as db:
            rows = db.execute(q, args + ([int(limit)] if limit else [])).fetchall()
        return [self._take_row(r) for r in reversed(rows)]  # the latest ``limit``, oldest first

    def take(self, piece_id: str, take_id: str) -> dict:
        with closing(self._connect()) as db:
            r = db.execute(f"SELECT {self._TAKE_COLS}, record_json FROM takes WHERE piece_id = ? AND id = ?", (piece_id, take_id)).fetchone()
        if r is None:
            raise KeyError(take_id)
        d = dict(r)
        record = json.loads(d.pop("record_json"))
        return self._take_row(d) | record  # type: ignore[arg-type]

    # coach streaks ----------------------------------------------------------------------------------------
    def coach_streaks(self, piece_id: str) -> dict[int, int]:
        with closing(self._connect()) as db:
            return {r[0]: r[1] for r in db.execute("SELECT bar, streak FROM coach_streaks WHERE piece_id = ?", (piece_id,))}

    def save_coach_streaks(self, piece_id: str, streaks: dict[int, int]) -> None:
        with closing(self._connect()) as db, db:
            db.execute("DELETE FROM coach_streaks WHERE piece_id = ?", (piece_id,))
            db.executemany("INSERT INTO coach_streaks (piece_id, bar, streak) VALUES (?,?,?)",
                           [(piece_id, b, s) for b, s in streaks.items() if s > 0])

    # lessons (how the person learns a piece, and where they are in it) -----------------------------------
    def lesson(self, piece_id: str) -> dict | None:
        with closing(self._connect()) as db:
            r = db.execute("SELECT state_json FROM lessons WHERE piece_id = ?", (piece_id,)).fetchone()
        return json.loads(r[0]) if r else None

    def save_lesson(self, piece_id: str, state: dict) -> None:
        with closing(self._connect()) as db, db:
            db.execute("INSERT OR REPLACE INTO lessons (piece_id, state_json, updated_at) VALUES (?,?,?)",
                       (piece_id, json.dumps(state, separators=(",", ":")), now_iso()))

    # recap wording (model-written, cached per scope and week) -------------------------------------------------
    def recap_text(self, scope: str, week_end: str) -> dict | None:
        """``scope`` is a piece id, or ``"all"`` for the recap across every piece."""
        with closing(self._connect()) as db:
            r = db.execute("SELECT * FROM recaps WHERE scope = ? AND week_end = ?", (scope, week_end)).fetchone()
        return dict(r) if r else None

    def save_recap_text(self, scope: str, week_end: str, takes: int, text: str, model: str | None) -> None:
        with closing(self._connect()) as db, db:
            db.execute("INSERT OR REPLACE INTO recaps (scope, week_end, takes, text, model, created_at) VALUES (?,?,?,?,?,?)",
                       (scope, week_end, int(takes), text, model, now_iso()))

    # activity: everything that earns XP, counts as practice or keeps a streak --------------------------------
    def add_activity(self, today: date, kind: str, *, xp: int, score: int = 0, seconds: float = 0.0, piece_id: str | None = None,
                     detail: dict | None = None, id: str | None = None) -> dict:
        """Append to the ledger. Returns the profile before and after, as :meth:`record_practice` did."""
        day = today.isoformat()
        with closing(self._connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            before = db.execute("SELECT COALESCE(SUM(xp), 0) FROM activity").fetchone()[0]
            first = db.execute("SELECT 1 FROM activity WHERE day = ? LIMIT 1", (day,)).fetchone() is None
            db.execute("INSERT INTO activity (id, kind, day, created_at, piece_id, xp, score, seconds, detail_json) VALUES (?,?,?,?,?,?,?,?,?)",
                       (id or new_take_id(), kind, day, now_iso(), piece_id, int(xp), int(score), round(float(seconds), 1), json.dumps(detail or {})))
            streak = streak_from_days([r[0] for r in db.execute("SELECT DISTINCT day FROM activity")])
        return {"level_before": level_info(before).level, "level_after": level_info(before + int(xp)).level,
                "first_take_today": first, "streak": streak.current}

    def record_practice(self, today: date, score: int, xp: int, *, seconds: float = 0.0, piece_id: str | None = None,
                        take_id: str | None = None) -> dict:
        """One take's score and XP."""
        return self.add_activity(today, "take", xp=xp, score=score, seconds=seconds, piece_id=piece_id, id=take_id)

    def activity(self, since_day: str = "", kind: str | None = None) -> list[dict]:
        with closing(self._connect()) as db:
            rows = db.execute("SELECT * FROM activity WHERE day >= ?" + (" AND kind = ?" if kind else "") + " ORDER BY created_at",
                              (since_day, kind) if kind else (since_day,)).fetchall()
        out = [dict(r) for r in rows]
        for r in out:
            r["detail"] = json.loads(r.pop("detail_json"))
        return out

    def days(self, since_day: str = "") -> list[dict]:
        """Totals per practice day, oldest first."""
        with closing(self._connect()) as db:
            return [dict(r) for r in db.execute("SELECT day, SUM(xp) AS xp, SUM(seconds) AS seconds, COUNT(*) AS sessions FROM activity"
                                                " WHERE day >= ? GROUP BY day ORDER BY day", (since_day,))]

    def is_first_take_today(self, today: date) -> bool:
        with closing(self._connect()) as db:
            return db.execute("SELECT 1 FROM activity WHERE day = ? LIMIT 1", (today.isoformat(),)).fetchone() is None

    # profile: the person, and the totals of their activity ------------------------------------------------------
    def profile(self, today: date) -> dict:
        with closing(self._connect()) as db:
            old = db.execute("SELECT streak_best, created_at FROM profile WHERE id = 1").fetchone()
            t = db.execute("SELECT COALESCE(SUM(xp), 0) AS xp, COALESCE(SUM(score), 0) AS score, COALESCE(SUM(seconds), 0) AS seconds,"
                           " SUM(kind = 'take') + COALESCE(SUM(json_extract(detail_json, '$.takes')), 0) AS takes FROM activity").fetchone()
            streak = streak_from_days([r[0] for r in db.execute("SELECT DISTINCT day FROM activity")])
        return {"lifetime_score": t["score"], "takes": t["takes"] or 0, "seconds": t["seconds"], "level": level_info(t["xp"]).to_dict(),
                "streak": {"current": streak.shown(today), "best": max(streak.best, old["streak_best"]), "last_day": streak.last_day},
                "created_at": old["created_at"], "person": self.person()}

    def person(self) -> dict:
        with closing(self._connect()) as db:
            r = db.execute("SELECT * FROM person WHERE id = 1").fetchone()
            images = {k: sha for k, sha in db.execute("SELECT kind, sha256 FROM person_images")}
            own = {r[0]: {"meta": json.loads(r[1]), "v": r[2][:12], "source": bool(r[3])} for r in db.execute(
                f"SELECT key, meta_json, sha256, source IS NOT NULL FROM pictures WHERE key IN ({','.join('?' * len(PERSONAL))})", PERSONAL)}
        return {"name": r["name"], "bio": r["bio"], "visible": bool(r["visible"]), "custom": json.loads(r["custom_json"]),
                "updated_at": r["updated_at"], "avatar": images.get("avatar"), "banner": images.get("banner"), "pictures": own}

    def update_person(self, fields: dict, updated_at: int | None = None) -> dict:
        cols = {k: v for k, v in fields.items() if k in ("name", "bio", "visible")}
        if "custom" in fields:
            cols["custom_json"] = json.dumps(fields["custom"])
        cols["updated_at"] = now_ms() if updated_at is None else updated_at
        with closing(self._connect()) as db, db:
            db.execute(f"UPDATE person SET {', '.join(f'{c} = ?' for c in cols)} WHERE id = 1", tuple(cols.values()))
        return self.person()

    def image(self, kind: str) -> dict | None:
        with closing(self._connect()) as db:
            r = db.execute("SELECT type, sha256, data FROM person_images WHERE kind = ?", (kind,)).fetchone()
        return dict(r) if r else None

    def set_image(self, kind: str, type_: str | None, data: bytes | None) -> None:
        with closing(self._connect()) as db, db:
            if data is None:
                db.execute("DELETE FROM person_images WHERE kind = ?", (kind,))
            else:
                db.execute("INSERT OR REPLACE INTO person_images (kind, type, sha256, data) VALUES (?,?,?,?)",
                           (kind, type_, hashlib.sha256(data).hexdigest(), sqlite3.Binary(data)))

    # pictures: covers, the page background, and the originals of the photo and banner (see pictures.py) -------------
    def pictures(self) -> list[dict]:
        """Every picture without its bytes."""
        with closing(self._connect()) as db:
            rows = db.execute("SELECT key, meta_json, sha256, updated_at FROM pictures").fetchall()
        return [{"key": r[0], "meta": json.loads(r[1]), "sha256": r[2], "updated_at": r[3]} for r in rows]

    def picture(self, key: str) -> dict | None:
        with closing(self._connect()) as db:
            r = db.execute("SELECT * FROM pictures WHERE key = ?", (key,)).fetchone()
        if r is None:
            return None
        d = dict(r)
        return d | {"meta": json.loads(d.pop("meta_json"))}

    def set_picture(self, key: str, meta: dict, image: bytes | None, source: bytes | None, updated_at: int | None = None) -> None:
        sha = hashlib.sha256((image or b"") + b"|" + (source or b"")).hexdigest()
        with closing(self._connect()) as db, db:
            db.execute("INSERT OR REPLACE INTO pictures (key, meta_json, image, source, sha256, updated_at) VALUES (?,?,?,?,?,?)",
                       (key, json.dumps(meta), image, source, sha, now_ms() if updated_at is None else updated_at))

    def delete_picture(self, key: str) -> None:
        with closing(self._connect()) as db, db:
            db.execute("DELETE FROM pictures WHERE key = ?", (key,))

    # cloud: the account this device is signed in to -------------------------------------------------------------
    def cloud(self) -> dict:
        with closing(self._connect()) as db:
            return {r[0]: json.loads(r[1]) for r in db.execute("SELECT key, value_json FROM cloud")}

    def set_cloud(self, **values) -> None:
        with closing(self._connect()) as db, db:
            db.executemany("INSERT OR REPLACE INTO cloud (key, value_json) VALUES (?,?)", [(k, json.dumps(v)) for k, v in values.items()])

    def clear_cloud(self) -> None:
        with closing(self._connect()) as db, db:
            r = db.execute("SELECT value_json FROM cloud WHERE key = 'username'").fetchone()
            if r is not None:  # whose practice this device holds, for the next sign-in to ask before it is mixed
                db.execute("INSERT OR REPLACE INTO cloud (key, value_json) SELECT 'last', json_object('server', json(value_json), 'username', json(?))"
                           " FROM cloud WHERE key = 'server'", (r[0],))
            db.execute("DELETE FROM cloud WHERE key NOT IN ('server', 'last')")
            db.execute("DELETE FROM sync_state")

    # settings ---------------------------------------------------------------------------------------------
    def settings(self) -> Settings:
        with closing(self._connect()) as db:
            stored = {r[0]: r[1] for r in db.execute("SELECT section, value_json FROM settings")}
        merged = Settings().model_dump()
        for section in SECTIONS:
            if section not in stored:
                continue
            try:
                candidate = merged | {section: json.loads(stored[section])}
                Settings.model_validate(candidate)
                merged = candidate
            except (ValueError, ValidationError):
                log.warning("ignoring invalid stored settings section %r; using defaults", section)
        return Settings.model_validate(merged)

    def update_settings(self, patch: dict, updated_at: int | None = None) -> Settings:
        """Apply a partial update (whole sections or nested fields). Raises ``ValidationError`` if invalid."""
        current = self.settings().model_dump()
        unknown = set(patch) - set(SECTIONS)
        if unknown:
            raise ValueError(f"unknown settings sections: {', '.join(sorted(unknown))}")
        merged = _deep_merge(current, patch)
        new = Settings.model_validate(merged)
        dumped = new.model_dump()
        with closing(self._connect()) as db, db:
            db.executemany("INSERT OR REPLACE INTO settings (section, value_json, updated_at) VALUES (?,?,?)",
                           [(k, json.dumps(dumped[k]), now_ms() if updated_at is None else updated_at) for k in patch])
        return new


def _deep_merge(base: dict, patch: dict) -> dict:
    out = dict(base)
    for k, v in patch.items():
        out[k] = _deep_merge(base[k], v) if isinstance(v, dict) and isinstance(base.get(k), dict) else v
    return out
