"""The account: this device's side of Pianalytics Server (a separate, self-hosted project, reached over a tailnet).

Everything works without an account. Signed in, a sync does this, and can be stopped and repeated at any point:

  1. pull documents (pieces and their files, courses, lesson places, mastery, settings), then takes, reviews and
     activity: two streams, each with its own cursor, because a take needs its piece first;
  2. push whatever is new or different here. ``sync_state`` holds the hash of each record as last agreed with the
     server, so changes are found by comparing, and nothing else in the app has to remember to mark them.

When a document changed on both sides, the later change wins, except a section's mastery, which is merged so that
nothing earned on either device is lost. Takes, reviews and activity only ever add up. A deletion wins over what
was there before it, but not over practice done after it: then the piece comes back, with everything it had here.
Pieces are known to the server by the full SHA-256 of their file.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import platform
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from urllib.parse import quote, urlsplit

from fastapi import Body, FastAPI, HTTPException, Response
from fastapi.concurrency import run_in_threadpool

from . import __version__
from .guide import GuideError, validate_guide
from .mastery import SectionState, merge_states
from .net import tls
from .pictures import MAX_PICTURE, MAX_SOURCE, PERSONAL, PictureMeta, decode, encode
from .settings import DEVICE_SECTIONS, LOOK_SECTIONS, SECTIONS, known_fields
from .store import PieceError, Store, now_ms
from .teaching import Teacher

log = logging.getLogger("pianalytics.cloud")
TIMEOUT_S = 30
MAX_REPLY = 32 * 1024 * 1024
BATCH_BYTES, BATCH_RECORDS = 4 * 1024 * 1024, 200


class CloudError(RuntimeError):
    def __init__(self, message: str, status: int = 0, code: str | None = None):
        super().__init__(message)
        self.code = code
        self.status = status  # 0: the server could not be reached


# -- talking to the server -------------------------------------------------------------------------------------
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # following one could send the token somewhere else
        return None


_opener = urllib.request.build_opener(_NoRedirect, urllib.request.HTTPSHandler(context=tls())) if sys.platform != "emscripten" else None


def _urllib(method: str, url: str, headers: dict[str, str], body: bytes | None) -> tuple[int, bytes, str]:
    req = urllib.request.Request(url, data=body, method=method, headers=headers | {"User-Agent": f"Pianalytics/{__version__}"})
    try:
        with _opener.open(req, timeout=TIMEOUT_S) as r:
            data = r.read(MAX_REPLY + 1)
            status, type_ = r.status, r.headers.get("Content-Type", "")
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read(65536), exc.headers.get("Content-Type", "")
    except (OSError, ValueError) as exc:
        raise CloudError(f"could not reach the server: {getattr(exc, 'reason', exc)}") from None
    if len(data) > MAX_REPLY:
        raise CloudError("the server's reply is too large")
    return status, data, type_


async def http(method: str, url: str, headers: dict[str, str], body: bytes | None) -> tuple[int, bytes, str]:
    if sys.platform != "emscripten":
        return await run_in_threadpool(_urllib, method, url, headers, body)
    from js import Uint8Array  # type: ignore[import-not-found]  # in the Android app's page: the browser's own fetch
    from pyodide.http import pyfetch  # type: ignore[import-not-found]
    kwargs = {"method": method, "headers": headers, "redirect": "error"}
    if body is not None:
        kwargs["body"] = Uint8Array.new(memoryview(body))
    try:
        r = await asyncio.wait_for(pyfetch(url, **kwargs), TIMEOUT_S)
        return r.status, await r.bytes(), r.headers.get("content-type", "")
    except Exception as exc:
        raise CloudError("could not reach the server: is this device on the tailnet?") from exc


def clean_server(text: str) -> str:
    """An address as typed, made into an origin. Plain http is for this machine only: it would show the password."""
    text = text.strip().rstrip("/")
    parts = urlsplit(text if "://" in text else "https://" + text)
    try:
        port = f":{parts.port}" if parts.port else ""
    except ValueError:
        raise CloudError("that is not a server address", 422) from None
    host = parts.hostname or ""
    if parts.scheme not in ("http", "https") or not host or parts.username or any(c.isspace() for c in host):
        raise CloudError("that is not a server address", 422)
    if parts.scheme == "http" and host not in ("localhost", "127.0.0.1", "::1"):
        raise CloudError("the address must start with https://", 422)
    return f"{parts.scheme}://{f'[{host}]' if ':' in host else host}{port}"


def _ms(iso: str | None) -> int:
    return int(datetime.fromisoformat(iso).timestamp() * 1000) if iso else 0


def _dump(data: dict) -> str:
    return json.dumps(data, separators=(",", ":"), sort_keys=True)


def _hash(data: dict | None) -> str:
    if data and "sha256" in data:  # a picture: its checksum stands for it
        data = {k: v for k, v in data.items() if k not in ("image", "source")}
    return "deleted" if data is None else hashlib.sha256(_dump(data).encode()).hexdigest()[:32]


# -- this device's records -------------------------------------------------------------------------------------
class Records:
    """The local database seen as sync records, both ways. All blocking; called on a worker thread."""

    def __init__(self, store: Store, teacher: Teacher):
        self.store, self.teacher = store, teacher

    def _db(self):
        from contextlib import closing
        return closing(self.store._connect())

    def shared_settings(self) -> set[str]:
        """The settings sections that go to the account: without the look, if this device keeps its own."""
        own = LOOK_SECTIONS if not self.store.settings().device.same_look else ()
        return {s for s in SECTIONS if s not in DEVICE_SECTIONS and s not in own}

    def shas(self) -> dict[str, str]:
        return {p.id: p.sha256 for p in self.store.pieces()}

    def docs(self, only: str | None = None) -> dict[tuple[str, str], dict]:
        """Every document as ``(collection, key) -> {piece, updated_at, data}``; ``only``: those of one piece (its
        SHA-256), or just the settings (""). A section nobody has played and a
        setting nobody has touched are left out, so a fresh device never overrules one that has been used."""
        out: dict[tuple[str, str], dict] = {}
        pieces = self.store.pieces() if only is None else [p] if only and (p := self.store.piece(only[:16])) else []
        where, args = (" WHERE p.sha256 = ?", (only,)) if only else ("", ())
        for p in pieces:
            d = p.to_dict()
            data = {k: d[k] for k in ("title", "composer", "tags", "favourite", "source_file", "imported_at", "bars", "notes",
                                      "duration_s", "key", "bpm")}
            sha = p.sha256
            out["piece", sha] = {"piece": sha, "updated_at": max(p.updated_at, _ms(p.imported_at)), "data": data}
            for name, row in (("guide", self.store.guide(p.id)), ("plan", self.store.plan(p.id))):
                if row and row["content"] and row["generator"] == "model" and row["status"] == "done":  # the quick guide is rebuilt anywhere
                    out[name, sha] = {"piece": sha, "updated_at": _ms(row["updated_at"]), "data": {"content": row["content"], "model": row["model"]}}
        with self._db() as db:
            shared = {r[0] for r in db.execute("SELECT key FROM sync_state WHERE collection = 'mastery'")} if pieces else set()
            for r in db.execute("SELECT p.sha256, l.state_json, l.updated_at FROM lessons l JOIN pieces p ON p.id = l.piece_id" + where, args) if pieces else ():
                out["lesson", r[0]] = {"piece": r[0], "updated_at": _ms(r[2]), "data": json.loads(r[1])}
            for r in db.execute("SELECT p.sha256, m.*, s.first_bar, s.last_bar FROM mastery m JOIN sections s USING (piece_id, section_id)"
                                " JOIN pieces p ON p.id = m.piece_id" + where, args) if pieces else ():
                if r["status"] in ("locked", "learning") and r["rung"] == 50 and r["clean_days"] == "[]" and f"{r[0]}/{r['section_id']}" not in shared:
                    continue
                state = {k: r[k] for k in ("section_id", "status", "rung", "mastered_on", "review_base", "review_index", "last_review", "lapses",
                                           "first_bar", "last_bar")} | {"clean_days": json.loads(r["clean_days"])}
                out["mastery", f"{r[0]}/{r['section_id']}"] = {"piece": r[0], "updated_at": _ms(r["updated_at"]), "data": state}
            shared = self.shared_settings() if only in (None, "", "me") else set()
            for r in db.execute("SELECT section, value_json, updated_at FROM settings") if not only else ():
                if r[0] in shared:
                    value = json.loads(r[1])
                    out["settings", r[0]] = {"piece": None, "updated_at": r[2], "data": value if isinstance(value, dict) else {"value": value}}
        shas = {p.id: p.sha256 for p in pieces}
        for p in self.store.pictures() if only != "" else ():  # without the pictures themselves: see picture()
            sha = shas.get(p["key"])
            personal = only in (None, "me") and p["key"] in PERSONAL and (p["key"] != "background" or "look" in shared)
            if sha or personal:
                out["picture", f"{sha}/cover" if sha else f"me/{p['key']}"] = {
                    "piece": sha, "updated_at": p["updated_at"], "data": {"meta": p["meta"], "sha256": p["sha256"]}}
        return out

    def picture(self, key: str) -> dict | None:
        """A picture's record as it is sent, bytes included."""
        owner, name = key.split("/")
        p = self.store.picture(name if owner == "me" else owner[:16])
        return p and {"meta": p["meta"], "sha256": p["sha256"], "image": encode(p["image"]), "source": encode(p["source"])}

    @staticmethod
    def review_key(sha: str, r: dict) -> str:
        return f"{sha[:16]}/{r['section_id']}/{r['taken_on']}/{r['take_id'] or ''}"[:120]

    def additions(self) -> list[tuple[str, str]]:
        """Keys of the takes, reviews and activity here (the content is fetched when pushed)."""
        shas = self.shas()
        with self._db() as db:
            out = [("activity", r[0]) for r in db.execute("SELECT id FROM activity ORDER BY created_at")]
            out += [("take", r[0]) for r in db.execute("SELECT id FROM takes ORDER BY created_at")]
        return out + [("review", self.review_key(shas[r["piece_id"]], r)) for r in self.store.reviews()]

    def addition(self, collection: str, key: str) -> dict | None:
        shas = self.shas()
        with self._db() as db:
            if collection == "activity":
                r = db.execute("SELECT * FROM activity WHERE id = ?", (key,)).fetchone()
                if r is None:
                    return None
                data = {k: r[k] for k in ("kind", "day", "created_at", "xp", "score", "seconds")} | {"detail": json.loads(r["detail_json"]),
                                                                                                   "piece": shas.get(r["piece_id"])}
                return {"piece": None, "updated_at": _ms(r["created_at"]), "data": data}
            if collection == "take":
                r = db.execute("SELECT piece_id FROM takes WHERE id = ?", (key,)).fetchone()
                if r is None:
                    return None
        if collection == "take":
            take = self.store.take(r[0], key)
            take.pop("bars", None), take.pop("piece_id", None)
            return {"piece": shas[r[0]], "updated_at": _ms(take["created_at"]), "data": take}
        for r in self.store.reviews():
            if self.review_key(shas[r["piece_id"]], r) == key:
                return {"piece": shas[r["piece_id"]], "updated_at": 0, "data": {k: r[k] for k in ("section_id", "due_on", "taken_on", "passed", "take_id")}}
        return None

    # what the server and this device last agreed on
    def state(self) -> dict[tuple[str, str], tuple[str, int]]:
        with self._db() as db:
            return {(r[0], r[1]): (r[2], r[3]) for r in db.execute("SELECT collection, key, hash, updated_at FROM sync_state")}

    def agreed(self, collection: str, key: str) -> tuple[str, int] | None:
        with self._db() as db:
            r = db.execute("SELECT hash, updated_at FROM sync_state WHERE collection = ? AND key = ?", (collection, key)).fetchone()
        return tuple(r) if r else None

    def agree(self, rows: list[tuple[str, str, str, int]]) -> None:
        with self._db() as db, db:
            db.executemany("INSERT OR REPLACE INTO sync_state (collection, key, hash, updated_at) VALUES (?,?,?,?)", rows)

    def start_again(self) -> None:
        with self._db() as db, db:
            db.execute("DELETE FROM sync_state")
        self.store.set_cloud(docs=0, append=0)

    def forget_piece(self, sha: str) -> None:
        """Nothing about this piece counts as agreed any more: what is here goes up again."""
        with self._db() as db, db:
            db.execute("DELETE FROM sync_state WHERE key = ? OR key LIKE ?", (sha, sha + "/%"))
            db.execute("DELETE FROM sync_state WHERE collection = 'take' AND key IN (SELECT id FROM takes WHERE piece_id = ?)", (sha[:16],))
            db.execute("DELETE FROM sync_state WHERE collection = 'review' AND key LIKE ?", (sha[:16] + "/%",))

    # what comes from the server
    def add_piece(self, midi: bytes, data: dict) -> None:
        self.store.import_piece(midi, str(data.get("source_file") or "piece.mid"), str(data.get("title") or "") or None)

    def apply_doc(self, r: dict, merge: bool = False) -> bool:
        """Take over one document; ``merge``: it also changed here. False if it does not fit what is here (yet).
        Raises ValueError/KeyError if it makes no sense."""
        c, key, data, at = r["collection"], r["key"], r["data"], r["updated_at"]
        if c == "settings":
            if key in self.shared_settings() and data is not None:
                self.store.update_settings({key: data["value"] if set(data) == {"value"} else known_fields(key, data)}, at)
            return True
        if c == "picture" and key.startswith("me/"):
            name = key[3:]
            if name in PERSONAL and (name != "background" or "look" in self.shared_settings()):
                self._take_picture(name, data, at)
            return True
        sha = key.split("/")[0]
        pid = sha[:16]
        piece = self.store.piece(pid)
        if piece is None or piece.sha256 != sha:
            return data is None
        if c == "piece":
            if data is None:
                self.store.delete_piece(pid)
                return True
            self.store.update_piece(pid, {"title": str(data["title"])[:200], "composer": str(data.get("composer", ""))[:120],
                                          "tags": [str(t)[:40] for t in data.get("tags", [])][:20], "favourite": bool(data.get("favourite")),
                                          "imported_at": data["imported_at"]}, at)
        elif data is None and c != "picture":
            pass  # a course or a section map that was replaced: its replacement is a record of its own
        elif c == "guide":
            guide = validate_guide(data["content"], sha256=sha, bars=piece.bars)
            with self.teacher._guide_lock:
                self.store.set_guide(pid, "done", guide=guide.model_dump(mode="json"), generator="model", model=data.get("model"))
                self.teacher._store_sections(pid, guide)
        elif c == "picture":
            self._take_picture(pid, data, at)
        elif c == "plan":
            self.store.set_plan(pid, "done", plan=data["content"], generator="model", model=data.get("model"))
        elif c == "lesson":
            self.store.save_lesson(pid, data)
        elif c == "mastery":
            guide = self.teacher.guide(pid, queue_model=False)
            sec = guide.section(data["section_id"])
            if (sec.first_bar, sec.last_bar) != (data["first_bar"], data["last_bar"]):
                return False  # another course's sections
            new = SectionState.from_dict(data)
            with self.teacher._take_lock:
                states = self.teacher.states(pid, guide)
                states = [(merge_states(s, new) if merge else new) if s.section_id == sec.id else s for s in states]
                self.store.save_mastery(pid, states, datetime.fromtimestamp(at / 1000, timezone.utc).isoformat(timespec="milliseconds"))
        return True

    def _take_picture(self, key: str, data: dict | None, at: int) -> None:
        if data is None:
            self.store.delete_picture(key)
        else:
            self.store.set_picture(key, PictureMeta.model_validate(data["meta"]).model_dump(), decode(data.get("image"), MAX_PICTURE),
                                   decode(data.get("source"), MAX_SOURCE), at)

    def apply_addition(self, r: dict) -> None:
        c, key, data = r["collection"], r["key"], r["data"]
        if data is None:
            return
        if c == "activity":
            with self._db() as db, db:
                db.execute("INSERT OR IGNORE INTO activity (id, kind, day, created_at, piece_id, xp, score, seconds, detail_json)"
                           " VALUES (?,?,?,?,?,?,?,?,?)", (key, str(data["kind"]), str(data["day"]), str(data["created_at"]), (data.get("piece") or "")[:16] or None,
                                                           int(data["xp"]), int(data["score"]), float(data["seconds"]), json.dumps(data.get("detail") or {})))
            if data["kind"] == "take" and data.get("piece"):
                self.store.mark_played(data["piece"][:16], str(data["created_at"]))
            return
        pid = (r["piece"] or "")[:16]
        if self.store.piece(pid) is None:
            return
        if c == "take":
            with self._db() as db:
                if db.execute("SELECT 1 FROM takes WHERE id = ?", (key,)).fetchone():
                    return
            self.store.add_take(pid, data | {"id": key})
        elif c == "review":
            if key not in {self.review_key(r["piece"], x) for x in self.store.reviews(pid)}:
                self.store.add_review(pid, data["section_id"], data["due_on"], data["taken_on"], bool(data["passed"]), data.get("take_id"))


