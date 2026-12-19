"""Draw the README's animated SVGs (docs/readme/*.svg) in the app's own colours.

    python docs/readme/make_svgs.py

Plain SVG with CSS animations, so they play on GitHub (which shows README images with <img>), stop for
people who ask for reduced motion, and need no fonts or scripts.
"""
from __future__ import annotations

from pathlib import Path

OUT = Path(__file__).resolve().parent
DUSK, PANEL, DEEP, LINE = "#0f1115", "#171a21", "#0b0d10", "#2a2f3a"
CREAM, MUTED, FAINT = "#f2ede4", "rgba(242,237,228,0.62)", "rgba(242,237,228,0.38)"
GOLD, TEAL, SAGE, CORAL = "#c9a24b", "#4e8a8c", "#7fa06f", "#e2574c"
SERIF = "Georgia, 'Times New Roman', serif"
SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif"
CALM = "@media (prefers-reduced-motion: reduce) { * { animation: none !important; } }"


def svg(w: int, h: int, body: str, style: str, title: str) -> str:
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img" '
            f'aria-label="{title}">\n<title>{title}</title>\n<style>\n{style}\n{CALM}\n</style>\n{body}\n</svg>\n')


def panel(w: int, h: int) -> str:
    return f'<rect x="1" y="1" width="{w - 2}" height="{h - 2}" rx="22" fill="{DUSK}" stroke="{LINE}" stroke-width="1.5"/>'


def text(x, y, s, size=16, fill=CREAM, family=SANS, weight=400, anchor="start", extra="") -> str:
    return (f'<text x="{x}" y="{y}" font-family="{family}" font-size="{size}" font-weight="{weight}" fill="{fill}" '
            f'text-anchor="{anchor}" {extra}>{s}</text>')


def keyframes(name: str, points: list[tuple[float, float]], prop: str) -> str:
    """points: (percent, value) for opacity-like properties."""
    seen: dict[float, float] = {}
    for pct, v in points:
        seen[round(min(100.0, max(0.0, pct)), 3)] = v
    rows = " ".join(f"{p}% {{ {prop}: {v}; }}" for p, v in sorted(seen.items()))
    return f"@keyframes {name} {{ {rows} }}"


def windows_to_frames(windows: list[tuple[float, float]], fade: float = 0.6) -> list[tuple[float, float]]:
    """On/off windows (percent of the loop) -> opacity keyframes that light quickly and fade."""
    def on(p):
        return any(s <= p < e for s, e in windows) or any(s <= p + 100 < e for s, e in windows)
    pts = [(0, 1 if on(0) else 0)]
    for s, e in sorted(windows):
        pts += [(max(0, s - 0.05), 0 if not on(s - 0.05) else 1), (s, 1), (min(100, e - 0.05), 1), (min(100, e + fade), 0)]
    pts.append((100, 1 if on(0) else 0))
    return pts


# -- the hero: falling notes landing on a keyboard -----------------------------------------------------------
WHITE = [0, 2, 4, 5, 7, 9, 11]


