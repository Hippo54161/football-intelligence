"""Match Center: one match seen from both sides, computed from located events (provider or video-coded).

Every figure comes from the match's events and match lines; nothing is estimated here. Coordinates are kept
team-relative (each team attacking to the right); the front end mirrors the away team when both share a pitch.
"""
from __future__ import annotations

import math
from collections import Counter, defaultdict

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Club, Event, Match, Player, PlayerStat, TeamMatchStat
from .events_engine import (DEFENSIVE, defensive_map, dist_to_goal, grid, heatmaps, in_box, is_progressive, pass_map, shot_map, succeeded,
                            train_xt, xt_value)


def _xt_added(model: dict | None, e: Event) -> float | None:
    """Threat created by a completed pass or carry: xT(end) - xT(start). None when not applicable."""
    if not model or not model.get("available") or e.event_type not in ("pass", "carry") or e.end_x is None or e.x is None:
        return None
    if e.event_type == "pass" and not succeeded(e):
        return None
    return xt_value(model, e.end_x, e.end_y) - xt_value(model, e.x, e.y)


def _assist(e: Event) -> bool:
    return bool((e.extra or {}).get("assist"))


RATING_FORMULA = ("Note FI (formule ouverte, sur 10) = 6,0 + 0,9 × buts hors penalty + 0,45 × penalties marqués + 0,6 × passes décisives "
                  "+ 0,5 × xG hors penalty + 0,15 × passes clés + 1,0 × xT créé + 0,06 × dribbles réussis + 0,08 × (tacles gagnés + interceptions) "
                  "+ 0,03 × récupérations − 0,03 × ballons perdus + (précision de passe − 80) / 100 si au moins 10 passes ; bornée entre 3 et 10 ; "
                  "non calculée sous 15 minutes. Gardiens : formule à part (voir GK_FORMULA).")

GK_FORMULA = ("Note gardien (sur 10) = 6,0 + 0,3 × arrêts + 0,8 × buts évités "
              "(xG des tirs cadrés subis hors penalty − buts encaissés hors penalty ; négatif s'il encaisse plus que prévu) "
              "+ 0,1 × (ballons captés + sorties) "
              "+ (précision de passe − 70) / 100 si au moins 10 passes ; bornée entre 3 et 10 ; non calculée sous 15 minutes ni sans "
              "les actions de gardien (import StatsBomb détaillé). L'xG mesure l'occasion avant la frappe, pas la qualité du tir "
              "(xG après tir non publié en données ouvertes) : un arrêt sur une frappe imparable n'est pas mieux valorisé.")


def gk_rating(evs: list[Event], faced: list[Event], minutes: float | None) -> float | None:
    """Goalkeeper match rating from his keeper actions and the opponent shots faced while on the pitch."""
    if not minutes or minutes < 15 or not enriched(evs):
        return None
    d = detail_line(evs)   # a keeper with nothing to do has no keeper action: zeros, not missing
    on_target = [s for s in faced if (s.outcome or "").lower() in ("goal", "saved") and (s.situation or "") != "penalty"]
    conceded = sum(1 for s in on_target if (s.outcome or "").lower() == "goal")
    prevented = sum(s.xg or 0 for s in on_target) - conceded
    passes = [e for e in evs if e.event_type == "pass"]
    r = 6.0 + 0.3 * d.get("gk_saves", 0) + 0.8 * prevented + 0.1 * (d.get("gk_claims", 0) + d.get("gk_sweeper", 0))
    if len(passes) >= 10:
        r += (sum(1 for e in passes if succeeded(e)) / len(passes) * 100 - 70) / 100
    return round(min(10.0, max(3.0, r)), 1)


def _faced(opp_shots: list[Event], starter: bool, minutes: float | None, end: int) -> list[Event]:
    """Opponent shots while the player was on the pitch (starter: from kick-off; substitute: until the end)."""
    if not minutes:
        return []
    lo, hi = (0, minutes) if starter else (end - minutes, end + 1)
    return [s for s in opp_shots if lo <= (s.minute or 0) <= hi]


