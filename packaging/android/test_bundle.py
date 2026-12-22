"""Test the Android app's page in headless Chromium: Python starts in the page and answers everything.

    python packaging/android/test_bundle.py [DIR]     (default: the bundle in app/src/main/assets/www)

Needs: pip install ./server playwright && playwright install chromium. The page is served as plain static
files (no API server exists), then: start-up, an upload with the quick guide, a simulated take over the
play socket, a paused take, the data surviving a reload, and USB MIDI through a stand-in for the Android
shell. This tests the page the app shows; it does not test the Android shell itself (no device here).
"""
from __future__ import annotations

import base64
import functools
import http.server
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "server"))
sys.path.insert(0, str(HERE))

from playwright.sync_api import sync_playwright  # noqa: E402
from serve_bundle import Handler  # noqa: E402

from pianalytics.midigen import generate_test_piece  # noqa: E402

UPDATES = """(() => {
  let u = { state: 'idle', current: '3.0.0', latest: null, error: null, can_install: true, auto: true }, fail = false;
  window.__installed = 0;
  window.__fail = () => { fail = true; u = { ...u, state: 'idle', latest: null }; };
  window.PianalyticsUpdates = {
    status: () => JSON.stringify(u),
    check: () => {
      u = { ...u, state: 'checking', error: null };
      if (fail) return void setTimeout(() => (u = { ...u, state: 'error', error: 'GitHub could not be reached. Is this device online?' }), 300);
      setTimeout(() => (u = { ...u, state: 'downloading', latest: '9.0.0', progress: 0.4 }), 300);
      setTimeout(() => (u = { ...u, state: 'ready', progress: null }), 2600);
    },
    install: () => void window.__installed++,
  };
})()"""
TAKE = """async ([pid, pause]) => new Promise((resolve) => {
  const ws = new WebSocket(`ws://${location.host}/ws/play`); const seen = [];
  ws.onopen = () => ws.send(JSON.stringify({type: 'start', piece_id: pid, first_bar: 1, last_bar: 2, tempo_percent: 100,
                                            hands: 'both', source: 'simulator', profile: 'perfect', lead_in: 0.5}));
  ws.onmessage = (e) => { const m = JSON.parse(e.data); seen.push(m.type);
    if (m.type === 'started' && pause) { setTimeout(() => ws.send('{"type": "pause"}'), 700); setTimeout(() => ws.send('{"type": "resume"}'), 1500); }
    if (m.type === 'result' || m.type === 'error') { ws.close(); resolve({seen, result: m}); } };
  setTimeout(() => resolve({seen, timeout: true}), 30000); })"""

PLAYED = """async (pid) => { const score = await (await fetch(`/api/pieces/${pid}/score`)).json(), bar = score.notes.filter((n) => n.bar === 1);
  return new Promise((resolve) => {
  const ws = new WebSocket(`ws://${location.host}/ws/play`);
  ws.onopen = () => ws.send(JSON.stringify({type: 'start', piece_id: pid, first_bar: 1, last_bar: 1, tempo_percent: 100,
                                            hands: 'both', source: 'virtual', lead_in: 0.5}));
  ws.onmessage = (e) => { const m = JSON.parse(e.data);
    if (m.type === 'started') bar.forEach(({pitch, start}) => setTimeout(() => { ws.send(JSON.stringify({type: 'note', kind: 'on', pitch, velocity: 80}));
      setTimeout(() => ws.send(JSON.stringify({type: 'note', kind: 'off', pitch, velocity: 0})), 200); }, 500 + start * 1000));
    if (m.type === 'result' || m.type === 'error') { ws.close(); resolve(m); } };
  setTimeout(() => resolve({timeout: true}), 30000); }); }"""

MIDI = """() => new Promise((resolve) => {
  window.PianalyticsAndroid = { midiInputs: () => JSON.stringify(['Stand-in Piano']),
    openMidi: (n) => { window.__opened = n; return ''; }, closeMidi: () => { window.__opened = null; } };
  const ws = new WebSocket(`ws://${location.host}/ws/play`); const inputs = [];
  ws.onopen = () => ws.send(JSON.stringify({type: 'listen', source: 'midi', port: 'Stand-in Piano'}));
  ws.onmessage = (e) => { const m = JSON.parse(e.data);
    if (m.type === 'listening') { window.__pianalyticsMidi(0xB0, 64, 127); window.__pianalyticsMidi(0x90, 64, 90); window.__pianalyticsMidi(0x80, 64, 0); }
    if (m.type === 'input') inputs.push([m.kind, m.pitch, m.velocity]);
    if (inputs.length === 2) { ws.close(); resolve({inputs, opened: window.__opened}); } };
  setTimeout(() => resolve({inputs, timeout: true}), 10000); })"""


