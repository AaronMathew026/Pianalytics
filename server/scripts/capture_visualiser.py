"""Visualiser and sampled-piano evidence from a real browser: screenshots, a short recording, timings.

    python server/scripts/capture_visualiser.py [--out docs/evidence/visualiser] [--full]

Builds the same data as capture_screens.py (generated pieces, simulated takes through the real teaching
engine; no model runs), starts the app on a free port and drives the Learn screen with Playwright:
  learn-watch.png      the 5-minute generated piece in Watch mode, mid-flight, piano sounding
  learn-replay.png     a simulated learner take overlaid on the target: coral wrong-note flash, 25% ghosts
  learn-replay.webm    ~12 s recording of that replay (video only: Playwright records no sound)
  perf.json            frame-interval and draw-time histograms while the whole piece plays with sound,
                       and the AudioWorklet's own counters (notes started, late events, voices)
With --full the timing run covers the whole 5-minute piece (about 5.5 minutes of wall time); without it,
60 s from the 60 s mark. The browser is headless, so frames are not locked to a display's vsync.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # repository root
SERVER = ROOT / "server"
sys.path.insert(0, str(SERVER))
os.environ["PIANALYTICS_CLAUDE"] = "0"

from playwright.sync_api import sync_playwright  # noqa: E402

from scripts.browser_util import free_port, hist_stats, launch, wait_http  # noqa: E402
from scripts.capture_screens import TODAY, populate  # noqa: E402

VIEW = {"width": 1600, "height": 1000}


def get(base: str, path: str):
    with urllib.request.urlopen(base + path, timeout=10) as r:
        return json.loads(r.read())


def replay_moment(take: dict) -> float:
    """A moment with a fresh wrong-note flash and a ghost on screen together, else just a ghost."""
    misses = [j["time"] for j in take["judgements"] if j["verdict"] == "miss"]
    wrongs = [j["time"] for j in take["judgements"] if j["verdict"] == "wrong"]
    for m in misses:
        for w in wrongs:
            t = max(m + 0.2, w + 0.04)
            if t - w <= 0.3 and t - m <= 0.45:
                return t
    return misses[0] + 0.25 if misses else 5.0


def wait_piano(page, timeout_ms: int = 60000) -> dict:
    page.wait_for_function("() => { const t = window.__pianalytics?.transport; return t && (t.pianoStatus.state === 'ready' || t.pianoStatus.state === 'error'); }",
                           timeout=timeout_ms)
    return page.evaluate("() => window.__pianalytics.transport.pianoStatus")


def piano_stats(page) -> dict:
    return page.evaluate("() => window.__pianalytics.transport.piano ? window.__pianalytics.transport.piano.stats() : null")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=ROOT / "docs" / "evidence" / "visualiser")
    ap.add_argument("--full", action="store_true", help="time the whole 5-minute piece")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    if not (ROOT / "web" / "dist" / "index.html").exists():
        sys.exit("build the web app first: cd web && npm run build")

    data_dir = Path(tempfile.mkdtemp(prefix="pianalytics-viz-"))
    populate(data_dir)
    port = free_port()
    env = dict(os.environ, PIANALYTICS_DATA=str(data_dir), PIANALYTICS_CLAUDE="0", PIANALYTICS_TODAY=TODAY.isoformat())
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "--factory", "pianalytics.server:create_app",
                               "--port", str(port), "--log-level", "warning"], cwd=SERVER, env=env)
    base = f"http://127.0.0.1:{port}"
    report: dict = {"viewport": VIEW}
    try:
        wait_http(base + "/api/home")
        pieces = get(base, "/api/pieces")["pieces"]
        piece = next(p for p in pieces if p["source_file"] == "generated-study-5min.mid")
        pid = piece["id"]
        score = get(base, f"/api/pieces/{pid}/score")
        report["piece"] = {"notes": len(score["notes"]), "bars": len(score["bars"]), "duration_s": score["duration"]}
        takes = get(base, f"/api/pieces/{pid}/takes")["takes"]
        learner = min((t for t in takes if t["section_id"] == "s1"), key=lambda t: t["note_accuracy"])
        take = get(base, f"/api/pieces/{pid}/takes/{learner['id']}")
        moment = replay_moment(take)

        with sync_playwright() as p:
            browser = launch(p)
            report["browser"] = f"{browser.browser_type.name} {browser.version} (headless)"
            ctx = browser.new_context(viewport=VIEW, device_scale_factor=1)
            page = ctx.new_page()
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

            # 1. Watch: the whole piece at 100%, playing with sound, paused mid-flight for the picture
            page.goto(f"{base}/#/learn/{pid}?section=s1")
            page.wait_for_selector("canvas.stage")
            report["piano"] = wait_piano(page)
            page.get_by_role("button", name="Whole piece").click()
            page.locator(".rung", has_text="100%").click()
            page.wait_for_timeout(200)
            page.evaluate("() => window.__pianalytics.transport.seek(41)")
            page.get_by_role("button", name="Play", exact=True).click()
            page.wait_for_timeout(2500)
            page.screenshot(path=str(args.out / "learn-watch.png"))
            page.get_by_role("button", name="Pause", exact=True).click()

            # 2. timing with sound: the whole piece, or 60 s of it from the 60 s mark
            start_t = 0.0 if args.full else 60.0
            secs = (score["duration"] + 3.5) if args.full else 60.0
            page.evaluate(f"() => window.__pianalytics.transport.seek({start_t})")
            before = piano_stats(page)
            page.evaluate("() => window.__pianalytics.transport.loop.resetHistograms()")
            page.get_by_role("button", name="Play", exact=True).click()
            page.wait_for_timeout(int(secs * 1000))
            fh, dh = page.evaluate("() => { const l = window.__pianalytics.transport.loop; return [Array.from(l.frameHist), Array.from(l.drawHist)]; }")
            stopped_at = page.evaluate("() => { const t = window.__pianalytics.transport; t.pause(); return t.clock.now(); }")
            page.wait_for_timeout(400)
            after = piano_stats(page)
            # every note that started before the pause must have sounded; at most the scheduler's lookahead
            # (0.25 s) plus the start delay (0.12 s) more can have been queued and then cut by the pause
            lead_in = 2.0
            starts = [lead_in + n["start"] for n in score["notes"]]
            at_least = sum(1 for s in starts if start_t - 1e-9 <= s < stopped_at)
            at_most = sum(1 for s in starts if start_t - 1e-9 <= s < stopped_at + 0.37)
            audio = None
            if before and after:
                audio = {"stopped_at_s": round(stopped_at, 3), "notes_due_before_stop": at_least, "notes_due_within_lookahead": at_most,
                         "notes_started": after["started"] - before["started"],
                         "late_events": after["lateEvents"] - before["lateEvents"], "no_sample": after["noSample"] - before["noSample"],
                         "voices_stolen": after["stolen"] - before["stolen"], "peak_voices": after["peakVoices"]}
            report["watch_timing"] = {"from_s": start_t, "seconds": round(secs, 1), **hist_stats(fh, dh), "audio": audio}

            # 3. Replay: the learner's take over the target, at a moment with a flash and a ghost
            page.get_by_role("button", name="Replay a take").click()
            page.wait_for_selector(".takes .drill")
            page.locator(".takes .drill", has_text=f"{round(learner['note_accuracy'] * 100)}% notes").first.click()
            page.wait_for_selector(".facts")
            page.wait_for_timeout(300)
            page.evaluate(f"() => window.__pianalytics.transport.seek({moment})")
            page.wait_for_timeout(150)
            page.screenshot(path=str(args.out / "learn-replay.png"))
            report["replay_screenshot"] = {"take": learner["id"], "time_s": round(moment, 3), "accuracy": learner["note_accuracy"]}
            report["page_errors"] = errors
            ctx.close()

            # 4. a short recording of the same replay
            vdir = args.out / "_video"
            vctx = browser.new_context(viewport=VIEW, device_scale_factor=1, record_video_dir=str(vdir), record_video_size=VIEW)
            vpage = vctx.new_page()
            vpage.goto(f"{base}/#/learn/{pid}?section=s1")
            vpage.wait_for_selector("canvas.stage")
            vpage.get_by_role("button", name="Replay a take").click()
            vpage.locator(".takes .drill", has_text=f"{round(learner['note_accuracy'] * 100)}% notes").first.click()
            vpage.wait_for_selector(".facts")
            vpage.evaluate(f"() => window.__pianalytics.transport.seek({max(0.0, moment - 6)})")
            vpage.get_by_role("button", name="Play", exact=True).click()
            vpage.wait_for_timeout(12000)
            video_path = vpage.video.path()
            vctx.close()
            target = args.out / "learn-replay.webm"
            target.unlink(missing_ok=True)
            Path(video_path).rename(target)
            vdir.rmdir()
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)
    (args.out / "perf.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
