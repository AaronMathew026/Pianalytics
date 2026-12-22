"""Two devices and one account, through a stand-in for Pianalytics Server that follows its sync rules."""
import asyncio
import hashlib
import json
from datetime import date
from urllib.parse import parse_qs, urlsplit

import pytest

from pianalytics.cloud import Cloud, CloudError, clean_server
from pianalytics.mastery import SectionState
from pianalytics.midigen import GenNote, build_midi
from pianalytics.store import DB_NAME, Store, now_ms
from pianalytics.teaching import Teacher

MIDI = build_midi([GenNote(60 + i % 12, float(i), 1.0, "R") for i in range(64)], bpm=120)
SHA = hashlib.sha256(MIDI).hexdigest()
PID = SHA[:16]
APPEND = ("take", "review", "activity")
PNG = b"\x89PNG\r\n\x1a\n" + b"1" * 40


class Server:
    def __init__(self):
        self.rows, self.midi, self.rev, self.images, self.down = {}, {}, 0, {}, False
        self.collections = ("picture",)
        self.me = {"username": "clara", "display_name": "clara", "bio": "", "accent": "#d0a85c", "visible": False, "custom": {}, "updated_at": 0}

    async def __call__(self, method, url, headers, body):
        if self.down:
            raise CloudError("could not reach the server")
        u = urlsplit(url)
        path, q = u.path.removeprefix("/api/v1/"), parse_qs(u.query)
        data = json.loads(body) if body and headers.get("Content-Type") == "application/json" else body
        if path != "health" and not path.startswith("auth/") and headers.get("Authorization") != "Bearer tok":
            return 401, b'{"detail": "sign in again"}', ""
        out = self.route(method, path, q, data)
        if isinstance(out, bytes):
            return 200, out, "image/png"
        return 200, b"" if out is None else json.dumps(out).encode(), "application/json"

    def profile(self):
        return self.me | {"avatar": None, "banner": None} | {k: hashlib.sha256(v).hexdigest() for k, v in self.images.items()}

    def route(self, method, path, q, data):
        if path == "health":
            return {"service": "pianalytics-server", "version": "1", "registration": True, "collections": list(self.collections)}
        if path in ("auth/login", "auth/register"):
            return {"token": "tok", "profile": self.profile()}
        if path == "auth/logout":
            return None
        if path == "me":
            if method == "PATCH" and data["updated_at"] >= self.me["updated_at"]:
                self.me |= data
            return self.profile()
        if path.startswith("me/"):
            self.images.pop(path[3:], None)
            if method == "PUT":
                self.images[path[3:]] = data
            return None
        if path.startswith("users/"):
            return self.images[path.rsplit("/", 1)[1]]
        if path == "midi":
            return {"sha256": list(self.midi)}
        if path.startswith("midi/"):
            if method == "PUT":
                self.midi[path[5:]] = data
                return None
            return self.midi[path[5:]]
        if path == "sync/pull":
            since, append = int(q["since"][0]), q["kind"][0] == "append"
            rows = sorted((r for r in self.rows.values() if r["rev"] > since and (r["collection"] in APPEND) == append), key=lambda r: r["rev"])
            page = rows[:7]  # small pages, so paging is tested too
            return {"records": page, "rev": page[-1]["rev"] if len(rows) > 7 else self.rev, "more": len(rows) > 7}
        assert path == "sync/push", path
        taken, newer = 0, []
        for r in data["records"]:
            k, r = (r["collection"], r["key"]), {"deleted": False} | r
            old = self.rows.get(k)
            if old and (k[0] in APPEND or old["updated_at"] >= r["updated_at"]):
                if k[0] not in APPEND and old["data"] != r["data"]:
                    newer.append(old)
                continue
            self.rev += 1
            self.rows[k] = r | {"rev": self.rev}
            taken += 1
            if k[0] == "piece" and r["deleted"]:
                self.rows = {i: x for i, x in self.rows.items() if i[0] in ("piece", "settings", "activity") or x["piece"] != k[1]}
                self.midi.pop(k[1], None)
        return {"taken": taken, "newer": newer, "rev": self.rev}