def hero() -> str:
    W, H = 1200, 440
    sx, sy, sw, sh = 660, 40, 480, 360  # the stage
    line_y = 306
    kx0, kx1 = sx + 14, sx + sw - 14
    lo = 48  # C3 .. B4: two octaves
    whites = [p for p in range(lo, lo + 24) if p % 12 in WHITE]
    kw = (kx1 - kx0) / len(whites)
    key_x: dict[int, tuple[float, float, bool]] = {}
    for i, p in enumerate(whites):
        key_x[p] = (kx0 + i * kw, kw, False)
    for p in range(lo, lo + 24):
        if p % 12 not in WHITE:
            left = key_x[p - 1][0]
            key_x[p] = (left + kw * 0.68, kw * 0.64, True)
    beat_px, loop_beats = 58.0, 16
    period = 8.0
    strip = beat_px * loop_beats
    right = [(64, 0, 1), (67, 1, 1), (69, 2, .5), (67, 2.5, .5), (65, 3, 1), (64, 4, 2), (62, 6, 1), (60, 7, 1),
             (64, 8, 1), (67, 9, 1), (71, 10, 1), (69, 11, 1), (67, 12, 2), (64, 14, 1.5)]
    left = [(48, 0, 2), (55, 2, 2), (53, 4, 2), (55, 6, 2), (48, 8, 2), (52, 10, 2), (53, 12, 2), (55, 14, 2)]
    notes = [(p, s, ln, GOLD) for p, s, ln in right] + [(p, s, ln, TEAL) for p, s, ln in left]

    style = [f".strip {{ animation: fall {period}s linear infinite; }}",
             f"@keyframes fall {{ from {{ transform: translateY(0); }} to {{ transform: translateY({strip}px); }} }}"]
    rects = []
    for p, s, ln, col in notes:
        x, w, black = key_x[p]
        bottom = line_y - s * beat_px
        top = bottom - ln * beat_px + 3
        for off in (0, -strip):
            rects.append(f'<rect x="{x + 3:.1f}" y="{top + off:.1f}" width="{w - 6:.1f}" height="{bottom - top - 3:.1f}" rx="5" fill="{col}"/>')
    # which key is down when: lights and glows
    by_key: dict[int, list[tuple[float, float]]] = {}
    hand: dict[int, str] = {}
    for p, s, ln, col in notes:
        by_key.setdefault(p, []).append((s / loop_beats * 100, (s + ln) / loop_beats * 100))
        hand[p] = col
    lights_w, lights_b, glows = [], [], []
    for p, wins in by_key.items():
        name = f"k{p}"
        style.append(keyframes(name, windows_to_frames(wins), "opacity"))
        style.append(f".{name} {{ opacity: 0; animation: {name} {period}s linear infinite; }}")
        x, w, black = key_x[p]
        if black:
            lights_b.append(f'<rect class="{name}" x="{x:.1f}" y="{line_y + 4}" width="{w:.1f}" height="50" rx="3" fill="{hand[p]}"/>')
        else:
            lights_w.append(f'<rect class="{name}" x="{x + 1:.1f}" y="{line_y + 4}" width="{w - 2:.1f}" height="82" rx="4" fill="{hand[p]}" fill-opacity="0.85"/>')
        glows.append(f'<ellipse class="{name}" cx="{x + w / 2:.1f}" cy="{line_y}" rx="{w * 0.9:.1f}" ry="9" fill="{hand[p]}" fill-opacity="0.45"/>')
    # "good" marks over a few right-hand notes
    marks = []
    for i, (p, s, ln) in enumerate([(64, 0, 1), (69, 2, .5), (64, 8, 1), (71, 10, 1), (67, 12, 2)]):
        a = s / loop_beats * 100
        name = f"g{i}"
        style.append(f"@keyframes {name} {{ 0%, {a:.2f}% {{ opacity: 0; transform: translateY(0); }} {a + 1:.2f}% {{ opacity: 1; }} "
                     f"{a + 9:.2f}% {{ opacity: 0; transform: translateY(-26px); }} 100% {{ opacity: 0; }} }}")
        style.append(f".{name} {{ opacity: 0; animation: {name} {period}s linear infinite; }}")
        x, w, _ = key_x[p]
        marks.append(text(x + w / 2, line_y - 14, "good", 13, SAGE, SANS, 600, "middle", f'class="{name}"'))

    keyboard = []
    for p in whites:
        x, w, _ = key_x[p]
        keyboard.append(f'<rect x="{x + 1:.1f}" y="{line_y + 4}" width="{w - 2:.1f}" height="82" rx="4" fill="{CREAM}"/>')
    blacks = []
    for p in range(lo, lo + 24):
        x, w, black = key_x[p]
        if black:
            blacks.append(f'<rect x="{x:.1f}" y="{line_y + 3}" width="{w:.1f}" height="51" rx="3" fill="#1b1e25"/>')
    bars = "".join(f'<line x1="{sx}" y1="{y}" x2="{sx + sw}" y2="{y}" stroke="{LINE}" stroke-width="1" stroke-opacity="0.6"/>'
                   for y in range(int(line_y - beat_px * 4), sy, -int(beat_px * 4)))
    pills = []
    px = 64
    for label in ("Windows", "Android", "USB MIDI piano", "Claude Code courses"):
        w = 18 + len(label) * 8.1
        pills.append(f'<rect x="{px}" y="344" width="{w:.0f}" height="32" rx="16" fill="{PANEL}" stroke="{LINE}"/>'
                     + text(px + w / 2, 365, label, 14, MUTED, SANS, 500, "middle"))
        px += w + 10
    body = f"""{panel(W, H)}
<defs>
  <radialGradient id="glow" cx="0.78" cy="0.55" r="0.55"><stop offset="0" stop-color="{GOLD}" stop-opacity="0.13"/><stop offset="1" stop-color="{GOLD}" stop-opacity="0"/></radialGradient>
  <clipPath id="stage"><rect x="{sx}" y="{sy}" width="{sw}" height="{line_y - sy}" rx="16"/></clipPath>
  <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{DEEP}" stop-opacity="1"/><stop offset="0.25" stop-color="{DEEP}" stop-opacity="0"/></linearGradient>
</defs>
<rect x="1" y="1" width="{W - 2}" height="{H - 2}" rx="22" fill="url(#glow)"/>
<rect x="64" y="128" width="34" height="5" rx="2.5" fill="{GOLD}"/>
{text(110, 152, "Pianalytics", 66, CREAM, SERIF, 500)}
{text(64, 214, "Learn any piece, one section at a time.", 27, CREAM, SANS, 500)}
{text(64, 256, "Upload a MIDI file and get a course: the hard bars found and explained.", 17, MUTED)}
{text(64, 282, "Practise with falling notes, live scoring from your piano, and a coach.", 17, MUTED)}
{''.join(pills)}
<rect x="{sx}" y="{sy}" width="{sw}" height="{sh}" rx="16" fill="{DEEP}" stroke="{LINE}" stroke-width="1.5"/>
<g clip-path="url(#stage)">{bars}<g class="strip">{''.join(rects)}</g>
<rect x="{sx}" y="{sy}" width="{sw}" height="{line_y - sy}" fill="url(#fade)"/></g>
{''.join(glows)}
{''.join(keyboard)}{''.join(lights_w)}{''.join(blacks)}{''.join(lights_b)}
<rect x="{sx}" y="{line_y - 2}" width="{sw}" height="4" fill="{GOLD}"/>
{''.join(marks)}"""
    return svg(W, H, body, "\n".join(style), "Pianalytics: falling notes landing on a piano keyboard")


