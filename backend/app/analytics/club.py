"""CLUB INTELLIGENCE: collective analysis engine."""
from __future__ import annotations

from collections import Counter

import numpy as np
import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Club, Event, GpsSession, ImportedFile, Match, Player, TeamMatchStat
from ..stats_registry import (POSITION_GROUP_LABELS, POSITION_PROFILE_METRICS, TEAM_STATS, metric_higher_is_better,
                              metric_label)
from .confidence import claim, confidence_index, sample_score_matches
from .league import league_table, matches_frame, seasons_available, team_rows
from .player import _num, build_profiles, comparison_pool, percentile_of, player_lines

TEAM_COUNT_KEYS = [s.key for s in TEAM_STATS if s.countable]
TEAM_MEAN_KEYS = [s.key for s in TEAM_STATS if not s.countable]
TEAM_HIB = {s.key: s.higher_is_better for s in TEAM_STATS}

DERIVED_TEAM = {
    "points_per_match": ("Points par match", True),
    "gf_per_match": ("Buts marqués / match", True),
    "ga_per_match": ("Buts encaissés / match", False),
    "xgf_per_match": ("xG / match", True),
    "xga_per_match": ("xGA / match", False),
    "xg_diff_per_match": ("Différence xG / match", True),
    "clean_sheet_rate": ("Clean sheets (%)", True),
    "shot_conversion": ("Conversion des tirs", True),
    "sot_rate": ("Tirs cadrés (%)", True),
    "pass_accuracy": ("Précision des passes", True),
    "ppda_calc": ("PPDA calculé", False),
    "duel_win_rate": ("Duels gagnés (%)", True),
    "aerial_win_rate": ("Duels aériens gagnés (%)", True),
    "set_piece_goal_share": ("Part des buts sur CPA", True),
}


def team_label(key: str) -> str:
    if key in DERIVED_TEAM:
        return DERIVED_TEAM[key][0]
    if key.endswith("_pm"):
        return f"{metric_label(key[:-3])} / match"
    return metric_label(key)


def team_hib(key: str) -> bool:
    if key in DERIVED_TEAM:
        return DERIVED_TEAM[key][1]
    return TEAM_HIB.get(key.removesuffix("_pm"), True)


def team_profiles(db: Session, season: str | None) -> pd.DataFrame:
    rows = team_rows(matches_frame(db, season))
    if rows.empty:
        return pd.DataFrame()
    tms = pd.DataFrame([{"match_id": t.match_id, "club_id": t.club_id, "formation": t.formation,
                         "source_file_id": t.source_file_id, **t.stats}
                        for t in db.scalars(select(TeamMatchStat).where(TeamMatchStat.match_id.in_(rows["match_id"].tolist())))])
    names = {c.id: c for c in db.scalars(select(Club))}
    recs = []
    for cid, g in rows.groupby("club_id"):
        n = len(g)
        rec = {"club_id": int(cid), "club": names[cid].name if cid in names else str(cid), "matches": n,
               "points_per_match": g["pts"].mean(), "gf_per_match": g["gf"].mean(), "ga_per_match": g["ga"].mean(),
               "clean_sheet_rate": (g["ga"] == 0).mean() * 100, "wins": int((g.gf > g.ga).sum()),
               "draws": int((g.gf == g.ga).sum()), "losses": int((g.gf < g.ga).sum())}
        xg = g.dropna(subset=["xgf"])
        rec["xgf_per_match"] = xg["xgf"].mean() if len(xg) else np.nan
        xga = g.dropna(subset=["xga"])
        rec["xga_per_match"] = xga["xga"].mean() if len(xga) else np.nan
        rec["xg_diff_per_match"] = rec["xgf_per_match"] - rec["xga_per_match"]
        t = tms[tms["club_id"] == cid] if not tms.empty else pd.DataFrame()
        rec["team_stat_matches"] = len(t)
        for k in TEAM_COUNT_KEYS:
            rec[f"{k}_pm"] = t[k].mean() if k in t and t[k].notna().any() else np.nan
            rec[f"{k}_sum"] = t[k].sum(min_count=1) if k in t else np.nan
        for k in TEAM_MEAN_KEYS:
            rec[k] = t[k].mean() if k in t and t[k].notna().any() else np.nan

        def ratio(a, b):
            return rec[f"{a}_sum"] / rec[f"{b}_sum"] if rec.get(f"{b}_sum") and not np.isnan(rec[f"{b}_sum"]) and rec[f"{b}_sum"] > 0 and not np.isnan(rec[f"{a}_sum"]) else np.nan

        # goals / shots on the same matches only (shots are often known for a few matches, goals for all)
        shot_mids = set(t.loc[t["shots_for"].notna(), "match_id"]) if not t.empty and "shots_for" in t else set()
        shots = t.loc[t["match_id"].isin(shot_mids), "shots_for"].sum() if shot_mids else 0
        rec["shot_conversion"] = g.loc[g["match_id"].isin(shot_mids), "gf"].sum() / shots if shots else np.nan
        rec["sot_rate"] = ratio("sot_for", "shots_for") * 100
        rec["pass_accuracy"] = ratio("passes_completed", "passes_attempted") * 100
        rec["ppda_calc"] = ratio("opp_passes", "def_actions")
        rec["duel_win_rate"] = ratio("duels_won", "duels") * 100
        rec["aerial_win_rate"] = ratio("aerials_won", "aerials") * 100
        rec["set_piece_goal_share"] = (rec["set_piece_goals_sum"] / g["gf"].sum() * 100) if g["gf"].sum() > 0 and not np.isnan(rec.get("set_piece_goals_sum", np.nan)) else np.nan
        rec["formations"] = dict(Counter(f for f in t.get("formation", pd.Series(dtype=str)).dropna())) if not t.empty else {}
        rec["source_file_ids"] = [int(x) for x in t["source_file_id"].dropna().unique()] if not t.empty else []
        recs.append(rec)
    return pd.DataFrame(recs).set_index("club_id")