class Device:
    def __init__(self, folder, server):
        self.store = Store(folder / DB_NAME)
        self.teacher = Teacher(self.store, lambda: date(2026, 12, 10))
        self.cloud = Cloud(self.store, self.teacher, server)

    def sign_in(self):
        return asyncio.run(self.cloud.sign_in("piano.example.ts.net:8444", "Clara", "a-long-password", False))

    def sync(self):
        return asyncio.run(self.cloud.sync())

    def master(self, i=0):
        states = self.teacher.states(PID)
        states[i] = SectionState(states[i].section_id, "mastered", 100, ("2026-12-01", "2026-12-02"), "2026-12-02", "2026-12-02")
        self.store.save_mastery(PID, states)

    def take(self, id_):
        self.store.add_take(PID, {"id": id_, "day": "2026-12-10", "score": 100, "xp": 20, "passage":
                                  {"first_bar": 1, "last_bar": 2, "tempo_percent": 50, "hands": "both"}, "played": [], "judgements": [],
                                  "summary": {"note_accuracy": 0.9, "timing_error_beats": 0.05, "played_bpm": 60, "bars": []}})
        self.store.record_practice(date(2026, 12, 10), 100, 20, seconds=30, piece_id=PID, take_id=id_)


@pytest.fixture
def server():
    return Server()


@pytest.fixture
def two(tmp_path, server):
    a, b = Device(tmp_path / "a", server), Device(tmp_path / "b", server)
    a.store.import_piece(MIDI, "study.mid")
    a.teacher.guide(PID)
    a.master()
    a.take("t1")
    a.store.add_review(PID, "s1", "2026-12-03", "2026-12-03", True, "t1")
    a.store.update_piece(PID, {"title": "Study", "tags": ["exam"]})
    a.store.update_settings({"stage": {"right": "#112233"}, "midi": {"latency_ms": 40}})
    a.store.update_person({"name": "Clara", "bio": "Hello"})
    a.store.set_image("avatar", "image/png", PNG)
    a.sign_in()
    a.sync()
    b.sign_in()
    b.sync()
    return a, b


def test_a_new_device_gets_everything(two):
    a, b = two
    piece = b.store.piece(PID)
    assert (piece.title, piece.tags) == ("Study", ("exam",)) and b.store.midi_bytes(PID) == MIDI
    assert b.store.mastery(PID)[0].status == "mastered" and b.store.take(PID, "t1")["score"] == 100
    assert len(b.store.reviews(PID)) == 1
    day = date(2026, 12, 10)
    assert b.store.profile(day)["level"] == a.store.profile(day)["level"] and b.store.profile(day)["streak"]["current"] == 1
    assert b.store.settings().stage.right == "#112233" and b.store.settings().midi.latency_ms == 0  # latency belongs to the device
    assert b.store.person()["name"] == "Clara" and b.store.image("avatar")["data"] == PNG


def test_syncing_again_sends_and_receives_nothing(two):
    a, b = two
    for d in (a, b, a, b):
        r = d.sync()
        assert (r["sent"], r["received"]) == (0, 0)


def test_practice_on_both_devices_adds_up(two):
    a, b = two
    a.take("t2")
    b.take("t3")
    for d in (a, b, a):
        d.sync()
    day = date(2026, 12, 10)
    assert {t["id"] for t in a.store.takes(PID)} == {t["id"] for t in b.store.takes(PID)} == {"t1", "t2", "t3"}
    assert a.store.profile(day)["level"]["xp"] == b.store.profile(day)["level"]["xp"] == 60


def test_the_later_edit_wins_whichever_syncs_first(two):
    a, b = two
    now = now_ms()
    b.store.update_piece(PID, {"title": "Later"}, now + 2000)
    a.store.update_piece(PID, {"title": "Earlier"}, now + 1000)
    for d in (b, a, b):
        d.sync()
    assert a.store.piece(PID).title == b.store.piece(PID).title == "Later"


def test_playing_elsewhere_does_not_undo_a_rename(two):
    a, b = two
    a.store.update_piece(PID, {"title": "Clair de Lune", "favourite": True}, now_ms() + 1000)
    a.sync()
    b.take("t2")
    b.store.mark_played(PID, "2099-01-01T00:00:00+00:00")
    b.sync()
    a.sync()
    for d in (a, b):
        assert d.store.piece(PID).title == "Clair de Lune" and d.store.piece(PID).favourite


def test_mastery_from_both_devices_is_merged(two):
    a, b = two
    a.store.save_mastery(PID, [SectionState("s2", "learning", 70, ("2026-12-08",))])
    b.store.save_mastery(PID, [SectionState("s2", "learning", 100, ("2026-12-09",), lapses=1)])
    for d in (a, b, a):
        d.sync()
    got = a.store.mastery(PID)[1]
    assert got == b.store.mastery(PID)[1]
    assert (got.status, got.rung, got.clean_days, got.lapses) == ("mastered", 100, ("2026-12-08", "2026-12-09"), 1)
    assert [d.sync()["sent"] for d in (a, b)] == [0, 0]