# -- how it works: four steps ---------------------------------------------------------------------------------
def flow() -> str:
    W, H = 1200, 290
    xs = [150, 450, 750, 1050]
    cy = 112
    T = 8.0
    icons = [
        # a MIDI file
        f'<path d="M-15 -20 h20 l10 10 v30 h-30 z" fill="none" stroke="{CREAM}" stroke-width="2.4" stroke-linejoin="round"/>'
        f'<path d="M5 -20 v10 h10" fill="none" stroke="{CREAM}" stroke-width="2.4" stroke-linejoin="round"/>'
        f'<circle cx="-3" cy="12" r="4.5" fill="{GOLD}"/><path d="M1.5 12 v-17 l7 3" fill="none" stroke="{GOLD}" stroke-width="2.4" stroke-linecap="round"/>',
        # a course: sections
        f'<rect x="-20" y="-17" width="40" height="8" rx="4" fill="{SAGE}"/><rect x="-20" y="-4" width="30" height="8" rx="4" fill="{GOLD}"/>'
        f'<rect x="-20" y="9" width="36" height="8" rx="4" fill="{LINE}"/>',
        # keys
        "".join(f'<rect x="{-21 + i * 10.5}" y="-14" width="9.5" height="28" rx="2" fill="{CREAM}"/>' for i in range(4))
        + "".join(f'<rect x="{-21 + i * 10.5 + 7}" y="-14" width="6" height="16" rx="1.5" fill="#1b1e25"/>' for i in (0, 1, 2))
        + f'<rect x="-14" y="-24" width="6" height="8" rx="2" fill="{GOLD}"/>',
        # the tempo ladder, mastered
        f'<rect x="-20" y="4" width="10" height="12" rx="2" fill="{GOLD}" fill-opacity="0.55"/><rect x="-6" y="-4" width="10" height="20" rx="2" fill="{GOLD}" fill-opacity="0.8"/>'
        f'<rect x="8" y="-14" width="10" height="30" rx="2" fill="{GOLD}"/><path d="M-16 -16 l5 5 l9 -10" fill="none" stroke="{SAGE}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
    ]
    titles = ["Upload a MIDI file", "Get a course", "Learn each section", "Master it"]
    subs = [("Any .mid: a whole piece or a part.", ""),
            ("Sections, the hard bars and why,", "fingering and drills."),
            ("Note by note, then in time,", "with live scoring and a coach."),
            ("Climb 50%, 70%, 100%; reviews", "after 1, 3 and 7 days keep it.")]
    style = [f".dot {{ animation: travel {T}s cubic-bezier(.6,0,.4,1) infinite; }}",
             "@keyframes travel { 0% { transform: translateX(0); opacity: 0; } 4% { opacity: 1; } "
             f"78% {{ transform: translateX({xs[-1] - xs[0]}px); opacity: 1; }} 86%, 100% {{ transform: translateX({xs[-1] - xs[0]}px); opacity: 0; }} }}"]
    nodes = []
    for i, x in enumerate(xs):
        at = i / 3 * 78
        style.append(f"@keyframes ring{i} {{ 0%, {max(0, at - 2):.1f}% {{ stroke-opacity: 0; transform: scale(0.92); }} "
                     f"{at + 2:.1f}% {{ stroke-opacity: 1; transform: scale(1.06); }} {at + 14:.1f}%, 100% {{ stroke-opacity: 0.0; transform: scale(1); }} }}")
        style.append(f".ring{i} {{ transform-box: fill-box; transform-origin: center; animation: ring{i} {T}s ease-out infinite; }}")
        nodes.append(f"""<g>
<circle cx="{x}" cy="{cy}" r="46" fill="{PANEL}" stroke="{LINE}" stroke-width="1.5"/>
<circle class="ring{i}" cx="{x}" cy="{cy}" r="52" fill="none" stroke="{GOLD}" stroke-width="2" stroke-opacity="0"/>
<g transform="translate({x} {cy})">{icons[i]}</g>
<circle cx="{x + 34}" cy="{cy - 34}" r="13" fill="{DUSK}" stroke="{LINE}"/>{text(x + 34, cy - 29.5, str(i + 1), 13, GOLD, SANS, 700, "middle")}
{text(x, 204, titles[i], 19, CREAM, SANS, 600, "middle")}
{text(x, 230, subs[i][0], 14, MUTED, SANS, 400, "middle")}{text(x, 250, subs[i][1], 14, MUTED, SANS, 400, "middle")}
</g>""")
    links = "".join(f'<line x1="{a + 58}" y1="{cy}" x2="{b - 58}" y2="{cy}" stroke="{LINE}" stroke-width="2" stroke-dasharray="2 7" stroke-linecap="round"/>'
                    for a, b in zip(xs, xs[1:]))
    body = f"""{panel(W, H)}{links}
<circle class="dot" cx="{xs[0]}" cy="{cy}" r="6" fill="{GOLD}"/>
{''.join(nodes)}"""
    return svg(W, H, body, "\n".join(style), "How it works: upload a MIDI file, get a course, learn each section, master it")