# -- the account -----------------------------------------------------------------------------------------------
class Cloud:
    def __init__(self, store: Store, teacher: Teacher, request=http):
        self.store, self.records, self._http = store, Records(store, teacher), request
        self._lock = asyncio.Lock()
        self.error: str | None = None

    async def call(self, method: str, path: str, *, json_body=None, raw: bytes | None = None, server: str | None = None,
                   token: str | None = None, want: str = "json"):
        account = await run_in_threadpool(self.store.cloud)
        server, token = server or account.get("server"), token or (None if server else account.get("token"))
        if not server:
            raise CloudError("not signed in", 401)
        headers = {"Accept": "application/json"}
        body = raw
        if json_body is not None:
            body, headers["Content-Type"] = json.dumps(json_body, separators=(",", ":")).encode(), "application/json"
        elif raw is not None:
            headers["Content-Type"] = "application/octet-stream"
        if token:
            headers["Authorization"] = f"Bearer {token}"
        status, data, type_ = await self._http(method, f"{server}/api/v1/{path}", headers, body)
        if status >= 400 or status in (301, 302, 303, 307, 308):
            try:
                detail = json.loads(data)["detail"]
                detail = detail if isinstance(detail, str) else "; ".join(f"{e['loc'][-1]}: {e['msg']}" for e in detail)
            except (ValueError, KeyError, TypeError, IndexError):
                detail = f"the server answered with an error ({status})"
            raise CloudError(detail, status)
        if want == "raw":
            return data, type_
        if not data:
            return None
        try:
            return json.loads(data)
        except ValueError:
            raise CloudError("that is not a Pianalytics server") from None

    async def check(self, server: str) -> dict:
        health = await self.call("GET", "health", server=server)
        if not isinstance(health, dict) or health.get("service") != "pianalytics-server":
            raise CloudError("that is not a Pianalytics server", 422)
        return health

    async def status(self) -> dict:
        a = await run_in_threadpool(self.store.cloud)
        return {"signed_in": bool(a.get("token")), "server": a.get("server"), "username": a.get("username"), "account": a.get("account"),
                "last_sync": a.get("last_sync"), "syncing": self._lock.locked(), "error": self.error}

    async def sign_in(self, server: str, username: str, password: str, create: bool, add: bool = False) -> dict:
        """``add``: the person has said that the practice on this device, from another account, may go into this one."""
        server = clean_server(server)
        last = (await run_in_threadpool(self.store.cloud)).get("last")
        if last and not add and (last["server"], last["username"]) != (server, username.strip().lower()):
            raise CloudError(f"this device holds {last['username']}'s practice", 409, "other_account")
        await self.check(server)
        body = {"username": username.strip().lower(), "password": password, "device": _device()}
        if create:
            name = (await run_in_threadpool(self.store.person))["name"]
            body["display_name"] = name
        r = await self.call("POST", "auth/register" if create else "auth/login", json_body=body, server=server)

        def save():
            self.store.clear_cloud()
            self.store.set_cloud(server=server, token=r["token"], username=r["profile"]["username"], account=r["profile"], docs=0, append=0,
                                 images={})
        await run_in_threadpool(save)
        self.error = None
        return await self.status()

    async def sign_out(self) -> dict:
        try:
            await self.call("POST", "auth/logout", json_body={})
        except CloudError:
            pass  # offline, or already signed out there
        await run_in_threadpool(self.store.clear_cloud)
        self.error = None
        return await self.status()

    # -- sync
    async def sync(self) -> dict:
        if not (await run_in_threadpool(self.store.cloud)).get("token"):
            raise CloudError("not signed in", 401)
        async with self._lock:
            try:
                got = await self._pull()
                sent = await self._push()
                await self._profile()
                account = await self.call("GET", "me")
                await run_in_threadpool(lambda: self.store.set_cloud(last_sync=now_ms(), account=account))
                self.error = None
            except CloudError as exc:
                self.error = "sign in again: this session has ended" if exc.status == 401 else str(exc)
                raise CloudError(self.error, exc.status) from None
        return await self.status() | {"received": got, "sent": sent}

    async def _pages(self, kind: str):
        since = (await run_in_threadpool(self.store.cloud)).get(kind, 0)
        while True:
            page = await self.call("GET", f"sync/pull?kind={kind}&since={since}")
            if page["rev"] < since:  # the server was put back to an earlier backup: compare everything again
                await run_in_threadpool(self.records.start_again)
                raise CloudError("the server was restored from a backup: sync again")
            yield page["records"], page["rev"]
            if not page["more"]:
                return
            since = page["rev"]

    async def _pull(self) -> int:
        n = 0
        # all documents first, then in order: a piece before what belongs to it, a course before its sections' mastery.
        # The cursor moves only once they are all in, so an interrupted sync starts this part again.
        docs, head = [], 0
        async for records, head in self._pages("docs"):
            docs += records
        order = {"piece": 0, "guide": 1, "plan": 2}
        waiting = []
        for r in sorted(docs, key=lambda r: order.get(r["collection"], 3)):
            took = await self._take_doc(r)
            if took is None:
                waiting.append(r["rev"])
            n += took or 0
        await run_in_threadpool(lambda: self.store.set_cloud(docs=min([head, *(rev - 1 for rev in waiting)])))
        async for records, rev in self._pages("append"):
            def apply():
                for r in records:
                    try:
                        self.records.apply_addition(r)
                    except (KeyError, TypeError, ValueError) as exc:
                        log.warning("skipped %s/%s: %s", r["collection"], r["key"], exc)
                self.records.agree([(r["collection"], r["key"], "", r["updated_at"]) for r in records])
                self.store.set_cloud(append=rev)
                return len(records)
            n += await run_in_threadpool(apply)
        return n

    async def _take_doc(self, r: dict) -> int | None:
        """1: taken over. 0: what is here stays. None: it could not be used yet, ask for it again next time."""
        c, key = r["collection"], r["key"]
        scope = "" if c == "settings" else key.split("/")[0]

        def mine():
            return self.records.docs(scope).get((c, key)), self.records.agreed(c, key)
        here, agreed = await run_in_threadpool(mine)
        merge = False
        if here is not None:
            if c == "piece" and r["data"] is None:
                piece = await run_in_threadpool(self.store.piece, key[:16])
                if max(here["updated_at"], _ms(piece.last_played_at)) > r["updated_at"]:  # used since it was deleted elsewhere
                    def keep():
                        self.records.forget_piece(key)
                        self.records.agree([(c, key, "", r["updated_at"])])
                    await run_in_threadpool(keep)
                    return 0
            elif (agreed is None or agreed[0] != _hash(here["data"])) and _hash(here["data"]) != _hash(r["data"]):  # changed on both sides
                merge = c == "mastery" and r["data"] is not None
                if not merge and here["updated_at"] > r["updated_at"]:
                    return 0  # the change here is the later one: it goes up in a moment
        elif agreed is not None and agreed[0] != "deleted" and c == "piece" and r["data"] is not None:
            return 0  # deleted here since: that goes up instead
        if c == "piece" and r["data"] is not None and await run_in_threadpool(self.store.piece, key[:16]) is None:
            try:
                midi, _ = await self.call("GET", f"midi/{key}", want="raw")
                if hashlib.sha256(midi).hexdigest() != key:
                    raise CloudError("a file arrived damaged: sync again")
                await run_in_threadpool(self.records.add_piece, midi, r["data"])
            except CloudError as exc:
                if exc.status != 404:
                    raise
                return None
            except PieceError as exc:
                log.warning("skipped piece %s: %s", key[:16], exc)
                return 0

        def apply():
            try:
                fits = self.records.apply_doc(r, merge)
            except (GuideError, KeyError, TypeError, ValueError) as exc:
                log.warning("skipped %s/%s: %s", c, key[:16], exc)
                return 0
            if not fits:
                return 0  # not agreed on, so nothing here is ever taken for the server's copy
            if c == "piece" and r["data"] is None:
                self.records.forget_piece(key)
            now = self.records.docs(scope).get((c, key))
            agreed_on = r["data"] if merge else now["data"] if now else None  # after a merge the outcome still has to go up
            self.records.agree([(c, key, _hash(agreed_on), r["updated_at"])])
            return 1
        return await run_in_threadpool(apply)

    async def _push(self) -> int:
        def changes():
            docs, state = self.records.docs(), self.records.state()
            own_look = "look" not in self.records.shared_settings()
            out = []
            for (c, key), d in docs.items():
                old = state.get((c, key))
                if old is None or old[0] != _hash(d["data"]):
                    out.append({"collection": c, "key": key, "piece": d["piece"], "data": d["data"],
                                "updated_at": max(d["updated_at"], old[1] + 1 if old else 0)})
            gone = [(c, key, at) for (c, key), (h, at) in state.items()
                    if (c, key) not in docs and h != "deleted" and c in ("piece", "guide", "plan", "lesson", "mastery", "picture") and not (own_look and key == "me/background")]
            dead = {key for c, key, _ in gone if c == "piece"}
            for c, key, at in gone:
                if c == "piece" or key.split("/")[0] not in dead:  # the server drops what belonged to a deleted piece
                    out.append({"collection": c, "key": key, "piece": key.split("/")[0], "data": None, "deleted": True,
                                "updated_at": max(now_ms(), at + 1)})
            adds = [k for k in self.records.additions() if k not in state]
            return out, adds, dead
        docs, adds, dead = await run_in_threadpool(changes)
        if any(d["collection"] == "picture" for d in docs) and "picture" not in (await self.call("GET", "health")).get("collections", ()):
            docs = [d for d in docs if d["collection"] != "picture"]  # an older server: they stay on this device until it is updated

        new_files = [d["key"] for d in docs if d["collection"] == "piece" and d["data"] is not None]
        if new_files:
            there = set((await self.call("GET", "midi"))["sha256"])
            for sha in new_files:
                if sha not in there:
                    await self.call("PUT", f"midi/{sha}", raw=await run_in_threadpool(self.store.midi_bytes, sha[:16]))
        # documents in the order a new device needs them
        rank = ("piece", "guide", "plan", "lesson", "mastery", "picture", "settings")
        docs.sort(key=lambda d: rank.index(d["collection"]))
        cursors = await run_in_threadpool(self.store.cloud)
        head = cursors.get("docs", 0) if cursors.get("docs", 0) == cursors.get("append", 0) else -1
        sent = 0
        batch: list[dict] = []
        size = 0

        async def flush():
            nonlocal batch, size, sent, head
            if not batch:
                return
            reply = await self.call("POST", "sync/push", json_body={"records": batch})
            newer = {(r["collection"], r["key"]) for r in reply["newer"]}
            rows = [(r["collection"], r["key"], "" if r["collection"] in ("take", "review", "activity") else _hash(r["data"]), r["updated_at"])
                    for r in batch if (r["collection"], r["key"]) not in newer]
            await run_in_threadpool(self.records.agree, rows)
            for r in reply["newer"]:
                await self._take_doc(r)
            sent += reply["taken"]
            # nobody else wrote since the pull: skip past our own records rather than fetch them back
            if head >= 0 and not reply["newer"] and reply["rev"] == head + reply["taken"]:
                head = reply["rev"]
                await run_in_threadpool(lambda: self.store.set_cloud(docs=head, append=head))
            else:
                head = -1
            batch, size = [], 0

        for d in docs:
            if d["collection"] == "picture" and d["data"] is not None:
                full = await run_in_threadpool(self.records.picture, d["key"])
                if full is None:
                    continue  # removed a moment ago: the next sync says so
                d = d | {"data": full}
            batch.append(d)
            size += len(_dump(d))
            if size > BATCH_BYTES or len(batch) >= BATCH_RECORDS:
                await flush()
        for c, key in adds:
            r = await run_in_threadpool(self.records.addition, c, key)
            if r is None:
                continue
            batch.append({"collection": c, "key": key} | r)
            size += len(_dump(r["data"]))
            if size > BATCH_BYTES or len(batch) >= BATCH_RECORDS:
                await flush()
        await flush()
        for sha in dead:
            await run_in_threadpool(self.records.forget_piece, sha)
            await run_in_threadpool(self.records.agree, [("piece", sha, "deleted", now_ms())])
        return sent

    async def _profile(self) -> None:
        """Name, bio and pictures. The later edit wins; a picture that did not change here follows the server."""
        me = await self.call("GET", "me")
        person = await run_in_threadpool(self.store.person)
        accent = (await run_in_threadpool(self.store.settings)).appearance.accent
        if person["updated_at"] > me["updated_at"]:
            fields = {"bio": person["bio"], "visible": person["visible"], "custom": person["custom"], "accent": accent, "updated_at": person["updated_at"]}
            if person["name"]:
                fields["display_name"] = person["name"]
            await self.call("PATCH", "me", json_body=fields)
        elif me["updated_at"] > person["updated_at"] or not person["name"]:
            await run_in_threadpool(self.store.update_person, {"name": me["display_name"], "bio": me["bio"], "visible": me["visible"],
                                                               "custom": me["custom"]}, me["updated_at"])
        agreed = dict((await run_in_threadpool(self.store.cloud)).get("images") or {})
        for kind in ("avatar", "banner"):
            here, there = person[kind], me[kind]
            if here != agreed.get(kind):  # changed here since the last sync
                if here is None:
                    await self.call("DELETE", f"me/{kind}")
                elif here != there:
                    await self.call("PUT", f"me/{kind}", raw=(await run_in_threadpool(self.store.image, kind))["data"])
            elif there != here:
                if there is None:
                    await run_in_threadpool(self.store.set_image, kind, None, None)
                else:
                    data, type_ = await self.call("GET", f"users/{me['username']}/{kind}", want="raw")
                    await run_in_threadpool(self.store.set_image, kind, type_, data)
                here = there
            agreed[kind] = here
        await run_in_threadpool(lambda: self.store.set_cloud(images=agreed))


