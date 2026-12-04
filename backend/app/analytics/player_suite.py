"""Player comparison, tactical-fit scouting and the written player report.

The report is produced by a deterministic writer (always available): every sentence is built from
a computed value and carries its evidence. An optional LLM rewrite (Claude) can turn these facts
into analyst prose; it only receives the facts, and any number it writes that is not in the facts
is flagged.
"""
from __future__ import annotations

import json
import os
import re

import numpy as np
import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Club, Player, VideoTag
from ..stats_registry import POSITION_GROUP_LABELS
from .confidence import claim
from .events_engine import Filters, heatmaps, load_events
from .match_center import season_rating
from .player import _num, player_analysis
from .ratings import ROLE_COMPETENCES, ROLE_LABELS, enriched_profiles, rate_player, ratings, regularity, progression

COMPARE_P90 = ["goals_p90", "assists_p90", "xg_p90", "xa_p90", "shots_p90", "key_passes_p90", "progressive_passes_p90",
               "progressive_carries_p90", "dribbles_completed_p90", "tackles_won_p90", "interceptions_p90",
               "recoveries_p90", "pass_accuracy", "duel_win_rate", "aerial_win_rate"]
GPS_KEYS = ["gps_distance_per_min", "gps_hsr_per_match", "gps_top_speed", "gps_sprints_per_match"]


# ------------------------------------------------------------------ comparison
def compare(db: Session, ids: list[int], season: str | None, min_minutes: float = 450) -> dict:
    from .player import default_season
    season = season or default_season(db)
    prof = enriched_profiles(db, season)
    players, warnings = [], []
    for pid in ids:
        if pid not in prof.index:
            warnings.append(f"Joueur {pid} : aucune statistique sur la saison {season}.")
            continue
        r = prof.loc[pid]
        rt = rate_player(prof, pid, min_minutes)
        evs = load_events(db, Filters(season=season), player_id=pid)
        role = rt.get("role")
        players.append({
            "player_id": pid, "name": r["name"], "club": r["club"], "league": r["league"], "age": _num(r["age"]),
            "position": r["position"], "role": role, "role_label": ROLE_LABELS.get(role), "minutes": _num(r["minutes"]),
            "matches": _num(r.get("appearances")),
            "totals": {k: _num(r.get(k)) for k in ("goals", "assists", "xg", "xa", "shots", "key_passes", "tackles_won", "interceptions")},
            "per90": {k: _num(r.get(k)) for k in COMPARE_P90},
            "rating": {"overall": rt.get("overall"), "coverage": rt.get("coverage"),
                       "match": season_rating(db, pid, season).get("rating"),
                       "competences": {c["competence"]: c["score"] for c in rt.get("competences", [])}},
            "physical": {k: _num(r.get(k)) for k in GPS_KEYS},
            "heatmap": heatmaps(evs)["layers"]["activity"]["grid"] if evs else None,
            "regularity": regularity(db, pid, season, role)["index"] if role else None,
            "progression": progression(db, pid, season, role).get("index") if role else None,
            "small_sample": (r["minutes"] or 0) < 900,
        })
    roles = {p["role"] for p in players}
    leagues = {p["league"] for p in players}
    if len(roles) > 1:
        warnings.append("Postes différents : les profils au poste (centiles) sont calculés dans le référentiel de chaque poste ; comparer les "
                        "compétences communes uniquement.")
    if len(leagues) > 1:
        warnings.append("Championnats différents : les percentiles ne corrigent pas le niveau de compétition.")
    for p in players:
        if p["small_sample"]:
            warnings.append(f"{p['name']} : moins de 900 minutes, échantillon fragile.")
    common = sorted(set.intersection(*[set(k for k, v in p["rating"]["competences"].items() if v is not None) for p in players])) if players else []
    return {"season": season, "players": players, "common_competences": common, "warnings": warnings,
            "labels": {k: k for k in COMPARE_P90}, "readable": len(players) <= 4}


