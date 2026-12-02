"""Event-level engine: filters, tactical maps, xT, influence and advanced indicators.

Coordinate convention (all imported events are normalised to it):
  x 0-100 = own goal line -> opponent goal line (attacking left to right)
  y 0-100 = left touchline -> right touchline
Metric conversion uses a 105 x 68 m pitch.

Every indicator carries a ``definition``, a ``method`` and a ``data_class``:
  measured   - counted directly from provider events
  provider   - value supplied by the provider (e.g. shot xG)
  calculated - deterministic computation documented here
  estimated  - approximation with known bias (stated in ``limits``)
  missing    - cannot be computed from the available data
"""
from __future__ import annotations

import math
from collections import Counter, defaultdict
from dataclasses import dataclass

import numpy as np
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import Event, Match, Player, PlayerStat, TeamMatchStat

L, W = 105.0, 68.0
GRID_X, GRID_Y = 12, 8
ON_BALL = {"pass", "carry", "dribble", "shot", "ball_receipt", "dispossessed", "miscontrol"}
DEFENSIVE = {"tackle", "interception", "recovery", "clearance", "pressure", "block", "duel", "aerial", "error"}
OK = {"complete", "completed", "success", "successful", "won", "goal", "saved", "1", "true"}
FAIL = {"incomplete", "fail", "failed", "lost", "off_target", "blocked", "0", "false", "out"}
BOX_X, BOX_Y0, BOX_Y1 = 100 * (L - 16.5) / L, 100 * 13.84 / W, 100 * 54.16 / W


@dataclass
class Filters:
    season: str | None = None
    match_id: int | None = None
    period: int | None = None
    minute_from: int | None = None
    minute_to: int | None = None
    phase: str | None = None  # offensive | defensive
    match_ids: tuple | None = None  # restrict to these matches (e.g. last N)


def succeeded(e) -> bool | None:
    o = (e.outcome or "").strip().lower()
    if o in OK:
        return True
    if o in FAIL:
        return False
    return None


def dist_to_goal(x, y) -> float:
    return math.hypot(L - x * L / 100, W / 2 - y * W / 100)


def is_progressive(x, y, ex, ey) -> bool:
    """Opta-style rule: ball moved >= 30 m closer to goal within own half, >= 15 m when crossing
    halfway, >= 10 m within the opponent half."""
    gain = dist_to_goal(x, y) - dist_to_goal(ex, ey)
    if x < 50 and ex < 50:
        return gain >= 30
    if x < 50 <= ex:
        return gain >= 15
    return gain >= 10


def direction(x, y, ex, ey) -> str:
    dx, dy = (ex - x) * L / 100, (ey - y) * W / 100
    if math.hypot(dx, dy) < 1e-6:
        return "lateral"
    ang = math.degrees(math.atan2(dy, dx))
    if -45 <= ang <= 45:
        return "forward"
    if ang >= 135 or ang <= -135:
        return "backward"
    return "lateral"


def in_box(x, y) -> bool:
    return x >= BOX_X and BOX_Y0 <= y <= BOX_Y1


def _t(e) -> int:
    return e.minute * 60 + e.second


# ------------------------------------------------------------------ loading
def load_events(db: Session, f: Filters, player_id: int | None = None, club_id: int | None = None) -> list[Event]:
    q = select(Event)
    if player_id:
        q = q.where(Event.player_id == player_id)
    if club_id:
        q = q.where(Event.club_id == club_id)
    if f.match_id:
        q = q.where(Event.match_id == f.match_id)
    if f.match_ids:
        q = q.where(Event.match_id.in_(f.match_ids))
    if f.season:
        q = q.join(Match, Match.id == Event.match_id).where(Match.season == f.season)
    if f.period:
        q = q.where(Event.period == f.period)
    if f.minute_from is not None:
        q = q.where(Event.minute >= f.minute_from)
    if f.minute_to is not None:
        q = q.where(Event.minute <= f.minute_to)
    evs = list(db.scalars(q))
    if f.phase == "offensive":
        evs = [e for e in evs if e.event_type in ON_BALL]
    elif f.phase == "defensive":
        evs = [e for e in evs if e.event_type in DEFENSIVE]
    return evs


