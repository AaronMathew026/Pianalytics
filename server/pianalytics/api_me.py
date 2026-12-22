"""Routes about the person rather than one piece: profile and pictures, practice away from pieces, progress over time,
organising the library, and saving a recording as a piece."""
from __future__ import annotations

import hashlib
import re
from collections.abc import Callable
from datetime import date, timedelta
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .achievements import achievements
from .gamify import DRILL_XP, xp_for_drill
from .midigen import GenNote, build_midi
from .pictures import MAX_PICTURE, MAX_SOURCE, PERSONAL, PictureMeta, decode, image_type
from .starters import BY_ID, STARTERS, starter_midi
from .store import Store, now_ms
from .teaching import Teacher

MAX_IMAGE = 2 * 1024 * 1024
CALENDAR_DAYS = 371  # 53 weeks
RECORDING_BPM = 120.0


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class PersonPatch(_In):
    name: str | None = Field(None, max_length=60)
    bio: str | None = Field(None, max_length=400)
    visible: bool | None = None
    custom: dict[str, Any] | None = None

    @field_validator("custom")
    @classmethod
    def small(cls, v):
        if v is not None and len(str(v)) > 4000:
            raise ValueError("too large")
        return v


class Drill(_In):
    kind: Literal["sight", "ear", "scales", "notes", "free"]
    seconds: float = Field(ge=0, le=4 * 3600)
    correct: int = Field(0, ge=0, le=20_000)
    total: int = Field(0, ge=0, le=20_000)
    label: str = Field("", max_length=80)  # "C major, two octaves", "Thirds and fifths"
    piece_id: str | None = Field(None, pattern=r"^[0-9a-f]{16}$")

    @field_validator("total")
    @classmethod
    def enough(cls, v, info):
        if v < info.data.get("correct", 0):
            raise ValueError("fewer than the correct ones")
        return v


class PiecePatch(_In):
    title: str | None = Field(None, min_length=1, max_length=200)
    composer: str | None = Field(None, max_length=120)
    tags: list[Annotated[str, Field(min_length=1, max_length=40)]] | None = Field(None, max_length=20)
    favourite: bool | None = None


class PictureIn(_In):
    meta: PictureMeta
    image: str | None = None  # base64
    source: str | None = None


class PlayedNote(_In):
    pitch: int = Field(ge=0, le=127)
    start: float = Field(ge=0, le=7200)
    end: float = Field(ge=0, le=7200)
    velocity: int = Field(80, ge=1, le=127)


class Recording(_In):
    title: str = Field(min_length=1, max_length=200)
    notes: list[PlayedNote] = Field(min_length=1, max_length=50_000)


def goal_today(store: Store, today: date) -> dict:
    p = store.settings().practice
    day = next((d for d in store.days(today.isoformat()) if d["day"] == today.isoformat()), {"xp": 0, "seconds": 0})
    return {"kind": p.goal, "target": p.goal_amount, "done": round(day["seconds"] / 60, 1) if p.goal == "minutes" else day["xp"]}


