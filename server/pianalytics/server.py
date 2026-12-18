"""FastAPI app: piece intake and data over HTTP, live play over WebSocket, and the web UI as static files."""
from __future__ import annotations

import os
from collections.abc import Callable
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path

from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .library import MAX_MIDI_BYTES, Library
from .playws import register_play_socket
from .progress import ProgressStore
from .score import MidiParseError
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


def create_app(data_dir: Path | None = None, today: Callable[[], date] | None = None, claude_runner=None) -> FastAPI:
    root = Path(data_dir) if data_dir else DEFAULT_DATA
    library = Library(root)
    kwargs = {"claude_runner": claude_runner} if claude_runner else {}
    teacher = Teacher(library, ProgressStore(root / "progress.sqlite"), today or _today_from_env(), **kwargs)

    @asynccontextmanager
    async def lifespan(_app):
        yield
        teacher.shutdown()

    app = FastAPI(title="Pianalytics", version="2.0.0.dev0", lifespan=lifespan)
    app.state.library = library
    app.state.teacher = teacher
    app.state.after_take = [teacher.after_take]  # hooks run after each live take, in a worker thread

    def _piece_or_404(piece_id: str):
        try:
            return library.get(piece_id)
        except KeyError:
            raise HTTPException(404, "no such piece") from None

    @app.post("/api/pieces", status_code=201)
    async def upload_piece(file: UploadFile):
        data = await file.read(MAX_MIDI_BYTES + 1)
        try:
            record, score, created = await run_in_threadpool(library.import_midi, data, file.filename or "piece.mid")
        except MidiParseError as exc:
            raise HTTPException(422, str(exc)) from None
        except ValueError as exc:
            raise HTTPException(413, str(exc)) from None
        guide = await run_in_threadpool(teacher.ensure_guide, record.id)  # rule-based now, Claude queued in the background
        return {"piece": record.to_dict(), "overview": overview(score), "created": created,
                "sections": len(guide.sections), "guide_status": teacher.guide_status(record.id)}

    @app.get("/api/pieces")
    async def list_pieces():
        records = await run_in_threadpool(library.list)
        return {"pieces": [r.to_dict() for r in records]}

    @app.get("/api/pieces/{piece_id}")
    async def get_piece(piece_id: str):
        record = _piece_or_404(piece_id)
        score = await run_in_threadpool(library.score, piece_id)
        extras = await run_in_threadpool(teacher.overview_extras, piece_id)
        return {"piece": record.to_dict(), "overview": overview(score) | extras}

    @app.get("/api/pieces/{piece_id}/guide")
    async def get_guide(piece_id: str):
        _piece_or_404(piece_id)
        guide = await run_in_threadpool(teacher.ensure_guide, piece_id)
        return {"guide": guide.model_dump(), "status": teacher.guide_status(piece_id)}

    @app.post("/api/pieces/{piece_id}/guide/regenerate")
    async def regenerate_guide(piece_id: str):
        _piece_or_404(piece_id)
        return {"claude": await run_in_threadpool(teacher.queue_claude_guide, piece_id)}

    @app.get("/api/pieces/{piece_id}/progress")
    async def get_progress(piece_id: str):
        _piece_or_404(piece_id)
        states = await run_in_threadpool(teacher.states, piece_id)
        return {"sections": [s.to_dict() for s in states]}

    @app.get("/api/pieces/{piece_id}/plan")
    async def get_plan(piece_id: str):
        _piece_or_404(piece_id)
        return await run_in_threadpool(teacher.plan, piece_id)

    @app.get("/api/pieces/{piece_id}/recap")
    async def get_recap(piece_id: str, voice: bool = False):
        _piece_or_404(piece_id)
        return await run_in_threadpool(teacher.recap, piece_id, voice)

    @app.get("/api/pieces/{piece_id}/score")
    async def get_score(piece_id: str):
        _piece_or_404(piece_id)
        score = await run_in_threadpool(library.score, piece_id)
        return score.to_dict()

    @app.get("/api/pieces/{piece_id}/takes")
    async def list_takes(piece_id: str):
        _piece_or_404(piece_id)
        return {"takes": await run_in_threadpool(library.list_takes, piece_id)}

    @app.get("/api/pieces/{piece_id}/takes/{take_id}")
    async def get_take(piece_id: str, take_id: str):
        _piece_or_404(piece_id)
        try:
            return await run_in_threadpool(library.get_take, piece_id, take_id)
        except KeyError:
            raise HTTPException(404, "no such take") from None

    register_play_socket(app, library, app.state.after_take)

    if (WEB_DIR / "index.html").exists():
        if (WEB_DIR / "assets").is_dir():  # the Vite build: hashed bundles under /assets, hash routing in the page
            app.mount("/assets", StaticFiles(directory=WEB_DIR / "assets"), name="assets")
        else:  # the legacy vanilla UI loads everything from /web
            app.mount("/web", StaticFiles(directory=WEB_DIR), name="web")

        @app.get("/")
        async def index():
            return FileResponse(WEB_DIR / "index.html", headers={"Cache-Control": "no-cache"})

    return app