def minutes_in_scope(db: Session, player_id: int, f: Filters, match_ids: set[int]) -> tuple[float, list[str]]:
    """Playing minutes inside the filter window. Without substitution timestamps, a starter is assumed
    on the pitch from 0' and a substitute until 90' (stated as an assumption)."""
    notes: list[str] = []
    q = select(PlayerStat).where(PlayerStat.player_id == player_id, PlayerStat.granularity == "match")
    if f.match_id:
        q = q.where(PlayerStat.match_id == f.match_id)
    elif f.season:
        q = q.where(PlayerStat.season == f.season)
    lines = [ln for ln in db.scalars(q) if ln.match_id in match_ids]
    lo = f.minute_from if f.minute_from is not None else (45 if f.period == 2 else 0)
    hi = f.minute_to if f.minute_to is not None else (45 if f.period == 1 else 90)
    total = 0.0
    for ln in lines:
        m = (ln.stats or {}).get("minutes") or 0
        started = (ln.stats or {}).get("starts")
        a, b = (0, m) if started in (1, 1.0, None) else (90 - m, 90)
        total += max(0.0, min(b, hi) - max(a, lo))
    if lo > 0 or hi < 90:
        notes.append("Minutes de la fenêtre estimées : titulaire supposé présent dès la 1re minute, remplaçant jusqu'à la 90e "
                     "(heures de remplacement absentes des données).")
    return total, notes


# ------------------------------------------------------------------ heatmaps
def grid(points, bins=(GRID_X, GRID_Y)) -> list[list[int]]:
    if not points:
        return np.zeros((bins[1], bins[0]), dtype=int).tolist()
    xs, ys = zip(*points)
    H, _, _ = np.histogram2d(xs, ys, bins=bins, range=[[0, 100], [0, 100]])
    return H.T.astype(int).tolist()


def heatmaps(evs: list[Event]) -> dict:
    layers = {
        "activity": ("Activité (toutes actions)", lambda e: True),
        "receptions": ("Réceptions du ballon", lambda e: e.event_type == "ball_receipt"),
        "passes": ("Origine des passes", lambda e: e.event_type == "pass"),
        "defensive": ("Interventions défensives", lambda e: e.event_type in DEFENSIVE),
        "offensive": ("Actions offensives", lambda e: e.event_type in ON_BALL and e.event_type != "ball_receipt"),
        "pressing": ("Pressings", lambda e: e.event_type == "pressure"),
        "recoveries": ("Récupérations (récup., interceptions, tacles gagnés)", lambda e: _won_ball(e)),
    }
    out = {}
    for key, (label, pred) in layers.items():
        pts = [(e.x, e.y) for e in evs if e.x is not None and e.y is not None and pred(e)]
        out[key] = {"label": label, "n": len(pts), "grid": grid(pts)}
    return {"layers": out, "bins": [GRID_X, GRID_Y], "data_class": "measured",
            "method": "Comptage des actions localisées par case (12 × 8) ; la couleur indique un volume, pas une qualité.",
            "limits": ["Les déplacements sans ballon ne sont visibles qu'avec des données de tracking ; "
                       "la carte reflète uniquement les actions enregistrées."]}


