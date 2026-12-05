"""PLAYER INTELLIGENCE: individual analysis engine.

Principles:
* absent data stays absent (NaN), never 0;
* comparisons are per 90 minutes, within the same position group and season,
  above a minimum playing-time threshold;
* every statement is typed (observed / calculated / interpretation / hypothesis / prediction).
"""
from __future__ import annotations

from collections import Counter

from datetime import date

import numpy as np
import pandas as pd
from . import stats_lite as sps
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..gps.load import DISCLAIMER, acwr, detect_anomalies, load_value
from ..models import Club, Event, GpsSession, ImportedFile, Player, PlayerStat
from ..stats_registry import (DERIVED_RATIOS, PLAYER_BY_KEY, PLAYER_STATS, POSITION_GROUP_LABELS,
                              POSITION_PROFILE_METRICS, metric_higher_is_better, metric_label, position_group)
from .confidence import claim, confidence_index, sample_score_minutes
from .league import league_table

COUNT_KEYS = [s.key for s in PLAYER_STATS if s.countable and s.key not in ("minutes", "starts")]


def default_season(db: Session) -> str | None:
    seasons = sorted({s for s in db.scalars(select(PlayerStat.season).distinct()) if s}, reverse=True)
    return seasons[0] if seasons else None


def player_lines(db: Session, season: str | None = None, player_id: int | None = None) -> pd.DataFrame:
    q = select(PlayerStat)
    if season:
        q = q.where(PlayerStat.season == season)
    if player_id:
        q = q.where(PlayerStat.player_id == player_id)
    rows = [{"id": r.id, "player_id": r.player_id, "club_id": r.club_id, "match_id": r.match_id, "season": r.season,
             "granularity": r.granularity, "date": r.date, "opponent": r.opponent, "venue": r.venue,
             "source_file_id": r.source_file_id, **r.stats} for r in db.scalars(q)]
    return pd.DataFrame(rows)


def source_tiers(db: Session, file_ids) -> list[str]:
    ids = [int(i) for i in set(file_ids) if i is not None and not pd.isna(i)]
    if not ids:
        return ["unknown"]
    return [f.source_reliability for f in db.scalars(select(ImportedFile).where(ImportedFile.id.in_(ids)))]


def _aggregate(lines: pd.DataFrame) -> dict:
    match = lines[lines["granularity"] == "match"]
    use = match if not match.empty else lines[lines["granularity"] == "season"]
    out: dict = {"basis": "match" if not match.empty else "season"}
    for k in ["minutes", "starts", *COUNT_KEYS]:
        if k in use and use[k].notna().any():
            out[k] = float(use[k].sum(min_count=1))
        else:
            out[k] = np.nan
    if out["basis"] == "match":
        out["appearances"] = int((use["minutes"].fillna(0) > 0).sum()) if "minutes" in use else len(use)
        if np.isnan(out["starts"]) and "minutes" in use:
            out["starts_note"] = "Titularisations non fournies"
    else:
        out["appearances"] = float(use["appearances"].sum()) if "appearances" in use else np.nan
    if "rating" in use and use["rating"].notna().any():
        out["rating"] = float(use["rating"].mean())
    out["source_file_ids"] = [int(x) for x in use["source_file_id"].dropna().unique()]
    return out


def add_rates(rec: dict) -> dict:
    mins = rec.get("minutes")
    for k in COUNT_KEYS:
        v = rec.get(k)
        rec[f"{k}_p90"] = v / mins * 90 if mins and mins > 0 and v is not None and not np.isnan(v) else np.nan
    for key, (num, den, _, _) in DERIVED_RATIOS.items():
        n, d = rec.get(num), rec.get(den)
        rec[key] = n / d if n is not None and d and not np.isnan(n) and not np.isnan(d) and d > 0 else np.nan
    return rec


def build_profiles(db: Session, season: str | None) -> pd.DataFrame:
    lines = player_lines(db, season)
    if lines.empty:
        return pd.DataFrame()
    players = {p.id: p for p in db.scalars(select(Player))}
    clubs = {c.id: c for c in db.scalars(select(Club))}
    recs = []
    for pid, grp in lines.groupby("player_id"):
        p = players.get(pid)
        agg = add_rates(_aggregate(grp))
        club_id = p.club_id if p else None
        recs.append({"player_id": int(pid), "name": (p.short_name or p.name) if p else str(pid), "club_id": club_id,
                     "club": clubs[club_id].name if club_id in clubs else None,
                     "league": clubs[club_id].league if club_id in clubs else None,
                     "position": p.position if p else None, "group": position_group(p.position if p else None),
                     "age": _age(p), **agg})
    return pd.DataFrame(recs).set_index("player_id")


