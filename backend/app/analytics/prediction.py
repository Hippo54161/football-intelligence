"""Match outcome model: independent Poisson with attack/defence strengths (Maher 1982),
shrunk towards league average, with bootstrap uncertainty. A prediction is a
probability, never a certainty.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from .stats_lite import poisson_pmf
from sqlalchemy.orm import Session

from ..models import Club
from .confidence import claim, confidence_index, sample_score_matches
from .league import matches_frame

MAX_GOALS = 10
SHRINK_K = 5  # pseudo-matches of league-average strength added to each team


def _strengths(df: pd.DataFrame, use_xg: bool) -> tuple[dict, float, float]:
    hcol, acol = ("hxg", "axg") if use_xg else ("hg", "ag")
    d = df.dropna(subset=[hcol, acol])
    home_avg, away_avg = d[hcol].mean(), d[acol].mean()
    teams = set(d["home"]) | set(d["away"])
    st = {}
    for t in teams:
        h, a = d[d["home"] == t], d[d["away"] == t]
        n_h, n_a = len(h), len(a)
        att_h = (h[hcol].sum() / home_avg + SHRINK_K) / (n_h + SHRINK_K)
        att_a = (a[acol].sum() / away_avg + SHRINK_K) / (n_a + SHRINK_K)
        def_h = (h[acol].sum() / away_avg + SHRINK_K) / (n_h + SHRINK_K)
        def_a = (a[hcol].sum() / home_avg + SHRINK_K) / (n_a + SHRINK_K)
        st[t] = {"att_home": att_h, "att_away": att_a, "def_home": def_h, "def_away": def_a, "n": n_h + n_a}
    return st, home_avg, away_avg


def _probs(lh: float, la: float) -> tuple[np.ndarray, float, float, float]:
    g = np.arange(MAX_GOALS + 1)
    m = np.outer(poisson_pmf(g, lh), poisson_pmf(g, la))
    m /= m.sum()
    return m, float(np.tril(m, -1).sum()), float(np.trace(m)), float(np.triu(m, 1).sum())


def predict_match(db: Session, home_id: int, away_id: int, season: str | None = None, use_xg: bool = False,
                  n_boot: int = 300, seed: int = 7) -> dict:
    df = matches_frame(db, season)
    if use_xg and df[["hxg", "axg"]].dropna().shape[0] < 20:
        use_xg = False
    if df.empty or len(df) < 20:
        raise ValueError("Au moins 20 matchs avec résultat sont nécessaires pour estimer le modèle")
    st, ha, aa = _strengths(df, use_xg)
    if home_id not in st or away_id not in st:
        raise ValueError("Une des équipes n'a aucun match importé sur la période")
    lh = st[home_id]["att_home"] * st[away_id]["def_away"] * ha
    la = st[away_id]["att_away"] * st[home_id]["def_home"] * aa
    mat, pw, pd_, pl = _probs(lh, la)

    rng = np.random.default_rng(seed)
    boots = []
    for _ in range(n_boot):
        sample = df.sample(len(df), replace=True, random_state=int(rng.integers(1e9)))
        try:
            s, h2, a2 = _strengths(sample, use_xg)
            if home_id in s and away_id in s:
                _, w, d, l = _probs(s[home_id]["att_home"] * s[away_id]["def_away"] * h2,
                                    s[away_id]["att_away"] * s[home_id]["def_home"] * a2)
                boots.append((w, d, l))
        except ZeroDivisionError:
            continue
    b = np.array(boots) if boots else np.full((1, 3), np.nan)
    ci = {k: [round(float(np.nanpercentile(b[:, i], 5)) * 100, 1), round(float(np.nanpercentile(b[:, i], 95)) * 100, 1)]
          for i, k in enumerate(("home_win", "draw", "away_win"))}
    flat = [(i, j, float(mat[i, j])) for i in range(MAX_GOALS + 1) for j in range(MAX_GOALS + 1)]
    flat.sort(key=lambda x: -x[2])
    names = {c.id: c.name for c in db.query(Club).filter(Club.id.in_([home_id, away_id]))}
    n_min = min(st[home_id]["n"], st[away_id]["n"])
    conf = confidence_index(completeness=1.0 if use_xg else 0.75, sample=sample_score_matches(n_min),
                            consistency=1.0, comparability=min(1.0, len(st) / 16), method=0.6, sources=["user"])
    return {
        "home": names.get(home_id), "away": names.get(away_id), "season": season,
        "expected_goals": {"home": round(lh, 2), "away": round(la, 2)},
        "probabilities": {"home_win": round(pw * 100, 1), "draw": round(pd_ * 100, 1), "away_win": round(pl * 100, 1)},
        "interval_90": ci,
        "top_scores": [{"score": f"{i}-{j}", "probability": round(p * 100, 1)} for i, j, p in flat[:8]],
        "score_matrix": [[round(float(x) * 100, 2) for x in row[:6]] for row in mat[:6]],
        "method": "Poisson indépendant (Maher), forces offensives/défensives domicile/extérieur rétrécies vers la "
                  f"moyenne (k={SHRINK_K}) ; intervalles à 90 % par bootstrap des matchs (n={len(boots)}).",
        "data_used": f"{len(df)} matchs, variable : {'xG' if use_xg else 'buts'}",
        "assumptions": ["Buts des deux équipes indépendants (sous-estime légèrement les nuls)",
                        "Forces constantes sur la période (pas de pondération temporelle)",
                        "Effectifs, blessures et calendrier non pris en compte"],
        "uncertainty": f"Intervalle à 90 % victoire domicile : {ci['home_win'][0]}–{ci['home_win'][1]} %",
        "limits": "Modèle de référence simple ; à calibrer (score de Brier) sur un historique avant tout usage décisionnel.",
        "claims": [claim("prediction", f"Probabilités estimées : {names.get(home_id)} {pw*100:.0f} % / nul {pd_*100:.0f} % / "
                         f"{names.get(away_id)} {pl*100:.0f} % — ce ne sont pas des certitudes")],
        "confidence": conf,
    }