# ------------------------------------------------------------------ passes
def pass_map(evs: list[Event], names: dict[int, str]) -> dict:
    passes = []
    for e in evs:
        if e.event_type != "pass" or e.x is None or e.end_x is None:
            continue
        length = math.hypot((e.end_x - e.x) * L / 100, (e.end_y - e.y) * W / 100)
        flags = e.extra or {}
        passes.append({
            "id": e.id, "match_id": e.match_id, "minute": e.minute, "x": e.x, "y": e.y, "end_x": e.end_x, "end_y": e.end_y,
            "complete": succeeded(e), "length_m": round(length, 1), "direction": direction(e.x, e.y, e.end_x, e.end_y),
            "progressive": is_progressive(e.x, e.y, e.end_x, e.end_y), "long": length >= 32,
            "into_final_third": e.x < 66.7 <= e.end_x, "into_box": in_box(e.end_x, e.end_y) and not in_box(e.x, e.y),
            "key_pass": bool(flags.get("key_pass")), "assist": bool(flags.get("assist")),
            "recipient": names.get(e.recipient_id),
        })

    def share(pred):
        sel = [p for p in passes if pred(p)]
        ok = sum(1 for p in sel if p["complete"])
        return {"attempted": len(sel), "completed": ok, "accuracy": round(ok / len(sel) * 100, 1) if sel else None}

    summary = {
        "all": share(lambda p: True), "forward": share(lambda p: p["direction"] == "forward"),
        "lateral": share(lambda p: p["direction"] == "lateral"), "backward": share(lambda p: p["direction"] == "backward"),
        "progressive": share(lambda p: p["progressive"]), "long": share(lambda p: p["long"]),
        "into_final_third": share(lambda p: p["into_final_third"]), "into_box": share(lambda p: p["into_box"]),
        "key_passes": sum(p["key_pass"] for p in passes), "assists": sum(p["assist"] for p in passes),
        "avg_length_m": round(float(np.mean([p["length_m"] for p in passes])), 1) if passes else None,
    }
    partners = Counter(p["recipient"] for p in passes if p["complete"] and p["recipient"])
    return {"passes": passes, "n": len(passes), "summary": summary,
            "top_partners": [{"name": k, "passes": v} for k, v in partners.most_common(8)],
            "through_balls": "Non disponible : nécessite l'indicateur « passe en profondeur » du fournisseur ou des données "
                             "de tracking (position de la ligne défensive).",
            "definitions": {
                "progressive": "Rapproche le ballon du but adverse d'au moins 30 m (dans son camp), 15 m (en franchissant "
                               "la ligne médiane) ou 10 m (dans le camp adverse).",
                "long": "Longueur ≥ 32 m.",
                "direction": "Avant/arrière : angle à moins de 45° de l'axe du terrain ; sinon latérale.",
                "into_box": "Passe terminant dans la surface adverse sans y avoir commencé."},
            "data_class": "calculated"}


def pass_network(player_id: int, evs_team: list[Event], names: dict[int, str]) -> dict:
    """Connections of the player with teammates + average positions of everyone involved."""
    links: Counter = Counter()
    pos: dict[int, list] = defaultdict(list)
    for e in evs_team:
        if e.x is not None and e.event_type in ON_BALL and e.player_id:
            pos[e.player_id].append((e.x, e.y))
        if e.event_type == "pass" and succeeded(e) and e.recipient_id and player_id in (e.player_id, e.recipient_id):
            links[(e.player_id, e.recipient_id)] += 1
    involved = {a for a, _ in links} | {b for _, b in links}
    nodes = [{"player_id": pid, "name": names.get(pid, str(pid)), "focus": pid == player_id,
              "x": round(float(np.mean([p[0] for p in pos[pid]])), 1), "y": round(float(np.mean([p[1] for p in pos[pid]])), 1)}
             for pid in involved if pos.get(pid)]
    return {"nodes": nodes, "edges": [{"from": a, "to": b, "count": c} for (a, b), c in links.most_common() if c >= 2],
            "method": "Passes réussies données et reçues par le joueur ; nœud = position moyenne des actions avec ballon.",
            "data_class": "calculated"}


# ------------------------------------------------------------------ shots
def shot_map(evs: list[Event]) -> dict:
    shots = []
    for e in evs:
        if e.event_type != "shot" or e.x is None:
            continue
        o = (e.outcome or "").lower()
        shots.append({"id": e.id, "match_id": e.match_id, "minute": e.minute, "x": e.x, "y": e.y, "outcome": o or None,
                      "goal": o == "goal", "on_target": o in ("goal", "saved"), "blocked": o == "blocked",
                      "body_part": e.body_part, "situation": e.situation, "distance_m": round(dist_to_goal(e.x, e.y), 1),
                      "xg": e.xg})
    xg_known = [s["xg"] for s in shots if s["xg"] is not None]
    goals = sum(s["goal"] for s in shots)
    summary = {
        "shots": len(shots), "goals": goals, "on_target": sum(s["on_target"] for s in shots),
        "blocked": sum(s["blocked"] for s in shots), "off_target": sum(1 for s in shots if s["outcome"] == "off_target"),
        "xg": round(sum(xg_known), 2) if xg_known else None,
        "xg_per_shot": round(sum(xg_known) / len(xg_known), 3) if xg_known else None,
        "goals_minus_xg": round(goals - sum(xg_known), 2) if xg_known and len(xg_known) == len(shots) else None,
        "avg_distance_m": round(float(np.mean([s["distance_m"] for s in shots])), 1) if shots else None,
        "in_box_share": round(sum(in_box(s["x"], s["y"]) for s in shots) / len(shots) * 100, 1) if shots else None,
        "by_body_part": dict(Counter(s["body_part"] or "inconnu" for s in shots)),
        "by_situation": dict(Counter(s["situation"] or "inconnue" for s in shots)),
    }
    return {"shots": shots, "summary": summary,
            "xg_note": ("xG fourni par la source de données. Aucun xG n'est estimé par la plateforme lorsqu'il est absent."
                        if xg_known else "Aucun xG par tir dans les données : qualité des occasions non évaluable."),
            "data_class": "provider" if xg_known else "measured"}


