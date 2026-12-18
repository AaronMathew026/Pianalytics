"""Rule-based piece analyser: the fallback that always produces a valid guide.json without Claude.

It measures each bar (density, fast stepwise runs, leaps, chords and stretches, 3-against-2, repeated
notes, independent hand rhythms), splits the piece into 4-16 bar sections at the strongest phrase
boundaries with dynamic programming, then picks each section's two or three biggest problems, writes a
drill for each, suggests fingering with simple rules (scale thumb-crossings, chord shapes) and fills in
the 50/70/100% tempo ladder. Deterministic: the same MIDI gives the same guide.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .guide import LADDER_PERCENTS, MAX_CHUNK_BARS, MAX_SECTION_BARS, MIN_SECTION_BARS, Guide, validate_guide
from .score import Note, Score
from .theory import midi_note_to_name

CHORD_EPS = 0.03  # onsets closer than this are one chord
FAST_IOI = 0.16  # seconds between notes for a "fast" run at written tempo
RUN_MIN = 5  # notes in a run
LEAP = 10  # semitones between consecutive positions of one hand that count as a jump
LEAP_IOI = 0.6
SECTION_COST = 2.0  # in boundary-strength units: a held phrase ending scores ~4-5, a bare 4-bar grid line ~1


@dataclass
class BarFeatures:
    bar: int
    notes: int = 0
    density: float = 0.0  # onsets per second, both hands
    run_notes: dict[str, int] = field(default_factory=lambda: {"L": 0, "R": 0})
    leaps: dict[str, int] = field(default_factory=lambda: {"L": 0, "R": 0})
    max_leap: dict[str, int] = field(default_factory=lambda: {"L": 0, "R": 0})
    chords: dict[str, int] = field(default_factory=lambda: {"L": 0, "R": 0})  # onsets with 3+ notes
    stretch: dict[str, int] = field(default_factory=lambda: {"L": 0, "R": 0})  # widest span in one onset
    repeated: dict[str, int] = field(default_factory=lambda: {"L": 0, "R": 0})
    polyrhythm: bool = False
    independence: float = 0.0  # 0 = hands strike together, 1 = never together
    tempo_change: bool = False
    end_hold: float = 0.0  # beats of held note / rest closing the bar
    score: float = 0.0

    def reasons(self) -> list[str]:
        out = []
        for h, name in (("R", "right"), ("L", "left")):
            if self.run_notes[h] >= RUN_MIN:
                out.append(f"{name}-hand fast run")
            if self.leaps[h]:
                out.append(f"{name}-hand leaps up to {self.max_leap[h]} semitones")
            if self.stretch[h] > 12:
                out.append(f"{name}-hand stretch of {self.stretch[h]} semitones")
        if self.polyrhythm:
            out.append("three against two between the hands")
        if self.independence > 0.6:
            out.append("hands in different rhythms")
        return out[:4]


def _onsets(notes: list[Note]) -> list[list[Note]]:
    """Group one hand's notes into chords by onset time."""
    groups: list[list[Note]] = []
    for n in sorted(notes, key=lambda n: (n.start, n.pitch)):
        if groups and n.start - groups[-1][0].start <= CHORD_EPS:
            groups[-1].append(n)
        else:
            groups.append([n])
    return groups


