from fastapi.testclient import TestClient

from pianalytics.lesson import LessonState, ProgressUpdate, apply_progress
from pianalytics.midigen import generate_test_piece
from pianalytics.server import create_app


def test_apply_progress_adds_done_steps_once_and_resets():
    s = LessonState()
    s = apply_progress(s, ProgressUpdate(section_id="s1", at="notes:1-2:both", done=["intro"]), "t1")
    s = apply_progress(s, ProgressUpdate(section_id="s1", at="time:1-2", done=["intro", "notes:1-2:both"]), "t2")
    assert s.sections["s1"].done == ["intro", "notes:1-2:both"] and s.sections["s1"].at == "time:1-2"
    s = apply_progress(s, ProgressUpdate(section_id="s1", done=["time:1-2"]), "t3")
    assert s.sections["s1"].at == "time:1-2" and s.sections["s1"].updated_at == "t3"  # no "at": stays
    s = apply_progress(s, ProgressUpdate(section_id="s1", reset=True, at="intro"), "t4")
    assert s.sections["s1"].done == [] and s.sections["s1"].at == "intro"


def test_lesson_endpoints(tmp_path):
    client = TestClient(create_app(tmp_path))
    pid = client.post("/api/pieces", files={"file": ("study.mid", generate_test_piece(minutes=0.5)[0])}).json()["piece"]["id"]
    assert client.get(f"/api/pieces/{pid}/lesson").json() == {"prefs": None, "sections": {}}
    r = client.put(f"/api/pieces/{pid}/lesson/prefs", json={"path": "chunks", "chunk_bars": 2, "hands": "separate", "tempo": 70})
    assert r.status_code == 200 and r.json()["prefs"] == {"path": "chunks", "chunk_bars": 2, "hands": "separate", "tempo": 70}
    bad = client.put(f"/api/pieces/{pid}/lesson/prefs", json={"path": "speedrun"})
    assert bad.status_code == 422 and bad.json()["detail"][0]["loc"] == ["path"]
    r = client.post(f"/api/pieces/{pid}/lesson/progress", json={"section_id": "s1", "at": "time:1-2", "done": ["intro"]})
    assert r.json()["sections"]["s1"]["done"] == ["intro"] and r.json()["prefs"]["path"] == "chunks"
    for body in ({"section_id": "s1", "done": ["notes:1-2:feet"]}, {"section_id": "x1"}, {"section_id": "s1", "at": "'; drop"}):
        assert client.post(f"/api/pieces/{pid}/lesson/progress", json=body).status_code == 422
    assert client.get(f"/api/pieces/{pid}/lesson").json()["sections"]["s1"]["at"] == "time:1-2"
    assert client.get("/api/pieces/0000000000000000/lesson").status_code == 404
    client.delete(f"/api/pieces/{pid}")
    assert client.app.state.store.lesson(pid) is None  # deleted with the piece
