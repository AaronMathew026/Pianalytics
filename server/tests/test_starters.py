"""The pieces that come with the app: written correctly, playable, and added to the library once."""
import pytest
from fastapi.testclient import TestClient

from pianalytics.score import parse_midi
from pianalytics.server import create_app
from pianalytics.starters import STARTERS, starter_midi


@pytest.mark.parametrize("s", STARTERS, ids=lambda s: s.id)
def test_every_starter_reads_as_written(s):
    score = parse_midi(starter_midi(s.id), title=s.title)
    assert s.right.count("|") == s.left.count("|")
    assert len(score.bars) == s.to_dict()["bars"]
    for hand, lo, hi in (("R", 53, 84), ("L", 36, 67)):
        pitches = [n.pitch for n in score.notes if n.hand == hand]
        if hand == "L" and s.id in ("hot-cross-buns", "ode-to-joy"):
            assert not pitches  # the first two are for the right hand alone
            continue
        assert pitches and lo <= min(pitches) and max(pitches) <= hi, (hand, min(pitches), max(pitches))
    # nobody can strike one key with both hands at once
    at = [(round(n.start, 3), n.pitch) for n in score.notes]
    assert len(at) == len(set(at))


def test_adding_a_starter(tmp_path):
    c = TestClient(create_app(tmp_path))
    rows = c.get("/api/starters").json()["starters"]
    assert [r["level"] for r in rows] == sorted(r["level"] for r in rows) and all(r["piece_id"] is None for r in rows)
    r = c.post("/api/starters/ode-to-joy")
    assert r.status_code == 201 and r.json()["piece"]["composer"] == "Ludwig van Beethoven" and r.json()["created"]
    pid = r.json()["piece"]["id"]
    c.patch(f"/api/pieces/{pid}", json={"title": "My Ode"})
    again = c.post("/api/starters/ode-to-joy").json()
    assert not again["created"] and again["piece"]["title"] == "My Ode"
    assert next(r for r in c.get("/api/starters").json()["starters"] if r["id"] == "ode-to-joy")["piece_id"] == pid
    assert c.post("/api/starters/nothing").status_code == 404


def test_the_roll(tmp_path):
    c = TestClient(create_app(tmp_path))
    pid = c.post("/api/starters/ode-to-joy").json()["piece"]["id"]
    roll = c.get(f"/api/pieces/{pid}/roll").json()
    assert roll["notes"][0][2:] == [64, 1] and roll["duration"] == pytest.approx(16 * 4 * 0.6, abs=0.1)
    some = c.get(f"/api/pieces/{pid}/roll?first=3&last=4").json()
    assert min(n[0] for n in some["notes"]) == 0 and len(some["notes"]) < len(roll["notes"])
    assert c.get("/api/pieces/nope/roll").status_code == 404