def _age(p: Player | None) -> int | None:
    if p is None:
        return None
    if p.birth_date:
        t = date.today()
        return t.year - p.birth_date.year - ((t.month, t.day) < (p.birth_date.month, p.birth_date.day))
    return p.age


def percentile_of(pool: pd.Series, value: float, higher_is_better: bool) -> float | None:
    vals = pool.dropna().to_numpy()
    if value is None or np.isnan(value) or len(vals) < 5:
        return None
    pct = float(sps.percentileofscore(vals, value, kind="mean"))
    return round(pct if higher_is_better else 100 - pct, 1)


def comparison_pool(profiles: pd.DataFrame, group: str | None, min_minutes: float) -> pd.DataFrame:
    pool = profiles[profiles["minutes"].fillna(0) >= min_minutes]
    if group:
        pool = pool[pool["group"] == group]
    return pool


DERIVED_CATEGORY = {"pass_accuracy": "passing", "cross_accuracy": "passing", "dribble_success": "possession", "shot_accuracy": "offense",
                    "xg_per_shot": "offense", "conversion_rate": "offense", "duel_win_rate": "defense", "aerial_win_rate": "defense",
                    "tackle_success": "defense"}


def metric_table(row: pd.Series, pool: pd.DataFrame, keys: list[str]) -> list[dict]:
    out = []
    for k in keys:
        if k not in row or pd.isna(row[k]):
            continue
        base = k[:-4] if k.endswith("_p90") else k
        cat = PLAYER_BY_KEY[base].category if base in PLAYER_BY_KEY else DERIVED_CATEGORY.get(k, "general")
        out.append({"key": k, "label": metric_label(k), "value": round(float(row[k]), 3), "category": cat,
                    "percentile": percentile_of(pool[k], float(row[k]), metric_higher_is_better(k)) if k in pool else None,
                    "pool_n": int(pool[k].notna().sum()) if k in pool else 0,
                    "higher_is_better": metric_higher_is_better(k)})
    return out


def similar_players(profiles: pd.DataFrame, pid: int, group: str | None, min_minutes: float, k: int = 5) -> list[dict]:
    pool = comparison_pool(profiles, group, min_minutes)
    if pid not in profiles.index:
        return []
    feats = [m for m in POSITION_PROFILE_METRICS.get(group or "MF", []) if m in profiles and not pd.isna(profiles.loc[pid, m])]
    if len(feats) < 3 or len(pool) < 3:
        return []
    allp = pd.concat([pool, profiles.loc[[pid]]]).loc[lambda d: ~d.index.duplicated()]
    X = allp[feats].astype(float)
    Z = (X - X.mean()) / X.std(ddof=0).replace(0, np.nan)
    Z = Z.fillna(0.0)
    target = Z.loc[pid].to_numpy()
    res = []
    for oid, vec in Z.iterrows():
        if oid == pid:
            continue
        v = vec.to_numpy()
        denom = np.linalg.norm(v) * np.linalg.norm(target)
        if denom == 0:
            continue
        sim = float(v @ target / denom)
        r = profiles.loc[oid]
        res.append({"player_id": int(oid), "name": r["name"], "club": r["club"], "age": r["age"],
                    "minutes": None if pd.isna(r["minutes"]) else int(r["minutes"]), "similarity": round(sim * 100, 1)})
    res.sort(key=lambda x: x["similarity"], reverse=True)
    return res[:k]