# ------------------------------------------------------------------ scouting
def similar_to_reference(db: Session, ref_id: int, season: str | None, min_minutes: float = 600, k: int = 15,
                         age_max: int | None = None) -> dict:
    from .player import default_season
    season = season or default_season(db)
    prof = enriched_profiles(db, season)
    if ref_id not in prof.index:
        return {"results": [], "reason": "Joueur de référence sans données."}
    role = prof.loc[ref_id, "role"]
    feats = [m for comp in ROLE_COMPETENCES.get(role, {}).values() for m in comp[0]
             if m in prof and not pd.isna(prof.loc[ref_id, m])]
    feats = list(dict.fromkeys(feats))
    pool = prof[(prof["minutes"].fillna(0) >= min_minutes) & (prof["group"] == prof.loc[ref_id, "group"])]
    if age_max:
        pool = pool[pool["age"].fillna(99) <= age_max]
    X = pd.concat([pool, prof.loc[[ref_id]]])[feats].astype(float)
    X = X[~X.index.duplicated()]
    Z = ((X - X.mean()) / X.std(ddof=0).replace(0, np.nan)).fillna(0)
    t = Z.loc[ref_id].to_numpy()
    out = []
    for pid, v in Z.iterrows():
        if pid == ref_id:
            continue
        d = float(np.linalg.norm(v.to_numpy() - t))
        out.append({"player_id": int(pid), "name": prof.loc[pid, "name"], "club": prof.loc[pid, "club"],
                    "age": _num(prof.loc[pid, "age"]), "minutes": _num(prof.loc[pid, "minutes"]),
                    "similarity": round(100 / (1 + d / max(1, len(feats)) * 3), 1)})
    out.sort(key=lambda x: -x["similarity"])
    return {"reference": prof.loc[ref_id, "name"], "features": feats, "results": out[:k],
            "method": "Distance euclidienne sur les indicateurs du rôle standardisés (z-scores) ; similarité = 100 / (1 + 3·d/n)."}


def tactical_fit(db: Session, club_id: int, role: str, priorities: dict[str, float], season: str | None,
                 min_minutes: float = 600, age_max: int | None = None, limit: int = 15) -> dict:
    """Fit between candidates and a club need: weighted competence scores of the requested role,
    compared with the club's current players in that role (the gap to fill)."""
    from .player import default_season
    season = season or default_season(db)
    prof = enriched_profiles(db, season)
    if role not in ROLE_COMPETENCES:
        return {"results": [], "reason": "Rôle inconnu"}
    comps = {c: w for c, w in priorities.items() if c in ROLE_COMPETENCES[role] and w > 0} or \
        {c: 1.0 for c in ROLE_COMPETENCES[role]}
    current = []
    for pid in prof.index[(prof["club_id"] == club_id) & (prof["role"] == role)]:
        r = rate_player(prof, pid, min_minutes)
        if r["available"]:
            current.append({c["competence"]: c["score"] for c in r["competences"]})
    baseline = {c: _num(np.nanmean([x[c] for x in current if x.get(c) is not None])) if any(x.get(c) is not None for x in current) else None
                for c in comps}
    results = []
    cands = prof[(prof["role"] == role) & (prof["club_id"] != club_id) & (prof["minutes"].fillna(0) >= min_minutes)]
    if age_max:
        cands = cands[cands["age"].fillna(99) <= age_max]
    for pid in cands.index:
        r = rate_player(prof, pid, min_minutes)
        scores = {c["competence"]: c["score"] for c in r.get("competences", [])}
        used = {c: w for c, w in comps.items() if scores.get(c) is not None}
        if not used:
            continue
        fit = sum(scores[c] * w for c, w in used.items()) / sum(used.values())
        gains = {c: round(scores[c] - baseline[c], 1) for c in used if baseline.get(c) is not None}
        results.append({"player_id": int(pid), "name": prof.loc[pid, "name"], "club": prof.loc[pid, "club"],
                        "age": _num(prof.loc[pid, "age"]), "minutes": _num(prof.loc[pid, "minutes"]),
                        "fit": round(fit, 1), "coverage": round(len(used) / len(comps) * 100),
                        "competences": {c: scores.get(c) for c in comps}, "gain_vs_current": gains})
    results.sort(key=lambda x: (-x["fit"], -x["coverage"]))
    club = db.get(Club, club_id)
    return {"club": club.name if club else None, "role": role, "role_label": ROLE_LABELS[role], "priorities": comps,
            "current_level": baseline, "current_players": len(current), "results": results[:limit],
            "method": "Adéquation = moyenne des notes de compétence pondérées par les priorités du club ; « gain » = écart "
                      "avec la moyenne des joueurs actuels du club au même rôle.",
            "limits": ["Ne tient compte ni du coût, ni du contrat, ni de l'adaptation au championnat (données absentes).",
                       "Une note de compétence reflète la production statistique, pas l'adéquation tactique fine (vidéo nécessaire)."]}