def rating(line: dict, minutes: float | None, position: str | None = None) -> float | None:
    if not minutes or minutes < 15 or (position or "").upper() == "GK":
        return None
    pen = line.get("pen_goals", 0)
    npxg = line.get("npxg") if line.get("npxg") is not None else (line["xg"] or 0)
    r = (6.0 + 0.9 * (line["goals"] - pen) + 0.45 * pen + 0.6 * line.get("assists", 0) + 0.5 * (npxg or 0) + 0.15 * line["key_passes"]
         + 1.0 * (line.get("xt") or 0) + 0.06 * line["dribbles_ok"] + 0.08 * (line["tackles_won"] + line["interceptions"])
         + 0.03 * line["recoveries"] - 0.03 * line["lost"])
    if line["passes"] >= 10 and line["pass_pct"] is not None:
        r += (line["pass_pct"] - 80) / 100
    return round(min(10.0, max(3.0, r)), 1)


def _key_pass(e: Event) -> bool:
    return bool((e.extra or {}).get("key_pass") or (e.extra or {}).get("assist"))


def _prog(e: Event) -> bool:
    return e.end_x is not None and e.x is not None and is_progressive(e.x, e.y, e.end_x, e.end_y)


def _player_line(evs: list[Event], model: dict | None = None) -> dict:
    passes = [e for e in evs if e.event_type == "pass"]
    xts = [v for v in (_xt_added(model, e) for e in evs) if v is not None]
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
        "assists": sum(_assist(e) for e in passes),
        "pen_goals": sum(1 for e in shots if (e.outcome or "") == "goal" and (e.situation or "") == "penalty"),
        "npxg": round(sum(e.xg for e in shots if e.xg is not None and (e.situation or "") != "penalty"), 2) if xg else None,
        "xt": round(sum(v for v in xts if v > 0), 3) if xts else None,
    }


def _x(e: Event) -> dict:
    return e.extra or {}


def enriched(evs: list[Event]) -> bool:
    """True when the events carry the detailed StatsBomb attributes (pressure, pass height, freeze frames, fouls...)."""
    return any("up" in _x(e) for e in evs)


def detail_line(evs: list[Event]) -> dict:
    """Detailed indicators that need the enriched import; {} otherwise (unknown, never zero)."""
    if not enriched(evs):
        return {}
    passes = [e for e in evs if e.event_type == "pass"]
    up = [e for e in passes if _x(e).get("up")]
    carries = [e for e in evs if e.event_type == "carry" and e.end_x is not None and e.x is not None]
    gain = [dist_to_goal(e.x, e.y) - dist_to_goal(e.end_x, e.end_y) for e in carries]
    gk = Counter(_x(e).get("gk") for e in evs if e.event_type == "keeper")
    aw = sum(1 for e in evs if _x(e).get("aw"))
    al = sum(1 for e in evs if e.event_type == "aerial")
    height = Counter(_x(e).get("h") for e in passes)
    kinds = Counter(_x(e).get("pt", "open") for e in passes)
    xa = [_x(e)["xa"] for e in passes if _x(e).get("xa") is not None]
    out = {
        "xa": round(sum(xa), 2), "passes_under_pressure": len(up), "pressure_pass_pct": _pct(up),
        "ground_passes": height.get("ground", 0), "low_passes": height.get("low", 0), "high_passes": height.get("high", 0),
        "crosses": sum(1 for e in passes if _x(e).get("cr")), "crosses_pct": _pct([e for e in passes if _x(e).get("cr")]),
        "through_balls": sum(1 for e in passes if _x(e).get("tb")), "switches": sum(1 for e in passes if _x(e).get("sw")),
        "cut_backs": sum(1 for e in passes if _x(e).get("cb")),
        "set_piece_passes": sum(v for k, v in kinds.items() if k not in ("open", None)),
        "carries": len(carries), "carry_progress_m": round(sum(g for g in gain if g > 0)),
        "progressive_carries": sum(1 for e in carries if is_progressive(e.x, e.y, e.end_x, e.end_y)),
        "actions_under_pressure": sum(1 for e in evs if _x(e).get("up") and e.event_type in ("pass", "carry", "dribble", "shot")),
        "aerials_won": aw, "aerials_lost": al, "aerial_pct": round(aw / (aw + al) * 100) if aw + al else None,
        "fouls": sum(1 for e in evs if e.event_type == "foul"), "fouls_won": sum(1 for e in evs if e.event_type == "foul_won"),
        "cards": [_x(e)["card"] for e in evs if e.event_type == "foul" and _x(e).get("card")],
    }
    if gk:
        saves, conceded = gk.get("save", 0), gk.get("conceded", 0)
        out |= {"gk_saves": saves, "gk_conceded": conceded, "gk_save_pct": round(saves / (saves + conceded) * 100) if saves + conceded else None,
                "gk_claims": gk.get("claim", 0), "gk_punches": gk.get("punch", 0), "gk_sweeper": gk.get("sweeper", 0) + gk.get("smother", 0)}
    return out