def bar_features(score: Score) -> list[BarFeatures]:
    by_bar: dict[int, list[Note]] = defaultdict(list)
    for n in score.notes:
        by_bar[n.bar].append(n)
    hand_onsets = {h: _onsets([n for n in score.notes if n.hand == h]) for h in ("L", "R")}
    feats = {b.number: BarFeatures(b.number) for b in score.bars}

    for b in score.bars:
        f = feats[b.number]
        notes = by_bar.get(b.number, [])
        f.notes = len(notes)
        length = max(1e-6, b.end - b.start)
        f.density = len({round(n.start, 3) for n in notes}) / length
        f.tempo_change = any(b.start < t.seconds < b.end for t in score.tempo_map)
        # polyrhythm and independence from positions within the beat
        pos = {"L": set(), "R": set()}
        for n in notes:
            frac = round(n.beat % 1.0, 3)
            pos[n.hand].add((round(n.beat, 3), frac))
        trip = {h: any(abs(fr - 1 / 3) < 0.02 or abs(fr - 2 / 3) < 0.02 for _, fr in pos[h]) for h in pos}
        dup = {h: any(abs(fr - 0.5) < 0.02 or abs(fr - 0.25) < 0.02 or abs(fr - 0.75) < 0.02 for _, fr in pos[h]) for h in pos}
        f.polyrhythm = (trip["R"] and dup["L"] and not trip["L"]) or (trip["L"] and dup["R"] and not trip["R"])
        on_l, on_r = {p for p, _ in pos["L"]}, {p for p, _ in pos["R"]}
        if len(on_l) >= 3 and len(on_r) >= 3:
            f.independence = 1 - len(on_l & on_r) / len(on_l | on_r)
        # how long the bar's ending is held: from the last onset to the end of the bar, in beats
        if notes:
            last = max(n.start for n in notes)
            f.end_hold = (b.end - last) / b.beat_seconds
        else:
            f.end_hold = b.numerator

    for h, groups in hand_onsets.items():
        run = 0
        run_bars: list[int] = []
        prev = None
        for g in groups:
            bar = g[0].bar
            top = max(n.pitch for n in g) if h == "R" else min(n.pitch for n in g)
            f = feats[bar]
            if len(g) >= 3:
                f.chords[h] += 1
            f.stretch[h] = max(f.stretch[h], max(n.pitch for n in g) - min(n.pitch for n in g))
            if prev is not None:
                pg, ptop = prev
                ioi = g[0].start - pg[0].start
                interval = abs(top - ptop)
                if len(g) == 1 and len(pg) == 1 and ioi <= FAST_IOI and interval <= 2 and interval > 0:
                    run += 1
                    run_bars.append(bar)
                else:
                    if run + 1 >= RUN_MIN:
                        for rb in run_bars:
                            feats[rb].run_notes[h] += 1
                    run, run_bars = 0, []
                centre_prev = sum(n.pitch for n in pg) / len(pg)
                centre = sum(n.pitch for n in g) / len(g)
                if abs(centre - centre_prev) >= LEAP and ioi <= LEAP_IOI:
                    f.leaps[h] += 1
                    f.max_leap[h] = max(f.max_leap[h], int(round(abs(centre - centre_prev))))
                if len(g) == 1 and len(pg) == 1 and g[0].pitch == pg[0].pitch and ioi <= 0.2:
                    f.repeated[h] += 1
            prev = (g, top)
        if run + 1 >= RUN_MIN:
            for rb in run_bars:
                feats[rb].run_notes[h] += 1

    out = [feats[b.number] for b in score.bars]
    for f in out:
        f.score = (0.35 * f.density + 0.25 * sum(f.run_notes.values()) + 0.9 * sum(f.leaps.values())
                   + 0.5 * sum(f.chords.values()) + (3.0 if f.polyrhythm else 0) + 2.5 * f.independence
                   + 0.3 * sum(f.repeated.values()) + 0.08 * max(0, max(f.stretch.values()) - 12) + (1.0 if f.tempo_change else 0))
    return out


# -- sectioning --------------------------------------------------------------------------------------
def _boundary_strength(feats: list[BarFeatures], i: int) -> float:
    """Strength of a phrase boundary after bar index i (0-based)."""
    f = feats[i]
    s = min(2.0, f.end_hold) * 1.5  # held note or rest at the end of the bar
    if i + 1 < len(feats):
        g = feats[i + 1]
        s += min(1.5, abs(f.density - g.density) / 4)  # texture change
    number = f.bar
    s += 1.0 if number % 8 == 0 else 0.5 if number % 4 == 0 else 0.0
    return s


