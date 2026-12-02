"""Confidence index (0-100) and claim typing.

The score is deliberately conservative: it is the weighted mean of component scores,
multiplied by the source reliability factor, and hard-capped when the sample is small.
Every component is returned so the score is auditable.
"""
from __future__ import annotations

import math

SOURCE_RELIABILITY = {
    "provider": 0.95,   # licensed data provider via API (Opta, StatsBomb, ...)
    "user": 0.80,       # file supplied by the user, provenance not verifiable
    "unknown": 0.65,
    "synthetic": 0.40,  # demo / generated data: never presented as real
}
WEIGHTS = {"completeness": 0.25, "sample": 0.30, "consistency": 0.15, "comparability": 0.15, "method": 0.15}

CLAIM_KINDS = {
    "observed": "Fait observé",
    "calculated": "Résultat calculé",
    "interpretation": "Interprétation",
    "hypothesis": "Hypothèse",
    "prediction": "Prédiction",
}


def claim(kind: str, text: str, **extra) -> dict:
    assert kind in CLAIM_KINDS, kind
    return {"kind": kind, "kind_label": CLAIM_KINDS[kind], "text": text, **extra}


def sample_score_minutes(minutes: float) -> float:
    """~0.63 at 900 min (10 full matches), ~0.95 at 2700 min."""
    return 1 - math.exp(-max(minutes, 0) / 900)


def sample_score_matches(n: int) -> float:
    return 1 - math.exp(-max(n, 0) / 10)


def confidence_index(*, completeness: float, sample: float, consistency: float, comparability: float,
                     method: float, sources: list[str]) -> dict:
    comps = {"completeness": completeness, "sample": sample, "consistency": consistency,
             "comparability": comparability, "method": method}
    comps = {k: max(0.0, min(1.0, float(v))) for k, v in comps.items()}
    base = sum(WEIGHTS[k] * v for k, v in comps.items())
    src = min((SOURCE_RELIABILITY.get(s, SOURCE_RELIABILITY["unknown"]) for s in sources),
              default=SOURCE_RELIABILITY["unknown"])
    score = 100 * base * src
    caps = []
    if comps["sample"] < 0.3:
        score = min(score, 45)
        caps.append("Échantillon réduit : score plafonné à 45")
    if comps["completeness"] < 0.4:
        score = min(score, 50)
        caps.append("Données très incomplètes : score plafonné à 50")
    if "synthetic" in sources:
        caps.append("Données synthétiques de démonstration : aucune valeur réelle")
    level = "élevé" if score >= 75 else "modéré" if score >= 50 else "faible"
    return {
        "score": round(score, 1), "level": level,
        "components": {k: round(v * 100, 1) for k, v in comps.items()},
        "source_factor": src, "sources": sorted(set(sources)), "caps": caps,
        "method": "100 × Σ(poids × composante) × fiabilité de la source la moins fiable ; "
                  "plafonds si échantillon ou complétude faibles. Poids : "
                  + ", ".join(f"{k} {v:.0%}" for k, v in WEIGHTS.items()),
    }