def _team_rows(ev: dict[str, list[Event]], tms: dict[str, dict], goals: dict[str, int | None], model: dict | None = None) -> list[dict]:
    def per(side: str) -> dict:
        evs = ev[side]
        if not evs:   # no events imported for this team: unknown, never zero
            return {k: None for k in ("xg", "shots", "on_target", "big_chances", "xg_per_shot", "passes", "pass_pct", "progressive_passes",
                                      "final_third_passes", "box_entries", "dribbles_ok", "tackles_won", "interceptions", "recoveries",
                                      "high_regains", "pressures", "_ft", "xt", "deep_completions", "long_balls",
                                      "long_balls_pct", "crosses", "box_touches", "shots_in_box_pct", "avg_shot_distance", "_def_high",
                                      "_own_passes")} | {"goals": goals[side], "possession": (tms.get(side) or {}).get("possession")}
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
            "xt": round(sum(v for v in (_xt_added(model, e) for e in evs) if v is not None and v > 0), 2) if model and model.get("available") else None,
            "deep_completions": sum(1 for e in ok if e.end_x is not None and dist_to_goal(e.end_x, e.end_y) <= 20 and not in_box(e.x, e.y)),
            "long_balls": sum(1 for e in passes if e.end_x is not None and _length(e) >= 32),
            "long_balls_pct": _pct([e for e in passes if e.end_x is not None and _length(e) >= 32]),
            "crosses": (tms.get(side) or {}).get("crosses"),
            "box_touches": sum(1 for e in evs if e.event_type in ("ball_receipt", "carry", "pass", "shot", "dribble") and e.x is not None and in_box(e.x, e.y)),
            "shots_in_box_pct": round(sum(1 for e in shots if in_box(e.x, e.y)) / len(shots) * 100) if shots else None,
            "avg_shot_distance": round(sum(dist_to_goal(e.x, e.y) for e in shots) / len(shots), 1) if shots else None,
            "_def_high": sum(1 for e in evs if e.event_type in ("tackle", "interception", "foul") and e.x is not None and e.x >= 40),
            "_own_passes": sum(1 for e in passes if e.x is not None and e.x < 60),
            "_ft": ft,
            **_team_detail(evs),
        }
    h, a = per("home"), per("away")
    for k in DETAIL_TEAM_KEYS:
        h.setdefault(k, None); a.setdefault(k, None)
    # PPDA: opponent passes in their own 60 % divided by our tackles + interceptions in the opponent's 60 %
    for me, opp in ((h, a), (a, h)):
        me["ppda"] = round(opp["_own_passes"] / me["_def_high"], 1) if me.get("_def_high") and opp.get("_own_passes") is not None else None
    ppda_fouls = enriched(ev["home"] + ev["away"])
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
        ("xt", "xT créé (menace par passes et conduites)"), ("deep_completions", "Passes réussies à moins de 20 m du but"),
        ("box_touches", "Ballons touchés dans la surface"), ("shots_in_box_pct", "Tirs dans la surface (%)"),
        ("avg_shot_distance", "Distance moyenne des tirs (m)"), ("long_balls", "Longs ballons (≥ 32 m)"),
        ("long_balls_pct", "Longs ballons réussis (%)"), ("crosses", "Centres"),
        ("pressure_pass_pct", "Passes réussies sous pression (%)"), ("through_balls", "Passes en profondeur"), ("switches", "Renversements de jeu"),
        ("carry_progress_m", "Mètres gagnés en conduite"), ("aerial_pct", "Duels aériens gagnés (%)"), ("fouls", "Fautes commises"),
        ("gk_saves", "Arrêts du gardien"), ("ppda", "PPDA (passes adverses dans leurs 60 % par tacle, interception ou faute ; bas = pressing intense)" if ppda_fouls else
                 "PPDA hors fautes (passes adverses par tacle/interception haut ; bas = pressing ; fautes non stockées, valeur plus haute que le PPDA usuel)"),
    ]
    return [{"key": k, "label": lab, "home": h[k], "away": a[k]} for k, lab in labels if h[k] is not None or a[k] is not None]