# -- the four teaching modes ----------------------------------------------------------------------------------
def modes() -> str:
    W, H = 1200, 420
    N, T, W_, S, MORE = "note by note", "in time", "whole", "notes", "more"
    rows = [
        ("Guided", "each mini-section note by note, then in time", [("1–2", N), ("1–2", T), ("3–4", N), ("3–4", T), ("", MORE), ("all", W_)]),
        ("Mini-sections", "each mini-section in time", [("1–2", T), ("3–4", T), ("5–6", T), ("7–8", T), ("all", W_)]),
        ("Whole section", "straight to the tempo ladder", [("all", W_)]),
        ("Notes only", "note by note, no timing", [("1–2", N), ("3–4", N), ("5–6", N), ("", MORE), ("all", S)]),
    ]
    colour = {N: TEAL, T: GOLD, W_: SAGE, S: TEAL, MORE: LINE}
    word = {N: "notes", T: "in time", W_: "whole section", S: "whole · notes", MORE: "…"}
    style, body = [], [panel(W, H)]
    body.append(text(48, 58, "Four ways to learn a section", 24, CREAM, SERIF, 500))
    body.append(text(48, 84, "Chosen per section, inside the lesson. Change it at any time.", 15, MUTED))
    period = 7.0
    for r, (name, desc, chips) in enumerate(rows):
        y = 124 + r * 62
        body.append(text(48, y + 22, name, 17, CREAM, SANS, 600))
        body.append(text(48, y + 42, desc, 13, FAINT))
        x = 300
        n = len(chips)
        for c, (bars, kind) in enumerate(chips):
            label = word[kind] if bars in ("all", "") else f"bars {bars} · {word[kind]}"
            w = 26 + len(label) * 6.9 if kind != MORE else 46
            col = colour[kind]
            start = c / n * 80
            name_k = f"m{r}_{c}"
            style.append(f"@keyframes {name_k} {{ 0%, {start:.1f}% {{ fill-opacity: 0.08; }} {start + 3:.1f}% {{ fill-opacity: 0.55; }} "
                         f"{start + 80 / n + 3:.1f}%, 100% {{ fill-opacity: 0.16; }} }}")
            style.append(f".{name_k} {{ fill-opacity: 0.08; animation: {name_k} {period}s ease-out infinite; animation-delay: {r * 0.35:.2f}s; }}")
            body.append(f'<rect class="{name_k}" x="{x:.0f}" y="{y + 6}" width="{w:.0f}" height="34" rx="17" fill="{col}" stroke="{col}" stroke-opacity="0.7"/>')
            body.append(text(x + w / 2, y + 28, label, 13, CREAM, SANS, 500, "middle"))
            x += w + 8
            if x > W - 60:
                break
    legend = [(TEAL, "notes: note by note, the music waits for the right keys"), (GOLD, "in time: a scored take with a count-in"),
              (SAGE, "whole section: on the tempo ladder")]
    lx = 48
    for col, label in legend:
        body.append(f'<circle cx="{lx + 6}" cy="{H - 30}" r="6" fill="{col}"/>' + text(lx + 20, H - 25, label, 13, MUTED))
        lx += 34 + len(label) * 6.9
    return svg(W, H, "\n".join(body), "\n".join(style), "The four teaching modes: guided, mini-sections, whole section and notes only")


