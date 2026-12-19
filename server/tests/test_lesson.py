from fastapi.testclient import TestClient

from pianalytics.lesson import LessonPrefs, LessonState, ProgressUpdate, apply_progress, load_state, set_section_mode
from pianalytics.midigen import generate_test_piece
from pianalytics.server import create_app


def test_apply_progress_adds_done_steps_once_and_resets():
    s = LessonState()
    s = apply_progress(s, ProgressUpdate(section_id="s1", at="notes:1-2:both", done=["intro"]), "t1")
    s = apply_progress(s, ProgressUpdate(section_id="s1", at="time:1-2", done=["intro", "notes:1-2:both"]), "t2")
    assert s.sections["s1"].done == ["intro", "notes:1-2:both"] and s.sections["s1"].at == "time:1-2"
    s = apply_progress(s, ProgressUpdate(section_id="s1", done=["time:1-2"]), "t3")
    assert s.sections["s1"].at == "time:1-2" and s.sections["s1"].updated_at == "t3"  # no "at": stays
    s = set_section_mode(s, "s1", LessonPrefs(path="notes"), "t4")
    s = apply_progress(s, ProgressUpdate(section_id="s1", reset=True, at="intro"), "t5")
    assert s.sections["s1"].done == [] and s.sections["s1"].at == "intro"
    assert s.sections["s1"].mode.path == "notes"  # starting again keeps the section's teaching mode


def test_teaching_mode_is_per_section():
    s = set_section_mode(LessonState(), "s2", LessonPrefs(path="section", tempo=70), "t1")
    s = apply_progress(s, ProgressUpdate(section_id="s2", done=["intro"]), "t2")
    assert s.sections["s2"].mode.path == "section" and s.sections["s2"].done == ["intro"]
    assert "s1" not in s.sections and s.last_mode.path == "section"  # offered first for the next section
    s = set_section_mode(s, "s1", LessonPrefs(path="guided"), "t3")
    assert (s.sections["s1"].mode.path, s.sections["s2"].mode.path, s.last_mode.path) == ("guided", "section", "guided")


def test_old_piece_wide_prefs_become_the_started_sections_modes():
    old = {"prefs": {"path": "chunks", "chunk_bars": 2, "hands": "together", "tempo": 70},
           "sections": {"s1": {"done": ["intro"], "at": "time:1-2", "updated_at": "t"}}}
    s = load_state(old)
    assert s.sections["s1"].mode.path == "chunks" and s.sections["s1"].done == ["intro"] and s.last_mode.chunk_bars == 2
    assert load_state({"prefs": None, "sections": {}}) == LessonState()
    assert load_state({"nonsense": 1}) == LessonState() and load_state(None) == LessonState()


def test_lesson_endpoints(tmp_path):
    client = TestClient(create_app(tmp_path))
    pid = client.post("/api/pieces", files={"file": ("study.mid", generate_test_piece(minutes=0.5)[0])}).json()["piece"]["id"]
    assert client.get(f"/api/pieces/{pid}/lesson").json() == {"last_mode": None, "sections": {}}
    mode = {"path": "chunks", "chunk_bars": 2, "hands": "separate", "tempo": 70}
    r = client.put(f"/api/pieces/{pid}/lesson/sections/s1/mode", json=mode)
    assert r.status_code == 200 and r.json()["sections"]["s1"]["mode"] == mode and r.json()["last_mode"] == mode
    bad = client.put(f"/api/pieces/{pid}/lesson/sections/s1/mode", json={"path": "speedrun"})
    assert bad.status_code == 422 and bad.json()["detail"][0]["loc"] == ["path"]
    assert client.put(f"/api/pieces/{pid}/lesson/sections/x9/mode", json=mode).status_code == 422
    r = client.post(f"/api/pieces/{pid}/lesson/progress", json={"section_id": "s1", "at": "time:1-2", "done": ["intro"]})
    assert r.json()["sections"]["s1"]["done"] == ["intro"] and r.json()["sections"]["s1"]["mode"]["path"] == "chunks"
    for body in ({"section_id": "s1", "done": ["notes:1-2:feet"]}, {"section_id": "x1"}, {"section_id": "s1", "at": "'; drop"}):
        assert client.post(f"/api/pieces/{pid}/lesson/progress", json=body).status_code == 422
    assert client.get(f"/api/pieces/{pid}/lesson").json()["sections"]["s1"]["at"] == "time:1-2"
    assert client.get("/api/pieces/0000000000000000/lesson").status_code == 404
    client.delete(f"/api/pieces/{pid}")
    assert client.app.state.store.lesson(pid) is None  # deleted with the piece


def test_tick_a_section_as_already_complete_and_untick_it(tmp_path):
    client = TestClient(create_app(tmp_path))
    pid = client.post("/api/pieces", files={"file": ("study.mid", generate_test_piece(minutes=1.0)[0])}).json()["piece"]["id"]
    status = lambda: [s["status"] for s in client.get(f"/api/pieces/{pid}/progress").json()["sections"]]  # noqa: E731
    start = status()
    assert start[:2] == ["learning", "locked"] and len(start) >= 3

    r = client.put(f"/api/pieces/{pid}/sections/s1/known", json={"known": True})
    assert r.status_code == 200
    s1 = r.json()["progress"]["sections"][0]
    assert s1["status"] == "retained" and s1["rung"] == 100 and s1["next_review"] is None  # finished, no reviews
    assert r.json()["progress"]["sections"][1]["status"] == "learning"  # the next section opens
    assert r.json()["lesson"]["sections"]["s1"]["known_on"]
    # ticking twice changes nothing; restarting the section's lesson keeps the tick
    client.put(f"/api/pieces/{pid}/sections/s1/known", json={"known": True})
    client.post(f"/api/pieces/{pid}/lesson/progress", json={"section_id": "s1", "reset": True})
    assert client.get(f"/api/pieces/{pid}/lesson").json()["sections"]["s1"]["known_on"]

    # a locked section can be ticked too
    assert client.put(f"/api/pieces/{pid}/sections/s3/known", json={"known": True}).json()["progress"]["sections"][2]["status"] == "retained"

    # unticking puts back what the section had; later sections that opened stay open
    r = client.put(f"/api/pieces/{pid}/sections/s1/known", json={"known": False})
    assert [s["status"] for s in r.json()["progress"]["sections"][:3]] == ["learning", "learning", "retained"]
    assert r.json()["progress"]["sections"][0]["rung"] == 50 and r.json()["lesson"]["sections"]["s1"]["known_on"] is None
    r = client.put(f"/api/pieces/{pid}/sections/s3/known", json={"known": False})
    assert r.json()["progress"]["sections"][2]["status"] == "locked"

    assert client.put(f"/api/pieces/{pid}/sections/s99/known", json={"known": True}).status_code == 404
    assert client.put(f"/api/pieces/{pid}/sections/s1/known", json={"known": "yes"}).status_code == 422
    assert client.put(f"/api/pieces/{pid}/sections/zz/known", json={"known": True}).status_code == 422