def split_sections(feats: list[BarFeatures]) -> list[tuple[int, int]]:
    """Partition bars 1..n into sections of 4-16 bars, maximising boundary strength, preferring ~8 bars."""
    n = len(feats)
    if n < MIN_SECTION_BARS:
        return [(1, n)]
    INF = float("inf")
    best = [INF] * (n + 1)
    prev = [0] * (n + 1)
    best[0] = 0.0
    for j in range(MIN_SECTION_BARS, n + 1):
        for length in range(MIN_SECTION_BARS, min(MAX_SECTION_BARS, j) + 1):
            i = j - length
            if best[i] == INF:
                continue
            end_bonus = 0.0 if j == n else _boundary_strength(feats, j - 1)
            # every section costs SECTION_COST, so a cut must be paid for by a real phrase boundary
            cost = best[i] + SECTION_COST - end_bonus + 0.12 * abs(length - 8)
            if cost < best[j]:
                best[j], prev[j] = cost, i
    out = []
    j = n
    while j > 0:
        out.append((prev[j] + 1, j))
        j = prev[j]
    return out[::-1]


def split_chunks(feats: list[BarFeatures], first: int, last: int) -> list[tuple[int, int]]:
    """Partition one section into mini-sections of 1-4 bars: about two bars each, a bar on its own where the
    section's difficulty spikes, cut where a phrase breathes (held notes, texture changes)."""
    n = last - first + 1
    scores = [f.score for f in feats[first - 1:last]]
    mean = sum(scores) / n
    spikes = {first + k for k, v in enumerate(scores) if v > 0 and v >= 1.5 * mean}
    INF = float("inf")
    best = [INF] * (n + 1)
    prev = [0] * (n + 1)
    best[0] = 0.0
    for j in range(1, n + 1):
        for length in range(1, min(MAX_CHUNK_BARS, j) + 1):
            i = j - length
            if best[i] == INF:
                continue
            target = 1 if any(first + k in spikes for k in range(i, j)) else 2
            end_bonus = 0.0 if j == n else min(2.5, _boundary_strength(feats, first - 2 + j)) * 0.4
            cost = best[i] + 0.5 - end_bonus + 0.6 * abs(length - target)
            if cost < best[j]:
                best[j], prev[j] = cost, i
    out = []
    j = n
    while j > 0:
        out.append((first + prev[j], first + j - 1))
        j = prev[j]
    return out[::-1]


def _hard_spot(f: BarFeatures) -> str | None:
    """What makes a bar hard, as "<what>. <what to do>." (None for a bar with nothing notable)."""
    for h, name in (("R", "Right"), ("L", "Left")):
        if f.run_notes[h] >= RUN_MIN:
            return f"{name} hand runs: keep the fingers close to the keys and pass the thumb under early."
        if f.leaps[h]:
            return f"{name} hand leaps up to {f.max_leap[h]} semitones: look at the landing note first and travel early."
        if f.stretch[h] > 12:
            return f"{name} hand stretches {f.stretch[h]} semitones: open the hand from the wrist and keep it loose."
    if f.polyrhythm:
        return "Three against two: tap the two rhythms on your lap before you play them."
    if f.independence > 0.6:
        return "The hands move in different rhythms: count out loud and play each hand alone first."
    return None


def _first_note_names(score: Score, first: int, last: int) -> dict[str, str]:
    out: dict[str, str] = {}
    for n in score.notes:  # sorted by start
        if first <= n.bar <= last and n.hand not in out:
            out[n.hand] = midi_note_to_name(n.pitch, True)
    return out


def _chunk_tip(score: Score, feats: list[BarFeatures], first: int, last: int) -> str:
    """One specific sentence for a mini-section: its hardest spot and what to do, else where the hands start."""
    worst = max(feats[first - 1:last], key=lambda f: f.score)
    spot = _hard_spot(worst) if worst.score > 0 else None
    if spot:
        return f"Bar {worst.bar}. {spot}"[:200]
    names = _first_note_names(score, first, last)
    span = f"bar {first}" if first == last else f"bars {first}-{last}"
    if "R" in names and "L" in names:
        return f"Right hand starts on {names['R']}, left hand on {names['L']}: keep the pulse even through {span}."
    if names:
        hand, name = next(iter(names.items()))
        return f"{'Right' if hand == 'R' else 'Left'} hand only, starting on {name}: keep the pulse even through {span}."
    return f"Rest through {span}: count it so the next entry lands on time."


