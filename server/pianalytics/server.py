"""FastAPI app: pieces, courses, progress, profile and settings over HTTP; live play over WebSocket; the web UI."""
from __future__ import annotations

import os
import re
from collections.abc import Callable
from contextlib import asynccontextmanager
from datetime import date, timedelta
from pathlib import Path

from fastapi import Body, FastAPI, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

from .lesson import LessonPrefs, LessonState, ProgressUpdate, apply_progress
from .playws import register_play_socket
from .settings import MODEL_NAME_PATTERN, ROLE_PURPOSE, ROLES, STRICTNESS
from .store import DB_NAME, MAX_MIDI_BYTES, PieceError, Store, now_iso
from .teaching import Teacher

REPO_ROOT = Path(__file__).resolve().parents[2]
# the built React app (web/dist); until it exists, the previous vanilla UI
WEB_DIR = next((d for d in (REPO_ROOT / "web" / "dist", REPO_ROOT / "legacy-web") if (d / "index.html").exists()), REPO_ROOT / "web" / "dist")
DEFAULT_DATA = Path(os.environ.get("PIANALYTICS_DATA", REPO_ROOT / "data"))


def overview(score) -> dict:
    hands = {"L": 0, "R": 0}
    for n in score.notes:
        hands[n.hand] += 1
    return {
        "title": score.title, "key": score.key, "key_source": score.key_source,
        "time_signature": score.time_signature, "tempo_bpm": round(score.initial_bpm, 2),
        "bars": len(score.bars), "duration_s": round(score.duration, 2), "note_count": len(score.notes),
        "notes_per_hand": hands, "hand_split": score.hand_split,
        "tempo_changes": len(score.tempo_map) - 1, "warnings": score.warnings[:20],
    }


def _today_from_env() -> Callable[[], date]:
    fixed = os.environ.get("PIANALYTICS_TODAY")  # demos and manual testing of the day-based rules
    return (lambda: date.fromisoformat(fixed)) if fixed else date.today


def week_summary(takes: list[dict], today: date) -> dict:
    """Totals for the 7 days ending today (Home's weekly summary)."""
    start = (today - timedelta(days=6)).isoformat()
    week = [t for t in takes if t["day"] >= start]
    days = sorted({t["day"] for t in week})
    return {"from": start, "to": today.isoformat(), "takes": len(week), "days_practised": len(days),
            "xp": sum(t["xp"] for t in week), "score": sum(t["score"] for t in week),
            "clean_runs": sum(1 for t in week if t["clean"]),
            "mean_accuracy": round(sum(t["note_accuracy"] for t in week) / len(week), 4) if week else None,
            "per_day": [{"day": (today - timedelta(days=6 - i)).isoformat(),
                         "takes": sum(1 for t in week if t["day"] == (today - timedelta(days=6 - i)).isoformat())} for i in range(7)]}