DETAIL_TEAM_KEYS = ("pressure_pass_pct", "through_balls", "switches", "carry_progress_m", "aerial_pct", "fouls", "gk_saves")


def _team_detail(evs: list[Event]) -> dict:
    d = detail_line(evs)
    return {k: d.get(k) for k in DETAIL_TEAM_KEYS}


def segments(ev: dict[str, list[Event]], model: dict | None) -> list[dict]:
    """Match split into 15-minute blocks: xG, threat created (xT), passes and share of passes per team."""
    last = max([e.minute or 0 for s in ev.values() for e in s] or [90])
    extra_time = last >= 95
    bounds = [(a, a + 15) for a in range(0, 75, 15)] + ([(75, 90), (90, 105), (105, 200)] if extra_time else [(75, 200)])
    out = []
    for a, b in bounds:
        row = {"label": f"{a}-{b}'" if b < 200 else f"{a}-{'120+' if extra_time else '90+'}'", "from": a, "to": b}
        for side, evs in ev.items():
            sel = [e for e in evs if a <= (e.minute or 0) < b]
            row[f"{side}_xg"] = round(sum(e.xg or 0 for e in sel if e.event_type == "shot"), 2)
            row[f"{side}_shots"] = sum(1 for e in sel if e.event_type == "shot")
            row[f"{side}_xt"] = round(sum(v for v in (_xt_added(model, e) for e in sel) if v and v > 0), 2)
            row[f"{side}_passes"] = sum(1 for e in sel if e.event_type == "pass")
        tot = row["home_passes"] + row["away_passes"]
        row["home_share"] = round(row["home_passes"] / tot * 100) if tot else None
        row["away_share"] = 100 - row["home_share"] if tot else None
        out.append(row)
    return out


def _length(e: Event) -> float:
    """Pass length in metres."""
    return math.hypot((e.end_x - e.x) * 1.05, (e.end_y - e.y) * 0.68)


def _pct(passes: list[Event]) -> int | None:
    return round(sum(1 for e in passes if succeeded(e)) / len(passes) * 100) if passes else None


