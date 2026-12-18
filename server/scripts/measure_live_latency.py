"""Measure the live input-to-visualiser path in a real browser, without MIDI hardware.

    python scripts/measure_live_latency.py [--out docs/evidence]

Runs practise-mode takes over the WebSocket with two inputs:
  * the simulated pianist (server-side replay thread, the same hand-off path as the rtmidi callback thread);
  * the virtual keyboard, with Playwright pressing computer keys (browser -> server -> browser round trip).
For every note it records the time from the note reaching the server (its input stamp) to the start of the
browser animation frame that draws it. The server stamp is mapped onto the page's performance.now() clock
with an NTP-style ping offset, so no two different clocks are compared. For the virtual keyboard it also
records keydown -> frame, measured on the page clock alone (browser -> server -> browser).
Writes live-latency.json and practise-live.png.
"""
from __future__ import annotations

import argparse
import json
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
    data_dir = Path(tempfile.mkdtemp(prefix="pianalytics-live-"))
    piece_id, _ = make_demo(data_dir)
    port = free_port()
    env = dict(os.environ, PIANALYTICS_DATA=str(data_dir), PIANALYTICS_CLAUDE="0")
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "--factory", "pianalytics.server:create_app",
                               "--port", str(port), "--log-level", "warning"], cwd=SERVER, env=env)
    base = f"http://127.0.0.1:{port}"
    report: dict = {}
    try:
        wait_http(base + "/api/pieces")
        with sync_playwright() as p:
            browser = launch(p)
            report["browser"] = f"{browser.version} (headless)"
            page = browser.new_page(viewport=VIEWPORT)
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))

            # 1. simulated pianist, bars 9-16 at 100%
            page.goto(f"{base}/?piece={piece_id}&mode=practise")
            page.wait_for_function("() => window.__viz && window.__viz.ready")
            page.fill("#bar-from", "9"); page.fill("#bar-to", "16")
            page.select_option("#tempo", "100"); page.select_option("#source", "simulator")
            page.click("#live-start")
            page.wait_for_function("() => document.getElementById('live-stop').disabled === false")
            page.wait_for_function("() => document.getElementById('live-start').disabled === false", timeout=60000)
            report["simulator"] = {**page.evaluate("() => window.__viz.liveLatencyStats()"),
                                   "status": page.inner_text("#live-status")}

            # 2. virtual keyboard: Playwright presses keys; measured from the server's input stamp
            page.select_option("#source", "virtual")
            page.fill("#bar-from", "1"); page.fill("#bar-to", "4")
            page.click("#live-start")
            page.wait_for_function("() => document.getElementById('live-stop').disabled === false")
            for i in range(24):
                key = "asdfghjk"[i % 8]
                page.keyboard.down(key); page.wait_for_timeout(60); page.keyboard.up(key); page.wait_for_timeout(90)
            page.click("#live-stop")
            page.wait_for_function("() => document.getElementById('live-start').disabled === false", timeout=30000)
            report["virtual_keyboard"] = {**page.evaluate("() => window.__viz.liveLatencyStats()"),
                                          "status": page.inner_text("#live-status")}
            # 3. a separate, unmeasured take for the screenshot (a screenshot stalls the renderer)
            page.select_option("#source", "simulator")
            page.fill("#bar-from", "9"); page.fill("#bar-to", "16")
            page.click("#live-start")
            page.wait_for_function("() => document.getElementById('live-stop').disabled === false")
            page.wait_for_timeout(8500)
            page.screenshot(path=str(args.out / "practise-live.png"))
            page.click("#live-stop")
            page.wait_for_function("() => document.getElementById('live-start').disabled === false", timeout=30000)
            report["page_errors"] = errors
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)
    (args.out / "live-latency.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
