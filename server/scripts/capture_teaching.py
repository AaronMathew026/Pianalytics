"""Screenshots of the teaching loop in the real UI, driven by the simulated pianist (no hardware, no Claude).

    python scripts/capture_teaching.py [--out docs/evidence]

Imports the generated piece with the rule-based guide, then plays section s1 five times with the same
simulated learner (same mistakes each time) so the coach climbs its hint ladder to the 50% demo, and
finally opens the weekly recap. Writes teaching-plan.png, teaching-nudge.png, teaching-demo.png,
teaching-recap.png.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # repository root
SERVER = ROOT / "server"
sys.path.insert(0, str(SERVER))
from scripts.capture_visualiser import VIEWPORT, free_port, launch, wait_http  # noqa: E402
from scripts.make_demo import make_demo  # noqa: E402

from playwright.sync_api import sync_playwright  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=ROOT / "docs" / "evidence")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    data_dir = Path(tempfile.mkdtemp(prefix="pianalytics-teach-"))
    piece_id, _ = make_demo(data_dir)
    port = free_port()
    env = dict(os.environ, PIANALYTICS_DATA=str(data_dir), PIANALYTICS_CLAUDE="0", PIANALYTICS_TODAY="2026-12-18")
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "--factory", "pianalytics.server:create_app",
                               "--port", str(port), "--log-level", "warning"], cwd=SERVER, env=env)
    base = f"http://127.0.0.1:{port}"
    try:
        wait_http(base + "/api/pieces")
        with sync_playwright() as p:
            browser = launch(p)
            page = browser.new_page(viewport={"width": 1600, "height": 1000})
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(f"{base}/?piece={piece_id}&mode=practise")
            page.wait_for_function("() => window.__viz && window.__viz.ready")
            page.wait_for_selector("[data-section=s1]")
            page.screenshot(path=str(args.out / "teaching-plan.png"))
            page.click("[data-section=s1]")
            page.select_option("#source", "simulator")
            for i in range(1, 6):
                page.click("#live-start")
                page.wait_for_function("() => document.getElementById('live-stop').disabled === false")
                page.wait_for_function("() => document.getElementById('live-start').disabled === false", timeout=120000)
                page.wait_for_timeout(400)
                if i == 3:
                    page.screenshot(path=str(args.out / "teaching-nudge.png"))
            page.screenshot(path=str(args.out / "teaching-demo.png"))
            page.click("#recap-btn")
            page.wait_for_selector("pre.recap")
            page.locator("#recap").scroll_into_view_if_needed()
            page.screenshot(path=str(args.out / "teaching-recap.png"))
            print("page errors:", errors)
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)


if __name__ == "__main__":
    main()