# -- the tempo ladder -----------------------------------------------------------------------------------------
def ladder() -> str:
    W, H = 1200, 300
    T = 10.0
    style = []
    body = [panel(W, H), text(48, 58, "The tempo ladder", 24, CREAM, SERIF, 500),
            text(48, 84, "A clean run of the whole section (95% of notes, steady timing) moves it up a rung.", 15, MUTED)]
    base = 250
    for i, (pct, h) in enumerate([(50, 60), (70, 100), (100, 140)]):
        x = 60 + i * 190
        a, b = 6 + i * 16, 18 + i * 16
        name = f"r{i}"
        style.append(f"@keyframes {name} {{ 0%, {a}% {{ transform: scaleY(0); }} {b}%, 88% {{ transform: scaleY(1); }} 96%, 100% {{ transform: scaleY(0); }} }}")
        style.append(f".{name} {{ transform-box: fill-box; transform-origin: bottom; animation: {name} {T}s cubic-bezier(.3,.7,.3,1) infinite; }}")
        style.append(f"@keyframes c{i} {{ 0%, {b}% {{ opacity: 0; }} {b + 3}%, 88% {{ opacity: 1; }} 94%, 100% {{ opacity: 0; }} }}")
        style.append(f".c{i} {{ opacity: 0; animation: c{i} {T}s linear infinite; }}")
        body.append(f'<rect x="{x}" y="{base - h}" width="150" height="{h}" rx="10" fill="{PANEL}" stroke="{LINE}"/>')
        body.append(f'<rect class="{name}" x="{x}" y="{base - h}" width="150" height="{h}" rx="10" fill="{GOLD}" fill-opacity="{0.45 + i * 0.25}"/>')
        body.append(text(x + 75, base - h + 30, f"{pct}%", 22, CREAM, SANS, 700, "middle"))
        cx, cy = x + 150, base - h
        body.append(f'<g class="c{i}"><circle cx="{cx}" cy="{cy}" r="13" fill="{DUSK}" stroke="{SAGE}" stroke-width="2"/>'
                    f'<path d="M{cx - 5} {cy} l4 4 l7 -8" fill="none" stroke="{SAGE}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></g>')
    # mastered, then reviews
    mx = 690
    style.append("@keyframes mast { 0%, 56% { opacity: 0; transform: translateY(8px); } 62%, 88% { opacity: 1; transform: translateY(0); } 95%, 100% { opacity: 0; } }")
    style.append(f".mast {{ opacity: 0; animation: mast {T}s ease-out infinite; }}")
    body.append(f'<g class="mast"><rect x="{mx}" y="122" width="200" height="40" rx="20" fill="{SAGE}" fill-opacity="0.2" stroke="{SAGE}"/>'
                + text(mx + 100, 148, "Mastered", 17, CREAM, SANS, 600, "middle") + "</g>")
    body.append(text(mx, 112, "Two clean days at 100%:", 14, MUTED))
    body.append(f'<line x1="{mx}" y1="214" x2="{W - 70}" y2="214" stroke="{LINE}" stroke-width="2"/>')
    body.append(text(mx, 196, "then it comes back for review:", 14, MUTED))
    for i, (d, label) in enumerate([(1, "+1 day"), (3, "+3 days"), (7, "+7 days")]):
        x = mx + 40 + i * 150
        a = 64 + i * 7
        style.append(f"@keyframes v{i} {{ 0%, {a}% {{ fill: {PANEL}; }} {a + 2}%, 88% {{ fill: {GOLD}; }} 95%, 100% {{ fill: {PANEL}; }} }}")
        style.append(f".v{i} {{ animation: v{i} {T}s linear infinite; }}")
        body.append(f'<circle class="v{i}" cx="{x}" cy="214" r="10" fill="{PANEL}" stroke="{GOLD}" stroke-width="2"/>')
        body.append(text(x, 248, label, 14, CREAM, SANS, 500, "middle"))
    return svg(W, H, "\n".join(body), "\n".join(style), "The tempo ladder: 50%, 70%, 100%, mastered, then reviews after 1, 3 and 7 days")


