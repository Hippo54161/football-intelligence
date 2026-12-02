"""Training load monitoring: ACWR, monotony/strain and anomaly detection.

Every output here is a MONITORING INDICATOR, never a medical diagnosis. The ACWR is
reported with its known scientific limitations (Impellizzeri et al., 2020).
"""
from __future__ import annotations

from datetime import date

import numpy as np
import pandas as pd

ANOMALY_METRICS = {
    "total_distance_m": "Distance totale",
    "distance_per_min": "Distance par minute",
    "hsr_distance_m": "Distance haute intensité",
    "sprint_distance_m": "Distance en sprint",
    "max_speed_kmh": "Vitesse maximale",
    "sprints": "Nombre de sprints",
    "accelerations": "Accélérations",
    "player_load": "PlayerLoad",
}
DISCLAIMER = ("Indicateurs de suivi de charge, pas des diagnostics médicaux. Toute alerte doit être "
              "interprétée par le staff médical et de performance.")


def load_value(metrics: dict) -> tuple[float | None, str]:
    if metrics.get("player_load"):
        return float(metrics["player_load"]), "PlayerLoad"
    if metrics.get("total_distance_m") is not None:
        return float(metrics["total_distance_m"]), "Distance totale (m)"
    return None, "indisponible"


def acwr(sessions: list[dict]) -> dict:
    """sessions: [{date, load}] -> daily series with rolling and EWMA ACWR."""
    rows = [(s["date"], s["load"]) for s in sessions if s.get("date") and s.get("load") is not None]
    if not rows:
        return {"daily": [], "available": False}
    df = pd.DataFrame(rows, columns=["date", "load"]).groupby("date")["load"].sum()
    idx = pd.date_range(min(df.index), max(df.index), freq="D")
    daily = df.reindex(idx.date, fill_value=0.0)
    acute = daily.rolling(7, min_periods=7).mean()
    chronic = daily.rolling(28, min_periods=28).mean()
    ra = (acute / chronic).replace([np.inf, -np.inf], np.nan)
    la, lc = 2 / (7 + 1), 2 / (28 + 1)
    ewa = daily.ewm(alpha=la, adjust=False).mean()
    ewc = daily.ewm(alpha=lc, adjust=False).mean()
    ewma = (ewa / ewc).replace([np.inf, -np.inf], np.nan)
    ewma[: min(len(ewma), 27)] = np.nan  # not meaningful before a 28-day history
    weekly_mean = daily.rolling(7, min_periods=7).mean()
    weekly_sd = daily.rolling(7, min_periods=7).std()
    monotony = (weekly_mean / weekly_sd).replace([np.inf, -np.inf], np.nan)
    strain = daily.rolling(7, min_periods=7).sum() * monotony
    out = []
    for d in daily.index:
        out.append({
            "date": d.isoformat(), "load": round(float(daily[d]), 1),
            "acwr_rolling": None if pd.isna(ra[d]) else round(float(ra[d]), 2),
            "acwr_ewma": None if pd.isna(ewma[d]) else round(float(ewma[d]), 2),
            "monotony": None if pd.isna(monotony[d]) else round(float(monotony[d]), 2),
            "strain": None if pd.isna(strain[d]) else round(float(strain[d]), 1),
        })
    return {
        "daily": out, "available": True,
        "method": "ACWR = charge moyenne 7 j / charge moyenne 28 j (moyennes glissantes) et version EWMA "
                  "(Williams et al., 2017). Monotonie et contrainte : Foster (1998).",
        "limits": "L'ACWR est un ratio contesté (couplage mathématique, seuils non validés universellement). "
                  "À utiliser comme repère de variation, pas comme prédicteur de blessure. "
                  "Les jours sans séance importée sont comptés à 0 : un historique incomplet fausse le ratio.",
    }


def detect_anomalies(sessions: list[dict], min_baseline: int = 5, z_threshold: float = 2.5) -> list[dict]:
    """Compare each session to the player's own previous sessions of the same kind
    (same session label such as 'MD-1 Training' when available, else same type)."""
    out = []
    ordered = sorted([s for s in sessions if s.get("date")], key=lambda s: s["date"])

    def kind(s):
        return (s.get("metrics") or {}).get("session_label") or s.get("session_type")

    for i, s in enumerate(ordered):
        base = [p for p in ordered[:i] if kind(p) == kind(s)][-20:]
        if len(base) < min_baseline:
            continue
        for key, label in ANOMALY_METRICS.items():
            x = s["metrics"].get(key)
            hist = [p["metrics"].get(key) for p in base if p["metrics"].get(key) is not None]
            if x is None or len(hist) < min_baseline:
                continue
            mu, sd = float(np.mean(hist)), float(np.std(hist, ddof=1))
            if sd <= 1e-9:
                continue
            z = (x - mu) / sd
            if abs(z) >= z_threshold:
                out.append({
                    "session_id": s["id"], "date": s["date"].isoformat() if isinstance(s["date"], date) else s["date"],
                    "session_type": s.get("session_type"), "session_label": kind(s), "metric": key, "label": label,
                    "value": round(float(x), 2), "baseline_mean": round(mu, 2), "baseline_sd": round(sd, 2),
                    "z": round(z, 2), "direction": "hausse" if z > 0 else "baisse", "baseline_n": len(hist),
                    "kind": "calculated",
                    "message": f"{label} {'supérieure' if z > 0 else 'inférieure'} à la référence individuelle "
                               f"({round(float(x), 1)} vs {round(mu, 1)} ± {round(sd, 1)}, z={z:.1f})",
                })
    return out