# ------------------------------------------------------------------ defensive / dribbles
def defensive_map(evs: list[Event]) -> dict:
    acts = [{"id": e.id, "match_id": e.match_id, "minute": e.minute, "type": e.event_type, "x": e.x, "y": e.y,
             "success": succeeded(e)} for e in evs if e.event_type in DEFENSIVE and e.x is not None]
    by_type = {}
    for t in sorted({a["type"] for a in acts}):
        sel = [a for a in acts if a["type"] == t]
        known = [a for a in sel if a["success"] is not None]
        won = sum(1 for a in known if a["success"])
        by_type[t] = {"n": len(sel), "won": won, "success_rate": round(won / len(known) * 100, 1) if known else None}
    xs = [a["x"] for a in acts if a["type"] != "pressure"]
    high = sum(1 for a in acts if a["x"] >= 60 and (a["type"] in ("recovery", "interception")
                                                   or (a["type"] == "tackle" and a["success"])))
    return {"actions": acts, "by_type": by_type,
            "avg_height_m": round(float(np.mean(xs)) * L / 100, 1) if xs else None, "high_recoveries": high,
            "definitions": {"avg_height_m": "Distance moyenne (m) des interventions défensives depuis sa propre ligne de but.",
                            "high_recoveries": "Récupérations, interceptions et tacles gagnés à ≥ 60 % de la longueur du terrain."},
            "data_class": "measured"}


def dribble_carry_map(evs: list[Event]) -> dict:
    dribbles = [{"id": e.id, "match_id": e.match_id, "minute": e.minute, "x": e.x, "y": e.y, "success": succeeded(e)}
                for e in evs if e.event_type == "dribble" and e.x is not None]
    carries = []
    for e in evs:
        if e.event_type != "carry" or e.x is None or e.end_x is None:
            continue
        carries.append({"id": e.id, "match_id": e.match_id, "minute": e.minute, "x": e.x, "y": e.y, "end_x": e.end_x,
                        "end_y": e.end_y, "metres_gained": round(dist_to_goal(e.x, e.y) - dist_to_goal(e.end_x, e.end_y), 1),
                        "progressive": is_progressive(e.x, e.y, e.end_x, e.end_y)})
    losses = [{"id": e.id, "x": e.x, "y": e.y, "type": e.event_type} for e in evs if e.x is not None and
              (e.event_type in ("dispossessed", "miscontrol") or (e.event_type == "dribble" and succeeded(e) is False))]
    won = sum(1 for d in dribbles if d["success"])
    return {"dribbles": dribbles, "carries": carries, "losses": losses,
            "summary": {"dribbles": len(dribbles), "dribbles_won": won,
                        "dribble_success": round(won / len(dribbles) * 100, 1) if dribbles else None,
                        "carries": len(carries), "progressive_carries": sum(c["progressive"] for c in carries),
                        "metres_gained": round(sum(max(0, c["metres_gained"]) for c in carries), 1),
                        "losses": len(losses)},
            "definitions": {"metres_gained": "Réduction de la distance au but adverse entre le début et la fin de la "
                                             "conduite (les reculs ne sont pas soustraits)."},
            "data_class": "calculated"}