def create_app(data_dir: Path | None = None, today: Callable[[], date] | None = None, claude_runner=None) -> FastAPI:
    root = Path(data_dir) if data_dir else DEFAULT_DATA
    store = Store(root / DB_NAME)
    kwargs = {"claude_runner": claude_runner} if claude_runner else {}
    clock = today or _today_from_env()
    teacher = Teacher(store, clock, **kwargs)

    @asynccontextmanager
    async def lifespan(_app):
        yield
        teacher.shutdown()

    app = FastAPI(title="Pianalytics", version="2.1.0.dev0", lifespan=lifespan)
    app.state.store = store
    app.state.teacher = teacher

    def _piece_or_404(piece_id: str):
        piece = store.piece(piece_id)
        if piece is None:
            raise HTTPException(404, "no such piece")
        return piece

    def _model_name(model) -> str | None:
        if model in (None, ""):
            return None
        if not isinstance(model, str) or not re.fullmatch(MODEL_NAME_PATTERN, model):
            raise HTTPException(422, "model: not a model name (letters, digits and . _ : / @ [ ] -)")
        return model

    def _piece_progress(piece_id: str) -> dict:
        """Section map with mastery and the course's generation status (Library cards)."""
        guide = teacher.guide(piece_id, queue_model=False)
        states = {s.section_id: s for s in teacher.states(piece_id, guide)}
        sections = [{"id": s.id, "first_bar": s.first_bar, "last_bar": s.last_bar, "title": s.summary,
                     "difficulty": s.difficulty} | states[s.id].to_dict() for s in guide.sections]
        counts = {k: sum(1 for s in sections if s["status"] == k) for k in ("locked", "learning", "mastered", "retained")}
        return {"sections": sections, "counts": counts, "generation": teacher.generation_status(piece_id)}

    # -- pieces ---------------------------------------------------------------------------------------------
    @app.post("/api/pieces", status_code=201)
    async def upload_piece(file: UploadFile, build: str | None = None, model: str | None = None):
        """``build``: how the course is written, as chosen in the upload dialog. ``claude``: the quick guide now and
        a background Claude Code run (with ``model``, else the generator role's) to replace it; ``quick``: the
        rule-based guide only. Left out: as Settings say (a Claude run only if the generator role is on)."""
        if build not in (None, "claude", "quick"):
            raise HTTPException(422, "build: claude or quick")
        model = _model_name(model)
        data = await file.read(MAX_MIDI_BYTES + 1)
        try:
            piece, created = await run_in_threadpool(store.import_piece, data, file.filename or "piece.mid")
        except PieceError as exc:
            raise HTTPException(413 if "larger than" in str(exc) else 422, str(exc)) from None
        # the rule-based guide at once; a model run queued only if Settings say so and no choice was made
        guide = await run_in_threadpool(teacher.guide, piece.id, build is None)
        claude = None
        if build == "claude":
            row = await run_in_threadpool(store.guide, piece.id)
            claude = ("already written" if not created and row and row.get("generator") == "model"
                      else await run_in_threadpool(teacher.queue_model_guide, piece.id, True, model))
        score = await run_in_threadpool(store.score, piece.id)
        return {"piece": piece.to_dict(), "overview": overview(score), "created": created, "sections": len(guide.sections),
                "claude": claude, "generation": teacher.generation_status(piece.id)}

    @app.get("/api/claude")
    async def claude_info():
        enabled, model = await run_in_threadpool(teacher._role, "generator")
        return {"available": teacher.claude_available(), "role_enabled": enabled, "model": model}

    @app.get("/api/pieces")
    async def list_pieces():
        return {"pieces": [p.to_dict() for p in await run_in_threadpool(store.pieces)]}

    @app.get("/api/library")
    async def library():
        def build():
            return [{"piece": p.to_dict()} | _piece_progress(p.id) for p in store.pieces()]
        return {"pieces": await run_in_threadpool(build)}

    @app.get("/api/pieces/{piece_id}")
    async def get_piece(piece_id: str):
        piece = _piece_or_404(piece_id)
        score = await run_in_threadpool(store.score, piece_id)
        extras = await run_in_threadpool(teacher.overview_extras, piece_id)
        return {"piece": piece.to_dict(), "overview": overview(score) | extras}

    @app.delete("/api/pieces/{piece_id}")
    async def delete_piece(piece_id: str):
        _piece_or_404(piece_id)
        await run_in_threadpool(store.delete_piece, piece_id)
        return {"deleted": piece_id}

    @app.get("/api/pieces/{piece_id}/score")
    async def get_score(piece_id: str):
        _piece_or_404(piece_id)
        return (await run_in_threadpool(store.score, piece_id)).to_dict()

    # -- course: guide, progress, plan, recap ---------------------------------------------------------------
    @app.get("/api/pieces/{piece_id}/guide")
    async def get_guide(piece_id: str):
        _piece_or_404(piece_id)
        guide = await run_in_threadpool(teacher.guide, piece_id)
        return {"guide": guide.model_dump(mode="json"), "generation": teacher.generation_status(piece_id)}

    @app.post("/api/pieces/{piece_id}/guide/regenerate")
    async def regenerate_guide(piece_id: str, body: dict | None = Body(None)):
        """No body: only if the generator role is on. ``{"force": true, "model"?: str}``: the person asked for a
        Claude-written course for this piece, so it runs whenever Claude Code is available."""
        _piece_or_404(piece_id)
        body = body or {}
        model = _model_name(body.get("model"))
        return {"model": await run_in_threadpool(teacher.queue_model_guide, piece_id, bool(body.get("force")), model)}

    @app.get("/api/pieces/{piece_id}/progress")
    async def get_progress(piece_id: str):
        _piece_or_404(piece_id)
        return await run_in_threadpool(_piece_progress, piece_id)

    @app.get("/api/pieces/{piece_id}/plan")
    async def get_plan(piece_id: str):
        _piece_or_404(piece_id)
        return await run_in_threadpool(teacher.plan, piece_id)

    @app.get("/api/pieces/{piece_id}/recap")
    async def get_recap(piece_id: str, voice: bool = False):
        _piece_or_404(piece_id)
        return await run_in_threadpool(teacher.recap, piece_id, voice)

    # -- lessons: the chosen way of learning a piece and the place in each section --------------------------
    def _lesson(piece_id: str) -> LessonState:
        raw = store.lesson(piece_id)
        try:
            return LessonState.model_validate(raw) if raw else LessonState()
        except ValidationError:
            return LessonState()

    def _invalid(exc: ValidationError) -> HTTPException:
        return HTTPException(422, [{"loc": list(e["loc"]), "msg": e["msg"]} for e in exc.errors()])

    @app.get("/api/pieces/{piece_id}/lesson")
    async def get_lesson(piece_id: str):
        _piece_or_404(piece_id)
        return (await run_in_threadpool(_lesson, piece_id)).model_dump()

    @app.put("/api/pieces/{piece_id}/lesson/prefs")
    async def put_lesson_prefs(piece_id: str, body: dict = Body(...)):
        _piece_or_404(piece_id)
        try:
            prefs = LessonPrefs.model_validate(body)
        except ValidationError as exc:
            raise _invalid(exc) from None

        def save():
            state = _lesson(piece_id).model_copy(update={"prefs": prefs})
            store.save_lesson(piece_id, state.model_dump())
            return state.model_dump()
        return await run_in_threadpool(save)

    @app.post("/api/pieces/{piece_id}/lesson/progress")
    async def post_lesson_progress(piece_id: str, body: dict = Body(...)):
        _piece_or_404(piece_id)
        try:
            update = ProgressUpdate.model_validate(body)
        except ValidationError as exc:
            raise _invalid(exc) from None

        def save():
            state = apply_progress(_lesson(piece_id), update, now_iso())
            store.save_lesson(piece_id, state.model_dump())
            return state.model_dump()
        return await run_in_threadpool(save)

    # -- takes ----------------------------------------------------------------------------------------------
    @app.get("/api/pieces/{piece_id}/takes")
    async def list_takes(piece_id: str):
        _piece_or_404(piece_id)
        return {"takes": await run_in_threadpool(store.takes, piece_id)}

    @app.get("/api/pieces/{piece_id}/takes/{take_id}")
    async def get_take(piece_id: str, take_id: str):
        _piece_or_404(piece_id)
        try:
            return await run_in_threadpool(store.take, piece_id, take_id)
        except KeyError:
            raise HTTPException(404, "no such take") from None

    # -- home: profile, recently played, the week -----------------------------------------------------------
    @app.get("/api/home")
    async def home():
        def build():
            d = clock()
            recent = [p for p in store.pieces() if p.last_played_at][:5]
            return {"profile": store.profile(d), "week": week_summary(store.takes(since_day=(d - timedelta(days=6)).isoformat()), d),
                    "recent": [{"piece": p.to_dict()} | _piece_progress(p.id) for p in recent],
                    "pieces": len(store.pieces()), "reviews_due": len(store.review_queue(d))}
        return await run_in_threadpool(build)

    # -- settings -------------------------------------------------------------------------------------------
    def _settings_payload(s) -> dict:
        return {"settings": s.model_dump(), "thresholds": s.thresholds(),
                "meta": {"roles": [{"id": r, "purpose": ROLE_PURPOSE[r]} for r in ROLES], "strictness": STRICTNESS}}

    @app.get("/api/settings")
    async def get_settings():
        return _settings_payload(await run_in_threadpool(store.settings))

    @app.patch("/api/settings")
    async def patch_settings(patch: dict = Body(...)):
        try:
            s = await run_in_threadpool(store.update_settings, patch)
        except ValidationError as exc:
            raise HTTPException(422, [{"loc": list(e["loc"]), "msg": e["msg"]} for e in exc.errors()]) from None
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        return _settings_payload(s)

    register_play_socket(app, store.score, teacher.after_take)

    if (WEB_DIR / "index.html").exists():
        if (WEB_DIR / "assets").is_dir():  # the Vite build: hashed bundles under /assets, hash routing in the page
            app.mount("/assets", StaticFiles(directory=WEB_DIR / "assets"), name="assets")
            if (WEB_DIR / "piano").is_dir():  # the grand piano samples, copied from web/public by the build
                app.mount("/piano", StaticFiles(directory=WEB_DIR / "piano"), name="piano")
        else:  # the legacy vanilla UI loads everything from /web
            app.mount("/web", StaticFiles(directory=WEB_DIR), name="web")

        @app.get("/")
        async def index():
            return FileResponse(WEB_DIR / "index.html", headers={"Cache-Control": "no-cache"})

    return app
