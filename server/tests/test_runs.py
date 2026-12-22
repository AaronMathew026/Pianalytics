"""Takes that are cancelled or left behind, and the one rule for where to carry on."""
import time
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from pianalytics.server import create_app


def start(ws, pid, run, **kw):
    ws.send_json({"type": "start", "piece_id": pid, "first_bar": 1, "last_bar": 1, "tempo_percent": 150, "hands": "both",
                  "source": "virtual", "lead_in": 0.0, "run": run} | kw)


def until(ws, kind):
    while (m := ws.receive_json())["type"] != kind:
        pass
    return m


def test_a_cancelled_take_is_not_kept_and_every_message_names_its_run(tmp_path):
    c = TestClient(create_app(tmp_path))
    pid = c.post("/api/starters/ode-to-joy").json()["piece"]["id"]
    with c.websocket_connect("/ws/play") as ws:
        start(ws, pid, 1)
        assert until(ws, "started")["run"] == 1
        for p in (64, 48):
            ws.send_json({"type": "note", "kind": "on", "pitch": p})
        assert until(ws, "judgement")["run"] == 1
        ws.send_json({"type": "cancel"})
        assert until(ws, "discarded")["run"] == 1
        assert c.get(f"/api/pieces/{pid}/takes").json()["takes"] == []
        # a new take started over a running one drops the old one
        start(ws, pid, 2)
        until(ws, "started")
        ws.send_json({"type": "note", "kind": "on", "pitch": 64})
        start(ws, pid, 3)
        assert until(ws, "discarded")["run"] == 2
        assert until(ws, "started")["run"] == 3
        ws.send_json({"type": "cancel"})
        until(ws, "discarded")
    assert c.get(f"/api/pieces/{pid}/takes").json()["takes"] == []


def test_where_to_carry_on(tmp_path):
    c = TestClient(create_app(tmp_path))
    pid = c.post("/api/starters/prelude-c").json()["piece"]["id"]
    at = lambda: next(e for e in c.get("/api/library").json()["pieces"] if e["piece"]["id"] == pid)["next_section"]
    ids = [s["id"] for s in c.get(f"/api/pieces/{pid}/progress").json()["sections"]]
    assert len(ids) >= 2 and at() == ids[0]
    c.put(f"/api/pieces/{pid}/sections/{ids[1]}/known", json={"known": True})
    c.put(f"/api/pieces/{pid}/sections/{ids[1]}/known", json={"known": False})
    assert at() == ids[0]  # ticking and unticking is not starting
    c.post(f"/api/pieces/{pid}/lesson/progress", json={"section_id": ids[1], "at": "time:1-2"})
    time.sleep(0.01)
    assert at() == ids[1]


def test_progress_saved_twice_at_once_is_all_kept(tmp_path):
    c = TestClient(create_app(tmp_path))
    pid = c.post("/api/starters/ode-to-joy").json()["piece"]["id"]
    steps = [f"time:{a}-{a}" for a in range(1, 9)]
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda s: c.post(f"/api/pieces/{pid}/lesson/progress", json={"section_id": "s1", "done": [s]}), steps))
    assert set(c.get(f"/api/pieces/{pid}/lesson").json()["sections"]["s1"]["done"]) == set(steps)


def test_a_take_that_cannot_be_saved_says_so(tmp_path):
    c = TestClient(create_app(tmp_path))
    pid = c.post("/api/starters/ode-to-joy").json()["piece"]["id"]
    with c.websocket_connect("/ws/play") as ws:
        start(ws, pid, 7)
        until(ws, "started")
        ws.send_json({"type": "note", "kind": "on", "pitch": 64})
        until(ws, "judgement")
        c.delete(f"/api/pieces/{pid}")
        ws.send_json({"type": "stop"})
        m = until(ws, "error")
        assert m["run"] == 7 and "could not be saved" in m["message"]
