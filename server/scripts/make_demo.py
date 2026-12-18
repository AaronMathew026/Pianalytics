"""Create demo data: the generated 5-minute test piece, imported, with simulated takes to replay.

    python scripts/make_demo.py [--data DIR]

Writes the MIDI to samples/generated-study-5min.mid as well, so it can be imported through the UI.
"""
from __future__ import annotations

import argparse
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # repository root
SERVER = ROOT / "server"
sys.path.insert(0, str(SERVER))

from pianalytics.store import DB_NAME, Store  # noqa: E402
from pianalytics.midigen import generate_test_piece  # noqa: E402
from pianalytics.simulate import PerformerProfile, simulate_performance  # noqa: E402
from pianalytics.takes import Passage, align_performance  # noqa: E402


def _save(store: Store, piece_id: str, take: dict, take_id: str, label: str, day: str) -> str:
    """Store a demo take for replay. Demo takes earn no XP and do not touch the profile."""
    try:
        store.take(piece_id, take_id)
        return take_id  # already there from an earlier run
    except KeyError:
        return store.add_take(piece_id, take | {"id": take_id, "label": label, "day": day, "source": "simulator"})


def make_demo(data_dir: Path) -> tuple[str, list[str]]:
    data, _ = generate_test_piece(minutes=5)
    samples = ROOT / "samples"
    samples.mkdir(exist_ok=True)
    (samples / "generated-study-5min.mid").write_bytes(data)
    store = Store(Path(data_dir) / DB_NAME)
    record, _ = store.import_piece(data, "generated-study-5min.mid")
    score = store.score(record.id)
    day = date.today().isoformat()
    takes = []
    # a learner at 70% on the second phrase (sixteenth runs), rushing bar 11 and fumbling a few notes
    passage = Passage(9, 16, tempo_percent=70)
    played = simulate_performance(passage.timed_notes(score), PerformerProfile(
        timing_sd=0.03, wrong_rate=0.05, miss_rate=0.05, extra_rate=0.02, rush_bars={11: -0.09}, seed=11))
    take = align_performance(score, passage, played)
    takes.append(_save(store, record.id, take, "demo-learner-70", "Demo: bars 9-16 at 70%, simulated learner", day))
    # a whole-piece take at full tempo with occasional slips, for the long replay
    passage = Passage(1, len(score.bars), tempo_percent=100)
    played = simulate_performance(passage.timed_notes(score), PerformerProfile(
        timing_sd=0.025, wrong_rate=0.015, miss_rate=0.015, extra_rate=0.005, seed=5))
    take = align_performance(score, passage, played)
    takes.append(_save(store, record.id, take, "demo-full-100", "Demo: whole piece at 100%, simulated", day))
    return record.id, takes


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, default=ROOT / "data")
    args = ap.parse_args()
    pid, takes = make_demo(args.data)
    print(f"piece {pid}; takes {', '.join(takes)}; data in {args.data}")