def average_positions(db: Session, evs: list[Event]) -> dict:
    def avg(sel):
        pts = [(e.x, e.y) for e in sel if e.x is not None]
        return ({"x": round(float(np.mean([p[0] for p in pts])), 1), "y": round(float(np.mean([p[1] for p in pts])), 1),
                 "n": len(pts)} if pts else None)
    with_ball = [e for e in evs if e.event_type in ON_BALL]
    without = [e for e in evs if e.event_type in DEFENSIVE]
    mids = {e.match_id for e in evs if e.match_id}
    formations = {t.match_id: t.formation for t in db.scalars(select(TeamMatchStat).where(TeamMatchStat.match_id.in_(mids)))
                  if t.formation and t.club_id == (evs[0].club_id if evs else None)}
    by_system = defaultdict(list)
    for e in evs:
        if e.match_id in formations:
            by_system[formations[e.match_id]].append(e)
    return {"with_ball": avg(with_ball), "without_ball": avg(without),
            "offensive_phase": avg([e for e in with_ball if e.event_type != "ball_receipt"] or with_ball),
            "defensive_phase": avg(without),
            "by_system": {k: avg(v) for k, v in by_system.items()},
            "limits": ["Position « sans ballon » approximée par la position des actions défensives et de pressing : "
                       "la vraie position sans ballon nécessite du tracking.",
                       "Phases offensive/défensive déduites du type d'action (avec ballon / défensive)."],
            "data_class": "estimated"}


# ------------------------------------------------------------------ xT
_XT_CACHE: dict = {}


def train_xt(db: Session, gx: int = GRID_X, gy: int = GRID_Y, iterations: int = 40) -> dict:
    """Expected Threat (Singh, 2019) fitted by value iteration on ALL imported events.

    xT(z) = P(shot|z)·P(goal|shot,z) + P(move|z)·Σ T(z→z')·xT(z')
    Only successful passes and carries are transitions; failed ones end the possession (value 0).
    """
    key = (db.scalar(select(func.count(Event.id))), db.scalar(select(func.max(Event.id))), gx, gy)
    if key in _XT_CACHE:
        return _XT_CACHE[key]

    def cell(x, y):
        return min(int(x / 100 * gx), gx - 1), min(int(y / 100 * gy), gy - 1)

    shots, goals, moves, total = (np.zeros((gx, gy)) for _ in range(4))
    trans = np.zeros((gx, gy, gx, gy))
    n_moves = 0
    for e in db.scalars(select(Event).where(Event.event_type.in_(["pass", "carry", "shot"]), Event.x.is_not(None))):
        cx, cy = cell(e.x, e.y)
        if e.event_type == "shot":
            shots[cx, cy] += 1
            total[cx, cy] += 1
            goals[cx, cy] += (e.outcome or "").lower() == "goal"
        elif e.end_x is not None:
            moves[cx, cy] += 1
            total[cx, cy] += 1
            n_moves += 1
            if e.event_type == "carry" or succeeded(e):
                ex, ey = cell(e.end_x, e.end_y)
                trans[cx, cy, ex, ey] += 1
    if n_moves < 1500 or shots.sum() < 50:
        res = {"available": False, "reason": f"Données insuffisantes pour entraîner l'xT ({n_moves} passes/conduites, "
                                             f"{int(shots.sum())} tirs ; minimum 1500 et 50)."}
        _XT_CACHE[key] = res
        return res
    with np.errstate(divide="ignore", invalid="ignore"):
        p_shot = np.nan_to_num(shots / total)
        p_goal = np.nan_to_num(goals / shots)
        p_move = np.nan_to_num(moves / total)
        T = np.nan_to_num(trans / moves[:, :, None, None])
    xt = np.zeros((gx, gy))
    for _ in range(iterations):
        xt = p_shot * p_goal + p_move * np.einsum("abcd,cd->ab", T, xt)
    res = {"available": True, "grid": xt.T.round(4).tolist(), "bins": [gx, gy], "n_moves": n_moves,
           "n_shots": int(shots.sum()), "_xt": xt,
           "method": "Expected Threat (Singh, 2019) : itération de valeur sur une grille 12 × 8, entraînée sur les "
                     "événements importés dans la plateforme.",
           "limits": "Modèle propre à la plateforme, entraîné sur un volume limité : ce n'est PAS l'xT d'un fournisseur. "
                     "Avec peu de données, la grille est bruitée."}
    _XT_CACHE[key] = res
    return res