# ------------------------------------------------------------------ report
def _ev(m: dict) -> dict:
    return {"metric": m.get("label"), "value": m.get("value"), "percentile": m.get("percentile"), "pool_n": m.get("pool_n")}


def build_report(db: Session, pid: int, season: str | None = None) -> dict:
    base = player_analysis(db, pid, season)
    rt = ratings(db, pid, base["season"])
    maps_f = Filters(season=base["season"])
    from .events_engine import player_maps
    maps = player_maps(db, pid, maps_f)
    clips = list(db.scalars(select(VideoTag).where(VideoTag.player_id == pid, VideoTag.validated.is_not(False))))
    clip_by_stat: dict[str, list[int]] = {}
    for c in clips:
        if c.stat_key:
            clip_by_stat.setdefault(c.stat_key, []).append(c.id)
    ident = base["identity"]
    S: dict[str, list[dict]] = {}

    def say(section, kind, text, evidence=None, missing=False):
        S.setdefault(section, []).append({**claim(kind if not missing else "observed", text),
                                          "missing": missing, "evidence": evidence or []})

    # 1. presentation
    say("1. Présentation", "observed",
        f"{ident['name']}, {str(ident['age']) + ' ans' if ident['age'] else 'âge non renseigné'}, {ident['position'] or 'poste non renseigné'} "
        f"({ROLE_LABELS.get(rt.get('role'), '—')}) à {ident['club'] or 'club inconnu'}. {ident['minutes']:.0f} minutes en "
        f"{int(ident['appearances']) if ident['appearances'] else '?'} apparitions sur la saison {base['season']}.",
        [{"metric": "minutes", "value": ident["minutes"]}])
    for f in ("foot", "height_cm"):
        if not ident.get(f):
            say("1. Présentation", "observed", f"Donnée manquante : {'pied fort' if f == 'foot' else 'taille'}.", missing=True)
    # 2. statistical profile
    mr = rt.get("match_rating") or {}
    if mr.get("available"):
        say("2. Profil statistique", "calculated",
            f"Note moyenne des matchs : {mr['rating']}/10 sur {mr['rated_matches']} match(s) noté(s) (même formule que le Match Center, "
            "pondérée par les minutes).", [{"metric": "match_rating", "value": mr["rating"]}])
    if rt.get("available") and rt.get("overall") is None:
        say("2. Profil statistique", "observed",
            f"Profil au poste non calculable dans le référentiel {rt['role_label']} (couverture {rt['coverage']} % des "
            f"compétences, population de comparaison : {rt['pool_basis']}).", missing=True)
    if rt.get("available") and rt.get("overall") is not None:
        say("2. Profil statistique", "calculated",
            f"Profil au poste : centile moyen {rt['overall']}/100 dans le référentiel {rt['role_label']} (couverture {rt['coverage']} % des "
            f"compétences), classement {rt['rank'] or 'n/c'}/{rt['ranked_n']} parmi les joueurs comparables ({rt['pool_basis']}).",
            [{"metric": "overall", "value": rt["overall"]}])
    if rt.get("available"):
        for c in rt["competences"]:
            if c["score"] is None:
                say("2. Profil statistique", "observed", f"{c['competence']} : non évaluable — {c['note']}", missing=True)
    # 3. technical
    for m in base["technical"]["metrics"]:
        say("3. Profil technique", "calculated", f"{m['label']} : {m['value']:.2f} (percentile {m['percentile'] or 'n/d'}).", [_ev(m)])
    say("3. Profil technique", "observed", "Premier contrôle, orientation du corps et jeu sous pression : non mesurés "
        "(nécessitent la vidéo).", missing=True)
    # 4. tactical
    if maps.get("available"):
        ap = maps["average_positions"]
        if ap["with_ball"]:
            say("4. Profil tactique", "calculated",
                f"Position moyenne avec ballon x={ap['with_ball']['x']}, y={ap['with_ball']['y']} ; actions défensives "
                f"x={ap['without_ball']['x'] if ap['without_ball'] else '—'} (repère 0-100).",
                [{"metric": "avg_position", "value": ap["with_ball"]}])
        inf = maps["influence"]
        if inf.get("available"):
            top = max(inf["categories"].values(), key=lambda c: c["total"])
            say("4. Profil tactique", "interpretation",
                f"Influence principale (xT) : {top['label'].lower()} ({top['total']:.2f} xT).", [{"metric": "xT", "value": top["total"]}])
    else:
        say("4. Profil tactique", "observed", "Aucune donnée d'événements localisés : profil tactique non établi.", missing=True)
    # 5. physical
    ph = base["physical"]
    if ph.get("available"):
        mt = ph["averages_by_type"].get("match") or {}
        say("5. Profil physique", "observed",
            f"En match (moyenne sur {mt.get('sessions', 0)} séances GPS) : {mt.get('total_distance_m') or '—'} m, haute intensité "
            f"{mt.get('hsr_distance_m') or '—'} m, {mt.get('sprints') or '—'} sprints ; vitesse max mesurée {ph['top_speed_kmh']} km/h.",
            [{"metric": "gps", "value": mt}])
        if ph["anomalies"]:
            say("5. Profil physique", "calculated", f"{len(ph['anomalies'])} variation(s) inhabituelle(s) de charge détectée(s) "
                "(indicateurs de suivi, pas un diagnostic).")
    else:
        say("5. Profil physique", "observed", "Aucune donnée GPS.", missing=True)
    # 6-7. offense / defense
    for c in base["offense"]["claims"]:
        say("6. Analyse offensive", c["kind"], c["text"], [{"stat": "goals", "clips": clip_by_stat.get("goals", [])[:5]}])
    if maps.get("available"):
        sh = maps["shots"]["summary"]
        if sh["shots"]:
            say("6. Analyse offensive", "calculated", f"{sh['shots']} tirs ({sh['in_box_share']} % dans la surface, distance "
                f"moyenne {sh['avg_distance_m']} m), {sh['goals']} buts.", [{"stat": "shots", "clips": clip_by_stat.get("shots", [])[:5]}])
        d = maps["defensive"]
        say("7. Analyse défensive", "calculated", f"{d['high_recoveries']} récupérations hautes ; hauteur moyenne des interventions "
            f"{d['avg_height_m'] or '—'} m.", [{"stat": "recoveries", "clips": clip_by_stat.get("recoveries", [])[:5]}])
    for m in base["defense"]["metrics"][:4]:
        say("7. Analyse défensive", "calculated", f"{m['label']} : {m['value']:.2f} (p{m['percentile'] or 'n/d'}).", [_ev(m)])
    # 8-9 strengths / progression
    for m in base["strengths"][:4]:
        say("8. Points forts", "calculated", f"{m['label']} : percentile {m['percentile']:.0f}.", [_ev(m)])
    if rt.get("available"):
        best = sorted([c for c in rt["competences"] if c["score"] is not None], key=lambda c: -c["score"])[:2]
        for c in best:
            say("8. Points forts", "interpretation", f"Compétence la mieux notée : {c['competence']} ({c['score']}/100).")
        worst = sorted([c for c in rt["competences"] if c["score"] is not None], key=lambda c: c["score"])[:2]
        for c in worst:
            say("9. Axes de progression", "interpretation", f"{c['competence']} ({c['score']}/100) : axe de travail prioritaire.")
    for p in base["progression"]:
        say("9. Axes de progression", p["kind"], p["text"])
    # 10. recent evolution
    if rt.get("available") and rt["progression"].get("index") is not None:
        say("10. Évolution récente", "calculated", f"Indice de progression {rt['progression']['index']}/100 : {rt['progression']['verdict']}.")
    if rt.get("available") and rt["regularity"].get("index") is not None:
        say("10. Évolution récente", "calculated", f"Indice de régularité {rt['regularity']['index']}/100 "
            f"({rt['regularity']['matches']} matchs).")
    for c in base["evolution"].get("claims", []):
        say("10. Évolution récente", c["kind"], c["text"])
    # 11. comparisons
    sims = base["comparison"]["similar_players"][:3]
    if sims:
        say("11. Comparaison", "calculated", "Profils statistiquement les plus proches : " +
            ", ".join(f"{s['name']} ({s['club']}, {s['similarity']} %)" for s in sims) + ".")
    # 12. conclusion
    for c in base["scouting"]:
        say("12. Conclusion analytique", c["kind"], c["text"])
    say("12. Conclusion analytique", "observed", f"Indice de confiance de l'analyse : {base['confidence']['score']}/100 "
        f"({base['confidence']['level']}). " + " ".join(base["confidence"]["caps"]))
    return {"player": ident["name"], "player_id": pid, "season": base["season"], "sections": S,
            "writer": "rules", "writer_label": "Rédaction automatique à partir de règles (déterministe, traçable)",
            "confidence": base["confidence"], "limits": base["limits"],
            "llm_available": llm_status()["available"], "llm_status": llm_status()}