def evolution(db: Session, pid: int, season: str | None) -> dict:
    lines = player_lines(db, season, pid)
    if lines.empty or (lines["granularity"] == "match").sum() == 0:
        return {"available": False, "reason": "Pas de données match par match pour ce joueur"}
    m = lines[lines["granularity"] == "match"].sort_values("date").copy()
    for k in ("minutes", "goals", "assists", "xg", "xa", "shots"):
        if k not in m:
            m[k] = np.nan
    m["contrib"] = m[["xg", "xa"]].sum(axis=1, min_count=1)
    m["contrib_p90"] = np.where(m["minutes"] >= 30, m["contrib"] / m["minutes"] * 90, np.nan)
    matches = [{"date": r.date.isoformat() if r.date else None, "opponent": r.opponent, "venue": r.venue,
                "minutes": _num(r.minutes), "goals": _num(r.goals), "assists": _num(r.assists), "xg": _num(r.xg),
                "xa": _num(r.xa), "xg_xa_p90": _num(r.contrib_p90)} for r in m.itertuples()]
    m["month"] = pd.to_datetime(m["date"]).dt.strftime("%Y-%m")
    monthly = []
    for month, g in m.groupby("month"):
        mins = g["minutes"].sum()
        monthly.append({"month": month, "minutes": _num(mins), "matches": int(len(g)),
                        "goals": _num(g["goals"].sum(min_count=1)), "xg_xa_p90": _num(g["contrib"].sum(min_count=1) / mins * 90 if mins else np.nan)})
    claims = []
    full = m[m["minutes"] >= 45].dropna(subset=["contrib_p90"])
    trend = None
    if len(full) >= 6:
        lr = sps.linregress(np.arange(len(full)), full["contrib_p90"].to_numpy())
        trend = {"slope_per_match": round(float(lr.slope), 4), "p_value": round(float(lr.pvalue), 3), "n": int(len(full))}
        if lr.pvalue < 0.1:
            claims.append(claim("calculated", f"Tendance {'haussière' if lr.slope > 0 else 'baissière'} de la production xG+xA/90 "
                                f"({lr.slope:+.3f} par match, p={lr.pvalue:.2f}, n={len(full)})"))
        else:
            claims.append(claim("calculated", f"Pas de tendance statistiquement nette de la production xG+xA/90 (p={lr.pvalue:.2f}, n={len(full)})"))
    cv = None
    if len(full) >= 5 and full["contrib_p90"].mean() > 0:
        cv = round(float(full["contrib_p90"].std(ddof=1) / full["contrib_p90"].mean()), 2)
        claims.append(claim("calculated", f"Coefficient de variation match à match de xG+xA/90 : {cv} (plus il est bas, plus la production est régulière)"))
    # Splits: venue, opponent level (top half vs bottom half of the derived table).
    splits = []
    for venue in ("home", "away"):
        g = m[m["venue"] == venue]
        splits.append(_split("Domicile" if venue == "home" else "Extérieur", g))
    table = league_table(db, season)
    if table:
        half = len(table) // 2
        top = {t["club"].lower() for t in table[:half]}
        g_top = m[m["opponent"].fillna("").str.lower().isin(top)]
        g_bot = m[~m["opponent"].fillna("").str.lower().isin(top) & m["opponent"].notna()]
        splits.append(_split("Contre la 1re moitié du classement", g_top))
        splits.append(_split("Contre la 2e moitié du classement", g_bot))
    return {"available": True, "matches": matches, "monthly": monthly, "trend": trend,
            "coefficient_of_variation": cv, "splits": splits, "claims": claims}


def _split(label: str, g: pd.DataFrame) -> dict:
    mins = float(g["minutes"].sum()) if len(g) else 0.0
    c = g["contrib"].sum(min_count=1) if len(g) else np.nan
    return {"label": label, "matches": int(len(g)), "minutes": round(mins),
            "goals": _num(g["goals"].sum(min_count=1)) if len(g) else None,
            "xg_xa_p90": _num(c / mins * 90) if mins >= 90 else None,
            "note": None if mins >= 270 else "Échantillon < 270 min : comparaison peu fiable"}


def _num(v):
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if np.isnan(f) else round(f, 3)