def xt_value(model: dict, x: float, y: float) -> float:
    xt = model["_xt"]
    gx, gy = xt.shape
    return float(xt[min(int(x / 100 * gx), gx - 1), min(int(y / 100 * gy), gy - 1)])


def public_xt(model: dict) -> dict:
    return {k: v for k, v in model.items() if not k.startswith("_")}


# ------------------------------------------------------------------ sequences & influence
def team_sequence(db: Session, match_ids: set[int], club_id: int | None) -> dict[int, list[Event]]:
    if not match_ids or not club_id:
        return {}
    evs = db.scalars(select(Event).where(Event.match_id.in_(match_ids), Event.club_id == club_id)
                     .order_by(Event.match_id, Event.period, Event.minute, Event.second, Event.id))
    out: dict[int, list[Event]] = defaultdict(list)
    for e in evs:
        out[e.match_id].append(e)
    return out


def _won_ball(e) -> bool:
    return e.event_type in ("recovery", "interception") or (e.event_type == "tackle" and bool(succeeded(e)))


def influence(db: Session, player_id: int, evs: list[Event], seq: dict[int, list[Event]]) -> dict:
    model = train_xt(db)
    if not model["available"]:
        return {"available": False, "reason": model["reason"]}
    cats = {k: np.zeros((GRID_Y, GRID_X)) for k in ("construction", "progression", "creation", "recovery", "defence", "transition")}
    totals: Counter = Counter()

    def put(cat, x, y, v):
        cats[cat][min(int(y / 100 * GRID_Y), GRID_Y - 1), min(int(x / 100 * GRID_X), GRID_X - 1)] += v
        totals[cat] += v

    for e in evs:
        if e.x is None:
            continue
        if e.event_type in ("pass", "carry") and e.end_x is not None and (e.event_type == "carry" or succeeded(e)):
            gain = max(0.0, xt_value(model, e.end_x, e.end_y) - xt_value(model, e.x, e.y))
            if e.x < 50:
                put("construction", e.x, e.y, gain)
            if is_progressive(e.x, e.y, e.end_x, e.end_y):
                put("progression", e.x, e.y, gain)
            if (e.extra or {}).get("key_pass"):
                put("creation", e.x, e.y, gain)
        elif _won_ball(e):
            # possession won: opponent threat prevented at that spot + own threat gained
            put("recovery", e.x, e.y, xt_value(model, 100 - e.x, 100 - e.y) + xt_value(model, e.x, e.y))
        elif e.event_type in ("clearance", "block") or (e.event_type == "aerial" and succeeded(e) and e.x < 40):
            put("defence", e.x, e.y, xt_value(model, 100 - e.x, 100 - e.y))
    for team in seq.values():
        recs = [_t(x) for x in team if _won_ball(x)]
        for e in team:
            if e.player_id != player_id or e.event_type not in ("pass", "carry", "dribble", "shot") or e.x is None:
                continue
            if any(0 < _t(e) - r <= 10 for r in recs):
                v = (xt_value(model, e.end_x, e.end_y) - xt_value(model, e.x, e.y)) if e.end_x is not None else 0.0
                put("transition", e.x, e.y, max(v, 0.0))
    labels = {"construction": "Construction", "progression": "Progression", "creation": "Création d'occasions",
              "recovery": "Récupération", "defence": "Défense", "transition": "Transitions"}
    return {"available": True,
            "categories": {k: {"label": labels[k], "total": round(float(totals[k]), 3), "grid": v.round(4).tolist()}
                           for k, v in cats.items()},
            "method": "Influence = xT ajouté (passes et conduites réussies) ou menace adverse neutralisée (xT de la zone "
                      "vue par l'adversaire) pour les gains de balle et actions défensives. Un grand volume d'actions sans "
                      "gain d'xT n'apparaît pas : activité ≠ influence.",
            "data_class": "calculated", "xt": public_xt(model)}


