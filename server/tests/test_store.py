import sqlite3
from datetime import date

import pytest
from pydantic import ValidationError

from pianalytics.mastery import SectionState
from pianalytics.midigen import GenNote, build_midi, generate_test_piece
from pianalytics.settings import ROLES, STRICTNESS
from pianalytics.store import SCHEMA_VERSION, TABLES, PieceError, Store


@pytest.fixture
def store(tmp_path):
    return Store(tmp_path / "pianalytics.sqlite")


@pytest.fixture(scope="module")
def midi():
    return generate_test_piece(minutes=0.5)[0]


def small_midi(pitch=60):
    return build_midi([GenNote(pitch, i * 0.5, 0.5, "R", 80) for i in range(8)], bpm=120)


def fake_take(day="2026-12-01", first=1, last=4, acc=0.9, score=500, xp=60, **kw):
    s = {"expected": 10, "hits": 9, "good": 8, "early": 1, "late": 0, "wrong": 0, "miss": 1, "note_accuracy": acc,
         "timing_error_beats": 0.05, "tempo_ratio": 1.0, "played_bpm": 60.0, "bars": [{"bar": 1, "accuracy": 1.0}]}
    p = {"first_bar": first, "last_bar": last, "tempo_percent": 50, "hands": "both", "bpm": 60.0}
    return {"summary": s, "passage": p, "played": [], "judgements": [], "day": day, "score": score, "xp": xp, **kw}


# schema ---------------------------------------------------------------------------------------------------
def test_schema_has_every_table_and_a_version(store):
    assert set(TABLES) <= set(store.tables())
    with sqlite3.connect(store.path) as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        assert db.execute("SELECT COUNT(*) FROM profile").fetchone()[0] == 1


def test_reopening_keeps_data(store, midi):
    piece, _ = store.import_piece(midi, "study.mid")
    again = Store(store.path)
    assert again.piece(piece.id) == piece and again.profile(date(2026, 12, 1))["takes"] == 0


def test_newer_database_is_refused(store):
    with sqlite3.connect(store.path) as db:
        db.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
    with pytest.raises(RuntimeError, match="newer"):
        Store(store.path)


def test_constraints(store, midi):
    piece, _ = store.import_piece(midi, "a.mid")
    with pytest.raises(ValueError):
        store.set_plan(piece.id, "finished")
    with pytest.raises(sqlite3.IntegrityError):
        store.set_sections(piece.id, [{"id": "s1", "first_bar": 5, "last_bar": 2}])
    with pytest.raises(sqlite3.IntegrityError):  # takes must belong to a stored piece
        store.add_take("0" * 16, fake_take())


# pieces and the same-file rule ------------------------------------------------------------------------------
def test_import_parses_and_stores(store, midi):
    piece, created = store.import_piece(midi, "C:/somewhere/study.mid")
    assert created and piece.source_file == "study.mid" and piece.title == "study"
    assert piece.id == piece.sha256[:16] and piece.bars > 0 and piece.notes > 0 and piece.key and piece.bpm == 120
    assert store.midi_bytes(piece.id) == midi
    assert len(Store(store.path).score(piece.id).notes) == piece.notes  # from the database, not the cache


def test_same_file_is_not_duplicated(store, midi):
    a, created_a = store.import_piece(midi, "study.mid")
    b, created_b = store.import_piece(midi, "renamed copy.mid")
    assert (created_a, created_b) == (True, False) and a == b
    assert len(store.pieces()) == 1 and b.source_file == "study.mid"
    c, created_c = store.import_piece(small_midi(), "other.mid")
    assert created_c and len(store.pieces()) == 2 and c.id != a.id


@pytest.mark.parametrize("data, message", [(b"", "empty"), (b"not a midi file at all", "not a readable MIDI file"),
                                           (b"x" * (8 * 1024 * 1024 + 1), "larger than 8 MB")])
def test_bad_uploads_store_nothing(store, data, message):
    with pytest.raises(PieceError, match=message):
        store.import_piece(data, "bad.mid")
    assert store.pieces() == []


def test_pieces_most_recently_played_first(store, midi):
    a, _ = store.import_piece(midi, "a.mid")
    b, _ = store.import_piece(small_midi(), "b.mid")
    store.mark_played(a.id, "2099-01-01T00:00:00+00:00")
    assert [p.id for p in store.pieces()] == [a.id, b.id]


