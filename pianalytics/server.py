"""FastAPI app: piece intake and data over HTTP, live play over WebSocket, and the web UI as static files."""
from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .library import MAX_MIDI_BYTES, Library
from .playws import register_play_socket
from .score import MidiParseError

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
DEFAULT_DATA = Path(os.environ.get("PIANALYTICS_DATA", Path(__file__).resolve().parent.parent / "data"))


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


def create_app(data_dir: Path | None = None) -> FastAPI:
    app = FastAPI(title="Pianalytics", version="2.0.0.dev0")
    library = Library(Path(data_dir) if data_dir else DEFAULT_DATA)
    app.state.library = library
    app.state.after_take = []  # hooks run after each live take (the teaching engine registers here)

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
        return {"piece": record.to_dict(), "overview": overview(score), "created": created}

    @app.get("/api/pieces")
    async def list_pieces():
        records = await run_in_threadpool(library.list)
        return {"pieces": [r.to_dict() for r in records]}

    @app.get("/api/pieces/{piece_id}")
    async def get_piece(piece_id: str):
        record = _piece_or_404(piece_id)
        score = await run_in_threadpool(library.score, piece_id)
        return {"piece": record.to_dict(), "overview": overview(score)}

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

    if WEB_DIR.exists():
        app.mount("/web", StaticFiles(directory=WEB_DIR), name="web")

        @app.get("/")
        async def index():
            return FileResponse(WEB_DIR / "index.html")

    return app
