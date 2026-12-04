"""Position-specific ratings (0-100), regularity, progression and period comparison.

Methodology (documented and returned with every result)
------------------------------------------------------
* A role (GK, CB, FB, DM, CM, AM, W, ST) is derived from the player's main position.
* Each competence of the role is a list of indicators (per 90 or ratios, plus GPS when available).
* Indicator score = percentile within comparable players: same role (or same position group when the
  role pool has fewer than 8 players), same season, >= min minutes.
* Competence score = mean of its indicator scores. A competence with no measurable indicator is
  returned as ``None`` ("non évaluable") — it is never given a default value.
* Overall rating = mean of evaluable competences; ``coverage`` = share of competences evaluated.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy import stats as sps
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import GpsSession, Player, PlayerStat
from ..stats_registry import metric_higher_is_better, metric_label, norm, position_group
from .player import _num, build_profiles, default_season, percentile_of, player_lines

ROLE_OF = {
    "gk": "GK", "cb": "CB", "dc": "CB", "lb": "FB", "rb": "FB", "lwb": "FB", "rwb": "FB", "fb": "FB", "wb": "FB",
    "dd": "FB", "dg": "FB", "dm": "DM", "cdm": "DM", "mdc": "DM", "cm": "CM", "mc": "CM", "am": "AM", "cam": "AM",
    "moc": "AM", "lw": "W", "rw": "W", "lm": "W", "rm": "W", "w": "W", "ag": "W", "ad": "W", "st": "ST", "cf": "ST",
    "bu": "ST", "ss": "ST",
}
GROUP_DEFAULT_ROLE = {"GK": "GK", "DF": "CB", "MF": "CM", "FW": "ST"}
ROLE_LABELS = {"GK": "Gardien", "CB": "Défenseur central", "FB": "Latéral / piston", "DM": "Milieu défensif",
               "CM": "Milieu central", "AM": "Milieu offensif", "W": "Ailier", "ST": "Avant-centre"}
NOT_MEASURABLE = "Non évaluable avec des statistiques d'événements : nécessite tracking ou analyse vidéo."

# competence -> (indicators, note). Indicators prefixed "gps_" come from GPS sessions.
ROLE_COMPETENCES: dict[str, dict[str, tuple[list[str], str | None]]] = {
    "GK": {"Réflexes": (["save_pct"], None), "Arrêts": (["saves_p90", "psxg_p90"], None),
           "Jeu aérien": (["crosses_claimed_p90"], None), "Sorties": (["sweeper_actions_p90"], None),
           "Relance": (["progressive_passes_p90", "pass_accuracy"], None), "Positionnement": ([], NOT_MEASURABLE),
           "Jeu au pied": (["pass_accuracy", "passes_completed_p90"], None)},
    "CB": {"Duels défensifs": (["duel_win_rate", "tackles_won_p90"], None), "Interceptions": (["interceptions_p90"], None),
           "Jeu aérien": (["aerial_win_rate", "aerials_won_p90"], None), "Placement": ([], NOT_MEASURABLE),
           "Relance": (["pass_accuracy", "passes_completed_p90"], None),
           "Passes progressives": (["progressive_passes_p90"], None),
           "Défense en un contre un": (["tackle_success"], "Approché par la réussite au tacle")},
    "FB": {"Volume de course": (["gps_distance_per_min", "gps_hsr_per_match"], None),
           "Centres": (["crosses_completed_p90", "cross_accuracy"], None),
           "Percussion": (["progressive_carries_p90", "dribbles_completed_p90"], None),
           "Vitesse": (["gps_top_speed"], None),
           "Défense": (["tackles_won_p90", "interceptions_p90", "duel_win_rate"], None),
           "Répétition des efforts": (["gps_sprints_per_match", "gps_rhie_per_match"], None),
           "Contribution offensive": (["xa_p90", "key_passes_p90"], None)},
    "DM": {"Récupération": (["recoveries_p90", "tackles_won_p90"], None), "Interceptions": (["interceptions_p90"], None),
           "Couverture": ([], NOT_MEASURABLE), "Conservation": (["pass_accuracy"], None),
           "Passes": (["passes_completed_p90", "progressive_passes_p90"], None),
           "Résistance au pressing": ([], "Nécessite le contexte de pression subie (données 360 ou tracking)."),
           "Lecture du jeu": (["interceptions_p90"], "Approchée par les interceptions")},
    "CM": {"Progression": (["progressive_passes_p90", "progressive_carries_p90"], None),
           "Vision du jeu": (["key_passes_p90"], "Approchée par les passes menant à un tir"),
           "Création": (["xa_p90", "key_passes_p90", "big_chances_created_p90"], None),
           "Conservation": (["pass_accuracy"], None), "Passes progressives": (["progressive_passes_p90"], None),
           "Activité physique": (["gps_distance_per_min", "gps_hsr_per_match"], None),
           "Contribution défensive": (["tackles_won_p90", "interceptions_p90", "recoveries_p90"], None)},
    "AM": {"Créativité": (["key_passes_p90", "big_chances_created_p90"], None),
           "Dernière passe": (["assists_p90", "xa_p90"], None), "Occasions créées": (["key_passes_p90"], None),
           "xA": (["xa_p90"], None), "Dribbles": (["dribbles_completed_p90", "dribble_success"], None),
           "Finition": (["conversion_rate", "shot_accuracy"], None), "Jeu entre les lignes": ([], NOT_MEASURABLE)},
    "W": {"Dribbles": (["dribbles_completed_p90", "dribble_success"], None), "Vitesse": (["gps_top_speed"], None),
          "Percussion": (["progressive_carries_p90", "touches_in_box_p90"], None),
          "Centres": (["crosses_completed_p90", "cross_accuracy"], None),
          "Création": (["xa_p90", "key_passes_p90"], None), "Finition": (["goals_p90", "conversion_rate"], None),
          "Appels": ([], NOT_MEASURABLE)},
    "ST": {"Finition": (["conversion_rate", "shot_accuracy", "goals_p90"], None), "Appels": ([], NOT_MEASURABLE),
           "Déplacements": (["touches_in_box_p90"], "Approchés par les touches dans la surface"),
           "Jeu dos au but": ([], NOT_MEASURABLE), "Jeu aérien": (["aerial_win_rate", "aerials_won_p90"], None),
           "Occasions converties": (["goals_minus_xg_per_shot"], None), "Pressing": (["pressures_p90"], None)},
}
GPS_LABELS = {"gps_distance_per_min": "Distance par minute (GPS, matchs)", "gps_hsr_per_match": "Distance haute intensité / match (GPS)",
              "gps_top_speed": "Vitesse maximale (GPS)", "gps_sprints_per_match": "Sprints / match (GPS)",
              "gps_rhie_per_match": "Séquences d'efforts répétés / match (GPS)",
              "goals_minus_xg_per_shot": "(Buts − xG) par tir"}
# Core per-match indicators used for regularity and progression.
ROLE_CORE = {"GK": ["passes_completed"], "CB": ["interceptions", "tackles_won", "progressive_passes"],
             "FB": ["progressive_carries", "crosses_completed", "tackles_won"], "DM": ["recoveries", "interceptions", "progressive_passes"],
             "CM": ["progressive_passes", "key_passes", "recoveries"], "AM": ["key_passes", "xa", "dribbles_completed"],
             "W": ["dribbles_completed", "xa", "touches_in_box"], "ST": ["xg", "shots", "touches_in_box"]}


def role_of(position: str | None) -> str | None:
    if not position:
        return None
    first = norm(str(position).replace("/", ",").split(",")[0])
    return ROLE_OF.get(first) or GROUP_DEFAULT_ROLE.get(position_group(position) or "")


def label(key: str) -> str:
    return GPS_LABELS.get(key) or metric_label(key)


def gps_profile(db: Session) -> pd.DataFrame:
    rows = {}
    for s in db.scalars(select(GpsSession).where(GpsSession.session_type == "match", GpsSession.player_id.is_not(None))):
        m = s.metrics or {}
        r = rows.setdefault(s.player_id, {"dpm": [], "hsr": [], "top": [], "spr": [], "rhie": []})
        for k, src in (("dpm", "distance_per_min"), ("hsr", "hsr_distance_m"), ("top", "max_speed_kmh"),
                       ("spr", "sprints"), ("rhie", "rhie_bouts")):
            if m.get(src) is not None:
                r[k].append(float(m[src]))
    out = {pid: {"gps_distance_per_min": np.mean(r["dpm"]) if r["dpm"] else np.nan,
                 "gps_hsr_per_match": np.mean(r["hsr"]) if r["hsr"] else np.nan,
                 "gps_top_speed": max(r["top"]) if r["top"] else np.nan,
                 "gps_sprints_per_match": np.mean(r["spr"]) if r["spr"] else np.nan,
                 "gps_rhie_per_match": np.mean(r["rhie"]) if r["rhie"] else np.nan,
                 "gps_matches": len(r["dpm"])} for pid, r in rows.items()}
    return pd.DataFrame.from_dict(out, orient="index")


def enriched_profiles(db: Session, season: str | None) -> pd.DataFrame:
    prof = build_profiles(db, season)
    if prof.empty:
        return prof
    gps = gps_profile(db)
    if not gps.empty:
        prof = prof.join(gps, how="left")
    shots = prof.get("shots")
    if shots is not None and "xg" in prof:
        prof["goals_minus_xg_per_shot"] = np.where(prof["shots"] >= 10, (prof["goals"] - prof["xg"]) / prof["shots"], np.nan)
    players = {p.id: p for p in db.scalars(select(Player))}
    prof["role"] = [role_of(players[i].position) if i in players else None for i in prof.index]
    return prof


def _pool(prof: pd.DataFrame, role: str | None, group: str | None, min_minutes: float) -> tuple[pd.DataFrame, str]:
    base = prof[prof["minutes"].fillna(0) >= min_minutes]
    if role:
        by_role = base[base["role"] == role]
        if len(by_role) >= 8:
            return by_role, f"même rôle ({ROLE_LABELS[role]})"
    if group:
        return base[base["group"] == group], "même groupe de postes (rôle exact trop peu représenté)"
    return base, "tous les joueurs (poste inconnu)"


def rate_player(prof: pd.DataFrame, pid: int, min_minutes: float = 450) -> dict:
    row = prof.loc[pid]
    role = row["role"] or GROUP_DEFAULT_ROLE.get(row["group"] or "")
    if role is None:
        return {"available": False, "reason": "Poste inconnu : impossible de choisir le référentiel de notation."}
    pool, basis = _pool(prof, role, row["group"], min_minutes)
    comps = []
    for name, (keys, note) in ROLE_COMPETENCES[role].items():
        items = []
        for k in keys:
            v = row.get(k)
            if v is None or pd.isna(v) or k not in pool:
                continue
            p = percentile_of(pool[k], float(v), metric_higher_is_better(k))
            if p is None:
                continue
            items.append({"key": k, "label": label(k), "value": _num(v), "percentile": p,
                          "pool_n": int(pool[k].notna().sum()), "data_class": "measured" if k.startswith("gps_") else "calculated"})
        score = round(float(np.mean([i["percentile"] for i in items])), 1) if items else None
        comps.append({"competence": name, "score": score, "indicators": items,
                      "evaluable": score is not None,
                      "note": note if score is not None or note else "Indicateurs absents des données importées."})
    evaluable = [c["score"] for c in comps if c["score"] is not None]
    overall = round(float(np.mean(evaluable)), 1) if evaluable else None
    return {"available": True, "role": role, "role_label": ROLE_LABELS[role], "overall": overall,
            "coverage": round(len(evaluable) / len(comps) * 100), "competences": comps, "pool_basis": basis,
            "pool_size": int(len(pool)), "min_minutes": min_minutes,
            "warning": "Moins de la moitié des compétences sont évaluables : note globale peu représentative."
            if len(evaluable) < len(comps) / 2 else None}


def ratings(db: Session, pid: int, season: str | None = None, min_minutes: float = 450) -> dict:
    from .match_center import season_rating
    season = season or _latest_season(db, pid) or default_season(db)
    match_rating = season_rating(db, pid, season)
    prof = enriched_profiles(db, season)
    if prof.empty or pid not in prof.index:
        return {"available": False, "reason": "Aucune statistique pour ce joueur sur cette saison.", "match_rating": match_rating}
    res = rate_player(prof, pid, min_minutes)
    res["match_rating"] = match_rating
    if not res["available"]:
        return res
    # ranking among comparable players (same pool) on the overall rating
    pool, _ = _pool(prof, res["role"], prof.loc[pid, "group"], min_minutes)
    scores = []
    for oid in pool.index:
        r = rate_player(prof, oid, min_minutes)
        if r["available"] and r["overall"] is not None:
            scores.append((oid, r["overall"]))
    scores.sort(key=lambda x: -x[1])
    rank = next((i + 1 for i, (oid, _) in enumerate(scores) if oid == pid), None)
    names = prof["name"].to_dict()
    res.update({
        "season": season, "rank": rank, "ranked_n": len(scores),
        "leaderboard": [{"player_id": int(o), "name": names.get(o), "overall": s} for o, s in scores[:10]],
        "regularity": regularity(db, pid, season, res["role"]),
        "progression": progression(db, pid, season, res["role"]),
        "method": __doc__.split("Methodology")[1].strip() if __doc__ else None,
        "minutes_note": None if pid in pool.index else f"Moins de {min_minutes:.0f} minutes : joueur hors du groupe de référence, "
                                                      "notes indicatives et non classées.",
    })
    if pid not in pool.index:
        res["rank"] = None
    _attach_ai_estimates(db, pid, res)
    return res


def _attach_ai_estimates(db: Session, pid: int, res: dict) -> None:
    """Add AI video estimates next to (never inside) the statistical competence scores."""
    from ..models import AiAssessment

    rows = list(db.scalars(select(AiAssessment).where(AiAssessment.player_id == pid)))
    by = {}
    for a in rows:
        by.setdefault(a.competence, []).append(a)
    for c in res["competences"]:
        items = [a for a in by.get(c["competence"], []) if a.score is not None]
        if items:
            w = sum(max(1, a.observations) for a in items)
            c["ai_estimate"] = {"score": round(sum(a.score * max(1, a.observations) for a in items) / w, 1),
                                "observations": sum(a.observations for a in items), "videos": len({a.video_id for a in items}),
                                "model": items[-1].model, "data_class": "ai_generated",
                                "note": "Estimation d'un modèle d'IA à partir d'images de vidéo ; non incluse dans la note globale."}
    est = [c["ai_estimate"]["score"] for c in res["competences"] if c.get("ai_estimate")]
    res["ai_estimates"] = len(est)


def _latest_season(db: Session, pid: int) -> str | None:
    seasons = sorted({s for s in db.scalars(select(PlayerStat.season).where(PlayerStat.player_id == pid)) if s}, reverse=True)
    return seasons[0] if seasons else None


def _match_rates(db: Session, pid: int, season: str | None, keys: list[str]) -> pd.DataFrame:
    lines = player_lines(db, season, pid)
    if lines.empty:
        return pd.DataFrame()
    m = lines[(lines["granularity"] == "match") & (lines.get("minutes", pd.Series(dtype=float)).fillna(0) >= 45)].sort_values("date")
    out = pd.DataFrame({"date": m["date"]})
    for k in keys:
        if k in m:
            out[k] = m[k] / m["minutes"] * 90
    return out.reset_index(drop=True)


def regularity(db: Session, pid: int, season: str | None, role: str) -> dict:
    keys = ROLE_CORE[role]
    df = _match_rates(db, pid, season, keys)
    if len(df) < 6:
        return {"index": None, "reason": "Moins de 6 matchs d'au moins 45 minutes : régularité non calculable."}
    cvs = {}
    for k in keys:
        if k in df and df[k].mean() > 0:
            cvs[k] = float(df[k].std(ddof=1) / df[k].mean())
    if not cvs:
        return {"index": None, "reason": "Indicateurs de référence absents."}
    mean_cv = float(np.mean(list(cvs.values())))
    return {"index": round(max(0.0, min(100.0, 100 * (1 - mean_cv / 1.5))), 1), "matches": len(df),
            "cv_by_metric": {metric_label(k): round(v, 2) for k, v in cvs.items()},
            "method": "Indice = 100 × (1 − CV moyen / 1,5), CV = coefficient de variation match à match des indicateurs "
                      "clés du rôle par 90 min (matchs ≥ 45 min). 100 = production identique à chaque match.",
            "data_class": "calculated"}


def progression(db: Session, pid: int, season: str | None, role: str) -> dict:
    keys = ROLE_CORE[role]
    df = _match_rates(db, pid, season, keys)
    if len(df) < 8:
        return {"index": None, "reason": "Moins de 8 matchs d'au moins 45 minutes : progression non calculable."}
    half = len(df) // 2
    a, b = df.iloc[:half], df.iloc[half:]
    details = []
    for k in keys:
        if k not in df:
            continue
        x, y = a[k].dropna(), b[k].dropna()
        if len(x) < 3 or len(y) < 3:
            continue
        sd = float(np.sqrt((x.var(ddof=1) + y.var(ddof=1)) / 2)) or 1e-9
        d = (y.mean() - x.mean()) / sd
        p = float(sps.ttest_ind(y, x, equal_var=False).pvalue)
        details.append({"metric": metric_label(k), "before_p90": _num(x.mean()), "after_p90": _num(y.mean()),
                        "effect_size_d": round(float(d), 2), "p_value": round(p, 3), "significant": p < 0.05})
    if not details:
        return {"index": None, "reason": "Indicateurs insuffisants."}
    mean_d = float(np.mean([d["effect_size_d"] for d in details]))
    sig = [d for d in details if d["significant"]]
    verdict = ("progression statistiquement significative" if sig and mean_d > 0 else
               "baisse statistiquement significative" if sig and mean_d < 0 else
               "variation compatible avec le bruit statistique : pas de progression démontrée")
    return {"index": round(max(0.0, min(100.0, 50 + 25 * mean_d)), 1), "verdict": verdict, "details": details,
            "method": "Comparaison 1re moitié / 2e moitié des matchs de la saison (test t de Welch par indicateur, taille "
                      "d'effet d de Cohen). Indice = 50 + 25 × d moyen (50 = stable).",
            "data_class": "calculated"}


def compare_periods(db: Session, pid: int, a: tuple[str, str], b: tuple[str, str]) -> dict:
    """Before/after comparison of two date ranges (ISO dates), per 90 with significance tests."""
    lines = player_lines(db, None, pid)
    if lines.empty:
        return {"available": False, "reason": "Aucune donnée."}
    m = lines[lines["granularity"] == "match"].copy()
    m["date"] = pd.to_datetime(m["date"])
    pa = m[(m["date"] >= a[0]) & (m["date"] <= a[1])]
    pb = m[(m["date"] >= b[0]) & (m["date"] <= b[1])]
    if pa.empty or pb.empty:
        return {"available": False, "reason": "Une des deux périodes ne contient aucun match."}
    keys = [k for k in ("goals", "assists", "xg", "xa", "shots", "key_passes", "progressive_passes", "progressive_carries",
                        "dribbles_completed", "tackles_won", "interceptions", "recoveries", "duels_won", "passes_completed")
            if k in m]
    rows = []
    for k in keys:
        ma, mb = pa["minutes"].sum(), pb["minutes"].sum()
        ra = pa[k].sum(min_count=1) / ma * 90 if ma else np.nan
        rb = pb[k].sum(min_count=1) / mb * 90 if mb else np.nan
        xa_ = (pa[k] / pa["minutes"] * 90)[pa["minutes"] >= 45].dropna()
        xb_ = (pb[k] / pb["minutes"] * 90)[pb["minutes"] >= 45].dropna()
        p = float(sps.ttest_ind(xb_, xa_, equal_var=False).pvalue) if len(xa_) >= 3 and len(xb_) >= 3 and (xa_.std() + xb_.std()) > 0 else None
        rows.append({"key": k, "label": metric_label(k), "a_p90": _num(ra), "b_p90": _num(rb),
                     "change_pct": _num((rb - ra) / ra * 100) if ra and not np.isnan(ra) and ra != 0 else None,
                     "p_value": None if p is None or np.isnan(p) else round(p, 3),
                     "verdict": ("non testable (échantillon < 3 matchs)" if p is None or np.isnan(p) else
                                 "variation significative" if p < 0.05 else "variation non significative")})
    return {"available": True, "a": {"from": a[0], "to": a[1], "matches": int(len(pa)), "minutes": _num(pa["minutes"].sum())},
            "b": {"from": b[0], "to": b[1], "matches": int(len(pb)), "minutes": _num(pb["minutes"].sum())}, "metrics": rows,
            "method": "Taux par 90 min sur chaque période ; test t de Welch sur les valeurs par match (≥ 45 min).",
            "caution": "Une variation non significative ne prouve pas l'absence de progression : l'échantillon peut être trop petit."}


def timeline(db: Session, pid: int) -> dict:
    """Match-by-match history with position changes, monthly and seasonal aggregates."""
    lines = player_lines(db, None, pid)
    if lines.empty:
        return {"available": False}
    pos = {r.id: r.position for r in db.scalars(select(PlayerStat).where(PlayerStat.player_id == pid))}
    m = lines[lines["granularity"] == "match"].sort_values("date").copy()
    m["position"] = m["id"].map(pos)
    keys = [k for k in ("minutes", "goals", "assists", "xg", "xa", "shots", "key_passes", "tackles_won", "interceptions",
                        "recoveries", "progressive_passes") if k in m]
    gps = {s.date: s.metrics for s in db.scalars(select(GpsSession).where(GpsSession.player_id == pid, GpsSession.session_type == "match"))}
    matches, changes, prev = [], [], None
    for r in m.itertuples():
        g = gps.get(r.date) or {}
        rec = {"date": r.date.isoformat() if r.date else None, "season": r.season, "opponent": r.opponent, "venue": r.venue,
               "position": r.position, **{k: _num(getattr(r, k)) for k in keys},
               "distance_m": _num(g.get("total_distance_m")), "hsr_m": _num(g.get("hsr_distance_m")),
               "top_speed": _num(g.get("max_speed_kmh")), "sprints": _num(g.get("sprints"))}
        matches.append(rec)
        if r.position and prev and r.position != prev:
            changes.append({"date": rec["date"], "from": prev, "to": r.position,
                            "role_change": role_of(prev) != role_of(r.position)})
        prev = r.position or prev
    m["month"] = pd.to_datetime(m["date"]).dt.strftime("%Y-%m")
    agg = lambda g: {"matches": int(len(g)), "minutes": _num(g["minutes"].sum()),  # noqa: E731
                     **{f"{k}_p90": _num(g[k].sum(min_count=1) / g["minutes"].sum() * 90) if g["minutes"].sum() else None
                        for k in keys if k != "minutes"}}
    return {"available": True, "matches": matches, "position_changes": changes,
            "monthly": [{"month": k, **agg(g)} for k, g in m.groupby("month")],
            "seasons": [{"season": k, **agg(g)} for k, g in m.groupby("season")],
            "note": "Les changements de poste proviennent du poste indiqué match par match dans les fichiers importés."}