def _metrics(row: pd.Series, profiles: pd.DataFrame, keys: list[str]) -> list[dict]:
    out = []
    for k in keys:
        if k not in row or pd.isna(row[k]):
            continue
        out.append({"key": k, "label": team_label(k), "value": round(float(row[k]), 3),
                    "percentile": percentile_of(profiles[k], float(row[k]), team_hib(k)),
                    "league_mean": _num(profiles[k].mean()), "pool_n": int(profiles[k].notna().sum()),
                    "higher_is_better": team_hib(k)})
    return out


OFFENSE_KEYS = ["gf_per_match", "xgf_per_match", "shots_for_pm", "sot_for_pm", "sot_rate", "shot_conversion",
                "big_chances_pm", "possession", "pass_accuracy", "progressive_passes_pm", "progressive_carries_pm",
                "key_passes_pm", "final_third_entries_pm", "box_entries_pm", "crosses_pm", "counter_attacks_pm",
                "set_piece_goals_pm", "set_piece_goal_share"]
DEFENSE_KEYS = ["ga_per_match", "xga_per_match", "clean_sheet_rate", "shots_against_pm", "tackles_pm", "interceptions_pm",
                "recoveries_pm", "duel_win_rate", "aerial_win_rate", "ppda_calc", "ppda", "errors_pm",
                "set_piece_goals_against_pm"]