def test_delete_cascades(store, midi):
    piece, _ = store.import_piece(midi, "a.mid")
    store.set_plan(piece.id, "done", plan={"x": 1}, generator="fallback")
    store.set_sections(piece.id, [{"id": "s1", "first_bar": 1, "last_bar": 4}])
    store.save_mastery(piece.id, [SectionState("s1", "learning")])
    store.add_take(piece.id, fake_take())
    assert store.delete_piece(piece.id) and not store.delete_piece(piece.id)
    with sqlite3.connect(store.path) as db:
        for table in ("plans", "sections", "mastery", "takes"):
            assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0, table


# plans and guides ------------------------------------------------------------------------------------------
def test_generation_status_keeps_last_good_content(store, midi):
    piece, _ = store.import_piece(midi, "a.mid")
    assert store.plan(piece.id) is None
    store.set_plan(piece.id, "done", plan={"sections": [1]}, generator="fallback")
    store.set_plan(piece.id, "running", generator="model", model="claude-x")
    p = store.plan(piece.id)
    assert p["status"] == "running" and p["content"] == {"sections": [1]}
    store.set_plan(piece.id, "failed", error="timed out")
    p = store.plan(piece.id)
    assert p["status"] == "failed" and p["error"] == "timed out" and p["content"] == {"sections": [1]}
    store.set_guide(piece.id, "done", guide={"g": 2}, generator="model", model="claude-x", cost_usd=0.4)
    g = store.guide(piece.id)
    assert (g["generator"], g["model"], g["cost_usd"], g["content"]) == ("model", "claude-x", 0.4, {"g": 2})


# sections, mastery and reviews -------------------------------------------------------------------------------
def test_section_layout_change_resets_mastery(store, midi):
    piece, _ = store.import_piece(midi, "a.mid")
    layout = [{"id": "s1", "first_bar": 1, "last_bar": 4, "title": "Opening"}, {"id": "s2", "first_bar": 5, "last_bar": 8}]
    assert store.set_sections(piece.id, layout) is False  # first layout: nothing to reset
    store.save_mastery(piece.id, [SectionState("s1", "mastered", 100, ("2026-12-01", "2026-12-02"), "2026-12-02", "2026-12-02"),
                                  SectionState("s2", "learning", 70)])
    # new titles, same bars: progress kept
    assert store.set_sections(piece.id, [layout[0] | {"title": "Theme"}, layout[1]]) is False
    states = store.mastery(piece.id)
    assert [s.status for s in states] == ["mastered", "learning"] and states[0].clean_days == ("2026-12-01", "2026-12-02")
    assert store.sections(piece.id)[0]["title"] == "Theme"
    # new bar ranges: progress restarts
    assert store.set_sections(piece.id, [{"id": "s1", "first_bar": 1, "last_bar": 8}]) is True
    assert store.mastery(piece.id) == []


def test_review_queue_across_pieces(store, midi):
    a, _ = store.import_piece(midi, "a.mid")
    store.set_sections(a.id, [{"id": "s1", "first_bar": 1, "last_bar": 4, "title": "Opening"}, {"id": "s2", "first_bar": 5, "last_bar": 8}])
    store.save_mastery(a.id, [SectionState("s1", "mastered", 100, (), "2026-12-01", "2026-12-01", 0),  # due 12-02
                              SectionState("s2", "mastered", 100, (), "2026-12-01", "2026-12-01", 1)])  # due 12-04
    assert store.review_queue(date(2026, 12, 1)) == []
    q = store.review_queue(date(2026, 12, 4))
    assert [(x["section_id"], x["due_on"], x["review_number"]) for x in q] == [("s1", "2026-12-02", 1), ("s2", "2026-12-04", 2)]
    store.add_review(a.id, "s1", "2026-12-02", "2026-12-04", True, None)
    assert store.reviews(a.id)[0]["passed"] is True


