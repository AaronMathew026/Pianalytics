"""Shared helpers for the evidence scripts that drive the app in a real browser."""
from __future__ import annotations

import socket
import time
import urllib.request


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


def launch(p, headless: bool = True):
    """Edge or Chrome if installed (real codecs and GPU paths), else Playwright's own Chromium."""
    args = ["--disable-background-timer-throttling", "--autoplay-policy=no-user-gesture-required"]
    for channel in ("msedge", "chrome", None):
        try:
            if channel:
                return p.chromium.launch(channel=channel, headless=headless, args=args)
            return p.chromium.launch(headless=headless, args=args)
        except Exception:
            continue
    raise RuntimeError("no Chromium-based browser available: run `python -m playwright install chromium`")


def hist_stats(frame_hist: list[int], draw_hist: list[int]) -> dict:
    """Frame-interval histogram in 1 ms bins and draw-time histogram in 0.1 ms bins, as the Loop keeps them."""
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