def register_me(app: FastAPI, store: Store, teacher: Teacher, today: Callable[[], date]) -> None:
    # -- profile ---------------------------------------------------------------------------------------------------
    @app.get("/api/profile")
    async def get_profile():
        return await run_in_threadpool(lambda: store.profile(today()))

    @app.patch("/api/profile")
    async def patch_profile(f: PersonPatch):
        def save():
            store.update_person(f.model_dump(exclude_none=True))
            return store.profile(today())
        return await run_in_threadpool(save)

    @app.get("/api/profile/{kind}")
    async def get_image(kind: Literal["avatar", "banner"]):
        img = await run_in_threadpool(store.image, kind)
        if img is None:
            raise HTTPException(404, "no picture")
        return Response(img["data"], media_type=img["type"], headers={"Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"})

    @app.put("/api/profile/{kind}")
    async def put_image(kind: Literal["avatar", "banner"], request: Request):
        data = bytearray()
        async for chunk in request.stream():
            data += chunk
            if len(data) > MAX_IMAGE:
                raise HTTPException(413, "larger than 2 MB")
        type_ = image_type(bytes(data))
        if type_ is None:
            raise HTTPException(415, "a PNG, JPEG or WebP image, please")
        await run_in_threadpool(store.set_image, kind, type_, bytes(data))
        return await run_in_threadpool(store.person)

    @app.delete("/api/profile/{kind}")
    async def delete_image(kind: Literal["avatar", "banner"]):
        await run_in_threadpool(store.set_image, kind, None, None)
        await run_in_threadpool(store.delete_picture, kind)
        return await run_in_threadpool(store.person)

    # -- pictures: covers, the page background, and the originals of the photo and banner -------------------------------
    def known(key: str) -> str:
        if key not in PERSONAL and store.piece(key) is None:
            raise HTTPException(404, "no such piece")
        return key

    @app.get("/api/pictures/{key}")
    async def get_picture(key: str, part: Literal["image", "source"] = "image"):
        p = await run_in_threadpool(store.picture, key)
        if p is None or not p[part]:
            raise HTTPException(404, "no picture")
        return Response(p[part], media_type=image_type(p[part]), headers={"Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"})

    @app.put("/api/pictures/{key}")
    async def put_picture(key: str, f: PictureIn):
        """What is left out of a picture stays as it was: a new crop needs no new original, a new dimming neither."""
        def save():
            known(key)
            old = store.picture(key) or {"image": None, "source": None}
            try:
                image, source = decode(f.image, MAX_PICTURE), decode(f.source, MAX_SOURCE)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from None
            if f.meta.kind == "picture":
                image, source = image or old["image"], source or old["source"]
                if not (source if key in ("avatar", "banner") else image):
                    raise HTTPException(422, "no picture was sent")
            else:
                image = source = None
            store.set_picture(key, f.meta.model_dump(), image, source)
            piece = store.piece(key)
            return {"cover": piece.cover if piece else None}
        return await run_in_threadpool(save)

    @app.delete("/api/pictures/{key}", status_code=204)
    async def delete_picture(key: str):
        await run_in_threadpool(store.delete_picture, key)

    # -- practice away from a piece -----------------------------------------------------------------------------------
    @app.post("/api/activity", status_code=201)
    async def add_drill(f: Drill):
        def save():
            d = today()
            award = xp_for_drill(f.kind, f.correct, f.total, f.seconds, first_today=store.is_first_take_today(d))
            r = store.add_activity(d, f.kind, xp=award.total, seconds=f.seconds, piece_id=f.piece_id,
                                   detail={"correct": f.correct, "total": f.total, "label": f.label})
            return {"xp": award.to_dict(), "goal": goal_today(store, d)} | r
        return await run_in_threadpool(save)

    # -- progress over time ---------------------------------------------------------------------------------------------
    @app.get("/api/progress")
    async def progress():
        def build():
            d = today()
            takes = store.takes()
            titles = {p.id: p for p in store.pieces()}
            days = store.days((d - timedelta(days=CALENDAR_DAYS)).isoformat())

            by_day: dict[str, list[dict]] = {}
            for t in takes:
                by_day.setdefault(t["day"], []).append(t)
            recent = (d - timedelta(days=90)).isoformat()
            accuracy = [{"day": k, "accuracy": round(sum(t["note_accuracy"] for t in v) / len(v), 4), "takes": len(v),
                         "timing": round(sum(t["timing_error_beats"] for t in v) / len(v), 4)} for k, v in sorted(by_day.items()) if k >= recent]

            # the bars that go wrong most, over the last two weeks and every piece
            bars: dict[tuple[str, int], list[int]] = {}
            for t in takes:
                if t["day"] < (d - timedelta(days=13)).isoformat():
                    continue
                for b in t["bars"]:
                    if b["bar"] > 0 and b["expected"]:
                        x = bars.setdefault((t["piece_id"], b["bar"]), [0, 0, 0])
                        x[0] += b["good"] + b["early"] + b["late"]
                        x[1] += b["expected"] + b["wrong"]
                        x[2] += 1
            hardest = sorted(({"piece_id": pid, "piece_title": titles[pid].title, "bar": bar, "accuracy": round(h / n, 3), "attempts": k}
                              for (pid, bar), (h, n, k) in bars.items() if k >= 2 and h / n < 0.95), key=lambda r: (r["accuracy"], -r["attempts"]))[:8]

            skills = {k: {"sessions": 0, "correct": 0, "total": 0, "seconds": 0.0, "last": None} for k in DRILL_XP}
            for a in store.activity():
                if a["kind"] in skills:
                    s = skills[a["kind"]]
                    s["sessions"] += 1
                    s["correct"] += a["detail"].get("correct", 0)
                    s["total"] += a["detail"].get("total", 0)
                    s["seconds"] += a["seconds"]
                    s["last"] = a["day"]

            sections = pieces_done = 0
            for p in titles.values():
                states = store.mastery(p.id)
                done = sum(s.status in ("mastered", "retained") for s in states)
                sections += done
                pieces_done += bool(states) and done == len(states)
            prof = store.profile(d)
            counts = {"takes": prof["takes"], "clean": sum(t["clean"] for t in takes),
                      "perfect": sum(t["whole_section"] and t["note_accuracy"] >= 1 and t["tempo_percent"] >= 100 for t in takes),
                      "sections": sections, "pieces": pieces_done, "reviews": sum(r["passed"] for r in store.reviews()),
                      "streak": prof["streak"]["best"], "hours": prof["seconds"] / 3600,
                      **{k: skills[k]["correct"] for k in ("sight", "ear", "scales")}}
            return {"today": d.isoformat(), "profile": prof, "goal": goal_today(store, d), "days": days, "accuracy": accuracy, "hardest": hardest,
                    "skills": skills, "reviews": store.review_queue(d), "achievements": achievements(counts),
                    "totals": {"sections": sections, "pieces": pieces_done, "clean": counts["clean"]}}
        return await run_in_threadpool(build)

    # -- the library ----------------------------------------------------------------------------------------------------
    @app.patch("/api/pieces/{piece_id}")
    async def patch_piece(piece_id: str, f: PiecePatch):
        piece = await run_in_threadpool(store.update_piece, piece_id, f.model_dump(exclude_none=True))
        if piece is None:
            raise HTTPException(404, "no such piece")
        return {"piece": piece.to_dict()}

    @app.get("/api/pieces/{piece_id}/midi")
    async def get_midi(piece_id: str):
        piece = await run_in_threadpool(store.piece, piece_id)
        if piece is None:
            raise HTTPException(404, "no such piece")
        name = re.sub(r"[^A-Za-z0-9 _.-]", "", piece.title).strip()[:80] or "piece"
        return Response(await run_in_threadpool(store.midi_bytes, piece_id), media_type="audio/midi",
                        headers={"Content-Disposition": f"attachment; filename=\"{name}.mid\"; filename*=UTF-8''{quote(piece.title[:80] + '.mid', safe='')}"})

    @app.get("/api/pieces/{piece_id}/roll")
    async def roll(piece_id: str, response: Response, first: int = 1, last: int = 0, limit: int = Query(600, ge=1, le=2000)):
        """The notes for a small picture: ``[start, end, pitch, right hand?]`` in seconds from bar ``first``. A long
        passage is thinned evenly to ``limit`` notes."""
        def build():
            score = store.score(piece_id)
            a = max(1, min(first, len(score.bars)))
            b = max(a, min(last or len(score.bars), len(score.bars)))
            t0 = score.bar(a).start
            notes = score.notes_in_bars(a, b)
            step = max(1.0, len(notes) / limit)
            picked = [notes[int(i * step)] for i in range(int(len(notes) / step))]
            return {"duration": round(score.bar(b).end - t0, 3),
                    "notes": [[round(n.start - t0, 3), round(n.end - t0, 3), n.pitch, int(n.hand == "R")] for n in picked]}
        try:
            out = await run_in_threadpool(build)
        except KeyError:
            raise HTTPException(404, "no such piece") from None
        response.headers["Cache-Control"] = "private, max-age=86400"  # a piece's notes never change
        return out

    @app.get("/api/starters")
    async def starters():
        """The pieces that come with the app, easiest first; ``piece_id`` once one is in the library."""
        def build():
            here = {p.id for p in store.pieces()}
            out = []
            for s in STARTERS:
                pid = hashlib.sha256(starter_midi(s.id)).hexdigest()[:16]
                out.append(s.to_dict() | {"piece_id": pid if pid in here else None})
            return {"starters": out}
        return await run_in_threadpool(build)

    @app.post("/api/starters/{starter_id}", status_code=201)
    async def add_starter(starter_id: str):
        s = BY_ID.get(starter_id)
        if s is None:
            raise HTTPException(404, "no such piece")

        def save():
            piece, created = store.import_piece(starter_midi(s.id), f"{s.id}.mid", s.title)
            if created:
                piece = store.update_piece(piece.id, {"composer": s.composer})
            teacher.guide(piece.id, queue_model=False)
            return {"piece": piece.to_dict(), "created": created}
        return await run_in_threadpool(save)

    @app.post("/api/recordings", status_code=201)
    async def save_recording(f: Recording):
        """Free play, kept as a piece: notes in seconds, written at 120 bpm (the bars are only a grid)."""
        def save():
            beat = 60.0 / RECORDING_BPM
            t0 = min(n.start for n in f.notes)
            notes = [GenNote(n.pitch, (n.start - t0) / beat, max(0.05, (n.end - n.start) / beat), "R", n.velocity) for n in f.notes]
            piece, created = store.import_piece(build_midi(notes, bpm=RECORDING_BPM, layout="single", title=f.title), f"{f.title}.mid", f.title)
            store.update_piece(piece.id, {"tags": ["Recording"]}, now_ms())
            teacher.guide(piece.id, queue_model=False)
            return {"piece": store.piece(piece.id).to_dict(), "created": created}
        return await run_in_threadpool(save)
