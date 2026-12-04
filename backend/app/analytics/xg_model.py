"""Open expected-goals model (trained by scripts/train_xg.py on StatsBomb Open Data shots).

Used only for shots that have no provider xG (shots coded from video). Inputs use the app's pitch
coordinates: x, y from 0 to 100, the shooting team attacking towards x = 100 (goal centre at 100, 50).
"""
from __future__ import annotations

import json
import math
from functools import lru_cache
from pathlib import Path

MODEL_PATH = Path(__file__).with_name("xg_open_model.json")


@lru_cache(maxsize=1)
def model() -> dict:
    return json.loads(MODEL_PATH.read_text(encoding="utf-8"))


def features(x: float, y: float, header: bool, free_kick: bool, set_piece: bool) -> list[float]:
    x_m, y_m = x * 1.05, y * 0.68
    dx, dy = 105 - x_m, 34 - y_m
    dist = max(0.5, math.hypot(dx, dy))
    angle = abs(math.atan2(34 + 3.66 - y_m, dx) - math.atan2(34 - 3.66 - y_m, dx))
    return [dist, angle, math.log(dist), float(header), float(free_kick), float(set_piece)]


def xg(x: float, y: float, *, header: bool = False, situation: str | None = None) -> float:
    """situation: open_play | penalty | free_kick (direct) | corner (shot after a corner)."""
    m = model()
    if situation == "penalty":
        return float(m["penalty_xg"])
    f = features(x, y, header, situation == "free_kick", situation == "corner")
    z = m["intercept"] + sum(c * v for c, v in zip(m["coef"], f))
    return round(1 / (1 + math.exp(-z)), 4)


def describe() -> dict:
    m = model()
    return {k: m[k] for k in ("name", "trained_on", "features", "coef", "intercept", "penalty_xg", "n_shots", "n_penalties",
                              "n_matches", "metrics", "sources", "data", "method")}