def _intro(first: int, last: int, chunks: list[tuple[int, int]], cands: list["_Candidate"]) -> str:
    size = "a bar" if all(a == b for a, b in chunks) else "a bar or two"
    text = f"Bars {first}-{last}, learnt in {len(chunks)} mini-section{'s' if len(chunks) != 1 else ''} of about {size} each."
    if cands:
        text += f" The thing to get right: {cands[0].description[0].lower()}{cands[0].description[1:]}"
    return text[:500]


# -- problems, drills, fingering ---------------------------------------------------------------------
@dataclass
class _Candidate:
    type: str
    weight: float
    bars: list[int]
    hand: str
    description: str


def _bar_span(bars: list[int]) -> str:
    bars = sorted(set(bars))
    return f"bar {bars[0]}" if len(bars) == 1 else f"bars {bars[0]}-{bars[-1]}"


def _candidates(score: Score, feats: list[BarFeatures], first: int, last: int) -> list[_Candidate]:
    fs = feats[first - 1:last]
    cands: list[_Candidate] = []
    hand_name = {"R": "Right", "L": "Left"}
    for h in ("R", "L"):
        run_bars = [f.bar for f in fs if f.run_notes[h]]
        if run_bars:
            peak = max(fs, key=lambda f: f.run_notes[h])
            rate = peak.density
            cands.append(_Candidate("fast_run", sum(f.run_notes[h] for f in fs) * 0.6, run_bars, h,
                                    f"{hand_name[h]}-hand stepwise runs in {_bar_span(run_bars)} at about {rate:.0f} notes a second: keep every note even."))
        leap_bars = [f.bar for f in fs if f.leaps[h]]
        if leap_bars:
            biggest = max(f.max_leap[h] for f in fs)
            cands.append(_Candidate("jumps", sum(f.leaps[h] for f in fs) * 1.2, leap_bars, h,
                                    f"{hand_name[h]}-hand leaps of up to {biggest} semitones in {_bar_span(leap_bars)}: look at the landing before you leave."))
        chord_bars = [f.bar for f in fs if f.chords[h]]
        if chord_bars:
            cands.append(_Candidate("chords", sum(f.chords[h] for f in fs) * 0.7, chord_bars, h,
                                    f"{hand_name[h]}-hand three-note chords in {_bar_span(chord_bars)}: all notes must sound together."))
        wide = [f.bar for f in fs if f.stretch[h] > 12]
        if wide:
            cands.append(_Candidate("wide_stretch", len(wide) * 1.0, wide, h,
                                    f"{hand_name[h]}-hand spans wider than an octave in {_bar_span(wide)}: roll or redistribute if they do not reach."))
        rep = [f.bar for f in fs if f.repeated[h]]
        if rep:
            cands.append(_Candidate("repeated_notes", sum(f.repeated[h] for f in fs) * 0.5, rep, h,
                                    f"Fast repeated notes in the {hand_name[h].lower()} hand, {_bar_span(rep)}: change fingers on each repeat."))
    poly = [f.bar for f in fs if f.polyrhythm]
    if poly:
        cands.append(_Candidate("polyrhythm", len(poly) * 3.0, poly, "both",
                                f"Three against two in {_bar_span(poly)}: triplets in one hand over even eighths in the other; only the beat lines up."))
    indep = [f.bar for f in fs if f.independence > 0.6 and not f.polyrhythm]
    if indep:
        cands.append(_Candidate("hand_coordination", len(indep) * 1.5, indep, "both",
                                f"The hands play different rhythms in {_bar_span(indep)}: one hand must not pull the other along."))
    tc = [f.bar for f in fs if f.tempo_change]
    if tc:
        cands.append(_Candidate("tempo_change", 2.0, tc, "both", f"Tempo change in {_bar_span(tc)}: feel the new pulse before it arrives."))
    cands.sort(key=lambda c: -c.weight)
    # keep the strongest per type, then fill to two with general musicianship problems
    seen, out = set(), []
    for c in cands:
        if c.type not in seen:
            seen.add(c.type)
            out.append(c)
    if len(out) < 2:
        out.append(_Candidate("hand_coordination", 0.1, list(range(first, last + 1)), "both",
                              f"Hands together in bars {first}-{last}: keep the pulse steady and both hands exactly together."))
    if len(out) < 2:
        out.append(_Candidate("other", 0.05, [last], "both", f"The phrase ending in bar {last}: hold the final notes for their full length."))
    return out[:3]