# ------------------------------------------------------------------ optional LLM rewrite
LLM_MODEL = "claude-opus-5-5"


def llm_status() -> dict:
    try:
        import anthropic  # noqa: F401
    except ImportError:
        return {"available": False, "reason": "SDK `anthropic` non installé (pip install anthropic)."}
    if not (os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN")):
        return {"available": False, "reason": "Aucune clé ANTHROPIC_API_KEY configurée sur le serveur."}
    return {"available": True, "model": LLM_MODEL}


SYSTEM = ("Tu es analyste de performance dans un club professionnel. Rédige un rapport individuel en français, en prose "
          "professionnelle, à partir EXCLUSIVEMENT des faits JSON fournis. Règles : n'invente aucune statistique, observation "
          "vidéo ou information de carrière ; chaque affirmation chiffrée doit reprendre une valeur présente dans les faits ; "
          "signale explicitement les données manquantes ; distingue faits, calculs, interprétations et hypothèses en "
          "préfixant chaque paragraphe par [Fait], [Calcul], [Interprétation] ou [Hypothèse]. Garde les 12 sections dans l'ordre.")


def llm_rewrite(report: dict) -> dict:
    st = llm_status()
    if not st["available"]:
        return {"available": False, **st}
    import anthropic
    client = anthropic.Anthropic()
    facts = json.dumps({"player": report["player"], "season": report["season"], "sections": report["sections"],
                        "confidence": report["confidence"]}, ensure_ascii=False, default=str)
    resp = client.beta.messages.create(
        model=LLM_MODEL, max_tokens=16000, betas=["server-side-fallback-2026-07-01"], fallbacks="default",
        output_config={"effort": "medium"}, system=SYSTEM,
        messages=[{"role": "user", "content": f"Faits (JSON) :\n{facts}"}],
    )
    if resp.stop_reason == "refusal":
        return {"available": True, "text": None, "error": "La rédaction a été refusée par le modèle ; utiliser le rapport à base de règles."}
    text = "".join(b.text for b in resp.content if b.type == "text")
    known = set(re.findall(r"\d+(?:[.,]\d+)?", facts))
    unknown = sorted({n for n in re.findall(r"\d+(?:[.,]\d+)?", text) if n not in known and n.replace(",", ".") not in known})
    return {"available": True, "text": text, "model": resp.model, "data_class": "ai_generated",
            "unverified_numbers": unknown,
            "warning": "Texte généré par IA à partir des faits calculés. Les nombres listés dans « unverified_numbers » "
                       "n'apparaissent pas dans les faits : à vérifier." if unknown else None}
