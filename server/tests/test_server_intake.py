import pytest
from fastapi.testclient import TestClient

from pianalytics.midigen import GenNote, build_midi
from pianalytics.server import create_app


@pytest.fixture
def client(tmp_path):
    return TestClient(create_app(tmp_path))


def midi_bytes():
    notes = [GenNote(72, i, 1.0, "R") for i in range(16)] + [GenNote(48, i * 2, 2.0, "L") for i in range(8)]
    return build_midi(notes, bpm=96, key="G")


def test_upload_parse_and_fetch(client, tmp_path):
    r = client.post("/api/pieces", files={"file": ("waltz.mid", midi_bytes(), "audio/midi")})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["created"] is True
    ov = body["overview"]
    assert ov["bars"] == 4 and ov["key"] == "G major" and ov["tempo_bpm"] == 96
    assert ov["notes_per_hand"] == {"L": 8, "R": 16}
    pid = body["piece"]["id"]
    assert (tmp_path / "pianalytics.sqlite").exists() and body["sections"] >= 1
    assert body["generation"]["generator"] == "fallback" and body["generation"]["model_role_enabled"] is False

    assert client.get("/api/pieces").json()["pieces"][0]["id"] == pid
    assert client.get(f"/api/pieces/{pid}").json()["overview"]["note_count"] == 24
    score = client.get(f"/api/pieces/{pid}/score").json()
    assert len(score["notes"]) == 24 and score["notes"][0]["hand"] in ("L", "R")


def test_reimport_is_idempotent(client):
    first = client.post("/api/pieces", files={"file": ("a.mid", midi_bytes())}).json()
    again = client.post("/api/pieces", files={"file": ("b.mid", midi_bytes())}).json()
    assert again["created"] is False and again["piece"]["id"] == first["piece"]["id"]


def test_bad_uploads(client):
    assert client.post("/api/pieces", files={"file": ("x.mid", b"garbage")}).status_code == 422
    assert client.get("/api/pieces/0123456789abcdef").status_code == 404
    assert client.get("/api/pieces/../../etc").status_code == 404