def test_a_new_device_gets_the_progress_of_pieces_that_arrive_last(tmp_path, server):
    a, b = Device(tmp_path / "a", server), Device(tmp_path / "b", server)
    a.sign_in()
    ids = []
    for k in range(6):  # two pages and more, each piece written after what belongs to it
        piece, _ = a.store.import_piece(build_midi([GenNote(50 + k + i % 9, float(i), 1.0, "R") for i in range(64)], bpm=120), f"{k}.mid")
        ids.append(piece.id)
        st = a.teacher.states(piece.id)
        a.store.save_mastery(piece.id, [SectionState(s.section_id, "mastered", 100, (), "2026-12-01", "2026-12-01") for s in st])
        a.store.save_lesson(piece.id, {"sections": {}})
    a.sync()
    for i in ids:
        a.store.update_piece(i, {"favourite": True}, now_ms() + 1000)
    a.sync()
    b.sign_in()
    b.sync()
    for i in ids:
        assert b.store.mastery(i) == a.store.mastery(i) and b.store.lesson(i) is not None


def test_practice_after_a_deletion_elsewhere_brings_the_whole_piece_back(two, tmp_path, server):
    a, b = two
    a.store.delete_piece(PID)
    a.sync()
    b.take("t2")
    b.store.mark_played(PID, "2099-01-01T00:00:00+00:00")
    b.sync()
    a.sync()
    c = Device(tmp_path / "c", server)
    c.sign_in()
    c.sync()
    for d in (a, b, c):
        assert {t["id"] for t in d.store.takes(PID)} == {"t1", "t2"} and d.store.mastery(PID)[0].status == "mastered"


def test_a_deletion_wins_over_practice_before_it(two):
    a, b = two
    b.take("t2")
    b.store.mark_played(PID)
    a.store.delete_piece(PID)
    a.store.set_cloud()
    a.sync()
    b.sync()
    assert b.store.pieces() == []


def test_deleting_a_piece_travels_and_keeps_the_xp(two):
    a, b = two
    a.store.delete_piece(PID)
    a.sync()
    b.sync()
    a.sync()
    assert a.store.pieces() == b.store.pieces() == []
    assert b.store.profile(date(2026, 12, 10))["level"]["xp"] == 20
    b.store.import_piece(MIDI, "study.mid")  # and it can come back
    b.sync()
    a.sync()
    assert a.store.piece(PID) is not None


def test_removing_the_picture_travels(two):
    a, b = two
    b.store.set_image("avatar", None, None)
    b.sync()
    a.sync()
    assert a.store.image("avatar") is None


def test_offline_then_back(two, server):
    a, b = two
    server.down = True
    a.take("t9")
    with pytest.raises(CloudError):
        a.sync()
    assert "reach" in asyncio.run(a.cloud.status())["error"]
    server.down = False
    a.sync()
    b.sync()
    assert b.store.take(PID, "t9")
    assert asyncio.run(a.cloud.status())["error"] is None


def test_a_server_put_back_to_a_backup_gets_everything_again(two, server):
    a, _ = two
    server.rows, server.midi, server.rev = {}, {}, 0
    with pytest.raises(CloudError, match="backup"):
        a.sync()
    a.sync()
    assert ("piece", SHA) in server.rows and ("take", "t1") in server.rows and SHA in server.midi


def test_signing_out_keeps_what_is_here(two):
    a, _ = two
    s = asyncio.run(a.cloud.sign_out())
    assert s["signed_in"] is False and s["server"] and a.store.piece(PID)
    with pytest.raises(CloudError):
        a.sync()


def test_another_account_is_asked_before_the_practice_here_is_joined_to_it(two):
    a, _ = two
    asyncio.run(a.cloud.sign_out())
    a.sign_in()  # the same person again: nothing to ask
    asyncio.run(a.cloud.sign_out())
    other = ("piano.example.ts.net:8444", "robert", "a-long-password", False)
    with pytest.raises(CloudError) as e:
        asyncio.run(a.cloud.sign_in(*other))
    assert (e.value.status, e.value.code) == (409, "other_account") and "clara" in str(e.value)
    assert asyncio.run(a.cloud.status())["signed_in"] is False
    assert asyncio.run(a.cloud.sign_in(*other, add=True))["signed_in"] is True


@pytest.mark.parametrize("typed,origin", [("box.tail.ts.net:8444", "https://box.tail.ts.net:8444"), (" https://box.ts.net/ ", "https://box.ts.net"),
                                          ("http://127.0.0.1:8799", "http://127.0.0.1:8799")])
def test_server_addresses(typed, origin):
    assert clean_server(typed) == origin


@pytest.mark.parametrize("typed", ["", "http://box.ts.net", "ftp://x", "https://user@host", "https://a:b", "two words"])
def test_bad_server_addresses(typed):
    with pytest.raises(CloudError):
        clean_server(typed)