def physical_section(db: Session, pid: int) -> dict:
    sessions = list(db.scalars(select(GpsSession).where(GpsSession.player_id == pid).order_by(GpsSession.date)))
    if not sessions:
        return {"available": False, "reason": "Aucune donnée GPS importée pour ce joueur"}
    recs = [{"id": s.id, "date": s.date, "session_type": s.session_type, "metrics": s.metrics or {}} for s in sessions]
    keys = ["total_distance_m", "distance_per_min", "hsr_distance_m", "sprint_distance_m", "max_speed_kmh", "sprints",
            "accelerations", "decelerations", "player_load", "rhie_bouts"]
    by_type = {}
    for stype in ("match", "training"):
        sel = [r["metrics"] for r in recs if r["session_type"] == stype]
        if sel:
            by_type[stype] = {"sessions": len(sel), **{k: _num(np.nanmean([x[k] for x in sel if x.get(k) is not None]))
                                                       if any(x.get(k) is not None for x in sel) else None for k in keys}}
    loads = []
    load_label = "indisponible"
    for r in recs:
        v, load_label = load_value(r["metrics"])
        loads.append({"date": r["date"], "load": v})
    top_speed = max((r["metrics"].get("max_speed_kmh") or 0 for r in recs), default=None)
    return {
        "available": True, "sessions_count": len(sessions),
        "sessions": [{"id": s.id, "date": s.date.isoformat() if s.date else None, "type": s.session_type,
                      "vendor": s.vendor, "data_kind": s.data_kind,
                      **{k: _num(s.metrics.get(k)) for k in keys}} for s in sessions],
        "averages_by_type": by_type, "top_speed_kmh": _num(top_speed),
        "load": {"metric": load_label, **acwr(loads)},
        "anomalies": detect_anomalies(recs), "disclaimer": DISCLAIMER,
        "availability": {"sessions_last_28d": sum(1 for s in sessions if s.date and (sessions[-1].date - s.date).days < 28)},
    }


def tactical_section(db: Session, pid: int) -> dict:
    evs = list(db.scalars(select(Event).where(Event.player_id == pid, Event.x.is_not(None), Event.y.is_not(None))))
    if not evs:
        return {"available": False,
                "reason": "Analyse tactique individuelle indisponible : nécessite des données d'événements localisés "
                          "(x, y) ou de tracking/vidéo. Les statistiques agrégées ne décrivent pas le positionnement."}
    xs = np.array([e.x for e in evs])
    ys = np.array([e.y for e in evs])
    H, _, _ = np.histogram2d(xs, ys, bins=[12, 8], range=[[0, 100], [0, 100]])
    thirds = {"Tiers défensif": float(((xs < 33.3)).mean()), "Tiers médian": float(((xs >= 33.3) & (xs < 66.6)).mean()),
              "Tiers offensif": float((xs >= 66.6).mean())}
    lanes = {"Couloir gauche": float((ys < 33.3).mean()), "Axe": float(((ys >= 33.3) & (ys < 66.6)).mean()),
             "Couloir droit": float((ys >= 66.6).mean())}
    types = pd.Series([e.event_type for e in evs]).value_counts().to_dict()
    return {"available": True, "events": len(evs), "heatmap": H.T.tolist(), "heatmap_bins": [12, 8],
            "thirds": {k: round(v * 100, 1) for k, v in thirds.items()},
            "lanes": {k: round(v * 100, 1) for k, v in lanes.items()},
            "action_types": {k: int(v) for k, v in types.items()},
            "avg_position": {"x": round(float(xs.mean()), 1), "y": round(float(ys.mean()), 1)},
            "claims": [claim("calculated", f"Position moyenne des actions : x={xs.mean():.0f}, y={ys.mean():.0f} (repère 0-100, attaque vers la droite)")]}


ARCHETYPES = {
    "FW": [({"npxg_p90", "touches_in_box_p90"}, "Finisseur de surface"),
           ({"xa_p90", "dribbles_completed_p90"}, "Attaquant créateur et percutant"),
           ({"pressures_p90", "progressive_carries_p90"}, "Attaquant de mouvement, actif sans ballon")],
    "MF": [({"progressive_passes_p90", "pass_accuracy"}, "Relayeur progressif / organisateur"),
           ({"interceptions_p90", "tackles_won_p90"}, "Milieu récupérateur"),
           ({"xa_p90", "key_passes_p90"}, "Milieu créateur")],
    "DF": [({"aerial_win_rate", "duel_win_rate"}, "Défenseur dominant dans les duels"),
           ({"progressive_passes_p90", "pass_accuracy"}, "Défenseur relanceur"),
           ({"interceptions_p90", "recoveries_p90"}, "Défenseur d'anticipation")],
}