# -- how it fits together -------------------------------------------------------------------------------------
def architecture() -> str:
    W, H = 1200, 400
    style = ["@keyframes go { 0% { transform: translateX(0); opacity: 0; } 10% { opacity: 1; } 90% { opacity: 1; } 100% { transform: translateX(var(--d)); opacity: 0; } }"]
    body = [panel(W, H)]

    def box(x, y, w, h, title, lines, accent=LINE, dashed=False):
        dash = ' stroke-dasharray="6 6"' if dashed else ""
        out = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="16" fill="{PANEL}" stroke="{accent}" stroke-width="1.5"{dash}/>'
        out += text(x + 22, y + 34, title, 17, CREAM, SANS, 600)
        for i, ln in enumerate(lines):
            out += text(x + 22, y + 62 + i * 24, ln, 14, MUTED)
        return out

    body.append(box(40, 150, 250, 150, "Your piano", ["USB MIDI, note on and off", "or the on-screen keys,", "or a simulated pianist"]))
    body.append(box(380, 120, 440, 200, "Pianalytics server · Python", ["Course builder: sections, hard bars, drills", "Live scoring: good, early, late, wrong, miss",
                                                                     "Coach, tempo ladder, spaced reviews", "Your pieces, takes and progress (SQLite)",
                                                                     "FastAPI · WebSocket /ws/play"], GOLD))
    body.append(box(910, 150, 250, 150, "The app", ["Falling notes and keyboard", "Lessons, play bar, player", "Course page and recap"]))
    body.append(f'<rect x="380" y="18" width="440" height="74" rx="16" fill="{PANEL}" stroke="{LINE}" stroke-width="1.5" stroke-dasharray="6 6"/>')
    body.append(text(600, 48, "Claude Code (optional, on a computer)", 16, CREAM, SANS, 600, "middle"))
    body.append(text(600, 72, "Full AI course: Plan, then Generate", 14, MUTED, SANS, 400, "middle"))
    body.append(f'<line x1="600" y1="94" x2="600" y2="118" stroke="{LINE}" stroke-width="2" stroke-dasharray="3 5"/>')
    for x1, x2 in ((292, 378), (822, 908)):
        body.append(f'<line x1="{x1}" y1="225" x2="{x2}" y2="225" stroke="{LINE}" stroke-width="2"/>')
    # notes going in, judgements coming out
    for i in range(3):
        style.append(f".in{i} {{ --d: 80px; animation: go 2.4s linear infinite; animation-delay: {i * 0.8}s; opacity: 0; }}")
        style.append(f".out{i} {{ --d: 80px; animation: go 2.4s linear infinite; animation-delay: {0.4 + i * 0.8}s; opacity: 0; }}")
        body.append(f'<rect class="in{i}" x="294" y="219" width="8" height="12" rx="2" fill="{GOLD}"/>')
        body.append(f'<circle class="out{i}" cx="828" cy="225" r="5" fill="{SAGE if i != 1 else TEAL}"/>')
    body.append(text(335, 248, "notes", 12, FAINT, SANS, 400, "middle"))
    body.append(text(865, 248, "verdicts", 12, FAINT, SANS, 400, "middle"))
    # where it runs
    body.append(f'<rect x="380" y="336" width="212" height="44" rx="12" fill="{DEEP}" stroke="{LINE}"/>'
                + text(486, 355, "Windows: on your PC", 13, CREAM, SANS, 600, "middle") + text(486, 372, "local server, python-rtmidi", 12, FAINT, SANS, 400, "middle"))
    body.append(f'<rect x="608" y="336" width="212" height="44" rx="12" fill="{DEEP}" stroke="{LINE}"/>'
                + text(714, 355, "Android: inside the app", 13, CREAM, SANS, 600, "middle") + text(714, 372, "Pyodide, Android MIDI", 12, FAINT, SANS, 400, "middle"))
    return svg(W, H, "\n".join(body), "\n".join(style), "How it fits together: the piano, the Python server and the app")