def momentum(ev: dict[str, list[Event]], model: dict | None, last: int) -> list[dict]:
    """Per-minute threat (xT created by completed passes and carries + xG of shots) for each team, smoothed over
    3 minutes; 'net' > 0 means the home side was the more dangerous."""
    raw = {side: [0.0] * (last + 1) for side in ev}
    for side, evs in ev.items():
        for e in evs:
            m = min(last, e.minute or 0)
            if e.event_type == "shot":
                raw[side][m] += e.xg or 0
            else:
                v = _xt_added(model, e)
                if v and v > 0:
                    raw[side][m] += v
    out = []
    for m in range(last + 1):
        win = range(max(0, m - 1), min(last, m + 1) + 1)
        h = sum(raw["home"][k] for k in win) / len(win)
        a = sum(raw["away"][k] for k in win) / len(win)
        out.append({"minute": m, "home": round(h, 3), "away": round(a, 3), "net": round(h - a, 3)})
    return out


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
    names = {pid: p.short_name or p.name for pid, p in players.items()}
    events = list(db.scalars(select(Event).where(Event.match_id == match_id).order_by(Event.period, Event.minute, Event.second)))
    model = train_xt(db) if events else None
    ev = {"home": [e for e in events if e.club_id == m.home_club_id], "away": [e for e in events if e.club_id == m.away_club_id]}
    tms = {clubs[t.club_id]: (t.stats or {}) for t in db.scalars(select(TeamMatchStat).where(TeamMatchStat.match_id == match_id))
           if t.club_id in clubs}
    by_player: dict[int, list[Event]] = defaultdict(list)
    for e in events:
        if e.player_id:
            by_player[e.player_id].append(e)
    lineups: dict[str, list] = {"home": [], "away": []}
    end_minute = max([e.minute or 0 for e in events] or [90])
    for ln in db.scalars(select(PlayerStat).where(PlayerStat.match_id == match_id, PlayerStat.granularity == "match")):
        side = clubs.get(ln.club_id)
        if not side:
            continue
        st = ln.stats or {}
        p = players.get(ln.player_id)
        lineups[side].append({"player_id": ln.player_id, "name": names.get(ln.player_id, "?"), "position": ln.position or (p.position if p else None),
                              "full_name": p.name if p else None, "nationality": p.nationality if p else None, "photo_url": p.photo_url if p else None,
                              "photo_credit": p.photo_credit if p else None, "photo_page": p.photo_page if p else None,
                              "photo_checked": p.photo_checked if p else None,
                              "shirt": getattr(p, "shirt_number", None) if p else None, "minutes": st.get("minutes"),
                              "starter": st.get("starts") in (1, 1.0, True), **_player_line(by_player.get(ln.player_id, []), model)})
        row = lineups[side][-1]
        if (row["position"] or "").upper() == "GK":
            opp = [e for e in ev["away" if side == "home" else "home"] if e.event_type == "shot"]
            row["rating"] = gk_rating(by_player.get(ln.player_id, []), _faced(opp, row["starter"], st.get("minutes"), end_minute), st.get("minutes"))
        else:
            row["rating"] = rating(row, st.get("minutes"), row["position"])
    for side in lineups:
        lineups[side].sort(key=lambda r: (not r["starter"], -(r["minutes"] or 0)))
    assisters = _assisters(events, names)
    shots = [{"team": side, "player_id": e.player_id, "player": names.get(e.player_id), "period": e.period, "minute": e.minute,
              "second": e.second, "x": e.x, "y": e.y, "xg": e.xg, "outcome": (e.outcome or "").lower() or None,
              "body_part": e.body_part, "situation": e.situation, "under_pressure": _x(e).get("up"), "technique": _x(e).get("tech"),
              "first_time": bool(_x(e).get("ft")), "one_on_one": bool(_x(e).get("oo")), "goal_y": _x(e).get("gy"), "goal_z": _x(e).get("gz"),
              "freeze": _x(e).get("ff"), "assist_by": assisters.get(e.id)}
             for side in ("home", "away") for e in ev[side] if e.event_type == "shot" and e.x is not None]
    starters = {side: {r["player_id"] for r in lineups[side] if r["starter"]} or {r["player_id"] for r in lineups[side]} for side in lineups}
    defence = {side: [{"x": e.x, "y": e.y, "type": e.event_type, "won": succeeded(e), "player": names.get(e.player_id), "minute": e.minute}
                      for e in ev[side] if e.event_type in DEFENSIVE and e.x is not None] for side in ev}
    goals = {"home": m.home_goals, "away": m.away_goals}
    has_xg = any(s["xg"] is not None for s in shots)
    return {
        "match": {"id": m.id, "date": m.date, "competition": m.competition, "season": m.season, "stage": m.stage,
                  "home": {"id": m.home_club_id, "name": cname.get(m.home_club_id)}, "away": {"id": m.away_club_id, "name": cname.get(m.away_club_id)},
                  "score": goals},
        "available": bool(events), "events": len(events),
        "team_stats": _team_rows(ev, tms, goals, model),
        "momentum": momentum(ev, model, max([e.minute or 0 for e in events] or [90])) if events else [],
        "segments": segments(ev, model) if events else [],
        "enriched": enriched(events),
        "xt_model": {k: v for k, v in (model or {}).items() if k in ("available", "n_moves", "n_shots", "method", "limits", "reason")},
        "rating_formula": RATING_FORMULA, "gk_formula": GK_FORMULA,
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
            None if not events or enriched(events) else "Données détaillées absentes (pression, types de passes, positions au moment du tir, fautes, arrêts) : "
            "réimportez le match depuis « Données → Matchs StatsBomb », option « Réimporter les matchs déjà présents ».",
            "Possession : valeur importée (fournisseur ou estimation vidéo) ; les autres indicateurs sont recalculés à partir des événements.",
        ] if n],
    }