def club_analysis(db: Session, club_id: int, season: str | None = None) -> dict:
    club = db.get(Club, club_id)
    if club is None:
        raise KeyError("Club inconnu")
    season = season or next((s for s in seasons_available(db) if _club_has_season(db, club_id, s)), None)
    profiles = team_profiles(db, season)
    if profiles.empty or club_id not in profiles.index:
        raise ValueError("Aucun résultat de match importé pour ce club sur cette saison")
    row = profiles.loc[club_id]
    # the table only counts the club's league (its most frequent competition), never cup matches
    comps = matches_frame(db, season)
    comps = comps[(comps["home"] == club_id) | (comps["away"] == club_id)]["competition"].dropna()
    table_comp = comps.mode().iloc[0] if len(comps) else None
    table = league_table(db, season, table_comp)
    rank = next((t for t in table if t["club_id"] == club_id), None)
    rows = team_rows(matches_frame(db, season))
    mine = rows[rows["club_id"] == club_id].copy()
    names = {c.id: c.name for c in db.scalars(select(Club))}

    def record(g):
        return {"played": int(len(g)), "won": int((g.gf > g.ga).sum()), "drawn": int((g.gf == g.ga).sum()),
                "lost": int((g.gf < g.ga).sum()), "gf": int(g.gf.sum()), "ga": int(g.ga.sum()), "points": int(g.pts.sum())}

    history = []
    for s in seasons_available(db):
        t = league_table(db, s)
        r = next((x for x in t if x["club_id"] == club_id), None)
        if r:
            history.append({"season": s, "rank": r["rank"], "points": r["pts"], "played": r["played"], "gd": r["gd"]})

    offense = _metrics(row, profiles, OFFENSE_KEYS)
    defense = _metrics(row, profiles, DEFENSE_KEYS)
    off_claims, def_claims = [], []
    if not pd.isna(row["xgf_per_match"]):
        diff = row["gf_per_match"] - row["xgf_per_match"]
        off_claims.append(claim("calculated", f"Buts/match − xG/match = {diff:+.2f} sur {int(row['matches'])} matchs"))
        if abs(diff) > 0.3 and row["matches"] >= 10:
            off_claims.append(claim("interpretation", "Efficacité offensive " + ("supérieure" if diff > 0 else "inférieure") +
                                    " à la qualité des occasions créées : écart susceptible de se réduire."))
    if not pd.isna(row["xga_per_match"]):
        diff = row["ga_per_match"] - row["xga_per_match"]
        def_claims.append(claim("calculated", f"Buts encaissés/match − xGA/match = {diff:+.2f}"))
    if not pd.isna(row.get("ppda_calc", np.nan)):
        def_claims.append(claim("calculated", f"PPDA = passes adverses / actions défensives = {row['ppda_calc']:.1f} "
                                "(plus il est bas, plus le pressing est intense)"))

    # --- tactical
    formations = row.get("formations") or {}
    tactical = {
        "formations": [{"formation": f, "matches": n} for f, n in sorted(formations.items(), key=lambda x: -x[1])],
        "claims": [], "pass_network": pass_network(db, club_id, season),
        "unavailable": ["Hauteur du bloc, rotations positionnelles, relations entre les lignes et espaces exploités : "
                        "nécessitent des données de tracking ou l'analyse vidéo (module Video Intelligence)."],
    }
    if formations:
        main = max(formations, key=formations.get)
        tactical["claims"].append(claim("observed", f"Système principal déclaré dans les données : {main} "
                                        f"({formations[main]}/{sum(formations.values())} matchs renseignés)"))
    poss = row.get("possession")
    if not pd.isna(poss):
        style = "possession" if poss >= 55 else "transition / bloc" if poss <= 45 else "équilibré"
        tactical["claims"].append(claim("interpretation", f"Possession moyenne {poss:.1f} % : profil de jeu orienté {style}"))

    squad = squad_analysis(db, club_id, season)
    physical = collective_physical(db, club_id)

    # --- comparison
    top3 = [t["club_id"] for t in table[:3] if t["club_id"] != club_id]
    comp_keys = ["points_per_match", "gf_per_match", "ga_per_match", "xgf_per_match", "xga_per_match", "possession", "ppda_calc"]
    comparison = []
    for k in comp_keys:
        if k not in profiles or pd.isna(row.get(k, np.nan)):
            continue
        comparison.append({"key": k, "label": team_label(k), "club": _num(row[k]), "league_mean": _num(profiles[k].mean()),
                           "top3_mean": _num(profiles.loc[[c for c in top3 if c in profiles.index], k].mean()) if top3 else None,
                           "percentile": percentile_of(profiles[k], float(row[k]), team_hib(k))})
    all_metrics = offense + defense
    strengths = sorted([m for m in all_metrics if m["percentile"] is not None and m["percentile"] >= 75], key=lambda m: -m["percentile"])
    weaknesses = sorted([m for m in all_metrics if m["percentile"] is not None and m["percentile"] <= 25], key=lambda m: m["percentile"])

    # --- trends (rolling form)
    mine["xgd"] = mine["xgf"] - mine["xga"]
    mine["pts_roll5"] = mine["pts"].rolling(5, min_periods=3).mean()
    mine["xgd_roll5"] = mine["xgd"].rolling(5, min_periods=3).mean()
    mids = [int(m) for m in mine["match_id"].tolist()]
    stage_of = {m.id: m.stage for m in db.scalars(select(Match).where(Match.id.in_(mids)))}
    my_stats = {t.match_id: (t.stats or {}) for t in db.scalars(select(TeamMatchStat).where(TeamMatchStat.match_id.in_(mids),
                                                                                         TeamMatchStat.club_id == club_id))}
    with_events = set(db.scalars(select(Event.match_id).where(Event.match_id.in_(mids), Event.club_id == club_id).distinct()))
    trend_rows = [{"match_id": int(r.match_id), "date": r.date.isoformat(), "stage": stage_of.get(int(r.match_id)),
                   "opponent": names.get(r.opp_id), "venue": r.venue, "gf": int(r.gf),
                   "ga": int(r.ga), "xgf": _num(r.xgf), "xga": _num(r.xga), "points": int(r.pts),
                   "possession": _num(my_stats.get(int(r.match_id), {}).get("possession")),
                   "shots": _num(my_stats.get(int(r.match_id), {}).get("shots_for")),
                   "has_events": int(r.match_id) in with_events,
                   "points_roll5": _num(r.pts_roll5), "xgd_roll5": _num(r.xgd_roll5)} for r in mine.itertuples()]
    trend_claims = []
    if len(mine) >= 10:
        last5 = mine.tail(5)["pts"].mean()
        trend_claims.append(claim("calculated", f"Forme récente : {last5:.2f} pt/match sur les 5 derniers matchs "
                                  f"vs {mine['pts'].mean():.2f} sur la saison"))

    recos = []
    for w in weaknesses[:3]:
        recos.append(claim("interpretation", f"Point de vigilance : {w['label']} (percentile {w['percentile']:.0f} dans le championnat)"))
    for g in squad.get("thin_positions", []):
        recos.append(claim("interpretation", f"Profondeur limitée au poste {POSITION_GROUP_LABELS.get(g, g)} : "
                           "piste de recrutement à étudier (module Scouting)"))
    for g in squad.get("underperforming_positions", []):
        recos.append(claim("interpretation", f"Ligne {POSITION_GROUP_LABELS.get(g, g)} sous la médiane du championnat sur ses indicateurs de poste"))

    files = list(row.get("source_file_ids") or [])
    sources = [f.source_reliability for f in db.scalars(select(ImportedFile).where(ImportedFile.id.in_(files)))] if files else ["unknown"]
    expected = len(OFFENSE_KEYS) + len(DEFENSE_KEYS)
    conf = confidence_index(completeness=(len(offense) + len(defense)) / expected,
                            sample=sample_score_matches(int(row["matches"])),
                            consistency=1.0 if row["team_stat_matches"] else 0.7,
                            comparability=min(1.0, (len(profiles) - 1) / 15), method=0.8, sources=sources)
    return {
        "type": "club", "season": season, "generated_at": pd.Timestamp.utcnow().isoformat(),
        "identity": {"id": club.id, "name": club.name, "country": club.country, "league": club.league, "coach": club.coach,
                     "rank": rank["rank"] if rank else None, "teams_in_table": len(table), "points": rank["pts"] if rank else None,
                     "table_competition": table_comp, "table_played": rank["played"] if rank else None,
                     # teams with unequal match counts = only part of the league is imported: not the official table
                     "table_partial": len({t["played"] for t in table}) > 1,
                     "record": record(mine), "home": record(mine[mine.venue == "home"]),
                     "away": record(mine[mine.venue == "away"]), "squad_size": squad.get("squad_size"),
                     "history": history},
        "league_table": table,
        "summary": _metrics(row, profiles, ["points_per_match", "gf_per_match", "ga_per_match", "xg_diff_per_match"]),
        "offense": {"metrics": offense, "claims": off_claims},
        "defense": {"metrics": defense, "claims": def_claims},
        "tactical": tactical, "squad": squad, "physical": physical,
        "comparison": {"metrics": comparison, "league_size": int(len(profiles))},
        "strengths": strengths[:6], "weaknesses": weaknesses[:6],
        "trends": {"matches": trend_rows, "claims": trend_claims},
        "recommendations": recos, "confidence": conf,
        "limits": ["Classement et percentiles calculés uniquement à partir des matchs importés.",
                   "Les dimensions tactiques fines (bloc, rotations) ne sont pas déductibles des statistiques agrégées.",
                   "Le PPDA calculé dépend de la définition de zone utilisée par la source."],
    }


