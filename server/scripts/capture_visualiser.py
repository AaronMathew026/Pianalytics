"""Record visualiser evidence in a real browser: screenshots, a short screen recording and frame timings.

    python scripts/capture_visualiser.py [--out docs/evidence] [--full]

Starts the app on a free port with fresh demo data (scripts/make_demo.py), drives it with Playwright
(Edge or Chrome if installed, else Playwright's Chromium) and writes:
  visualiser-watch.png     the 5-minute generated piece in watch mode
  visualiser-replay.png    a simulated take side by side with the target: a wrong-note flash and ghosts
  visualiser-replay.webm   ~12 s screen recording of the replay
  perf.json                frame-interval and draw-time statistics
With --full the watch-mode timing run covers the whole 5-minute piece (about 5.5 minutes of wall time);
without it, 60 s starting in the densest passage.
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # repository root
SERVER = ROOT / "server"
sys.path.insert(0, str(SERVER))
from scripts.make_demo import make_demo  # noqa: E402

from playwright.sync_api import sync_playwright  # noqa: E402

VIEWPORT = {"width": 1600, "height": 900}


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_http(url: str, timeout: float = 20) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            urllib.request.urlopen(url, timeout=1).read()
            return
        except OSError:
            time.sleep(0.2)
    raise RuntimeError(f"server did not come up at {url}")


def launch(p):
    for channel in ("msedge", "chrome", None):
        try:
            return p.chromium.launch(channel=channel, args=["--disable-background-timer-throttling"]) if channel else p.chromium.launch()
        except Exception:
            continue
    raise RuntimeError("no Chromium-based browser available: run `python -m playwright install chromium`")


def hist_stats(frame_hist: list[int], draw_hist: list[int]) -> dict:
    def q(hist, p, scale):
        total = sum(hist)
        acc = 0
        for i, c in enumerate(hist):
            acc += c
            if acc >= p * total:
                return i * scale
        return (len(hist) - 1) * scale
    frames = sum(frame_hist)
    mean_dt = sum(i * c for i, c in enumerate(frame_hist)) / frames if frames else 0
    return {
        "frames": frames,
        "mean_fps": round(1000 / mean_dt, 1) if mean_dt else 0,
        "frame_interval_ms": {"p50": q(frame_hist, 0.5, 1), "p95": q(frame_hist, 0.95, 1), "p99": q(frame_hist, 0.99, 1)},
        "frames_over_20ms": sum(c for i, c in enumerate(frame_hist) if i > 20),
        "frames_over_33ms": sum(c for i, c in enumerate(frame_hist) if i > 33),
        "draw_ms": {"p50": round(q(draw_hist, 0.5, 0.1), 1), "p95": round(q(draw_hist, 0.95, 0.1), 1),
                    "p99": round(q(draw_hist, 0.99, 0.1), 1), "max_bin": round(max((i for i, c in enumerate(draw_hist) if c), default=0) * 0.1, 1)},
    }


def run_timing(page, seconds: float) -> dict:
    page.evaluate("() => window.__viz.loop.resetHistograms()")
    page.wait_for_timeout(int(seconds * 1000))
    fh, dh = page.evaluate("() => [Array.from(window.__viz.loop.frameHist), Array.from(window.__viz.loop.drawHist)]")
    return hist_stats(fh, dh)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=ROOT / "docs" / "evidence")
    ap.add_argument("--full", action="store_true", help="time the whole 5-minute piece")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    data_dir = Path(tempfile.mkdtemp(prefix="pianalytics-demo-"))
    piece_id, _ = make_demo(data_dir)
    take = json.loads((data_dir / "pieces" / piece_id / "takes" / "demo-learner-70.json").read_text(encoding="utf-8"))
    score = json.loads((data_dir / "pieces" / piece_id / "score.json").read_text(encoding="utf-8"))

    port = free_port()
    env = dict(os.environ, PIANALYTICS_DATA=str(data_dir), PIANALYTICS_CLAUDE="0")
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "--factory", "pianalytics.server:create_app",
                               "--port", str(port), "--log-level", "warning"], cwd=SERVER, env=env)
    base = f"http://127.0.0.1:{port}"
    report: dict = {"viewport": VIEWPORT, "piece": {"id": piece_id, "notes": len(score["notes"]), "bars": len(score["bars"]),
                                                     "duration_s": score["duration"]}}
    try:
        wait_http(base + "/api/pieces")
        with sync_playwright() as p:
            browser = launch(p)
            report["browser"] = f"{browser.browser_type.name} {browser.version} (headless)"
            ctx = browser.new_context(viewport=VIEWPORT, device_scale_factor=1)
            page = ctx.new_page()
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

            # 1. watch mode screenshot mid-piece (a run passage)
            page.goto(f"{base}/?piece={piece_id}&mode=watch&t=41")
            page.wait_for_function("() => window.__viz && window.__viz.ready")
            page.wait_for_timeout(500)
            page.screenshot(path=str(args.out / "visualiser-watch.png"))

            # 2. replay screenshot at a moment with a fresh wrong-note flash and a ghost nearby
            js = take["judgements"]
            misses = [j["time"] for j in js if j["verdict"] == "miss"]
            wrongs = [j["time"] for j in js if j["verdict"] == "wrong"]
            # a ghost shows from 120 ms after its note and falls through the keyboard for ~0.6 s; a wrong-note
            # flash lasts 0.35 s. Pick a moment where both are on screen, else just a ghost.
            moment = None
            for m in misses:
                for w in wrongs:
                    t = max(m + 0.2, w + 0.04)
                    if t - w <= 0.3 and t - m <= 0.45:
                        moment = t
                        break
                if moment is not None:
                    break
            if moment is None:
                moment = misses[0] + 0.25 if misses else 5.0
            page.goto(f"{base}/?piece={piece_id}&mode=replay&take=demo-learner-70")
            page.wait_for_function("() => window.__viz && window.__viz.ready")
            page.evaluate(f"() => window.__viz.clock.seek({moment})")
            page.wait_for_timeout(120)
            page.evaluate(f"() => window.__viz.clock.seek({moment})")  # re-apply after the first frame
            page.wait_for_timeout(50)
            page.screenshot(path=str(args.out / "visualiser-replay.png"))
            report["replay_screenshot_time_s"] = round(moment, 3)

            # 3. timing: watch mode at full speed
            start_t = 0.0 if args.full else 60.0  # bar ~31: the run/jump passages are the densest
            secs = (score["duration"] + 3.0) if args.full else 60.0
            page.goto(f"{base}/?piece={piece_id}&mode=watch&t={start_t}&autoplay=1")
            page.wait_for_function("() => window.__viz && window.__viz.ready")
            report["watch_timing"] = {"from_s": start_t, "seconds": round(secs, 1), **run_timing(page, secs)}

            # 4. timing: replay, two panes side by side
            page.goto(f"{base}/?piece={piece_id}&mode=replay&take=demo-full-100&t=60&autoplay=1")
            page.wait_for_function("() => window.__viz && window.__viz.ready")
            report["replay_timing"] = {"from_s": 60.0, "seconds": 30.0, **run_timing(page, 30.0)}
            report["page_errors"] = errors
            ctx.close()

            # 5. short screen recording of the learner take replay
            vctx = browser.new_context(viewport=VIEWPORT, device_scale_factor=1, record_video_dir=str(args.out / "_video"),
                                       record_video_size=VIEWPORT)
            vpage = vctx.new_page()
            vpage.goto(f"{base}/?piece={piece_id}&mode=replay&take=demo-learner-70&t={max(0.0, moment - 6)}&autoplay=1")
            vpage.wait_for_timeout(12000)
            video_path = vpage.video.path()
            vctx.close()
            target = args.out / "visualiser-replay.webm"
            if target.exists():
                target.unlink()
            Path(video_path).rename(target)
            (args.out / "_video").rmdir()
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)
    (args.out / "perf.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