def player_analysis(db: Session, pid: int, season: str | None = None, min_minutes: float = 450) -> dict:
    player = db.get(Player, pid)
    if player is None:
        raise KeyError("Joueur inconnu")
    season = season or _player_latest_season(db, pid)
    profiles = build_profiles(db, season)
    if profiles.empty or pid not in profiles.index:
        raise ValueError("Aucune statistique importée pour ce joueur sur cette saison")
    row = profiles.loc[pid]
    group = row["group"]
    pool = comparison_pool(profiles, group, min_minutes)
    minutes = float(row["minutes"]) if not pd.isna(row["minutes"]) else 0.0
    club = db.get(Club, player.club_id) if player.club_id else None

    all_keys = [f"{k}_p90" for k in COUNT_KEYS] + list(DERIVED_RATIOS)
    table = metric_table(row, pool, all_keys)
    by_key = {m["key"]: m for m in table}
    radar_keys = POSITION_PROFILE_METRICS.get(group or "MF", [])
    radar = [by_key[k] for k in radar_keys if k in by_key]

    def section(cat: str) -> list[dict]:
        keys = [s.key for s in PLAYER_STATS if s.category == cat]
        return [m for m in table if m["key"].removesuffix("_p90") in keys]

    totals = {k: _num(row.get(k)) for k in ["minutes", "starts", "appearances", *COUNT_KEYS] if _num(row.get(k)) is not None}
    offense_claims = []
    g_, npxg_, pkg_, xg_ = (_num(row.get(k)) for k in ("goals", "npxg", "penalty_goals", "xg"))
    finishing = None
    if g_ is not None and npxg_ is not None and pkg_ is not None:
        finishing = (g_ - pkg_, npxg_, "Buts hors penalty − npxG")
    elif g_ is not None and xg_ is not None:
        finishing = (g_, xg_, "Buts − xG")
    if finishing:
        goals, base_xg, lbl = finishing
        diff = goals - base_xg
        offense_claims.append(claim("calculated", f"{lbl} = {diff:+.2f} ({goals:.0f} buts pour {base_xg:.2f} xG)"))
        if minutes >= 900 and abs(diff) >= 3:
            offense_claims.append(claim("interpretation", "Écart buts/xG marqué : " + (
                "sur-performance de finition, historiquement souvent partiellement non durable" if diff > 0
                else "sous-performance de finition, une régression vers l'xG est statistiquement attendue")))
    if not pd.isna(row.get("goals")) and not pd.isna(row.get("assists")):
        offense_claims.append(claim("observed", f"Contributions directes : {row['goals']:.0f} buts + {row['assists']:.0f} passes décisives "
                                    f"en {minutes:.0f} min"))

    strengths = [m for m in table if m["percentile"] is not None and m["percentile"] >= 80 and m["pool_n"] >= 5]
    weaknesses = [m for m in table if m["percentile"] is not None and m["percentile"] <= 20 and m["pool_n"] >= 5]
    strengths.sort(key=lambda m: -m["percentile"])
    weaknesses.sort(key=lambda m: m["percentile"])
    radar_weak = [m for m in weaknesses if m["key"] in radar_keys]
    progression = [claim("interpretation", f"Axe de progression prioritaire pour un profil {POSITION_GROUP_LABELS.get(group, '')} : "
                         f"{m['label']} (percentile {m['percentile']:.0f})") for m in radar_weak[:3]]

    archetype = None
    pct = {m["key"]: m["percentile"] for m in radar if m["percentile"] is not None}
    for keys, label in ARCHETYPES.get(group, []):
        if all(pct.get(k, 0) >= 65 for k in keys):
            archetype = label
            break
    scouting = []
    if archetype:
        scouting.append(claim("interpretation", f"Profil de jeu dominant : {archetype}"))
    if radar:
        mean_pct = np.mean([m["percentile"] for m in radar if m["percentile"] is not None] or [np.nan])
        if not np.isnan(mean_pct):
            scouting.append(claim("calculated", f"Percentile moyen sur le profil de poste : {mean_pct:.0f} "
                                  f"(n={len(pool)} {POSITION_GROUP_LABELS.get(group, 'joueurs')}s ≥ {min_minutes:.0f} min)"))
            age = row.get("age")
            if age and not pd.isna(age) and age <= 23 and mean_pct >= 60 and minutes >= 900:
                scouting.append(claim("hypothesis", f"Joueur de {age:.0f} ans déjà au-dessus de la médiane de son poste : "
                                      "marge de progression plausible, à confirmer sur plusieurs saisons"))
            else:
                scouting.append(claim("hypothesis", "Potentiel non estimé : l'historique multi-saisons et l'âge ne permettent "
                                      "pas une projection fiable"))

    sources = source_tiers(db, row.get("source_file_ids", []))
    expected = len(radar_keys) or 1
    conf = confidence_index(completeness=len(radar) / expected, sample=sample_score_minutes(minutes),
                            consistency=_consistency(db, row.get("source_file_ids", [])),
                            comparability=min(1.0, len(pool) / 30), method=0.8 if row["basis"] == "match" else 0.65,
                            sources=sources)
    limits = ["Les statistiques agrégées ne mesurent ni l'intelligence de déplacement ni l'orientation du corps : "
              "ces dimensions nécessitent la vidéo.",
              f"Comparaison limitée à la saison {season} et aux {POSITION_GROUP_LABELS.get(group, 'joueurs')}s "
              f"ayant au moins {min_minutes:.0f} minutes (n={len(pool)}).",
              "Les percentiles ne tiennent pas compte du niveau du championnat lorsque plusieurs ligues sont mélangées."]
    if group is None:
        limits.append("Poste non renseigné : comparaison faite sur tous les joueurs, moins pertinente.")

    return {
        "type": "player", "season": season, "generated_at": pd.Timestamp.utcnow().isoformat(),
        "identity": {"id": player.id, "name": player.name, "short_name": player.short_name, "age": row.get("age") if not pd.isna(row.get("age")) else None,
                     "nationality": player.nationality, "club_id": player.club_id, "club": club.name if club else None,
                     "league": club.league if club else None, "position": player.position,
                     "position_group": group, "position_group_label": POSITION_GROUP_LABELS.get(group),
                     "secondary_positions": player.secondary_positions, "foot": player.foot, "height_cm": player.height_cm,
                     "weight_kg": player.weight_kg, "shirt_number": player.shirt_number, "photo_url": player.photo_url, "photo_credit": player.photo_credit, "photo_page": player.photo_page,
                     "photo_checked": player.photo_checked, "wikidata_id": player.wikidata_id,
                     "birth_date": player.birth_date.isoformat() if player.birth_date else None,
                     "club_history": player.club_history or [], "competition": next(iter(Counter(   # the competition he plays most (league over cups)
                         c for c in db.scalars(select(PlayerStat.competition).where(PlayerStat.player_id == pid)) if c
                     ).most_common(1)), (None,))[0],
                     "minutes": _num(minutes), "starts": totals.get("starts"), "appearances": totals.get("appearances"),
                     "sub_appearances": (totals["appearances"] - totals["starts"]) if "appearances" in totals and "starts" in totals else None,
                     "data_basis": "match par match" if row["basis"] == "match" else "totaux de saison"},
        "totals": totals,
        "statistical_profile": table,
        "offense": {"metrics": section("offense") + section("passing") + section("possession"), "claims": offense_claims},
        "defense": {"metrics": section("defense"), "claims": []},
        "technical": {"metrics": [by_key[k] for k in ("pass_accuracy", "dribble_success", "shot_accuracy", "cross_accuracy",
                                                      "xg_per_shot", "conversion_rate") if k in by_key],
                      "note": "Indicateurs statistiques indirects. Premier contrôle, jeu sous pression et prise de décision "
                              "nécessitent une analyse vidéo ou des données d'événements détaillées."},
        "tactical": tactical_section(db, pid),
        "physical": physical_section(db, pid),
        "evolution": evolution(db, pid, season),
        "comparison": {"radar": radar, "pool_size": int(len(pool)), "min_minutes": min_minutes,
                       "similar_players": similar_players(profiles, pid, group, min_minutes)},
        "strengths": strengths[:6], "weaknesses": weaknesses[:6], "progression": progression,
        "scouting": scouting, "confidence": conf, "limits": limits,
    }


