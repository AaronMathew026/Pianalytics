"""Weekly recap (teaching plan, "Weekly recap"): hardest bars, tempo over time, accuracy trend, and exactly
what to practise next. Deterministic; an optional Claude run may rewrite ``text`` in a friendlier voice.
"""
from __future__ import annotations

from datetime import date, timedelta

from .guide import Guide
from .mastery import SectionState, current_section
from .planner import weak_bars

MIN_ATTEMPTS_FOR_BAR = 2


def weekly_recap(guide: Guide, states: list[SectionState], attempts: list[dict], today: date) -> dict:
    start = today - timedelta(days=6)
    week = [a for a in attempts if start.isoformat() <= a["day"] <= today.isoformat()]
    days = sorted({a["day"] for a in week})

    # hardest bars over the week (bars played in at least two attempts)
    agg: dict[int, dict] = {}
    for a in week:
        for b in a["bars"]:
            if b["bar"] <= 0 or not b["expected"]:
                continue
            x = agg.setdefault(b["bar"], {"hits": 0, "total": 0, "attempts": 0, "wrong": 0, "miss": 0})
            x["hits"] += b["good"] + b["early"] + b["late"]
            x["total"] += b["expected"] + b["wrong"]
            x["attempts"] += 1
            x["wrong"] += b["wrong"]
            x["miss"] += b["miss"]
    hardest = sorted(({"bar": bar, "accuracy": round(x["hits"] / x["total"], 3), "attempts": x["attempts"],
                       "wrong": x["wrong"], "missed": x["miss"]}
                      for bar, x in agg.items() if x["attempts"] >= MIN_ATTEMPTS_FOR_BAR and x["total"]),
                     key=lambda r: (r["accuracy"], r["bar"]))[:5]

    # per-day tempo and accuracy
    per_day = []
    for d in days:
        da = [a for a in week if a["day"] == d]
        clean = [a for a in da if a["clean"]]
        per_day.append({
            "date": d, "attempts": len(da),
            "accuracy": round(sum(a["note_accuracy"] for a in da) / len(da), 3),
            "best_clean_bpm": round(max((a["played_bpm"] for a in clean), default=0.0), 1),
            "mean_bpm": round(sum(a["played_bpm"] for a in da) / len(da), 1),
        })
    trend = "no practice this week"
    if len(per_day) >= 2:
        delta = per_day[-1]["accuracy"] - per_day[0]["accuracy"]
        trend = "improving" if delta > 0.02 else "slipping" if delta < -0.02 else "steady"
    elif len(per_day) == 1:
        trend = "one practice day"

    # next week's goal
    cur = current_section(states)
    goals = []
    if cur is not None:
        sec = guide.section(cur.section_id)
        if cur.rung < 100:
            goals.append(f"{sec.id} (bars {sec.first_bar}-{sec.last_bar}): a clean run at {cur.rung}% "
                         f"({sec.bpm_at(cur.rung):.0f} bpm), then climb the ladder towards {sec.bpm_at(100):.0f} bpm.")
        else:
            need = max(0, 2 - len(cur.clean_days))
            goals.append(f"{sec.id} (bars {sec.first_bar}-{sec.last_bar}): {need} more clean run{'s' if need != 1 else ''} at "
                         f"{sec.bpm_at(100):.0f} bpm on separate days to master it.")
    if hardest:
        bars = ", ".join(str(h["bar"]) for h in hardest[:3])
        goals.append(f"Start every session cold on bars {bars}.")
    due = [s for s in states if s.next_review and s.next_review <= (today + timedelta(days=7)).isoformat()]
    if due:
        goals.append("Reviews coming up: " + ", ".join(f"{s.section_id} on {s.next_review}" for s in due) + ".")
    mastered = [s.section_id for s in states if s.status in ("mastered", "retained")]

    lines = [f"Week {start.isoformat()} to {today.isoformat()}: {len(week)} attempt{'s' if len(week) != 1 else ''} "
             f"on {len(days)} day{'s' if len(days) != 1 else ''}; accuracy {trend}."]
    if hardest:
        lines.append("Hardest bars: " + ", ".join(f"{h['bar']} ({h['accuracy']:.0%})" for h in hardest) + ".")
    if per_day and any(p["best_clean_bpm"] for p in per_day):
        lines.append("Best clean tempo: " + ", ".join(f"{p['date'][5:]} {p['best_clean_bpm']:.0f}" for p in per_day if p["best_clean_bpm"]) + " bpm.")
    lines.append(f"Sections mastered: {len(mastered)} of {len(states)}.")
    lines += ["Next week: " + g for g in goals]
    return {"week_start": start.isoformat(), "week_end": today.isoformat(), "attempts": len(week), "practice_days": days,
            "hardest_bars": hardest, "per_day": per_day, "accuracy_trend": trend, "mastered": mastered,
            "next_week": goals, "text": "\n".join(lines), "voice": "rules"}


__all__ = ["weekly_recap", "weak_bars"]
