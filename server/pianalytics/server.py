"""FastAPI app: pieces, courses, progress, profile and settings over HTTP; live play over WebSocket; the web UI."""
from __future__ import annotations

import os
import re
from collections.abc import Callable
from contextlib import asynccontextmanager
from datetime import date, timedelta
from pathlib import Path

from fastapi import Body, FastAPI, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

from . import __version__
from .api_me import goal_today, register_me
from .cloud import register_cloud
from .lesson import SECTION_ID, LessonPrefs, LessonState, ProgressUpdate, apply_progress, load_state, set_section_mode
from .playws import register_play_socket
from .settings import MODEL_NAME_PATTERN, ROLE_PURPOSE, ROLES, STRICTNESS
from .store import DB_NAME, MAX_MIDI_BYTES, PieceError, Store, now_iso
from .teaching import Teacher

REPO_ROOT = Path(__file__).resolve().parents[2]
# the built React app (web/dist); until it exists, the previous vanilla UI
# (the desktop app points PIANALYTICS_WEB at the copy bundled with it)
WEB_DIR = (Path(os.environ["PIANALYTICS_WEB"]) if os.environ.get("PIANALYTICS_WEB") else
           next((d for d in (REPO_ROOT / "web" / "dist", REPO_ROOT / "legacy-web") if (d / "index.html").exists()), REPO_ROOT / "web" / "dist"))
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

    app = FastAPI(title="Pianalytics", version=__version__, lifespan=lifespan)
    app.state.store = store
    app.state.teacher = teacher

    @app.middleware("http")
    async def same_origin(request: Request, call_next):
        """Changes are accepted from this app's own page only, not from another site open in the same browser."""
        origin = request.headers.get("origin")
        if request.method not in ("GET", "HEAD", "OPTIONS") and origin and origin.partition("://")[2] != request.headers.get("host"):
            return JSONResponse({"detail": "refused: the request came from another site"}, 403)
        return await call_next(request)

    app.state.updater = None  # the desktop shell sets one (pianalytics.updater); elsewhere updates are not handled here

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
        return {"sections": sections, "counts": counts, "next_section": teacher.next_section(piece_id, sections),
                "generation": teacher.generation_status(piece_id)}

    # -- pieces ---------------------------------------------------------------------------------------------
    @app.post("/api/pieces", status_code=201)
    async def upload_piece(file: UploadFile, build: str | None = None, plan_model: str | None = None,
                           generate_model: str | None = None):
        """``build``: the upload dialog's choice. ``full``: the Full AI course, Plan then Generate in the background
        (each step with the model given, else its role's from Settings), with the quick guide in use meanwhile;
        ``quick``: the quick guide only, no generation. Left out: as Settings say (a course only if the generator
        role is on)."""
        if build not in (None, "full", "quick"):
            raise HTTPException(422, "build: full or quick")
        plan_model, generate_model = _model_name(plan_model), _model_name(generate_model)
        data = await file.read(MAX_MIDI_BYTES + 1)
        try:
            piece, created = await run_in_threadpool(store.import_piece, data, file.filename or "piece.mid")
        except PieceError as exc:
            raise HTTPException(413 if "larger than" in str(exc) else 422, str(exc)) from None
        # the quick guide at once; a course queued only if Settings say so and no choice was made
        guide = await run_in_threadpool(teacher.guide, piece.id, build is None)
        course = None
        if build == "full":
            row = await run_in_threadpool(store.guide, piece.id)
            course = ("already written" if not created and row and row.get("generator") == "model"
                      else await run_in_threadpool(teacher.queue_course, piece.id, True, plan_model, generate_model))
        score = await run_in_threadpool(store.score, piece.id)
        return {"piece": piece.to_dict(), "overview": overview(score), "created": created, "sections": len(guide.sections),
                "course": course, "generation": teacher.generation_status(piece.id)}

    @app.get("/api/claude")
    async def claude_info():
        def roles():
            out = {}
            for role in ("planner", "generator"):
                enabled, model = teacher._role(role)
                out[role] = {"enabled": enabled, "model": model}
            return out
        return {"available": teacher.claude_available(), **await run_in_threadpool(roles)}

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
        """No body: only if the generator role is on. ``{"force": true, "plan_model"?: str, "generate_model"?: str}``:
        the person asked for a Full AI course for this piece, so it runs whenever Claude Code is available."""
        _piece_or_404(piece_id)
        body = body or {}
        plan_model, generate_model = _model_name(body.get("plan_model")), _model_name(body.get("generate_model"))
        return {"course": await run_in_threadpool(teacher.queue_course, piece_id, bool(body.get("force")), plan_model,
                                                  generate_model)}

    @app.get("/api/pieces/{piece_id}/generation")
    async def get_generation(piece_id: str):
        """How the Full AI course is getting on: status, step, and the live progress of the run (cheap to poll)."""
        _piece_or_404(piece_id)
        return await run_in_threadpool(teacher.generation_status, piece_id)

    @app.get("/api/pieces/{piece_id}/course-plan")
    async def get_course_plan(piece_id: str):
        """plan.json, step 1 of a Full AI course; null for a piece with only the quick guide."""
        _piece_or_404(piece_id)
        return {"plan": await run_in_threadpool(teacher.course_plan, piece_id)}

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

    # -- lessons: each section's teaching mode and the place in its steps ------------------------------------
    def _lesson(piece_id: str) -> LessonState:
        return load_state(store.lesson(piece_id))

    def _invalid(exc: ValidationError) -> HTTPException:
        return HTTPException(422, [{"loc": list(e["loc"]), "msg": e["msg"]} for e in exc.errors()])

    @app.get("/api/pieces/{piece_id}/lesson")
    async def get_lesson(piece_id: str):
        _piece_or_404(piece_id)
        return (await run_in_threadpool(_lesson, piece_id)).model_dump()

    @app.put("/api/pieces/{piece_id}/lesson/sections/{section_id}/mode")
    async def put_section_mode(piece_id: str, section_id: str, body: dict = Body(...)):
        """The teaching mode of one section, chosen inside Learn."""
        _piece_or_404(piece_id)
        if not re.fullmatch(SECTION_ID, section_id):
            raise HTTPException(422, "section id: s1, s2, ...")
        try:
            mode = LessonPrefs.model_validate(body)
        except ValidationError as exc:
            raise _invalid(exc) from None

        def save():
            with teacher.lesson_lock:
                state = set_section_mode(_lesson(piece_id), section_id, mode, now_iso())
                store.save_lesson(piece_id, state.model_dump())
            return state.model_dump()
        return await run_in_threadpool(save)

    @app.put("/api/pieces/{piece_id}/sections/{section_id}/known")
    async def put_section_known(piece_id: str, section_id: str, body: dict = Body(...)):
        """Tick a section as already complete ({"known": true}) or untick it ({"known": false})."""
        _piece_or_404(piece_id)
        if not re.fullmatch(SECTION_ID, section_id) or not isinstance(body.get("known"), bool):
            raise HTTPException(422, 'section id: s1, s2, ...; body: {"known": true | false}')

        def save():
            try:
                teacher.set_known(piece_id, section_id, body["known"])
            except KeyError:
                raise HTTPException(404, "no such section") from None
            return {"progress": _piece_progress(piece_id), "lesson": _lesson(piece_id).model_dump()}
        return await run_in_threadpool(save)

    @app.post("/api/pieces/{piece_id}/lesson/progress")
    async def post_lesson_progress(piece_id: str, body: dict = Body(...)):
        _piece_or_404(piece_id)
        try:
            update = ProgressUpdate.model_validate(body)
        except ValidationError as exc:
            raise _invalid(exc) from None

        def save():
            with teacher.lesson_lock:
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
                    "pieces": len(store.pieces()), "reviews_due": len(store.review_queue(d)),
                    "reviews": store.review_queue(d)[:6], "goal": goal_today(store, d),
                    "days": store.days((d - timedelta(days=6)).isoformat()), "today": d.isoformat(),
                    "plan": teacher.plan(recent[0].id) if recent else None}
        return await run_in_threadpool(build)

    # -- the app: version and updates (Windows desktop; Android updates itself natively) ----------------------
    def _update_status() -> dict:
        u = app.state.updater
        return u.status() if u else {"state": "unsupported", "current": __version__}

    @app.get("/api/app")
    async def app_info():
        return {"version": __version__, "update": await run_in_threadpool(_update_status)}

    @app.post("/api/app/update/check")
    async def check_update(download: bool = False):
        """Starts a check; its outcome shows in ``GET /api/app``. ``download``: fetch it even with automatic updates off."""
        u = app.state.updater
        if u is None:
            return {"update": _update_status()}
        return {"update": await run_in_threadpool(u.check_now, download)}

    @app.post("/api/app/update/install")
    async def install_update():
        """Restart to update: the installer runs silently and opens the app again; this window closes."""
        u = app.state.updater
        if u is None or not await run_in_threadpool(u.install_now):
            raise HTTPException(409, "no update is ready to install")
        return {"update": _update_status()}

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

    register_me(app, store, teacher, clock)
    register_cloud(app, store, teacher)
    register_play_socket(app, store.score, teacher.after_take, store.settings)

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
