import pytest
from fastapi.testclient import TestClient

from pianalytics.store import DB_NAME, Store
from pianalytics.midigen import generate_test_piece
from pianalytics.score import parse_midi
from pianalytics.server import create_app
from pianalytics.simulate import PerformerProfile, simulate_performance
from pianalytics.takes import Passage, align_performance


@pytest.fixture(scope="module")
def score():
    return parse_midi(generate_test_piece(minutes=1)[0])


def test_perfect_performance_scores_all_good(score):
    passage = Passage(1, 8, tempo_percent=70)
    played = simulate_performance(passage.timed_notes(score), PerformerProfile.perfect())
    take = align_performance(score, passage, played)
    s = take["summary"]
    assert s["good"] == s["expected"] == len(passage.score_notes(score))
    assert s["note_accuracy"] == 1.0 and s["timing_error_beats"] == 0.0
    assert take["passage"]["take_bpm"] == pytest.approx(84.0)


def test_learner_performance_has_each_kind_of_mistake(score):
    passage = Passage(1, 16)
    profile = PerformerProfile.learner(seed=3, rush_bars={5: -0.09})
    take = align_performance(score, passage, simulate_performance(passage.timed_notes(score), profile))
    s = take["summary"]
    assert s["wrong"] > 0 and s["miss"] > 0 and s["early"] > 0
    bar5 = next(b for b in s["bars"] if b["bar"] == 5)
    assert bar5["mean_offset"] < -0.06  # the rushed bar shows up as early
    # every played note carries its own verdict for the replay view
    counts = {}
    for p in take["played"]:
        counts[p["verdict"]] = counts.get(p["verdict"], 0) + 1
    assert counts.get("wrong", 0) == s["wrong"] and counts.get("good", 0) == s["good"]
    assert [p["on"] for p in take["played"]] == sorted(p["on"] for p in take["played"])


def test_simulation_is_deterministic(score):
    notes = Passage(1, 8).timed_notes(score)
    a = simulate_performance(notes, PerformerProfile.learner(seed=9))
    b = simulate_performance(notes, PerformerProfile.learner(seed=9))
    assert a == b


def test_one_hand_passage(score):
    p = Passage(1, 4, hands="L")
    assert {n.hand for n in p.score_notes(score)} == {"L"}


def test_take_storage_and_endpoints(tmp_path):
    data, _ = generate_test_piece(minutes=0.5)
    store = Store(tmp_path / DB_NAME)
    rec, _ = store.import_piece(data, "study.mid")
    score = store.score(rec.id)
    passage = Passage(1, 4)
    take = align_performance(score, passage, simulate_performance(passage.timed_notes(score), PerformerProfile.learner()))
    tid = store.add_take(rec.id, take | {"id": "demo", "label": "demo", "day": "2026-12-01"})
    client = TestClient(create_app(tmp_path))
    listed = client.get(f"/api/pieces/{rec.id}/takes").json()["takes"]
    assert listed[0]["id"] == tid and listed[0]["label"] == "demo"
    got = client.get(f"/api/pieces/{rec.id}/takes/{tid}").json()
    assert got["summary"] == take["summary"] and got["played"] == take["played"] and got["label"] == "demo"
    assert client.get(f"/api/pieces/{rec.id}/takes/nope").status_code == 404