def _assisters(events: list[Event], names: dict[int, str]) -> dict[int, str]:
    """Shot id -> name of the player whose key pass (or assist) set it up: the last such pass of the same team before the shot."""
    out, last = {}, {}
    for e in sorted(events, key=lambda e: (e.period or 1, e.minute or 0, e.second or 0, e.id)):
        if e.event_type == "pass" and _key_pass(e):
            last[e.club_id] = (e, (e.minute or 0) * 60 + (e.second or 0))
        elif e.event_type == "shot" and e.club_id in last:
            p, t = last.pop(e.club_id)
            if (e.minute or 0) * 60 + (e.second or 0) - t <= 15:
                out[e.id] = names.get(p.player_id)
    return out


def highlights(evs: list[Event], chain_of: dict[int, int | None]) -> list[dict]:
    """Key moments of one player in one match, in time order (from events only)."""
    out = []
    for e in sorted(evs, key=lambda e: (e.period or 1, e.minute or 0, e.second or 0, e.id)):
        kind = None
        o = (e.outcome or "").lower()
        if e.event_type == "shot":
            kind = ("goal", "But") if o == "goal" else ("big_chance", "Grosse occasion manquée") if (e.xg or 0) >= 0.3 else ("shot", "Tir")
        elif e.event_type == "pass" and _assist(e):
            kind = ("assist", "Passe décisive")
        elif e.event_type == "pass" and _key_pass(e):
            kind = ("key_pass", "Passe clé")
        elif e.event_type in ("pass", "carry") and succeeded(e) is not False and e.end_x is not None and in_box(e.end_x, e.end_y) and not in_box(e.x, e.y):
            kind = ("box_entry", "Entrée dans la surface" + (" (conduite)" if e.event_type == "carry" else " (passe)"))
        elif e.event_type == "dribble" and succeeded(e):
            kind = ("dribble", "Dribble réussi")
        elif e.event_type in ("interception", "recovery") and e.x is not None and e.x >= 60:
            kind = ("high_regain", "Récupération haute")
        elif e.event_type == "tackle" and succeeded(e):
            kind = ("tackle", "Tacle gagné")
        elif e.event_type == "keeper" and _x(e).get("gk") == "save":
            kind = ("save", "Arrêt")
        if kind:
            out.append({"id": e.id, "kind": kind[0], "label": kind[1], "period": e.period, "minute": e.minute, "second": e.second,
                        "t": (e.minute or 0) * 60 + (e.second or 0), "x": e.x, "y": e.y, "end_x": e.end_x, "end_y": e.end_y,
                        "xg": e.xg, "outcome": o or None, "chain": chain_of.get(e.id)})
    return out


