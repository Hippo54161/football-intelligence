"""Match Center: one match seen from both sides, computed from located events (provider or video-coded).

Every figure comes from the match's events and match lines; nothing is estimated here. Coordinates are kept
team-relative (each team attacking to the right); the front end mirrors the away team when both share a pitch.
"""
from __future__ import annotations

from collections import Counter, defaultdict

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Club, Event, Match, Player, PlayerStat, TeamMatchStat
from .events_engine import DEFENSIVE, defensive_map, grid, heatmaps, in_box, is_progressive, pass_map, shot_map, succeeded


def _key_pass(e: Event) -> bool:
    return bool((e.extra or {}).get("key_pass") or (e.extra or {}).get("assist"))


def _prog(e: Event) -> bool:
    return e.end_x is not None and e.x is not None and is_progressive(e.x, e.y, e.end_x, e.end_y)


def _player_line(evs: list[Event]) -> dict:
    passes = [e for e in evs if e.event_type == "pass"]
    ok = [e for e in passes if succeeded(e)]
    shots = [e for e in evs if e.event_type == "shot"]
    xg = [e.xg for e in shots if e.xg is not None]
    drib = [e for e in evs if e.event_type == "dribble"]
    return {
        "touches": sum(1 for e in evs if e.event_type in ("pass", "carry", "dribble", "shot", "ball_receipt")),
        "passes": len(passes), "passes_ok": len(ok), "pass_pct": round(len(ok) / len(passes) * 100) if passes else None,
        "progressive_passes": sum(1 for e in ok if _prog(e)),
        "key_passes": sum(_key_pass(e) for e in passes),
        "shots": len(shots), "on_target": sum((e.outcome or "") in ("goal", "saved") for e in shots),
        "goals": sum((e.outcome or "") == "goal" for e in shots), "xg": round(sum(xg), 2) if xg else None,
        "dribbles": len(drib), "dribbles_ok": sum(1 for e in drib if succeeded(e)),
        "tackles_won": sum(1 for e in evs if e.event_type == "tackle" and succeeded(e)),
        "interceptions": sum(1 for e in evs if e.event_type == "interception"),
        "recoveries": sum(1 for e in evs if e.event_type == "recovery"),
        "pressures": sum(1 for e in evs if e.event_type == "pressure"),
        "lost": sum(1 for e in evs if e.event_type in ("dispossessed", "miscontrol")) + (len(passes) - len(ok)),
    }