# takes -----------------------------------------------------------------------------------------------------
def test_takes_round_trip(store, midi):
    piece, _ = store.import_piece(midi, "a.mid")
    t1 = store.add_take(piece.id, fake_take(day="2026-12-01", section_id="s1", clean=True, feedback={"diagnosis": "ok"}))
    t2 = store.add_take(piece.id, fake_take(day="2026-12-03", acc=0.5))
    rows = store.takes(piece.id)
    assert [r["id"] for r in rows] == [t1, t2] and rows[0]["clean"] is True and rows[0]["feedback"] == {"diagnosis": "ok"}
    assert rows[0]["bars"] == [{"bar": 1, "accuracy": 1.0}] and "played" not in rows[0]
    assert [r["id"] for r in store.takes(since_day="2026-12-02")] == [t2]
    assert [r["id"] for r in store.takes(piece.id, limit=1)] == [t2]
    full = store.take(piece.id, t1)
    assert full["summary"]["note_accuracy"] == 0.9 and full["passage"]["first_bar"] == 1 and full["played"] == []
    with pytest.raises(KeyError):
        store.take(piece.id, "nope")


def test_coach_streaks(store, midi):
    piece, _ = store.import_piece(midi, "a.mid")
    store.save_coach_streaks(piece.id, {3: 2, 4: 0, 7: 1})
    assert store.coach_streaks(piece.id) == {3: 2, 7: 1}
    store.save_coach_streaks(piece.id, {7: 2})
    assert store.coach_streaks(piece.id) == {7: 2}


# profile ---------------------------------------------------------------------------------------------------
def test_profile_accumulates(store):
    p = store.profile(date(2026, 12, 1))
    assert p["level"]["level"] == 1 and p["lifetime_score"] == 0 and p["streak"]["current"] == 0
    assert store.is_first_take_today(date(2026, 12, 1))
    r = store.record_practice(date(2026, 12, 1), score=900, xp=80)
    assert r == {"level_before": 1, "level_after": 1, "first_take_today": True, "streak": 1}
    assert not store.is_first_take_today(date(2026, 12, 1))
    r = store.record_practice(date(2026, 12, 2), score=1000, xp=40)
    assert r["level_after"] == 2 and r["first_take_today"] and r["streak"] == 2
    p = store.profile(date(2026, 12, 2))
    assert (p["lifetime_score"], p["takes"], p["level"]["xp"], p["streak"]["current"]) == (1900, 2, 120, 2)
    assert store.profile(date(2026, 12, 9))["streak"] == {"current": 0, "best": 2, "last_day": "2026-12-02"}


# settings --------------------------------------------------------------------------------------------------
def test_settings_default_to_no_model_runs(store):
    s = store.settings()
    assert all(not getattr(s.routing, r).enabled for r in ROLES)
    assert all(getattr(s.routing, r).fallback for r in ROLES)
    assert s.theme == "dark" and s.strictness == "standard" and s.thresholds() == STRICTNESS["standard"]
    assert s.thresholds() == {"good_ms": 60, "outer_ms": 120, "note_accuracy": 0.95, "tempo_tolerance": 0.08, "timing_tolerance": 0.08}


def test_settings_partial_update_and_persistence(store):
    s = store.update_settings({"routing": {"planner": {"enabled": True, "model": "claude-opus-5-5"}}, "theme": "light"})
    assert s.routing.planner.enabled and s.routing.planner.model == "claude-opus-5-5" and s.routing.planner.fallback
    assert not s.routing.generator.enabled and s.theme == "light"
    s = Store(store.path).update_settings({"audio": {"volume": 0.5}})
    assert s.audio.volume == 0.5 and s.audio.reverb == 0.2 and s.routing.planner.enabled and s.theme == "light"


@pytest.mark.parametrize("patch", [
    {"routing": {"coach": {"model": "bad model; rm -rf"}}},
    {"routing": {"coach": {"temperature": 1}}},
    {"audio": {"volume": 2}},
    {"theme": "sepia"},
    {"strictness": "brutal"},
])
def test_invalid_settings_are_rejected_and_not_saved(store, patch):
    with pytest.raises(ValidationError):
        store.update_settings(patch)
    assert store.settings().model_dump() == Store(store.path).settings().model_dump()
    assert store.settings().theme == "dark"


def test_unknown_section_rejected(store):
    with pytest.raises(ValueError, match="unknown settings sections: colour"):
        store.update_settings({"colour": "red"})


def test_corrupt_stored_section_falls_back_to_defaults(store):
    store.update_settings({"theme": "light", "audio": {"volume": 0.3}})
    with sqlite3.connect(store.path) as db:
        db.execute("UPDATE settings SET value_json = '{\"volume\": 9}' WHERE section = 'audio'")
    s = store.settings()
    assert s.audio.volume == 0.8 and s.theme == "light"
