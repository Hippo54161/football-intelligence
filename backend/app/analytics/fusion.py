"""DATA FUSION ENGINE: crosses statistics, events, GPS and video timelines.

Time synchronisation model
--------------------------
* GPS time      = seconds since the start of the recording.
* Match clock   = (period, minute, second) from event data, minute counted from the
                  start of the match (2nd half starts at 45', extra time at 90'/105').
* Video time    = seconds since the start of the video file.
Mapping needs, per period, the offset of the kick-off inside each recording
(``kickoff_offsets`` = {"1": s, "2": s}). Stoppage time is handled because events are
positioned relative to the start of their own period. Without offsets, no event is
mapped and the output says so explicitly.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from . import stats_lite as sps
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..gps.service import load_series
from ..models import Event, GpsSession, Match, Player, PlayerStat, TeamMatchStat, VideoAsset, VideoTag
from .confidence import claim
from .player import _num

PERIOD_START_MIN = {1: 0, 2: 45, 3: 90, 4: 105}


def match_clock_to_recording(period: int, minute: int, second: int, offsets: dict) -> float | None:
    off = offsets.get(str(period), offsets.get(period))
    if off is None:
        return None
    rel = (minute - PERIOD_START_MIN.get(period, 0)) * 60 + second
    if rel < 0:
        rel = minute * 60 + second  # some providers restart the clock at 0 each half
    return float(off) + rel


def recording_to_match_clock(t: float, offsets: dict) -> tuple[int, int, int] | None:
    starts = sorted((int(k), float(v)) for k, v in offsets.items())
    current = None
    for period, start in starts:
        if t >= start:
            current = (period, start)
    if current is None:
        return None
    period, start = current
    total = PERIOD_START_MIN.get(period, 0) * 60 + (t - start)
    return period, int(total // 60), int(total % 60)


def _gps_session_for(db: Session, player_id: int, match: Match) -> GpsSession | None:
    """Prefer a raw time series (synchronisable) over a vendor summary for the same match."""
    q = select(GpsSession).where(GpsSession.player_id == player_id)
    cands = list(db.scalars(q.where(GpsSession.match_id == match.id))) or list(db.scalars(q.where(GpsSession.date == match.date)))
    cands.sort(key=lambda s: (s.data_kind != "timeseries", s.session_type != "match"))
    return cands[0] if cands else None


def fuse_player_match(db: Session, player_id: int, match_id: int) -> dict:
    player, match = db.get(Player, player_id), db.get(Match, match_id)
    if player is None or match is None:
        raise KeyError("Joueur ou match inconnu")
    line = db.scalars(select(PlayerStat).where(PlayerStat.player_id == player_id, PlayerStat.match_id == match_id)).first()
    sess = _gps_session_for(db, player_id, match)
    events = list(db.scalars(select(Event).where(Event.player_id == player_id, Event.match_id == match_id)
                             .order_by(Event.period, Event.minute, Event.second)))
    videos = list(db.scalars(select(VideoAsset).where(VideoAsset.match_id == match_id)))
    sources = {"statistics": line is not None, "gps": sess is not None, "events": len(events), "videos": len(videos)}
    limits, claims = [], []
    stats = line.stats if line else {}
    m = sess.metrics if sess else {}
    minutes = stats.get("minutes")

    # --- physical output vs production
    combined = {}
    if line and sess:
        xgxa = sum(v for v in (stats.get("xg"), stats.get("xa")) if v is not None) if any(stats.get(k) is not None for k in ("xg", "xa")) else None
        hsr_km = (m.get("hsr_distance_m") or 0) / 1000
        combined = {
            "minutes": minutes, "total_distance_m": m.get("total_distance_m"), "hsr_distance_m": m.get("hsr_distance_m"),
            "sprints": m.get("sprints"), "max_speed_kmh": m.get("max_speed_kmh"), "xg_xa": xgxa,
            "distance_per_90": _num(m["total_distance_m"] / minutes * 90) if minutes and m.get("total_distance_m") else None,
            "xg_xa_per_hsr_km": _num(xgxa / hsr_km) if xgxa is not None and hsr_km > 0 else None,
            "xg_xa_per_sprint": _num(xgxa / m["sprints"]) if xgxa is not None and m.get("sprints") else None,
        }
        pool = _efficiency_pool(db)
        if combined["xg_xa_per_hsr_km"] is not None and len(pool) >= 10:
            pct = float(sps.percentileofscore(pool, combined["xg_xa_per_hsr_km"], kind="mean"))
            combined["efficiency_percentile"] = round(pct, 1)
            claims.append(claim("calculated", f"Production offensive par km à haute intensité : percentile {pct:.0f} "
                                f"parmi {len(pool)} performances joueur-match disposant de stats et de GPS"))
            claims.append(claim("interpretation", "Utilisation " + ("efficace" if pct >= 66 else "peu productive" if pct <= 33 else "moyenne") +
                                " des efforts à haute intensité dans la production offensive"))
        if minutes and sess.duration_s and abs(sess.duration_s / 60 - minutes) > 20 and sess.data_kind == "timeseries":
            limits.append(f"Durée GPS ({sess.duration_s/60:.0f} min) très différente du temps de jeu ({minutes:.0f} min) : "
                          "l'enregistrement inclut probablement l'échauffement ou la mi-temps.")
    elif not sess:
        limits.append("Aucune session GPS associée à ce match pour ce joueur.")
    elif not line:
        limits.append("Aucune ligne statistique pour ce joueur sur ce match.")

    # --- event <-> GPS synchronisation
    sync = {"status": "not_applicable", "events": []}
    if sess and events:
        offsets = sess.kickoff_offsets or {}
        series = load_series(sess)
        if not offsets:
            sync = {"status": "not_synchronized", "events": [],
                    "message": "Horodatage des coups d'envoi inconnu dans l'enregistrement GPS : renseignez-le "
                               "(PUT /api/gps/sessions/{id}/sync) pour rapprocher actions et efforts."}
            limits.append("Synchronisation GPS/événements impossible sans l'horodatage des coups d'envoi.")
        elif series is None or "speed" not in series:
            sync = {"status": "no_series", "events": [], "message": "Résumé fabricant sans série temporelle : pas de synchronisation fine."}
        else:
            t = series["t"].to_numpy()
            v = series["speed"].to_numpy() * 3.6
            sprints = (m or {}).get("sprint_list", [])
            mapped = []
            for e in events:
                tg = match_clock_to_recording(e.period, e.minute, e.second, offsets)
                if tg is None or tg < t[0] or tg > t[-1]:
                    continue
                i = int(np.searchsorted(t, tg))
                win = (t >= tg - 5) & (t <= tg)
                pre_sprint = any(tg - 10 <= s["start_s"] <= tg for s in sprints)
                mapped.append({"event_id": e.id, "clock": f"{e.minute}:{e.second:02d}", "type": e.event_type,
                               "gps_t": round(tg, 1), "speed_kmh": _num(v[min(i, len(v) - 1)]),
                               "max_speed_prev5s_kmh": _num(v[win].max()) if win.any() else None,
                               "sprint_in_prev10s": pre_sprint})
            by_type = {}
            for e in mapped:
                d = by_type.setdefault(e["type"], {"n": 0, "after_sprint": 0, "speeds": []})
                d["n"] += 1
                d["after_sprint"] += int(e["sprint_in_prev10s"])
                if e["speed_kmh"] is not None:
                    d["speeds"].append(e["speed_kmh"])
            summary = [{"type": k, "events": d["n"], "after_sprint_pct": round(d["after_sprint"] / d["n"] * 100, 1),
                        "mean_speed_kmh": _num(np.mean(d["speeds"])) if d["speeds"] else None} for k, d in by_type.items()]
            sync = {"status": "synchronized", "offsets": offsets, "mapped": len(mapped), "total_events": len(events),
                    "events": mapped, "by_type": summary,
                    "precision": "± 1 à 2 s (résolution des horodatages d'événements à la seconde)"}
            if len(mapped) < len(events):
                limits.append(f"{len(events) - len(mapped)} événement(s) hors de la fenêtre d'enregistrement GPS.")
            for s in summary:
                claims.append(claim("calculated", f"{s['type']} : {s['after_sprint_pct']:.0f} % précédé(e)s d'un sprint dans les 10 s "
                                    f"(n={s['events']})"))

    # --- video timeline
    video = []
    for va in videos:
        tags = list(db.scalars(select(VideoTag).where(VideoTag.video_id == va.id)))
        vo = (va.meta or {}).get("kickoff_offsets") or {}
        for tg in tags:
            if tg.player_id not in (None, player_id):
                continue
            clock = recording_to_match_clock(tg.timestamp_s, vo) if vo else None
            video.append({"video_id": va.id, "video": va.title, "timestamp_s": tg.timestamp_s, "action": tg.action_type,
                          "description": tg.description, "match_clock": f"{clock[1]}:{clock[2]:02d}" if clock else None,
                          "origin": tg.origin, "confidence": tg.confidence})
        if va.status != "analyzed":
            limits.append(f"Vidéo « {va.title} » : {va.status_detail or 'non analysée automatiquement'}.")

    return {"player": player.name, "match_id": match_id, "date": match.date.isoformat(), "sources": sources,
            "statistics": stats, "physical": {k: m.get(k) for k in ("total_distance_m", "hsr_distance_m", "sprint_distance_m",
                                                                     "sprints", "max_speed_kmh", "accelerations", "decelerations")} if m else None,
            "combined": combined, "synchronization": sync, "video_timeline": video, "claims": claims, "limits": limits}


def _efficiency_pool(db: Session) -> list[float]:
    out = []
    for s in db.scalars(select(GpsSession).where(GpsSession.session_type == "match")):
        if not s.player_id or not (s.metrics or {}).get("hsr_distance_m"):
            continue
        q = select(PlayerStat).where(PlayerStat.player_id == s.player_id)
        line = db.scalars(q.where(PlayerStat.match_id == s.match_id) if s.match_id else q.where(PlayerStat.date == s.date)).first()
        if not line:
            continue
        xgxa = [line.stats.get(k) for k in ("xg", "xa") if line.stats.get(k) is not None]
        if xgxa:
            out.append(sum(xgxa) / (s.metrics["hsr_distance_m"] / 1000))
    return out


def fuse_club(db: Session, club_id: int) -> dict:
    """Coherence between playing style (team stats) and collective physical output, match by match."""
    tms = {t.match_id: t for t in db.scalars(select(TeamMatchStat).where(TeamMatchStat.club_id == club_id))}
    sessions = list(db.scalars(select(GpsSession).where(GpsSession.club_id == club_id, GpsSession.session_type == "match")))
    per_match: dict = {}
    for s in sessions:
        if s.match_id is None:
            continue
        d = per_match.setdefault(s.match_id, {"hsr": 0.0, "sprints": 0.0, "dist": 0.0, "n": 0})
        d["hsr"] += (s.metrics or {}).get("hsr_distance_m") or 0
        d["sprints"] += (s.metrics or {}).get("sprints") or 0
        d["dist"] += (s.metrics or {}).get("total_distance_m") or 0
        d["n"] += 1
    rows = []
    for mid, d in per_match.items():
        t = tms.get(mid)
        if not t:
            continue
        st = t.stats
        ppda = st["opp_passes"] / st["def_actions"] if st.get("opp_passes") and st.get("def_actions") else st.get("ppda")
        rows.append({"match_id": mid, "players_tracked": d["n"], "team_hsr_m": d["hsr"], "team_sprints": d["sprints"],
                     "team_distance_m": d["dist"], "ppda": ppda, "possession": st.get("possession"),
                     "xg_for": st.get("xg_for"), "xg_against": st.get("xg_against")})
    df = pd.DataFrame(rows)
    correlations = []
    if len(df) >= 6:
        for phys in ("team_hsr_m", "team_sprints"):
            for tac, label in (("ppda", "PPDA"), ("possession", "possession"), ("xg_for", "xG produit")):
                sub = df[[phys, tac]].dropna()
                if len(sub) >= 6 and sub[tac].nunique() > 1:
                    rho, p = sps.spearmanr(sub[phys], sub[tac])
                    correlations.append({"physical": phys, "tactical": tac, "rho": round(float(rho), 2),
                                         "p_value": round(float(p), 3), "n": int(len(sub)),
                                         "claim": claim("calculated", f"Corrélation de Spearman {phys} ↔ {label} : ρ={rho:.2f} (p={p:.2f}, n={len(sub)})")})
    return {"matches": rows, "correlations": correlations,
            "limits": ["Corrélation ≠ causalité ; le nombre de joueurs suivis varie d'un match à l'autre "
                       "(colonne players_tracked) et biaise les totaux collectifs."] +
                      ([] if len(df) >= 6 else ["Moins de 6 matchs avec GPS et statistiques d'équipe : corrélations non calculées."])}