def _club_has_season(db: Session, club_id: int, season: str) -> bool:
    rows = team_rows(matches_frame(db, season))
    return not rows.empty and (rows["club_id"] == club_id).any()


def squad_analysis(db: Session, club_id: int, season: str | None) -> dict:
    profiles = build_profiles(db, season)
    if profiles.empty:
        return {"players": [], "squad_size": 0}
    squad = profiles[profiles["club_id"] == club_id]
    if squad.empty:
        return {"players": [], "squad_size": 0, "note": "Aucune statistique individuelle importée pour ce club"}
    n_matches = len(team_rows(matches_frame(db, season)).query("club_id == @club_id"))
    total_minutes = max(n_matches * 90, 1)
    lines = player_lines(db, season)
    players = []
    for pid, r in squad.iterrows():
        pool = comparison_pool(profiles, r["group"], 450)
        keys = POSITION_PROFILE_METRICS.get(r["group"] or "MF", [])
        pcts = [percentile_of(pool[k], float(r[k]), metric_higher_is_better(k))
                for k in keys if k in r and not pd.isna(r[k])]
        pcts = [p for p in pcts if p is not None]
        share = (r["minutes"] / total_minutes * 100) if not pd.isna(r["minutes"]) else 0
        delta = _half_season_delta(lines[lines["player_id"] == pid])
        xgxa = [v for v in (r.get("xg_p90"), r.get("xa_p90")) if v is not None and not pd.isna(v)]
        players.append({"player_id": int(pid), "name": r["name"], "position": r["position"], "group": r["group"],
                        "age": None if pd.isna(r["age"]) else r["age"], "minutes": _num(r["minutes"]),
                        "minutes_share": round(share, 1),
                        "goals": _num(r.get("goals")), "assists": _num(r.get("assists")),
                        "xg_xa_p90": _num(sum(xgxa)) if xgxa else None,
                        "profile_percentile": round(float(np.mean(pcts)), 1) if pcts else None,
                        "second_half_delta_xg_xa_p90": delta})
    players.sort(key=lambda p: -(p["minutes"] or 0))
    key_players = [p for p in players if p["minutes_share"] >= 70 and (p["profile_percentile"] or 0) >= 50]
    top = sorted([p for p in players if p["profile_percentile"] is not None and p["minutes_share"] >= 30],
                 key=lambda p: -p["profile_percentile"])[:5]
    progressing = [p for p in players if p["second_half_delta_xg_xa_p90"] is not None and p["second_half_delta_xg_xa_p90"] >= 0.1]
    struggling = [p for p in players if p["profile_percentile"] is not None and p["profile_percentile"] < 30 and p["minutes_share"] >= 30]
    declining = [p for p in players if p["second_half_delta_xg_xa_p90"] is not None and p["second_half_delta_xg_xa_p90"] <= -0.1]
    depth = {}
    for g in ("GK", "DF", "MF", "FW"):
        regulars = [p for p in players if p["group"] == g and p["minutes_share"] >= 15]
        depth[g] = {"players": len([p for p in players if p["group"] == g]), "regulars": len(regulars),
                    "avg_percentile": _num(np.mean([p["profile_percentile"] for p in regulars if p["profile_percentile"] is not None]))
                    if any(p["profile_percentile"] is not None for p in regulars) else None}
    need = {"GK": 1, "DF": 5, "MF": 4, "FW": 3}
    return {
        "squad_size": len(players), "players": players,
        "key_players": [p["player_id"] for p in key_players], "top_performers": [p["player_id"] for p in top],
        "progressing": [p["player_id"] for p in progressing], "struggling": [p["player_id"] for p in struggling],
        "declining": [p["player_id"] for p in declining],
        "depth": depth,
        "thin_positions": [g for g, d in depth.items() if d["regulars"] < need[g]],
        "underperforming_positions": [g for g, d in depth.items() if d["avg_percentile"] is not None and d["avg_percentile"] < 40],
        "method": "Indispensable = ≥ 70 % du temps de jeu et percentile de profil ≥ 50. Progression = xG+xA/90 de la "
                  "2e moitié de saison ≥ 1re moitié + 0,1 (en baisse : ≤ −0,1). En difficulté = percentile de profil < 30 avec ≥ 30 % du temps de jeu. Titulaire régulier = ≥ 15 % du temps de jeu.",
    }


