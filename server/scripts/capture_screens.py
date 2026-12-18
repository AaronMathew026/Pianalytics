"""Screenshots of the quiet screens (Home, Library, Settings), empty and populated.

    python server/scripts/capture_screens.py [--out docs/evidence]

Needs the web build (cd web && npm run build) and Playwright with a Chromium-based browser. No model runs:
PIANALYTICS_CLAUDE=0. The populated screens come from simulated takes played through the real teaching
engine over three days (the simulated pianist, not a person), so the XP, streak and mastery shown are
what the app computed for those takes.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # repository root
SERVER = ROOT / "server"
sys.path.insert(0, str(SERVER))
os.environ["PIANALYTICS_CLAUDE"] = "0"

from playwright.sync_api import sync_playwright  # noqa: E402

from pianalytics.midigen import generate_test_piece  # noqa: E402
from pianalytics.simulate import PerformerProfile, simulate_performance  # noqa: E402
from pianalytics.store import DB_NAME, Store  # noqa: E402
from pianalytics.takes import Passage, align_performance  # noqa: E402
from pianalytics.teaching import Teacher  # noqa: E402
from scripts.capture_visualiser import free_port, launch, wait_http  # noqa: E402

TODAY = date(2026, 12, 18)
VIEW = {"width": 1440, "height": 1000}


class Clock:
    def __init__(self, d: date):
        self.d = d

    def __call__(self) -> date:
        return self.d


def populate(data_dir: Path) -> None:
    store = Store(data_dir / DB_NAME)
    clock = Clock(TODAY - timedelta(days=2))
    teacher = Teacher(store, today=clock)
    long_piece, _ = store.import_piece(generate_test_piece(minutes=5)[0], "generated-study-5min.mid")
    short_piece, _ = store.import_piece(generate_test_piece(minutes=1.5, bpm=96, seed=21)[0], "generated-study-90s.mid")
    store.import_piece(generate_test_piece(minutes=2, bpm=132, seed=3)[0], "generated-study-2min.mid")  # imported, never played

    def play(piece_id, passage, profile, step="run"):
        score = store.score(piece_id)
        take = align_performance(score, passage, simulate_performance(passage.timed_notes(score), profile))
        teacher.after_take(piece_id, passage, take, {"session_step": step, "source": "simulator"})

    perfect = PerformerProfile.perfect()
    learner = PerformerProfile(timing_sd=0.03, wrong_rate=0.04, miss_rate=0.05, seed=9)
    for day_offset in (2, 1, 0):
        clock.d = TODAY - timedelta(days=day_offset)
        g = teacher.guide(long_piece.id)
        s1, s2 = g.sections[0], g.sections[1]
        if day_offset == 2:
            play(long_piece.id, Passage(s1.first_bar, s1.last_bar, 50), learner)
            for pct in (50, 70, 100):
                play(long_piece.id, Passage(s1.first_bar, s1.last_bar, pct), perfect)
        elif day_offset == 1:
            play(long_piece.id, Passage(s1.first_bar, s1.last_bar, 100), perfect)  # second clean day: mastered
            play(long_piece.id, Passage(s2.first_bar, s2.last_bar, 50), learner, step="drill")
        else:
            play(long_piece.id, Passage(s2.first_bar, s2.last_bar, 50), perfect)
            gs = teacher.guide(short_piece.id).sections[0]
            play(short_piece.id, Passage(gs.first_bar, gs.last_bar, 50), learner)
    teacher.shutdown()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=ROOT / "docs" / "evidence" / "screens")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    if not (ROOT / "web" / "dist" / "index.html").exists():
        sys.exit("build the web app first: cd web && npm run build")
    empty_dir = Path(tempfile.mkdtemp(prefix="pianalytics-empty-"))
    full_dir = Path(tempfile.mkdtemp(prefix="pianalytics-full-"))
    populate(full_dir)

    with sync_playwright() as p:
        browser = launch(p)
        for label, data_dir in (("empty", empty_dir), ("full", full_dir)):
            port = free_port()
            env = dict(os.environ, PIANALYTICS_DATA=str(data_dir), PIANALYTICS_CLAUDE="0", PIANALYTICS_TODAY=TODAY.isoformat())
            server = subprocess.Popen([sys.executable, "-m", "uvicorn", "--factory", "pianalytics.server:create_app",
                                       "--port", str(port), "--log-level", "warning"], cwd=SERVER, env=env)
            try:
                base = f"http://127.0.0.1:{port}"
                wait_http(base + "/api/home")
                page = browser.new_page(viewport=VIEW)
                errors: list[str] = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

                def shot(route: str, name: str, ready: str, full_page: bool = False, before=None):
                    page.goto(f"{base}/#{route}")
                    page.wait_for_selector(ready)
                    if before:
                        before()
                    page.wait_for_timeout(300)  # fonts and layout settle
                    page.screenshot(path=str(args.out / f"{name}.png"), full_page=full_page)

                if label == "empty":
                    shot("/", "home-empty", "text=Your library is empty")
                    shot("/library", "library-empty", "text=No pieces yet")
                else:
                    shot("/", "home", "text=Recently played")
                    shot("/library", "library", "text=Your pieces", full_page=True,
                         before=lambda: page.get_by_role("button", name="Section map").first.click())
                    shot("/settings", "settings", "text=Model routing", full_page=True)
                    page.get_by_role("button", name="Daylight (light)").click()
                    page.get_by_role("button", name="Save changes").click()
                    page.wait_for_selector("text=Settings saved")
                    shot("/", "home-light", "text=Recently played")
                print(label, "page errors:", errors)
                page.close()
            finally:
                server.terminate()
                server.wait(timeout=10)
        browser.close()
    print("wrote", ", ".join(sorted(f.name for f in args.out.glob("*.png"))))


if __name__ == "__main__":
    main()