def _team_rows(ev: dict[str, list[Event]], tms: dict[str, dict], goals: dict[str, int | None]) -> list[dict]:
    def per(side: str) -> dict:
        evs = ev[side]
        if not evs:   # no events imported for this team: unknown, never zero
            return {k: None for k in ("xg", "shots", "on_target", "big_chances", "xg_per_shot", "passes", "pass_pct", "progressive_passes",
                                      "final_third_passes", "box_entries", "dribbles_ok", "tackles_won", "interceptions", "recoveries",
                                      "high_regains", "pressures", "_ft")} | {"goals": goals[side], "possession": (tms.get(side) or {}).get("possession")}
        passes = [e for e in evs if e.event_type == "pass"]
        ok = [e for e in passes if succeeded(e)]
        shots = [e for e in evs if e.event_type == "shot"]
        xgs = [e.xg for e in shots if e.xg is not None]
        drib = [e for e in evs if e.event_type == "dribble"]
        ft = sum(1 for e in passes if e.end_x is not None and e.end_x >= 66.7)
        return {
            "goals": goals[side], "xg": round(sum(xgs), 2) if xgs else None, "shots": len(shots),
            "on_target": sum((e.outcome or "") in ("goal", "saved") for e in shots),
            "big_chances": sum(1 for e in shots if (e.xg or 0) >= 0.3),
            "xg_per_shot": round(sum(xgs) / len(xgs), 2) if xgs else None,
            "possession": (tms.get(side) or {}).get("possession"),
            "passes": len(passes), "pass_pct": round(len(ok) / len(passes) * 100) if passes else None,
            "progressive_passes": sum(1 for e in ok if _prog(e)),
            "final_third_passes": ft,
            "box_entries": sum(1 for e in ok if e.end_x is not None and in_box(e.end_x, e.end_y) and not in_box(e.x, e.y)),
            "dribbles_ok": sum(1 for e in drib if succeeded(e)),
            "tackles_won": sum(1 for e in evs if e.event_type == "tackle" and succeeded(e)),
            "interceptions": sum(1 for e in evs if e.event_type == "interception"),
            "recoveries": sum(1 for e in evs if e.event_type == "recovery"),
            "high_regains": sum(1 for e in evs if e.event_type in ("recovery", "interception") and e.x is not None and e.x >= 60),
            "pressures": sum(1 for e in evs if e.event_type == "pressure"),
            "_ft": ft,
        }
    h, a = per("home"), per("away")
    tot = (h["_ft"] or 0) + (a["_ft"] or 0)
    both = h["_ft"] is not None and a["_ft"] is not None
    h["field_tilt"] = round(h["_ft"] / tot * 100) if tot and both else None
    a["field_tilt"] = round(a["_ft"] / tot * 100) if tot and both else None
    labels = [
        ("goals", "Buts"), ("xg", "xG"), ("shots", "Tirs"), ("on_target", "Tirs cadrés"),
        ("big_chances", "Grosses occasions (xG ≥ 0,3)"), ("xg_per_shot", "xG par tir"), ("possession", "Possession (%)"),
        ("field_tilt", "Domination territoriale (% des passes vers le dernier tiers)"), ("passes", "Passes"),
        ("pass_pct", "Passes réussies (%)"), ("progressive_passes", "Passes progressives"),
        ("final_third_passes", "Passes vers le dernier tiers"), ("box_entries", "Entrées dans la surface (passes)"),
        ("dribbles_ok", "Dribbles réussis"), ("tackles_won", "Tacles gagnés"), ("interceptions", "Interceptions"),
        ("recoveries", "Récupérations"), ("high_regains", "Récupérations hautes (≥ 60 % du terrain)"), ("pressures", "Pressings"),
    ]
    return [{"key": k, "label": lab, "home": h[k], "away": a[k]} for k, lab in labels if h[k] is not None or a[k] is not None]


def _network(evs: list[Event], names: dict[int, str], keep: set[int]) -> dict:
    links: Counter = Counter()
    pos: dict[int, list] = defaultdict(list)
    count: Counter = Counter()
    for e in evs:
        if e.event_type != "pass" or e.x is None or e.player_id not in keep:
            continue
        pos[e.player_id].append((e.x, e.y))
        count[e.player_id] += 1
        if succeeded(e) and e.recipient_id in keep:
            links[(e.player_id, e.recipient_id)] += 1
            if e.end_x is not None:
                pos[e.recipient_id].append((e.end_x, e.end_y))
    nodes = [{"player_id": p, "name": names.get(p, str(p)), "passes": count[p],
              "x": round(float(np.mean([q[0] for q in v])), 1), "y": round(float(np.mean([q[1] for q in v])), 1)}
             for p, v in pos.items() if v]
    edges = [{"from": a, "to": b, "count": c} for (a, b), c in links.items() if c >= 3]
    return {"nodes": nodes, "edges": edges,
            "method": "Titulaires ; nœud = position moyenne des passes données et reçues, taille = passes tentées ; trait = au moins 3 passes réussies."}


