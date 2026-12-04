"""Trains the open expected-goals model used for shots coded from video.

Data: StatsBomb Open Data (free, attribution required) — every non-penalty shot of the competitions below.
Model: logistic regression on shot geometry and context (distance, goal-mouth angle, header, direct free kick,
set-piece phase). Penalties get the empirical conversion rate of the same data.
Output: app/analytics/xg_open_model.json (coefficients + cross-validated metrics, compared with StatsBomb's own xG).

Run:  python scripts/train_xg.py
"""
from __future__ import annotations

import json
import math
import ssl
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score
from sklearn.model_selection import StratifiedKFold

BASE = "https://raw.githubusercontent.com/statsbomb/open-data/master/data"
COMPETITIONS = [(43, 3, "FIFA World Cup 2018"), (43, 106, "FIFA World Cup 2022"), (55, 43, "UEFA Euro 2020"),
                (55, 282, "UEFA Euro 2024")]
OUT = Path(__file__).resolve().parent.parent / "app" / "analytics" / "xg_open_model.json"
FEATURES = ["distance_m", "angle_rad", "log_distance", "header", "direct_free_kick", "set_piece_phase"]
CTX = ssl.create_default_context()
try:
    import certifi
    CTX = ssl.create_default_context(cafile=certifi.where())
except ImportError:
    pass


def get(url: str):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "football-intelligence"}), context=CTX, timeout=60) as r:
        return json.loads(r.read())


def features(x_m: float, y_m: float, header: bool, free_kick: bool, set_piece: bool) -> list[float]:
    """Pitch in metres (105 x 68), attacking towards x = 105, goal centre (105, 34)."""
    dx, dy = 105 - x_m, 34 - y_m
    dist = max(0.5, math.hypot(dx, dy))
    a1 = math.atan2(34 + 3.66 - y_m, dx)
    a2 = math.atan2(34 - 3.66 - y_m, dx)
    angle = abs(a1 - a2)
    return [dist, angle, math.log(dist), float(header), float(free_kick), float(set_piece)]


def shots_of(match_id: int) -> list[dict]:
    out = []
    for e in get(f"{BASE}/events/{match_id}.json"):
        if e["type"]["name"] != "Shot" or e.get("period") == 5:
            continue
        s = e["shot"]
        x, y = e["location"][0] * 105 / 120, e["location"][1] * 68 / 80
        out.append({"penalty": s["type"]["name"] == "Penalty", "goal": s["outcome"]["name"] == "Goal", "sb_xg": s.get("statsbomb_xg"),
                    "f": features(x, y, s.get("body_part", {}).get("name") == "Head", s["type"]["name"] == "Free Kick",
                                  e.get("play_pattern", {}).get("name") in ("From Corner", "From Free Kick"))})
    return out


def main():
    match_ids = [m["match_id"] for c, s, _ in COMPETITIONS for m in get(f"{BASE}/matches/{c}/{s}.json")]
    with ThreadPoolExecutor(8) as ex:
        shots = [s for chunk in ex.map(shots_of, match_ids) for s in chunk]
    pens = [s for s in shots if s["penalty"]]
    np_shots = [s for s in shots if not s["penalty"]]
    X = np.array([s["f"] for s in np_shots]); y = np.array([s["goal"] for s in np_shots], dtype=int)
    sb = np.array([s["sb_xg"] for s in np_shots], dtype=float)
    # Cross-validated metrics (out-of-fold predictions), then a final fit on all shots.
    oof = np.zeros(len(y))
    for tr, te in StratifiedKFold(5, shuffle=True, random_state=0).split(X, y):
        oof[te] = LogisticRegression(max_iter=2000).fit(X[tr], y[tr]).predict_proba(X[te])[:, 1]
    model = LogisticRegression(max_iter=2000).fit(X, y)
    metrics = {"log_loss": round(log_loss(y, oof), 4), "brier": round(brier_score_loss(y, oof), 4), "auc": round(roc_auc_score(y, oof), 4),
               "goal_rate": round(float(y.mean()), 4), "mean_xg": round(float(oof.mean()), 4),
               "statsbomb_ref": {"log_loss": round(log_loss(y, sb), 4), "brier": round(brier_score_loss(y, sb), 4), "auc": round(roc_auc_score(y, sb), 4)},
               "corr_with_statsbomb": round(float(np.corrcoef(oof, sb)[0, 1]), 4)}
    OUT.write_text(json.dumps({
        "name": "Football Intelligence open xG v1", "trained_on": date.today().isoformat(), "features": FEATURES,
        "coef": [round(float(c), 6) for c in model.coef_[0]], "intercept": round(float(model.intercept_[0]), 6),
        "penalty_xg": round(sum(s["goal"] for s in pens) / len(pens), 4) if pens else 0.76, "n_shots": len(np_shots), "n_penalties": len(pens),
        "n_matches": len(match_ids), "metrics": metrics, "sources": [n for _, _, n in COMPETITIONS],
        "data": "StatsBomb Open Data (https://github.com/statsbomb/open-data), attribution required",
        "method": "Régression logistique (distance, angle d'ouverture du but, log-distance, tête, coup franc direct, phase arrêtée) ; "
                  "métriques en validation croisée 5 plis ; penalties = taux de réussite observé.",
    }, indent=2, ensure_ascii=False))
    print(json.dumps(metrics, indent=2), len(np_shots), "tirs,", len(pens), "penalties,", len(match_ids), "matchs")


if __name__ == "__main__":
    main()