# ------------------------------------------------------------------ advanced indicators
def advanced(db: Session, player_id: int, evs: list[Event], minutes: float, seq: dict[int, list[Event]]) -> list[dict]:
    model = train_xt(db)

    def p90(v):
        return round(v / minutes * 90, 3) if v is not None and minutes and minutes >= 90 else None

    rows: list[dict] = []

    def add(key, label, value, definition, data_class, method, limits=None, rate=False):
        rows.append({"key": key, "label": label, "value": value, "per90": None if rate else p90(value),
                     "definition": definition, "data_class": data_class, "method": method, "limits": limits})

    shots = [e for e in evs if e.event_type == "shot"]
    xg_vals = [e.xg for e in shots if e.xg is not None]
    goals = sum(1 for e in shots if (e.outcome or "").lower() == "goal")
    if xg_vals:
        add("xg", "xG", round(sum(xg_vals), 2), "Somme des probabilités de but des tirs.", "provider",
            "Valeur du fournisseur, non recalculée.")
    else:
        add("xg", "xG", None, "Somme des probabilités de but des tirs.", "missing", "—", "Aucun xG par tir dans les données.")
    add("xa", "xA", None, "xG des tirs consécutifs aux passes du joueur.", "missing", "—",
        "Nécessite le lien passe → tir dans les événements (identifiant de tir associé). Utiliser l'xA agrégé du fichier "
        "statistique, affiché dans l'onglet Overview.")
    kp = [e for e in evs if e.event_type == "pass" and (e.extra or {}).get("key_pass")]
    add("key_passes", "Passes menant à un tir", len(kp), "Passes suivies d'un tir d'un coéquipier.", "measured",
        "Indicateur « key pass » fourni par la source.")
    if model["available"]:
        xt_add = sum(max(0.0, xt_value(model, e.end_x, e.end_y) - xt_value(model, e.x, e.y)) for e in evs
                     if e.event_type in ("pass", "carry") and e.end_x is not None and e.x is not None
                     and (e.event_type == "carry" or succeeded(e)))
        add("xt_added", "xT ajouté (passes + conduites)", round(xt_add, 3),
            "Somme des gains positifs d'Expected Threat produits par les passes réussies et les conduites.", "calculated",
            model["method"], model["limits"])
    else:
        add("xt_added", "xT ajouté", None, "Expected Threat", "missing", "—", model["reason"])
    passes = [e for e in evs if e.event_type == "pass" and e.end_x is not None and e.x is not None]
    prog = [e for e in passes if succeeded(e) and is_progressive(e.x, e.y, e.end_x, e.end_y)]
    add("progressive_passes", "Passes progressives réussies", len(prog), "Règle 30/15/10 m (voir carte des passes).",
        "calculated", "Coordonnées de départ et d'arrivée.")
    f3 = [e for e in passes if succeeded(e) and e.x < 66.7 <= e.end_x]
    add("final_third_passes", "Passes réussies vers le dernier tiers", len(f3),
        "Passes commençant avant le dernier tiers et y finissant.", "calculated", "Coordonnées.")
    add("line_breaking", "Passes cassant des lignes", None, "Passes franchissant une ligne adverse.", "missing", "—",
        "Nécessite les positions des adversaires (tracking ou données 360) : non calculable avec des événements seuls.")
    carries = [e for e in evs if e.event_type == "carry" and e.end_x is not None and e.x is not None]
    gained = sum(max(0.0, dist_to_goal(e.x, e.y) - dist_to_goal(e.end_x, e.end_y)) for e in carries)
    add("carry_metres", "Mètres gagnés balle au pied", round(gained, 1), "Réduction de la distance au but.", "calculated", "Coordonnées.")
    if seq:
        sca = trans_actions = press_success = press_total = 0
        for team in seq.values():
            recs = [_t(x) for x in team if _won_ball(x)]
            for i, e in enumerate(team):
                if e.event_type == "shot":
                    found = 0
                    for prev in reversed(team[max(0, i - 30):i]):
                        if _t(e) - _t(prev) > 15:
                            break
                        if prev.event_type in ("pass", "carry", "dribble") and succeeded(prev) is not False:
                            found += 1
                            sca += prev.player_id == player_id
                            if found == 2:
                                break
                if e.player_id != player_id:
                    continue
                if e.event_type == "pressure":
                    press_total += 1
                    press_success += any(_won_ball(n) and 0 <= _t(n) - _t(e) <= 5 for n in team[i + 1:i + 25])
                if e.event_type in ("pass", "carry", "dribble", "shot") and any(0 < _t(e) - r <= 10 for r in recs):
                    trans_actions += 1
        add("sca", "Actions créant un tir", int(sca),
            "Deux dernières actions offensives (passe, conduite, dribble) précédant un tir de l'équipe dans les 15 s.",
            "estimated", "Reconstitution des séquences à partir de l'ordre des événements (horodatage à la seconde).",
            "Approximation : ordre intra-seconde et possessions adverses non connus.")
        add("pressing_success", "Efficacité du pressing (%)",
            round(press_success / press_total * 100, 1) if press_total else None,
            "Part des pressings suivis d'un gain de balle de l'équipe dans les 5 s.", "estimated",
            "Séquences d'événements de l'équipe.", "N'isole pas l'effet propre du pressing.", rate=True)
        add("transition_actions", "Actions offensives en transition", int(trans_actions),
            "Actions offensives du joueur dans les 10 s suivant un gain de balle de l'équipe.", "estimated", "Séquences d'événements.")
    for t, label in (("duel", "Duels au sol gagnés (%)"), ("aerial", "Duels aériens gagnés (%)")):
        sel = [e for e in evs if e.event_type == t and succeeded(e) is not None]
        add(f"{t}_rate", label, round(sum(1 for e in sel if succeeded(e)) / len(sel) * 100, 1) if sel else None,
            "Duels gagnés / duels disputés.", "measured" if sel else "missing", "Issue fournie par la source.", rate=True)
    losses = sum(1 for e in evs if e.event_type in ("dispossessed", "miscontrol")
                 or (e.event_type in ("dribble", "pass") and succeeded(e) is False))
    add("losses", "Pertes de balle", losses, "Dépossessions, dribbles ratés et passes manquées.", "measured", "Comptage.")
    hi = sum(1 for e in evs if e.x is not None and e.x >= 60 and _won_ball(e))
    add("high_recoveries", "Récupérations hautes", hi, "Récupérations, interceptions, tacles gagnés à x ≥ 60.", "measured", "Coordonnées.")
    add("finishing", "Efficacité de finition (buts − xG)",
        round(goals - sum(xg_vals), 2) if xg_vals and len(xg_vals) == len(shots) else None,
        "Buts marqués moins xG des tirs.", "calculated" if xg_vals else "missing", "Buts mesurés, xG fournisseur.",
        "Très bruité sur moins d'environ 50 tirs.", rate=True)
    tk = [e for e in evs if e.event_type == "tackle" and succeeded(e) is not None]
    add("tackle_success", "Efficacité défensive : tacles gagnés (%)",
        round(sum(1 for e in tk if succeeded(e)) / len(tk) * 100, 1) if tk else None,
        "Tacles gagnés / tacles tentés.", "measured" if tk else "missing", "Issue fournie par la source.", rate=True)
    return rows


