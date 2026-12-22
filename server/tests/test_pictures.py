"""Covers, the page background and the originals of the photo and banner: stored, checked and synced."""
import base64

import pytest
from fastapi.testclient import TestClient
from test_cloud import MIDI, PID, PNG, SHA, Device, Server

from pianalytics.server import create_app

JPEG = b"\xff\xd8\xff" + b"2" * 60
b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path)) as c:
        c.post("/api/pieces", files={"file": ("a.mid", MIDI, "audio/midi")})
        yield c


def cover(client):
    return next(e["piece"]["cover"] for e in client.get("/api/library").json()["pieces"] if e["piece"]["id"] == PID)


def test_a_cover_keeps_its_picture_when_only_its_look_changes(client):
    assert cover(client) is None
    crop = {"x": 0.3, "y": 0.6, "zoom": 1.5, "turn": 90}
    r = client.put(f"/api/pictures/{PID}", json={"meta": {"kind": "picture", "crop": crop}, "image": b64(PNG), "source": b64(JPEG)})
    assert r.status_code == 200 and r.json()["cover"]["v"] and r.json()["cover"]["crop"] == crop
    client.put(f"/api/pictures/{PID}", json={"meta": {"kind": "picture", "crop": crop, "dim": 0.4, "notes": True}})
    assert (cover(client)["dim"], cover(client)["notes"]) == (0.4, True)
    got = client.get(f"/api/pictures/{PID}")
    assert (got.content, got.headers["content-type"]) == (PNG, "image/png")
    assert client.get(f"/api/pictures/{PID}?part=source").content == JPEG
    client.put(f"/api/pictures/{PID}", json={"meta": {"kind": "waves", "colour": "#7fa88a"}})  # drawn: the picture goes
    assert cover(client)["v"] is None and client.get(f"/api/pictures/{PID}").status_code == 404
    assert client.delete(f"/api/pictures/{PID}").status_code == 204 and cover(client) is None


def test_what_is_not_a_picture_is_refused(client):
    put = lambda key, **body: client.put(f"/api/pictures/{key}", json={"meta": {"kind": "picture"}} | body).status_code  # noqa: E731
    assert put(PID, image=b64(b"<svg onload=alert(1)>")) == 422
    assert put(PID, image="not base64!") == 422
    assert put(PID, image=b64(PNG + b"0" * 1024 * 1024)) == 422
    assert put(PID) == 422  # none sent, none here
    assert put("0123456789abcdef", image=b64(PNG)) == 404
    assert put("../etc", image=b64(PNG)) == 404
    assert client.put(f"/api/pictures/{PID}", json={"meta": {"kind": "waves", "colour": "red"}}).status_code == 422


def test_a_deleted_piece_and_a_removed_photo_leave_no_picture(client):
    client.put(f"/api/pictures/{PID}", json={"meta": {}, "image": b64(PNG)})
    client.delete(f"/api/pieces/{PID}")
    assert client.get(f"/api/pictures/{PID}").status_code == 404
    client.put("/api/profile/avatar", content=PNG)
    client.put("/api/pictures/avatar", json={"meta": {"crop": {"zoom": 2}}, "source": b64(JPEG)})
    assert client.get("/api/profile").json()["person"]["pictures"]["avatar"]["meta"]["crop"]["zoom"] == 2
    client.delete("/api/profile/avatar")
    assert client.get("/api/pictures/avatar?part=source").status_code == 404


@pytest.fixture
def devices(tmp_path):
    server = Server()
    a, b = Device(tmp_path / "a", server), Device(tmp_path / "b", server)
    for d in (a, b):
        d.sign_in()
    a.store.import_piece(MIDI, "a.mid")
    return server, a, b


META = {"kind": "picture", "colour": None, "crop": {"x": 0.5, "y": 0.2, "zoom": 1.0, "turn": 0}, "dim": 0.0, "notes": False}


def test_pictures_reach_the_other_device_and_so_does_removing_them(devices):
    server, a, b = devices
    a.store.set_picture(PID, META, PNG, JPEG)
    a.store.set_picture("banner", META, None, JPEG)
    a.sync(), b.sync()
    assert b.store.picture(PID)["image"] == PNG and b.store.picture("banner")["source"] == JPEG
    assert b.store.piece(PID).cover["crop"]["y"] == 0.2
    assert a.sync()["sent"] == 0 and b.sync()["sent"] == 0  # settled: nothing goes back and forth
    b.store.set_picture(PID, META | {"kind": "keys", "colour": "#112233"}, None, None)
    b.sync(), a.sync()
    assert a.store.piece(PID).cover["kind"] == "keys" and a.store.picture(PID)["image"] is None
    a.store.delete_picture(PID)
    a.sync(), b.sync()
    assert b.store.picture(PID) is None and b.store.piece(PID) is not None


def test_an_older_server_is_not_sent_pictures(devices):
    server, a, b = devices
    server.collections = ()
    a.store.set_picture(PID, META, PNG, JPEG)
    a.sync(), b.sync()
    assert ("piece", SHA) in server.rows and not any(c == "picture" for c, _ in server.rows)
    server.collections = ("picture",)  # updated since
    a.sync(), b.sync()
    assert b.store.picture(PID)["image"] == PNG


def test_a_device_can_keep_its_own_look(devices):
    server, a, b = devices
    a.store.update_settings({"look": {"corners": "round"}, "theme": "light", "practice": {"goal_amount": 30}})
    a.store.set_picture("background", META, PNG, JPEG)
    b.store.update_settings({"device": {"same_look": False}, "look": {"corners": "sharp"}})
    a.sync(), b.sync(), a.sync()
    s = b.store.settings()
    assert (s.look.corners, s.theme, s.practice.goal_amount) == ("sharp", "dark", 30) and b.store.picture("background") is None
    assert a.store.settings().look.corners == "round" and a.store.picture("background") is not None  # nor is it taken away there


def test_settings_from_a_later_version_are_taken_as_far_as_they_are_known(devices):
    server, a, b = devices
    a.store.update_settings({"look": {"corners": "round"}})
    a.sync()
    server.rows["settings", "look"]["data"]["hologram"] = True
    b.sync()
    assert b.store.settings().look.corners == "round"
