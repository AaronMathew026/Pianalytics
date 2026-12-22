"""Profile, activity, progress, library details, recordings, and moving an old database to version 3."""
import json
import sqlite3
from datetime import date

import pytest
from fastapi.testclient import TestClient

from pianalytics.midigen import GenNote, build_midi
from pianalytics.server import create_app
from pianalytics.store import DB_NAME, Store

MIDI = build_midi([GenNote(60 + 2 * i, float(i), 1.0, "R") for i in range(16)], bpm=120)
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 40


@pytest.fixture
def web(tmp_path):
    return TestClient(create_app(tmp_path, today=lambda: date(2026, 12, 10)))


def upload(web):
    return web.post("/api/pieces?build=quick", files={"file": ("study.mid", MIDI)}).json()["piece"]


def test_profile_and_pictures(web):
    p = web.patch("/api/profile", json={"name": "  Clara ", "bio": "Slowly"}).json()
    assert p["person"]["name"] == "Clara" and p["person"]["visible"] is False
    assert web.put("/api/profile/avatar", content=b"<svg onload=alert(1)>").status_code == 415
    assert web.put("/api/profile/avatar", content=b"\x89PNG\r\n\x1a\n" + b"0" * 2_100_000).status_code == 413
    assert web.put("/api/profile/avatar", content=PNG).json()["avatar"]
    r = web.get("/api/profile/avatar")
    assert r.content == PNG and r.headers["content-type"] == "image/png"
    assert web.delete("/api/profile/avatar").json()["avatar"] is None and web.get("/api/profile/avatar").status_code == 404


def test_a_drill_earns_xp_counts_towards_the_goal_and_keeps_the_streak(web):
    r = web.post("/api/activity", json={"kind": "sight", "seconds": 300, "correct": 40, "total": 50, "label": "Treble"})
    assert r.status_code == 201 and r.json()["xp"]["total"] == 32 + 15 and r.json()["streak"] == 1
    assert r.json()["goal"] == {"kind": "minutes", "target": 15, "done": 5.0}
    assert web.post("/api/activity", json={"kind": "sight", "seconds": 1, "correct": 5, "total": 2}).status_code == 422
    p = web.get("/api/progress").json()
    assert p["skills"]["sight"]["correct"] == 40 and p["days"] == [{"day": "2026-12-10", "xp": 47, "seconds": 300.0, "sessions": 1}]
    assert {a["id"]: a["current"] for a in p["achievements"]}["sight-200"] == 40
    assert web.get("/api/home").json()["profile"]["level"]["xp"] == 47


def test_piece_details_and_file(web):
    pid = upload(web)["id"]
    r = web.patch(f"/api/pieces/{pid}", json={"title": "Étude", "composer": "C.", "tags": ["exam", "exam"], "favourite": True}).json()["piece"]
    assert (r["title"], r["tags"], r["favourite"]) == ("Étude", ["exam"], True)
    f = web.get(f"/api/pieces/{pid}/midi")
    assert f.content == MIDI and "attachment" in f.headers["content-disposition"]
    assert "filename*=UTF-8''%C3%89tude.mid" in f.headers["content-disposition"]  # the accent is kept
    assert web.patch("/api/pieces/0000000000000000", json={"title": "x"}).status_code == 404


def test_a_recording_becomes_a_piece(web):
    notes = [{"pitch": 60 + i, "start": 3 + i * 0.5, "end": 3.4 + i * 0.5, "velocity": 70} for i in range(8)]
    p = web.post("/api/recordings", json={"title": "Idea", "notes": notes}).json()["piece"]
    assert p["title"] == "Idea" and p["notes"] == 8 and p["tags"] == ["Recording"]
    first = web.get(f"/api/pieces/{p['id']}/score").json()["notes"][0]
    assert first["pitch"] == 60 and first["start"] == pytest.approx(0, abs=0.01)


def test_other_sites_cannot_change_anything(web):
    assert web.patch("/api/profile", json={"name": "x"}, headers={"Origin": "https://evil.example"}).status_code == 403
    assert web.patch("/api/profile", json={"name": "x"}, headers={"Origin": "http://testserver"}).status_code == 200


def test_an_older_database_keeps_its_totals_and_streak(tmp_path):
    path = tmp_path / DB_NAME
    store = Store(path)
    piece, _ = store.import_piece(MIDI, "a.mid")
    summary = {"note_accuracy": 1.0, "timing_error_beats": 0.0, "played_bpm": 60, "bars": []}
    passage = {"first_bar": 1, "last_bar": 1, "tempo_percent": 50, "hands": "both", "lead_in": 2.0, "end_time": 32.0}
    for i, day in enumerate(("2026-12-08", "2026-12-09")):
        store.add_take(piece.id, {"id": f"t{i}", "day": day, "summary": summary, "passage": passage, "score": 100, "xp": 30})
    # as version 2 left it: no ledger, and running totals that remember a deleted piece's takes on 7 December
    db = sqlite3.connect(path)
    for t in ("activity", "person", "person_images", "cloud", "sync_state"):
        db.execute(f"DROP TABLE {t}")
    for c in ("composer", "tags_json", "favourite", "updated_at"):
        db.execute(f"ALTER TABLE pieces DROP COLUMN {c}")
    db.execute("ALTER TABLE settings DROP COLUMN updated_at")
    db.execute("UPDATE profile SET xp = 500, lifetime_score = 1200, takes = 9, streak_current = 3, streak_best = 12, streak_last_day = '2026-12-09'")
    db.execute("INSERT INTO settings (section, value_json) VALUES ('theme', '\"light\"')")
    db.execute("PRAGMA user_version = 2")
    db.commit()
    db.close()

    for _ in range(2):  # opening it again must not add anything twice
        store = Store(path)
        p = store.profile(date(2026, 12, 9))
        assert (p["level"]["xp"], p["lifetime_score"], p["takes"], p["streak"]["current"], p["streak"]["best"]) == (500, 1200, 9, 3, 12)
        assert p["seconds"] == 60 and store.settings().theme == "light" and store.piece(piece.id).tags == ()
    assert json.dumps(store.activity("2026-12-07", "earlier")[0]["detail"]) == '{"takes": 7}'