def season_rating(db: Session, player_id: int, season: str | None = None, model: dict | None = None) -> dict:
    """Season rating on the same /10 scale as the Match Center: average of the player's match ratings,
    weighted by minutes. Only matches with located events and at least 15 minutes are rated."""
    q = select(PlayerStat).where(PlayerStat.player_id == player_id, PlayerStat.granularity == "match", PlayerStat.match_id.is_not(None))
    if season:
        q = q.where(PlayerStat.season == season)
    lines = list(db.scalars(q))
    if not lines:
        return {"available": False, "rating": None, "rated_matches": 0, "matches": [], "reason": "Aucun match pour ce joueur."}
    evs: dict[int, list[Event]] = defaultdict(list)
    for e in db.scalars(select(Event).where(Event.player_id == player_id, Event.match_id.in_([ln.match_id for ln in lines]))):
        evs[e.match_id].append(e)
    model = model if model is not None else (train_xt(db) if evs else None)
    mids = [ln.match_id for ln in lines]
    opp_shots: dict[tuple[int, int | None], list[Event]] = defaultdict(list)
    ends: dict[int, int] = {}
    if any((ln.position or "").upper() == "GK" for ln in lines):
        for e in db.scalars(select(Event).where(Event.match_id.in_(mids))):
            ends[e.match_id] = max(ends.get(e.match_id, 0), e.minute or 0)
            if e.event_type == "shot":
                opp_shots[(e.match_id, e.club_id)].append(e)
    stages = {m.id: m.stage for m in db.scalars(select(Match).where(Match.id.in_(mids)))}
    out = []
    for ln in sorted(lines, key=lambda x: str(x.date or "")):
        st = ln.stats or {}
        minutes = st.get("minutes")
        if not evs.get(ln.match_id):
            r = None
        elif (ln.position or "").upper() == "GK":
            faced = [s for (mid, cid), shots in opp_shots.items() if mid == ln.match_id and cid != ln.club_id for s in shots]
            r = gk_rating(evs[ln.match_id], _faced(faced, st.get("starts") in (1, 1.0, True), minutes, ends.get(ln.match_id, 90)), minutes)
        else:
            r = rating(_player_line(evs[ln.match_id], model), minutes, ln.position)
        out.append({"match_id": ln.match_id, "date": str(ln.date) if ln.date else None, "opponent": ln.opponent,
                    "venue": ln.venue, "stage": stages.get(ln.match_id), "minutes": minutes, "position": ln.position, "rating": r})
    rated = [m for m in out if m["rating"] is not None]
    w = sum(m["minutes"] or 0 for m in rated)
    avg = round(sum(m["rating"] * (m["minutes"] or 0) for m in rated) / w, 1) if w else None
    gk = all((ln.position or "").upper() == "GK" for ln in lines)
    return {"available": avg is not None, "rating": avg, "rated_matches": len(rated), "matches": out,
            "best": max(rated, key=lambda m: m["rating"]) if rated else None,
            "reason": None if avg is not None else ("Gardien : note calculable seulement avec les actions de gardien (réimport StatsBomb détaillé)." if gk
                                                    else "Aucun match avec événements localisés et au moins 15 minutes jouées."),
            "method": ("Moyenne des notes de match du gardien (formule gardien, sur 10), pondérée par les minutes jouées." if gk else
                       "Moyenne des notes de match (même formule que le Match Center, sur 10), pondérée par les minutes jouées.")}


def match_player(db: Session, match_id: int, player_id: int) -> dict:
    evs = list(db.scalars(select(Event).where(Event.match_id == match_id, Event.player_id == player_id)))
    names = {p.id: p.short_name or p.name for p in db.scalars(select(Player))}
    if not evs:
        return {"available": False, "player": names.get(player_id), "reason": "Aucune action localisée pour ce joueur dans ce match."}
    return {"available": True, "player": names.get(player_id), "line": _player_line(evs, train_xt(db)), "detail": detail_line(evs),
            "enriched": enriched(evs), "heatmaps": heatmaps(evs),
            "passes": pass_map(evs, names), "shots": shot_map(evs), "defensive": defensive_map(evs), "events": len(evs),
            "points": [{"x": round(e.x, 1), "y": round(e.y, 1), "type": e.event_type, "minute": e.minute} for e in evs if e.x is not None],
            "highlights": highlights(evs, {x["id"]: x["chain"] for x in match_events(db, match_id)["events"]})}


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
    names = {p.id: p.short_name or p.name for p in db.scalars(select(Player))}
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