def match_center(db: Session, match_id: int) -> dict:
    m = db.get(Match, match_id)
    if not m:
        raise ValueError("Match inconnu")
    clubs = {m.home_club_id: "home", m.away_club_id: "away"}
    cname = {c.id: c.name for c in db.scalars(select(Club).where(Club.id.in_(clubs)))}
    players = {p.id: p for p in db.scalars(select(Player))}
    names = {pid: p.name for pid, p in players.items()}
    events = list(db.scalars(select(Event).where(Event.match_id == match_id).order_by(Event.period, Event.minute, Event.second)))
    ev = {"home": [e for e in events if e.club_id == m.home_club_id], "away": [e for e in events if e.club_id == m.away_club_id]}
    tms = {clubs[t.club_id]: (t.stats or {}) for t in db.scalars(select(TeamMatchStat).where(TeamMatchStat.match_id == match_id))
           if t.club_id in clubs}
    by_player: dict[int, list[Event]] = defaultdict(list)
    for e in events:
        if e.player_id:
            by_player[e.player_id].append(e)
    lineups: dict[str, list] = {"home": [], "away": []}
    for ln in db.scalars(select(PlayerStat).where(PlayerStat.match_id == match_id, PlayerStat.granularity == "match")):
        side = clubs.get(ln.club_id)
        if not side:
            continue
        st = ln.stats or {}
        p = players.get(ln.player_id)
        lineups[side].append({"player_id": ln.player_id, "name": names.get(ln.player_id, "?"), "position": ln.position or (p.position if p else None),
                              "shirt": getattr(p, "shirt_number", None) if p else None, "minutes": st.get("minutes"),
                              "starter": st.get("starts") in (1, 1.0, True), **_player_line(by_player.get(ln.player_id, []))})
    for side in lineups:
        lineups[side].sort(key=lambda r: (not r["starter"], -(r["minutes"] or 0)))
    shots = [{"team": side, "player_id": e.player_id, "player": names.get(e.player_id), "period": e.period, "minute": e.minute,
              "second": e.second, "x": e.x, "y": e.y, "xg": e.xg, "outcome": (e.outcome or "").lower() or None,
              "body_part": e.body_part, "situation": e.situation}
             for side in ("home", "away") for e in ev[side] if e.event_type == "shot" and e.x is not None]
    starters = {side: {r["player_id"] for r in lineups[side] if r["starter"]} or {r["player_id"] for r in lineups[side]} for side in lineups}
    defence = {side: [{"x": e.x, "y": e.y, "type": e.event_type, "won": succeeded(e), "player": names.get(e.player_id), "minute": e.minute}
                      for e in ev[side] if e.event_type in DEFENSIVE and e.x is not None] for side in ev}
    goals = {"home": m.home_goals, "away": m.away_goals}
    has_xg = any(s["xg"] is not None for s in shots)
    return {
        "match": {"id": m.id, "date": m.date, "competition": m.competition, "season": m.season,
                  "home": {"id": m.home_club_id, "name": cname.get(m.home_club_id)}, "away": {"id": m.away_club_id, "name": cname.get(m.away_club_id)},
                  "score": goals},
        "available": bool(events), "events": len(events),
        "team_stats": _team_rows(ev, tms, goals),
        "shots": shots, "lineups": lineups,
        "networks": {side: _network(ev[side], names, starters[side]) for side in ev},
        "defence": defence,
        "heat": {side: grid([(e.x, e.y) for e in ev[side] if e.x is not None]) for side in ev},
        "points": {side: [[round(e.x, 1), round(e.y, 1)] for e in ev[side] if e.x is not None] for side in ev},
        "notes": [n for n in [
            None if events else "Aucun événement localisé pour ce match : seules les statistiques d'équipe importées sont disponibles.",
            *[f"Aucun événement importé pour {cname.get(m.home_club_id if side == 'home' else m.away_club_id)} : ses indicateurs sont inconnus (—), "
              "pas nuls. Réimportez le match avec les événements des deux équipes." for side in ("home", "away") if events and not ev[side]],
            "xG : valeur du fournisseur, ou modèle ouvert pour les tirs codés en vidéo." if has_xg else "Aucun xG disponible pour ces tirs.",
            "Possession : valeur importée (fournisseur ou estimation vidéo) ; les autres indicateurs sont recalculés à partir des événements.",
        ] if n],
    }