DRILLS = {
    "fast_run": ("Hand alone in dotted rhythms (long-short, then short-long), then straight", 50),
    "jumps": ("Hand alone: after each leap, touch the landing keys silently before you press them", 50),
    "polyrhythm": ("Tap the two rhythms on the lid, saying 'nice cup of tea', then hands together", 50),
    "chords": ("Block each chord as one shape, release, move, place the next shape before pressing", 70),
    "hand_coordination": ("Hands separately twice each, then together, counting the subdivisions aloud", 50),
    "repeated_notes": ("Repeated notes with changing fingers (3-2-1), wrist loose, small key strokes", 50),
    "wide_stretch": ("Roll the wide chords slowly from the bottom, then make the roll faster until it is nearly together", 50),
    "tempo_change": ("Two bars before to two bars after the change, metronome set to each tempo in turn", 70),
    "syncopation": ("Clap the rhythm against a metronome on the beat before playing it", 50),
    "other": ("Hands together with a metronome, listening for even tone", 70),
}


def _drill(section_id: str, idx: int, c: _Candidate) -> dict:
    text, tempo = DRILLS.get(c.type, DRILLS["other"])
    bars = sorted(set(c.bars))
    first, last = bars[0], min(bars[-1], bars[0] + 3)  # at most four bars at a time
    hands = c.hand if c.type not in ("polyrhythm", "hand_coordination", "tempo_change") else "both"
    if hands in ("R", "L") and text.startswith("Hand alone"):
        text = text.replace("Hand alone", "Right hand alone" if hands == "R" else "Left hand alone", 1)
    return {"id": f"{section_id}-{c.type.replace('_', '-')}", "problem": idx, "instruction": f"{text}, bars {first}-{last}.",
            "first_bar": first, "last_bar": last, "hands": hands, "tempo_percent": tempo}


_IS_BLACK = {1, 3, 6, 8, 10}


def _outward_fingering(pitches: list[int]) -> list[int]:
    """Fingering for a line moving away from the thumb (RH up, LH down): 1-2-3 | 1-2-3-4 groups, thumb never
    on a black key, last note on the next finger rather than the thumb (C major RH: 1231234 5)."""
    cycle = (1, 2, 3, 1, 2, 3, 4)
    fingers: list[int] = []
    k = 0
    for p in pitches:
        f = cycle[k % 7]
        k += 1
        if f == 1 and (p % 12) in _IS_BLACK:
            f = min(5, fingers[-1] + 1) if fingers else 2  # stretch instead; the thumb goes under on the next note
            k = 3 if (k - 1) % 7 == 0 else 0
        fingers.append(f)
    if len(fingers) > 1 and fingers[-1] == 1:
        fingers[-1] = min(5, fingers[-2] + 1)
    return fingers


def scale_fingering(pitches: list[int], hand: str) -> list[int]:
    """Heuristic fingering for a mostly stepwise line, by its overall direction. Moving towards the thumb
    is the mirror image of moving away from it (C major RH descending: 5432 1321)."""
    if not pitches:
        return []
    ascending = pitches[-1] >= pitches[0]
    outward = ascending if hand == "R" else not ascending
    if outward:
        return _outward_fingering(pitches)
    return list(reversed(_outward_fingering(list(reversed(pitches)))))


def _fingering(score: Score, c: _Candidate) -> dict | None:
    bar = sorted(set(c.bars))[0]
    hand = c.hand if c.hand in ("L", "R") else "R"
    notes = sorted((n for n in score.notes if n.bar == bar and n.hand == hand), key=lambda n: (n.start, n.pitch))
    if not notes:
        return None
    if c.type in ("chords", "wide_stretch", "jumps"):
        groups = _onsets(notes)
        g = max(groups, key=len)
        pitches = sorted(n.pitch for n in g)
        if len(pitches) == 1:
            return {"bar": bar, "hand": hand, "pitches": pitches, "fingers": [5 if hand == "L" else 1],
                    "tip": "Leap with a relaxed arc; the outer finger anchors the bass." if c.type == "jumps" else None}
        k = len(pitches)
        shape = {2: [1, 5], 3: [1, 3, 5], 4: [1, 2, 3, 5], 5: [1, 2, 3, 4, 5]}.get(k, [1, 2, 3, 4, 5][:k])
        fingers = shape if hand == "R" else list(reversed(shape))
        return {"bar": bar, "hand": hand, "pitches": pitches[:5], "fingers": fingers[:5],
                "tip": f"Chord shape {'-'.join(midi_note_to_name(p) for p in pitches[:5])}."}
    line = [n.pitch for n in notes][:8]
    return {"bar": bar, "hand": hand, "pitches": line, "fingers": scale_fingering(line, hand),
            "tip": "Thumb passes under on the white key after 3 or 4; keep the wrist level."}