def player_maps(db: Session, player_id: int, f: Filters) -> dict:
    player = db.get(Player, player_id)
    evs = load_events(db, f, player_id=player_id)
    if not evs:
        return {"available": False, "reason": "Aucune donnée d'événements localisés pour ce joueur avec ces filtres. "
                                              "Importez un fichier d'événements (minute, type, x, y…) dans le Data Center."}
    names = {p.id: p.name for p in db.scalars(select(Player))}
    match_ids = {e.match_id for e in evs if e.match_id}
    minutes, notes = minutes_in_scope(db, player_id, f, match_ids)
    club_id = player.club_id if player else None
    team = load_events(db, Filters(season=f.season, match_id=f.match_id, period=f.period, minute_from=f.minute_from,
                                   minute_to=f.minute_to, match_ids=f.match_ids), club_id=club_id) if club_id else []
    seq = team_sequence(db, match_ids, club_id)
    return {
        "available": True, "filters": f.__dict__, "events": len(evs), "matches": len(match_ids), "minutes": round(minutes),
        "notes": notes, "heatmaps": heatmaps(evs), "passes": pass_map(evs, names),
        "pass_network": pass_network(player_id, team, names), "shots": shot_map(evs), "defensive": defensive_map(evs),
        "dribbles_carries": dribble_carry_map(evs), "average_positions": average_positions(db, evs),
        "influence": influence(db, player_id, evs, seq), "advanced": advanced(db, player_id, evs, minutes, seq),
        "match_ids": sorted(match_ids),
    }