def match_player(db: Session, match_id: int, player_id: int) -> dict:
    evs = list(db.scalars(select(Event).where(Event.match_id == match_id, Event.player_id == player_id)))
    names = {p.id: p.name for p in db.scalars(select(Player))}
    if not evs:
        return {"available": False, "player": names.get(player_id), "reason": "Aucune action localisée pour ce joueur dans ce match."}
    return {"available": True, "player": names.get(player_id), "line": _player_line(evs), "heatmaps": heatmaps(evs),
            "passes": pass_map(evs, names), "shots": shot_map(evs), "defensive": defensive_map(evs), "events": len(evs),
            "points": [{"x": round(e.x, 1), "y": round(e.y, 1), "type": e.event_type, "minute": e.minute} for e in evs if e.x is not None]}


BALL_EVENTS = {"pass", "carry", "dribble", "shot", "ball_receipt"}
WIN_BALL = {"interception", "recovery"}


def match_events(db: Session, match_id: int) -> dict:
    """Every located event of the match in time order, grouped into attacking sequences.

    A sequence belongs to one team and ends when the other team plays the ball (on-ball action, interception,
    recovery or won tackle) or after more than 20 s without an event of the team in possession. This is a
    reconstruction from events (providers' own possession ids are not stored): edge cases can be split differently."""
    m = db.get(Match, match_id)
    if not m:
        raise ValueError("Match inconnu")
    side_of = {m.home_club_id: "home", m.away_club_id: "away"}
    names = {p.id: p.name for p in db.scalars(select(Player))}
    evs = [e for e in db.scalars(select(Event).where(Event.match_id == match_id)) if e.club_id in side_of]
    evs.sort(key=lambda e: (e.period or 1, e.minute or 0, e.second or 0, e.id))
    out, chains = [], []
    cur: dict | None = None
    last_t = None
    for e in evs:
        team = side_of[e.club_id]
        t = (e.minute or 0) * 60 + (e.second or 0)
        takes_ball = e.event_type in BALL_EVENTS or e.event_type in WIN_BALL or (e.event_type == "tackle" and succeeded(e))
        if takes_ball and (cur is None or cur["team"] != team or (last_t is not None and t - last_t > 20) or cur["period"] != e.period):
            cur = {"id": len(chains) + 1, "team": team, "period": e.period, "start": t, "end": t, "events": 0, "passes": 0,
                   "shot": False, "goal": False, "xg": 0.0, "start_x": e.x}
            chains.append(cur)
        if cur is not None and cur["team"] == team and takes_ball:
            cur["end"], last_t = t, t
            cur["events"] += 1
            cur["passes"] += e.event_type == "pass"
            if e.event_type == "shot":
                cur["shot"] = True
                cur["xg"] = round(cur["xg"] + (e.xg or 0), 3)
                cur["goal"] = cur["goal"] or (e.outcome or "").lower() == "goal"
        out.append({"id": e.id, "t": t, "period": e.period, "minute": e.minute, "second": e.second, "team": team,
                    "player": names.get(e.player_id), "player_id": e.player_id, "type": e.event_type, "outcome": (e.outcome or "").lower() or None,
                    "ok": succeeded(e), "x": e.x, "y": e.y, "end_x": e.end_x, "end_y": e.end_y, "xg": e.xg,
                    "key": _key_pass(e), "chain": cur["id"] if cur is not None and cur["team"] == team and takes_ball else None})
    return {"events": out, "chains": chains,
            "method": "Séquences reconstruites à partir des événements : une séquence s'arrête quand l'adversaire joue le ballon "
                      "(action avec ballon, interception, récupération, tacle gagné) ou après 20 s sans action de l'équipe en possession."}
