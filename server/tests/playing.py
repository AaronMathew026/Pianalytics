"""Play a passage's own notes over the play socket, in time, as a person at the on-screen keys would."""
import time


def play_bar(ws, client, piece_id: str, bar: int) -> None:
    score = client.get(f"/api/pieces/{piece_id}/score").json()
    start = score["bars"][bar - 1]["start"]
    t0 = time.monotonic()
    for n in sorted((n for n in score["notes"] if n["bar"] == bar), key=lambda n: n["start"]):
        time.sleep(max(0.0, n["start"] - start - (time.monotonic() - t0)))
        ws.send_json({"type": "note", "kind": "on", "pitch": n["pitch"], "velocity": 80})