# -- download buttons -----------------------------------------------------------------------------------------
def button(label: str, sub: str, glyph: str, primary: bool) -> str:
    W, H = 300, 64
    fill, fg, subc = (GOLD, "#16140f", "rgba(22,20,15,0.7)") if primary else (PANEL, CREAM, FAINT)
    stroke = GOLD
    style = ("@keyframes sweep { 0%, 70% { transform: translateX(-120px); } 100% { transform: translateX(420px); } }"
             ".shine { animation: sweep 5s ease-in-out infinite; }")
    body = f"""<defs><clipPath id="b"><rect x="1" y="1" width="{W - 2}" height="{H - 2}" rx="32"/></clipPath>
<linearGradient id="s" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.5" stop-color="#fff" stop-opacity="{0.28 if primary else 0.08}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>
<rect x="1" y="1" width="{W - 2}" height="{H - 2}" rx="32" fill="{fill}" stroke="{stroke}" stroke-width="1.5"/>
<g clip-path="url(#b)"><rect class="shine" x="0" y="0" width="90" height="{H}" fill="url(#s)" transform="skewX(-20)"/></g>
<g transform="translate(34 32)" fill="none" stroke="{fg}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">{glyph}</g>
{text(66, 30, label, 18, fg, SANS, 700)}
{text(66, 49, sub, 13, subc, SANS, 500)}"""
    return svg(W, H, body, style, label)


MONITOR = '<rect x="-13" y="-12" width="26" height="18" rx="3"/><path d="M-5 12 h10 M0 6 v6"/>'
PHONE = '<rect x="-8" y="-14" width="16" height="28" rx="4"/><path d="M-2 9 h4"/>'


def main() -> None:
    files = {"hero.svg": hero(), "how-it-works.svg": flow(), "modes.svg": modes(), "ladder.svg": ladder(),
             "architecture.svg": architecture(),
             "download-windows.svg": button("Download for Windows", "Windows 10 and 11 · installer", MONITOR, True),
             "download-android.svg": button("Download for Android", "Android 8 and later · APK", PHONE, False)}
    for name, data in files.items():
        (OUT / name).write_text(data, encoding="utf-8")
        print(f"wrote docs/readme/{name} ({len(data) / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