def _device() -> str:
    if sys.platform == "emscripten":
        return "Android app"
    return {"Windows": "Windows PC", "Darwin": "Mac", "Linux": "Linux computer"}.get(platform.system(), "Computer")


# -- the routes the web app uses ---------------------------------------------------------------------------------
def register_cloud(app: FastAPI, store: Store, teacher: Teacher, request=http) -> Cloud:
    cloud = Cloud(store, teacher, request)

    async def run(coro):
        try:
            return await coro
        except CloudError as exc:
            status = exc.status if exc.status in (401, 403, 404, 409, 413, 415, 422, 429, 507) else 502
            raise HTTPException(status, {"code": exc.code, "message": str(exc)} if exc.code else str(exc)) from None

    @app.get("/api/cloud")
    async def status():
        return await cloud.status()

    @app.post("/api/cloud/check")
    async def check(body: dict = Body(...)):
        async def go():
            server = clean_server(str(body.get("server", "")))
            return {"server": server} | await cloud.check(server)
        return await run(go())

    @app.post("/api/cloud/sign-in")
    async def sign_in(body: dict = Body(...)):
        """``{"server", "username", "password", "create"?: bool, "add"?: bool}``. The password is passed on and not kept."""
        return await run(cloud.sign_in(str(body.get("server", "")), str(body.get("username", "")), str(body.get("password", "")),
                                       bool(body.get("create")), bool(body.get("add"))))

    @app.post("/api/cloud/sign-out")
    async def sign_out():
        """What is on this device stays."""
        return await cloud.sign_out()

    @app.get("/api/cloud/sessions")
    async def sessions():
        """The devices signed in to the account."""
        return await run(cloud.call("GET", "auth/sessions"))

    @app.delete("/api/cloud/sessions/{session_id}", status_code=204)
    async def end_session(session_id: int):
        await run(cloud.call("DELETE", f"auth/sessions/{session_id}"))

    @app.post("/api/cloud/password", status_code=204)
    async def password(body: dict = Body(...)):
        """``{"current", "new"}``. Signs every other device out."""
        await run(cloud.call("POST", "auth/password", json_body={"current": str(body.get("current", "")), "new": str(body.get("new", ""))}))

    @app.post("/api/cloud/sync")
    async def sync():
        return await run(cloud.sync())

    @app.get("/api/cloud/leaderboard")
    async def leaderboard(period: str = "week"):
        return await run(cloud.call("GET", f"community/leaderboard?period={quote(period)}"))

    @app.get("/api/cloud/users/{username}")
    async def user(username: str):
        return await run(cloud.call("GET", f"users/{quote(username, safe='')}"))

    @app.get("/api/cloud/users/{username}/{kind}")
    async def user_image(username: str, kind: str):
        data, type_ = await run(cloud.call("GET", f"users/{quote(username, safe='')}/{quote(kind, safe='')}", want="raw"))
        if not type_.startswith("image/"):
            raise HTTPException(502, "not a picture")
        return Response(data, media_type=type_, headers={"Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff"})

    @app.get("/api/cloud/shared")
    async def shared(q: str = ""):
        return await run(cloud.call("GET", f"community/pieces?q={quote(q[:100], safe='')}"))

    @app.post("/api/cloud/shared/{shared_id}/add")
    async def add_shared(shared_id: int):
        """Copy a shared piece, with its course if it has one, into this library."""
        async def go():
            import base64
            r = await cloud.call("GET", f"community/pieces/{shared_id}/course")

            def save():
                midi = base64.b64decode(r["midi"])
                piece, created = store.import_piece(midi, f"{r['title']}.mid", r["title"])
                if created:
                    store.update_piece(piece.id, {"composer": r["composer"]})
                    if r["guide"]:
                        try:
                            cloud.records.apply_doc({"collection": "guide", "key": piece.sha256, "data": r["guide"], "updated_at": 0})
                        except (GuideError, KeyError, TypeError, ValueError):
                            log.warning("the shared course does not fit its piece; using the quick guide")
                teacher.guide(piece.id, queue_model=False)
                return {"piece": store.piece(piece.id).to_dict(), "created": created}
            try:
                return await run_in_threadpool(save)
            except PieceError as exc:
                raise CloudError(str(exc), 422) from None
        return await run(go())

    @app.put("/api/cloud/shared/piece/{piece_id}")
    async def share(piece_id: str, body: dict = Body(...)):
        """Offer one of this library's pieces to the others on the server."""
        async def go():
            piece = await run_in_threadpool(store.piece, piece_id)
            if piece is None:
                raise CloudError("no such piece", 404)
            await cloud.sync()
            fields = {k: body[k] for k in ("note", "difficulty", "include_course") if k in body}
            return await cloud.call("PUT", f"community/pieces/{piece.sha256}", json_body={"title": piece.title, "composer": piece.composer} | fields)
        return await run(go())

    @app.delete("/api/cloud/shared/{shared_id}", status_code=204)
    async def unshare(shared_id: int):
        await run(cloud.call("DELETE", f"community/pieces/{shared_id}"))

    @app.put("/api/cloud/shared/{shared_id}/like", status_code=204)
    async def like(shared_id: int):
        await run(cloud.call("PUT", f"community/pieces/{shared_id}/like"))

    @app.delete("/api/cloud/shared/{shared_id}/like", status_code=204)
    async def unlike(shared_id: int):
        await run(cloud.call("DELETE", f"community/pieces/{shared_id}/like"))

    return cloud