def _half_season_delta(lines: pd.DataFrame):
    m = lines[lines["granularity"] == "match"].sort_values("date") if not lines.empty else lines
    if len(m) < 6 or "minutes" not in m:
        return None
    half = len(m) // 2
    a, b = m.iloc[:half], m.iloc[half:]
    if a["minutes"].sum() < 270 or b["minutes"].sum() < 270:
        return None

    def rate(x):
        c = x[[k for k in ("xg", "xa") if k in x]].sum(axis=1, min_count=1).sum(min_count=1)
        return c / x["minutes"].sum() * 90 if not pd.isna(c) else np.nan

    d = rate(b) - rate(a)
    return None if pd.isna(d) else round(float(d), 3)


def collective_physical(db: Session, club_id: int) -> dict:
    sessions = list(db.scalars(select(GpsSession).where(GpsSession.club_id == club_id)))
    if not sessions:
        return {"available": False, "reason": "Aucune donnée GPS importée pour l'effectif"}
    players = {p.id: p for p in db.scalars(select(Player).where(Player.club_id == club_id))}
    from ..stats_registry import position_group
    keys = ["total_distance_m", "distance_per_min", "hsr_distance_m", "sprint_distance_m", "max_speed_kmh", "sprints",
            "accelerations", "decelerations", "player_load"]
    rows = []
    for s in sessions:
        p = players.get(s.player_id)
        rows.append({"player_id": s.player_id, "player": p.name if p else None, "group": position_group(p.position) if p else None,
                     "type": s.session_type, "date": s.date, "duration_min": (s.metrics or {}).get("duration_min"),
                     **{k: (s.metrics or {}).get(k) for k in keys}})
    df = pd.DataFrame(rows)
    for k in keys:
        df[k] = pd.to_numeric(df[k], errors="coerce")

    def agg(g):
        return {k: _num(g[k].mean()) for k in keys if g[k].notna().any()} | {"sessions": int(len(g))}

    match = df[df["type"] == "match"]
    by_group = {POSITION_GROUP_LABELS.get(g, g): agg(x) for g, x in match.groupby("group")} if not match.empty else {}
    starters = match[pd.to_numeric(match["duration_min"], errors="coerce") >= 60]
    subs = match[pd.to_numeric(match["duration_min"], errors="coerce") < 60]
    by_player = df.groupby("player").apply(agg).to_dict() if df["player"].notna().any() else {}
    per_match = []
    for d, g in match.groupby("date"):
        per_match.append({"date": d.isoformat() if d else None, "players": int(len(g)),
                          "total_distance_m": _num(g["total_distance_m"].sum(min_count=1)),
                          "hsr_distance_m": _num(g["hsr_distance_m"].sum(min_count=1)),
                          "sprints": _num(g["sprints"].sum(min_count=1))})
    return {"available": True, "sessions": len(sessions), "by_type": {t: agg(g) for t, g in df.groupby("type")},
            "match_by_position": by_group, "starters": agg(starters) if len(starters) else None,
            "substitutes": agg(subs) if len(subs) else None, "by_player": by_player, "per_match": per_match,
            "note": "Titulaire/remplaçant déduit de la durée d'enregistrement (≥ 60 min) : HYPOTHÈSE à confirmer "
                    "avec les feuilles de match."}