# the shell as the page finds it when it opens: it gives the page's audio thread a port, as MidiBridge.kt does
SHELL = """window.__sent = []; window.PianalyticsAndroid = {
  midiInputs: () => JSON.stringify(['Stand-in Piano']), openMidi: () => '', closeMidi: () => {},
  connectLive: () => { const { port1, port2 } = new MessageChannel(); window.__shellPort = port1;
    port1.onmessage = (e) => { window.__answer = e.data; }; window.postMessage('pianalytics-midi', '*', [port2]); port1.postMessage('ping'); } };
const Node = window.AudioWorkletNode;
window.AudioWorkletNode = class extends Node { constructor(...a) { super(...a); window.__piano = this; } };
window.__heard = () => new Promise((resolve) => { const f = (e) => { if (e.data.type !== 'stats') return;
  window.__piano.port.removeEventListener('message', f); resolve(e.data.stats.live.started); };
  window.__piano.port.addEventListener('message', f); window.__piano.port.postMessage({ type: 'stats' }); });"""


def check(ok: bool, what: str) -> None:
    print(("  ok    " if ok else "  FAIL  ") + what, flush=True)
    if not ok:
        raise SystemExit(1)


def main() -> None:
    www = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "app" / "src" / "main" / "assets" / "www"
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(www)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    midi = Path(tempfile.mkdtemp()) / "study.mid"
    midi.write_bytes(generate_test_piece(minutes=0.5, bpm=100)[0])
    errors: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        page = browser.new_page(viewport={"width": 412, "height": 915}, is_mobile=True, has_touch=True)
        page.on("pageerror", lambda e: errors.append(f"page error: {e}"))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        print(f"testing {www}")
        t0 = time.time()
        page.goto(base + "/#/library")
        page.wait_for_selector("#pianalytics-boot", state="detached", timeout=120000)
        check(True, f"Python started in the page ({time.time() - t0:.1f} s)")
        claude = page.evaluate("async () => (await (await fetch('/api/claude')).json()).available")
        check(claude is False, "no Claude Code on a phone: uploads get the quick guide")

        page.set_input_files("input[type=file]", str(midi))
        page.wait_for_selector("dialog[open] .btn.primary:not([disabled])")
        page.click("dialog[open] .btn.primary")
        page.wait_for_selector(".section-card", timeout=30000)
        pid = page.url.split("#/piece/")[-1].split("?")[0]
        check(page.locator(".section-card").count() > 0, f"upload: the course page shows {page.locator('.section-card').count()} sections")

        take = page.evaluate(TAKE, [pid, False])
        r = take.get("result", {})
        check(r.get("type") == "result" and r["summary"]["note_accuracy"] > 0.9,
              f"a simulated take over the play socket: {r.get('summary', {}).get('note_accuracy', 0):.0%} of notes")
        take = page.evaluate(TAKE, [pid, True])
        r = take.get("result", {})
        check("paused" in take["seen"] and "resumed" in take["seen"] and r.get("progress", {}).get("gated_run") is False,
              "a paused take resumes, and counts as practice")
        check(r.get("take_id") is None, "the simulated pianist's takes are not kept")
        played = page.evaluate(PLAYED, pid)
        check(bool(played.get("take_id")), "a take played on the on-screen keys is kept")

        page.wait_for_timeout(800)  # the page saves the data folder a moment after a change
        page.reload()
        page.wait_for_selector("#pianalytics-boot", state="detached", timeout=120000)
        takes = page.evaluate(f"async () => (await (await fetch('/api/pieces/{pid}/takes')).json()).takes.length")
        check(takes == 1, f"after a reload the piece and its take are still there ({takes})")

        m = page.evaluate(MIDI)
        check(m.get("inputs") == [["on", 64, 90], ["off", 64, 0]] and m.get("opened") == "Stand-in Piano",
              "USB MIDI: notes from the Android shell reach the server")

        # the piano is heard on whatever screen is open: through the page, and by the port to its audio thread
        live = browser.new_page()
        live.on("pageerror", lambda e: errors.append(f"page error: {e}"))
        live.add_init_script(SHELL)
        live.goto(base + "/#/")
        live.wait_for_selector("#pianalytics-boot", state="detached", timeout=120000)
        live.wait_for_function("() => window.__answer === 'pong'", timeout=20000)
        live.wait_for_function("() => document.querySelector('.piano-sound-name')?.textContent.includes('Stand-in Piano')", timeout=20000)
        live.wait_for_timeout(1500)  # the first samples
        live.evaluate("() => { __pianalyticsMidi(0x90, 60, 90, false); __pianalyticsMidi(0x80, 60, 0, false); }")
        live.wait_for_timeout(100)
        through_page = live.evaluate("__heard()")
        live.evaluate("() => { __shellPort.postMessage('144,62,90'); __pianalyticsMidi(0x90, 62, 90, true); }")
        live.wait_for_timeout(100)
        check((through_page, live.evaluate("__heard()")) == (1, 2), "the piano is heard on every screen, each note once, also by the direct port")
        live.close()

        # a picture for the profile: the page can only load it through fetch(), so it is shown from a blob
        page.evaluate("""async () => { const c = document.createElement('canvas'); c.width = c.height = 32; c.getContext('2d').fillRect(0, 0, 32, 32);
          const b = await new Promise((r) => c.toBlob(r, 'image/png')); await fetch('/api/profile/avatar', {method: 'PUT', headers: {'content-type': 'image/png'}, body: b}); }""")
        page.goto(base + "/#/profile")
        page.wait_for_timeout(1500)  # saved a moment after the change
        page.reload()
        page.wait_for_selector("#pianalytics-boot", state="detached", timeout=120000)
        page.wait_for_function("() => [...document.querySelectorAll('.avatar img, .avatar')].some((e) => /blob:/.test(e.src || e.style.backgroundImage))", timeout=10000)
        check(True, "the profile picture shows")
        # a photo cut to fit, and a cover: chosen, cropped and shown
        photo = page.evaluate("""() => { const c = document.createElement('canvas'); c.width = 900; c.height = 600; const x = c.getContext('2d');
          x.fillStyle = '#a63'; x.fillRect(0, 0, 900, 600); return c.toDataURL('image/jpeg').split(',')[1]; }""")
        picture = {"name": "p.jpg", "mimeType": "image/jpeg", "buffer": base64.b64decode(photo)}
        page.set_input_files("input[aria-label='Choose a banner picture']", picture)
        page.click("dialog[open] .btn.primary:not([disabled])")
        page.wait_for_selector(".banner > img[src^='blob:']", timeout=10000)
        page.goto(f"{base}/#/piece/{pid}")
        page.click(".piece-thumb")
        page.set_input_files("dialog[open] input[type=file]", picture)
        page.click("dialog[open] .btn.primary:not([disabled])")
        page.wait_for_selector("dialog[open] .cover-kinds")
        page.click("dialog[open] .btn.primary")
        page.wait_for_selector(".piece-thumb img[src^='blob:']", timeout=10000)
        check(True, "a banner is cut to fit, and a piece gets a cover of its own")

        # looking for a new version: Settings and the notice talk to the shell (Updater.kt)
        new = browser.new_page()
        new.on("pageerror", lambda e: errors.append(f"page error: {e}"))
        new.add_init_script(UPDATES)
        new.goto(base + "/#/settings")
        new.wait_for_selector("#pianalytics-boot", state="detached", timeout=120000)
        new.click(".settings-nav button:has-text('About')")
        new.click("button:has-text('Check now')")
        new.wait_for_selector("text=Downloading Pianalytics 9.0.0, 40%", timeout=5000)
        new.wait_for_selector(".update-banner >> text=9.0.0", timeout=8000)
        new.click("button:has-text('Install 9.0.0')")
        new.wait_for_function("() => window.__installed === 1")
        new.evaluate("() => { __fail(); }")
        new.click("button:has-text('Check now')", timeout=20000)
        new.wait_for_selector("text=GitHub could not be reached", timeout=8000)
        check(True, "Check now: progress, the notice, Install, and why a check failed")
        new.close()

        for screen in ("", "library", "skills", "skills/free", "skills/sight", "progress", "settings", f"play/{pid}", f"learn/{pid}"):
            page.goto(f"{base}/#/{screen}")
            page.wait_for_timeout(700)
        check(page.locator("canvas").count() > 0, "every screen opens")
        browser.close()
    check(not errors, "no errors in the page" + (": " + "; ".join(errors) if errors else ""))
    server.shutdown()


if __name__ == "__main__":
    main()