def _player_latest_season(db: Session, pid: int) -> str | None:
    seasons = sorted({s for s in db.scalars(select(PlayerStat.season).where(PlayerStat.player_id == pid)) if s}, reverse=True)
    return seasons[0] if seasons else None


def _consistency(db: Session, file_ids) -> float:
    ids = [int(i) for i in file_ids or []]
    if not ids:
        return 0.7
    errs = rows = 0
    for f in db.scalars(select(ImportedFile).where(ImportedFile.id.in_(ids))):
        rows += (f.meta or {}).get("rows", 0)
        errs += sum(1 for i in (f.issues or []) if i.get("level") == "error")
    return 1 - errs / rows if rows else 0.7


def scout(db: Session, *, position_group_: str | None, age_min: int | None, age_max: int | None,
          league: str | None, min_minutes: float, season: str | None, weights: dict[str, float],
          min_top_speed_kmh: float | None = None, exclude_club_id: int | None = None, limit: int = 15) -> dict:
    """Rank players by weighted percentiles of the chosen metrics within their position group."""
    season = season or default_season(db)
    profiles = build_profiles(db, season)
    if profiles.empty:
        return {"results": [], "notes": ["Aucune donnée statistique"]}
    pool = comparison_pool(profiles, position_group_, min_minutes)
    if league:
        pool = pool[pool["league"].fillna("").str.lower() == league.lower()]
    if age_min is not None:
        pool = pool[pool["age"].fillna(-1) >= age_min]
    if age_max is not None:
        pool = pool[pool["age"].fillna(999) <= age_max]
    if exclude_club_id:
        pool = pool[pool["club_id"] != exclude_club_id]
    ref = comparison_pool(profiles, position_group_, min_minutes)
    speeds = {}
    for s in db.scalars(select(GpsSession).where(GpsSession.player_id.in_(pool.index.tolist()))):
        v = (s.metrics or {}).get("max_speed_kmh")
        if v:
            speeds[s.player_id] = max(speeds.get(s.player_id, 0), v)
    results = []
    for pid, r in pool.iterrows():
        parts, total_w = [], 0.0
        for key, w in weights.items():
            if key not in r or pd.isna(r[key]):
                continue
            p = percentile_of(ref[key], float(r[key]), metric_higher_is_better(key))
            if p is None:
                continue
            parts.append({"key": key, "label": metric_label(key), "value": round(float(r[key]), 3), "percentile": p, "weight": w})
            total_w += w
        if not parts:
            continue
        coverage = total_w / sum(weights.values())
        score = sum(p["percentile"] * p["weight"] for p in parts) / total_w
        top = speeds.get(pid)
        if min_top_speed_kmh and top is not None and top < min_top_speed_kmh:
            continue
        best = sorted(parts, key=lambda p: -p["percentile"])[:2]
        worst = min(parts, key=lambda p: p["percentile"])
        for p in parts:   # share of the final score brought by each criterion
            p["contribution"] = round(p["percentile"] * p["weight"] / total_w, 1)
        minutes = float(r["minutes"] or 0)
        matches = int(r["appearances"]) if "appearances" in r and pd.notna(r["appearances"]) else None
        reliability = ("bonne" if minutes >= 900 and coverage >= 0.8 else "moyenne" if minutes >= 450 and coverage >= 0.5 else "faible")
        results.append({
            "player_id": int(pid), "name": r["name"], "club": r["club"], "league": r["league"], "age": r["age"],
            "position": r["position"], "minutes": int(r["minutes"]), "score": round(score, 1),
            "criteria_coverage": round(coverage * 100), "top_speed_kmh": top,
            "physical_note": None if top is not None else "Pas de donnée GPS : critère physique non vérifié",
            "breakdown": parts, "matches": matches,
            "argument": "Points forts sur les critères : " + ", ".join(f"{b['label']} (p{b['percentile']:.0f})" for b in best),
            "weak_point": f"{worst['label']} (p{worst['percentile']:.0f})" if worst["percentile"] < 50 else None,
            "reliability": reliability,
            "reliability_note": (f"{int(minutes)} min" + (f" sur {matches} match(s)" if matches else "") +
                                 f", {round(coverage * 100)} % des critères mesurés" +
                                 (" : échantillon court, classement fragile" if reliability == "faible" else "")),
        })
    results.sort(key=lambda x: (-x["score"], -x["criteria_coverage"]))
    notes_extra = []
    if not results:
        notes_extra.append(f"Aucun joueur classé : {len(ref)} joueur(s) du poste avec au moins {min_minutes:.0f} minutes, "
                           "alors qu'il en faut au moins 5 pour calculer des centiles. Baissez les minutes minimum "
                           "(par exemple 270 pour un tournoi, soit trois matchs complets).")
    return {"season": season, "pool_size": int(len(pool)), "results": results[:limit],
            "method": "Score = moyenne pondérée des percentiles (par poste, saison, temps de jeu minimum).",
            "notes": [*notes_extra, "Aucune donnée financière ou contractuelle n'est utilisée : le budget n'est pas évalué faute de source fiable.",
                      "Classement indicatif : à compléter par une observation vidéo et en direct."]}


def player_stat_keys() -> list[dict]:
    return [{"key": f"{k}_p90", "label": metric_label(f"{k}_p90")} for k in COUNT_KEYS if PLAYER_BY_KEY[k].countable] + \
        [{"key": k, "label": v[2]} for k, v in DERIVED_RATIOS.items()]