def _summary(first: int, last: int, cands: list[_Candidate]) -> str:
    names = {"fast_run": "fast runs", "jumps": "leaps", "polyrhythm": "three against two", "chords": "chords",
             "hand_coordination": "independent hands", "repeated_notes": "repeated notes", "wide_stretch": "wide stretches",
             "tempo_change": "a tempo change", "syncopation": "syncopation", "other": "phrasing"}
    parts = []
    for c in cands[:2]:
        who = {"R": "right hand ", "L": "left hand ", "both": ""}[c.hand]
        parts.append(f"{who}{names.get(c.type, c.type)}")
    return f"Bars {first}-{last}: " + " and ".join(parts) + "."


def build_fallback_guide(score: Score, sha256: str, source_file: str, notes: str | None = None) -> Guide:
    feats = bar_features(score)
    max_score = max((f.score for f in feats), default=0.0) or 1.0
    mean_all = sum(f.score for f in feats) / len(feats)
    sections = []
    for i, (first, last) in enumerate(split_sections(feats)):
        sid = f"s{i + 1}"
        cands = _candidates(score, feats, first, last)
        sec_mean = sum(f.score for f in feats[first - 1:last]) / (last - first + 1)
        rel = sec_mean / max_score
        difficulty = max(1, min(5, 1 + round(4 * rel)))
        bpm = round(score.bar(first).bpm, 1)
        problems = [{"type": c.type, "first_bar": min(c.bars), "last_bar": max(c.bars), "hand": c.hand,
                     "description": c.description[:240]} for c in cands]
        drills = [_drill(sid, k, c) for k, c in enumerate(cands)]
        fingering = [fg for c in cands if (fg := _fingering(score, c))]
        chunks = split_chunks(feats, first, last)
        sections.append({
            "id": sid, "first_bar": first, "last_bar": last, "summary": _summary(first, last, cands),
            "intro": _intro(first, last, chunks, cands), "difficulty": difficulty, "problems": problems, "fingering": fingering[:4],
            "tempo_ladder": [{"percent": p, "bpm": round(bpm * p / 100, 1)} for p in LADDER_PERCENTS],
            "drills": drills,
            "chunks": [{"first_bar": a, "last_bar": b, "tip": _chunk_tip(score, feats, a, b)} for a, b in chunks],
        })
    ranked = sorted(feats, key=lambda f: -f.score)[:8]
    hardest = [{"bar": f.bar, "score": round(f.score / max_score, 3), "reasons": f.reasons()} for f in ranked if f.score > 0]
    data = {
        "schema_version": "1.0",
        "piece": {"title": score.title, "source_file": source_file, "sha256": sha256, "key": score.key,
                  "time_signature": score.time_signature, "tempo_bpm": round(score.initial_bpm, 2),
                  "bars": len(score.bars), "duration_s": round(score.duration, 3), "note_count": len(score.notes)},
        "generator": {"kind": "fallback", "model": None, "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                      "notes": notes or f"rule-based analyser; mean bar difficulty {mean_all:.2f}"},
        "sections": sections,
        "hardest_bars": hardest,
    }
    return validate_guide(data, sha256=sha256, bars=len(score.bars))


def bar_heat(score: Score) -> list[float]:
    """Per-bar difficulty normalised to 0..1, for the overview heat map."""
    feats = bar_features(score)
    m = max((f.score for f in feats), default=0.0) or 1.0
    return [round(f.score / m, 3) for f in feats]