def pass_network(db: Session, club_id: int, season: str | None) -> dict:
    evs = list(db.scalars(select(Event).where(Event.club_id == club_id, Event.event_type == "pass",
                                                 Event.recipient_id.is_not(None))))
    if len(evs) < 30:
        return {"available": False, "reason": "Réseau de passes indisponible : nécessite des événements de passe avec "
                                              "passeur et receveur (≥ 30 passes)."}
    names = {p.id: p.name for p in db.scalars(select(Player).where(Player.club_id == club_id))}
    pos: dict[int, list] = {}
    edges = Counter()
    for e in evs:
        if e.outcome and str(e.outcome).lower() in {"fail", "failed", "incomplete", "0", "false", "rate"}:
            continue
        edges[(e.player_id, e.recipient_id)] += 1
        if e.x is not None:
            pos.setdefault(e.player_id, []).append((e.x, e.y))
    nodes = [{"player_id": pid, "name": names.get(pid, str(pid)), "x": round(float(np.mean([p[0] for p in pts])), 1),
              "y": round(float(np.mean([p[1] for p in pts])), 1), "passes": len(pts)} for pid, pts in pos.items()]
    return {"available": True, "nodes": nodes,
            "edges": [{"from": a, "to": b, "count": c} for (a, b), c in edges.most_common() if c >= 3],
            "method": "Position moyenne des passes réussies de chaque joueur ; liaisons ≥ 3 passes."}
