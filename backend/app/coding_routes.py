"""Manual video coding (YouTube links or stored videos).

The analyst watches the video in the official player and codes actions (type, player, pitch location).
Coded actions are kept on the video record, then published as real, located events and per-player
match statistics through the same pipeline as StatsBomb data (converted to StatsBomb-shaped events).

Only what was coded is published: no xG (none is measured), no possession or PPDA (need complete data),
and only the statistics whose action types were coded. Team totals are published only when the analyst
declares the coding exhaustive.
"""
from __future__ import annotations

import re
import uuid
from datetime import datetime

import pandas as pd
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .analytics.xg_model import describe as xg_describe, xg as open_xg
from .db import get_db
from .models import Event, GpsSession, ImportedFile, PlayerStat, TeamMatchStat, VideoAsset

router = APIRouter(prefix="/api")

ACTION_TYPES = {
    "pass": "Passe", "shot": "Tir", "carry": "Conduite", "dribble": "Dribble", "tackle": "Tacle / duel",
    "interception": "Interception", "recovery": "Récupération", "pressure": "Pressing", "clearance": "Dégagement",
    "block": "Contre", "dispossessed": "Perte de balle", "foul": "Faute commise",
}
# Statistic columns (StatsBomb converter names) each action type makes measurable.
STATS_BY_TYPE = {
    "pass": ["Passes Attempted", "Passes Completed", "KP", "Ast", "PrgP", "Crosses Attempted", "Crosses Completed"],
    "shot": ["Sh", "SoT", "Gls", "PK", "xG", "npxG"], "carry": ["PrgC"], "dribble": ["Dribbles Attempted", "Dribbles Completed"],
    "tackle": ["Tackles", "Tackles Won"], "interception": ["Int"], "recovery": ["Recoveries"],
    "pressure": ["Pressures"], "block": ["Blocks"],
}
ALL_COUNTS = {k for v in STATS_BY_TYPE.values() for k in v} | {
    "xG", "npxG", "xAG", "Yellow Cards", "Red Cards", "Touches in Box", "Aerials", "Aerials Won", "Duels", "Duels Won", "Errors"}
TEAM_BY_TYPE = {
    "pass": ["Passes Completed", "Passes Attempted", "Progressive Passes", "Key Passes", "Final Third Entries", "Crosses"],
    "shot": ["Shots", "SoT", "Shots Against", "Set Piece Goals", "xG", "xGA"], "carry": ["Progressive Carries"],
    "tackle": ["Tackles"], "interception": ["Interceptions"], "recovery": ["Recoveries"],
}
TEAM_ALWAYS = ["Team", "Opponent", "Date", "Venue", "Competition", "Season", "Goals For", "Goals Against", "Formation", "Coach"]
POSITION_NAMES = {
    "GK": "Goalkeeper", "RB": "Right Back", "LB": "Left Back", "CB": "Center Back", "RWB": "Right Wing Back",
    "LWB": "Left Wing Back", "DM": "Center Defensive Midfield", "CM": "Center Midfield", "AM": "Center Attacking Midfield",
    "RM": "Right Midfield", "LM": "Left Midfield", "RW": "Right Wing", "LW": "Left Wing", "ST": "Center Forward",
}


def youtube_id(url: str | None) -> str | None:
    if not url:
        return None
    m = re.search(r"(?:youtube\.com/(?:watch\?(?:.*&)?v=|embed/|shorts/|live/)|youtu\.be/)([A-Za-z0-9_-]{11})", url)
    return m.group(1) if m else None


class Setup(BaseModel):
    home: str = Field(min_length=1)
    away: str = Field(min_length=1)
    date: str
    competition: str | None = None
    season: str | None = None
    home_score: int | None = None
    away_score: int | None = None
    kickoff1_s: float | None = None
    kickoff2_s: float | None = None
    scope: str = "targeted"          # targeted | complete
    home_formation: str | None = None
    away_formation: str | None = None


class RosterPlayer(BaseModel):
    name: str = Field(min_length=1)
    number: int | None = None
    position: str | None = None
    starter: bool = True
    in_min: int | None = None
    out_min: int | None = None


class Roster(BaseModel):
    home: list[RosterPlayer] = []
    away: list[RosterPlayer] = []


class Action(BaseModel):
    t: float = Field(ge=0)
    team: str                         # home | away
    player: str
    type: str
    outcome: str | None = None        # pass: complete|incomplete · shot: goal|on_target|off_target|blocked · won|lost
    x: float = Field(ge=0, le=100)    # coded team attacking to the right
    y: float = Field(ge=0, le=100)
    end_x: float | None = Field(None, ge=0, le=100)
    end_y: float | None = Field(None, ge=0, le=100)
    key_pass: bool = False
    assist: bool = False
    body_part: str | None = None      # right_foot | left_foot | head | other
    situation: str | None = None      # open_play | penalty | free_kick | corner
    note: str | None = None


def _video(db: Session, vid: int) -> VideoAsset:
    v = db.get(VideoAsset, vid)
    if not v:
        raise HTTPException(404, "Vidéo inconnue")
    return v


def _coding(v: VideoAsset) -> dict:
    c = dict((v.meta or {}).get("coding") or {})
    c.setdefault("setup", None)
    c.setdefault("roster", {"home": [], "away": []})
    c.setdefault("actions", [])
    c.setdefault("moments", [])
    return c


def _save(db: Session, v: VideoAsset, c: dict) -> None:
    v.meta = {**(v.meta or {}), "coding": c}
    db.commit()


def clock(t: float, s: dict) -> tuple[int, int, int]:
    """Video time -> (period, minute, second) from the kick-off times marked by the analyst."""
    k1, k2 = s.get("kickoff1_s"), s.get("kickoff2_s")
    if k2 is not None and t >= k2:
        sec = max(0.0, t - k2) + 45 * 60
        return 2, int(sec // 60), int(sec % 60)
    sec = max(0.0, t - (k1 or 0))
    return 1, int(sec // 60), int(sec % 60)


class Moment(BaseModel):
    t: float = Field(ge=0)            # video / recording time in seconds
    team: str | None = None           # home | away | None (unknown)
    kind: str = "other"               # shot | goal | other
    label: str = Field(min_length=1, max_length=80)


class Moments(BaseModel):
    source: str = Field(min_length=1, max_length=120)   # e.g. « Veo (repérage automatique) »
    moments: list[Moment] = Field(max_length=500)


@router.put("/videos/{vid}/coding/moments")
def set_moments(vid: int, body: Moments, db: Session = Depends(get_db)):
    """Moments spotted elsewhere (e.g. a camera platform's automatic tags): a to-do list for coding, never published as events.
    They carry no location or player, so they only guide the analyst to the right time."""
    v = _video(db, vid)
    c = _coding(v)
    if any(m.team not in (None, "home", "away") or m.kind not in ("shot", "goal", "other") for m in body.moments):
        raise HTTPException(422, "Équipe : home, away ou vide ; type : shot, goal ou other")
    c["moments"] = [{**m.model_dump(), "source": body.source} for m in sorted(body.moments, key=lambda m: m.t)]
    _save(db, v, c)
    return {"moments": c["moments"]}


@router.get("/videos/{vid}/coding")
def get_coding(vid: int, db: Session = Depends(get_db)):
    v = _video(db, vid)
    c = _coding(v)
    return {"video": {"id": v.id, "title": v.title, "url": v.url, "youtube_id": youtube_id(v.url), "has_file": bool(v.stored_path)},
            "action_types": ACTION_TYPES, **c, "published": (v.meta or {}).get("coding_published")}


@router.put("/videos/{vid}/coding/setup")
def put_setup(vid: int, body: Setup, db: Session = Depends(get_db)):
    try:
        datetime.fromisoformat(body.date)
    except ValueError as e:
        raise HTTPException(400, "Date du match au format AAAA-MM-JJ") from e
    if body.home.strip().lower() == body.away.strip().lower():
        raise HTTPException(400, "Les deux équipes doivent être différentes")
    if body.scope not in ("targeted", "complete"):
        raise HTTPException(400, "scope doit valoir targeted ou complete")
    v = _video(db, vid)
    c = _coding(v)
    c["setup"] = body.model_dump()
    _save(db, v, c)
    return c["setup"]


@router.put("/videos/{vid}/coding/roster")
def put_roster(vid: int, body: Roster, db: Session = Depends(get_db)):
    v = _video(db, vid)
    c = _coding(v)
    for side in ("home", "away"):
        names = [p.name.strip().lower() for p in getattr(body, side)]
        if len(names) != len(set(names)):
            raise HTTPException(400, "Deux joueurs portent le même nom dans une équipe")
    c["roster"] = body.model_dump()
    _save(db, v, c)
    return c["roster"]


@router.post("/videos/{vid}/coding/actions")
def add_action(vid: int, body: Action, db: Session = Depends(get_db)):
    v = _video(db, vid)
    c = _coding(v)
    if not c["setup"]:
        raise HTTPException(400, "Renseignez d'abord le match (équipes, date)")
    if body.type not in ACTION_TYPES:
        raise HTTPException(400, f"Type d'action inconnu : {body.type}")
    if body.team not in ("home", "away"):
        raise HTTPException(400, "team doit valoir home ou away")
    if body.player not in {p["name"] for p in c["roster"][body.team]}:
        raise HTTPException(400, "Joueur absent de l'effectif de cette équipe")
    if body.type in ("pass", "carry") and (body.end_x is None or body.end_y is None):
        raise HTTPException(400, "Une passe ou une conduite nécessite un point d'arrivée")
    a = {"id": uuid.uuid4().hex[:10], **body.model_dump()}
    c["actions"] = sorted([*c["actions"], a], key=lambda x: x["t"])
    _save(db, v, c)
    return a


@router.delete("/videos/{vid}/coding/actions/{aid}")
def delete_action(vid: int, aid: str, db: Session = Depends(get_db)):
    v = _video(db, vid)
    c = _coding(v)
    before = len(c["actions"])
    c["actions"] = [a for a in c["actions"] if a["id"] != aid]
    if len(c["actions"]) == before:
        raise HTTPException(404, "Action inconnue")
    _save(db, v, c)
    return {"deleted": aid}


def inferred_recipient(ordered: list[dict], a: dict, window_s: float = 15.0) -> str | None:
    """Receiver of a completed pass = player of the same team who makes the next coded action within
    `window_s` seconds, if no opponent action comes in between. Returns None otherwise (no guess)."""
    if a.get("outcome") == "incomplete":
        return None
    i = next(k for k, x in enumerate(ordered) if x is a)
    for b in ordered[i + 1:]:
        if b["t"] - a["t"] > window_s:
            return None
        if b["team"] != a["team"]:
            return None
        if b["player"] != a["player"]:
            return b["player"]
    return None


def to_statsbomb(c: dict) -> tuple[dict, list[dict], list[dict]]:
    """Coded actions -> StatsBomb-shaped (match, events, lineups) for the shared converter."""
    s = c["setup"]
    names = {"home": s["home"], "away": s["away"]}
    match = {"match_id": None, "match_date": s["date"], "home_score": s.get("home_score"), "away_score": s.get("away_score"),
             "home_team": {"home_team_name": s["home"]}, "away_team": {"away_team_name": s["away"]}}
    events: list[dict] = []
    for side in ("home", "away"):
        f = (s.get(f"{side}_formation") or "").replace("-", "")
        if f.isdigit():
            events.append({"id": f"xi-{side}", "index": len(events) + 1, "period": 1, "minute": 0, "second": 0,
                           "type": {"name": "Starting XI"}, "team": {"name": names[side]}, "tactics": {"formation": int(f)}})
    outcome_shot = {"goal": "Goal", "on_target": "Saved", "off_target": "Off T", "blocked": "Blocked"}
    ordered = sorted(c["actions"], key=lambda a: a["t"])
    for a in ordered:
        period, minute, second = clock(a["t"], s)
        loc = [a["x"] * 1.2, a["y"] * 0.8]
        end = [a["end_x"] * 1.2, a["end_y"] * 0.8] if a.get("end_x") is not None else None
        e = {"id": a["id"], "index": len(events) + 1, "period": period, "minute": minute, "second": second,
             "team": {"name": names[a["team"]]}, "player": {"name": a["player"]}, "location": loc}
        t, o = a["type"], a.get("outcome")
        if t == "pass":
            e["type"] = {"name": "Pass"}
            e["pass"] = {"end_location": end, "outcome": {"name": "Incomplete"} if o == "incomplete" else None,
                         "shot_assist": bool(a.get("key_pass")) and not a.get("assist"), "goal_assist": bool(a.get("assist"))}
            rec = inferred_recipient(ordered, a)
            if rec:
                e["pass"]["recipient"] = {"name": rec}
        elif t == "shot":
            e["type"] = {"name": "Shot"}
            e["shot"] = {"statsbomb_xg": open_xg(a["x"], a["y"], header=a.get("body_part") == "head", situation=a.get("situation")),
                         "outcome": {"name": outcome_shot.get(o or "", "Off T")},
                         "type": {"name": {"penalty": "Penalty", "free_kick": "Free Kick", "corner": "Corner"}.get(a.get("situation") or "", "Open Play")},
                         "body_part": {"name": {"head": "Head", "left_foot": "Left Foot", "right_foot": "Right Foot"}.get(a.get("body_part") or "", "Other")}}
        elif t == "carry":
            e["type"] = {"name": "Carry"}
            e["carry"] = {"end_location": end}
        elif t == "dribble":
            e["type"] = {"name": "Dribble"}
            e["dribble"] = {"outcome": {"name": "Incomplete" if o == "lost" else "Complete"}}
        elif t == "tackle":
            e["type"] = {"name": "Duel"}
            e["duel"] = {"type": {"name": "Tackle"}, "outcome": {"name": "Lost In Play" if o == "lost" else "Won"}}
        elif t == "interception":
            e["type"] = {"name": "Interception"}
            e["interception"] = {"outcome": {"name": "Lost" if o == "lost" else "Won"}}
        else:
            e["type"] = {"name": {"recovery": "Ball Recovery", "pressure": "Pressure", "clearance": "Clearance", "block": "Block",
                                  "dispossessed": "Dispossessed", "foul": "Foul Committed"}[t]}
        events.append(e)
    lineups = []
    for side in ("home", "away"):
        lineup = []
        for p in c["roster"][side]:
            if not p.get("starter") and p.get("in_min") is None:
                continue  # unused substitute
            start = 0 if p.get("starter") else p["in_min"]
            pos = {"position": POSITION_NAMES.get((p.get("position") or "").upper(), "Center Midfield"),
                   "from": f"{start:02d}:00", "to": f"{(p['out_min'] if p.get('out_min') is not None else 90):02d}:00",  # no exit given: played to full time
                   "start_reason": "Starting XI" if p.get("starter") else "Substitution - On"}
            lineup.append({"player_name": p["name"], "jersey_number": p.get("number"), "positions": [pos], "cards": []})
        lineups.append({"team_name": names[side], "lineup": lineup})
    return match, events, lineups


def _remove_publication(db: Session, v: VideoAsset, key: str = "coding_published") -> None:
    for fid in ((v.meta or {}).get(key) or {}).get("files", []):
        for model in (GpsSession, PlayerStat, TeamMatchStat, Event):
            db.execute(delete(model).where(model.source_file_id == fid))
        f = db.get(ImportedFile, fid)
        if f:
            db.delete(f)


@router.post("/videos/{vid}/coding/publish")
def publish(vid: int, db: Session = Depends(get_db)):
    """(Re)publishes the coding as events + player (and, if exhaustive, team) match statistics."""
    import tempfile
    from pathlib import Path

    from .connectors.statsbomb import convert_match, season_label
    from .importers.stats import import_stats

    v = _video(db, vid)
    c = _coding(v)
    s = c["setup"]
    if not s:
        raise HTTPException(400, "Renseignez d'abord le match")
    if s.get("kickoff1_s") is None:
        raise HTTPException(400, "Marquez le coup d'envoi de la 1re mi-temps pour convertir le temps vidéo en minutes de match")
    if not c["actions"]:
        raise HTTPException(400, "Aucune action codée")
    match, events, lineups = to_statsbomb(c)
    season = season_label(s.get("season") or s["date"][:4])
    competition = s.get("competition") or "Compétition non renseignée"
    frames = convert_match(match, events, lineups, competition, season)
    coded = {a["type"] for a in c["actions"]}
    keep_p = {k for t in coded for k in STATS_BY_TYPE.get(t, [])}
    if not frames["players"].empty:
        frames["players"] = frames["players"][[k for k in frames["players"].columns if k in keep_p or k not in ALL_COUNTS]]
    if s.get("scope") == "complete":
        keep_t = set(TEAM_ALWAYS) | {k for t in coded for k in TEAM_BY_TYPE.get(t, [])}
        frames["team"] = frames["team"][[k for k in frames["team"].columns if k in keep_t]]
        if s.get("home_score") is None or s.get("away_score") is None:
            frames["team"] = frames["team"].drop(columns=["Goals For", "Goals Against"])
    else:
        frames["team"] = pd.DataFrame()   # targeted coding: team totals would be incomplete

    _remove_publication(db, v)
    files, rows = [], {}
    with tempfile.TemporaryDirectory() as tmp:
        for kind in ("team", "players", "events"):
            df = frames[kind]
            if df.empty:
                continue
            path = Path(tmp) / f"codage_video_{vid}_{kind}.csv"
            df.to_csv(path, index=False)
            rec = ImportedFile(filename=f"Codage vidéo — {v.title} ({kind})", category="events" if kind == "events" else "stats",
                               file_format="csv", source="Codage vidéo manuel", source_reliability="user", season=season,
                               meta={"video_id": vid, "coding_scope": s.get("scope")}, issues=[],
                               history=[{"at": datetime.utcnow().isoformat(), "action": "video_coding_publish"}])
            db.add(rec)
            db.flush()
            res = import_stats(db, rec, path, competition=competition, default_season=season)
            files.append(rec.id)
            rows[kind] = res.get("imported")
    ev = db.scalars(select(Event).where(Event.source_file_id.in_(files or [-1]))).first()
    if ev:
        v.match_id = ev.match_id
    acts = sorted(c["actions"], key=lambda a: a["t"])
    n_rec = sum(1 for a in acts if a["type"] == "pass" and inferred_recipient(acts, a))
    v.meta = {**(v.meta or {}), "coding_published": {"at": datetime.utcnow().isoformat(), "files": files, "rows": rows,
                                                      "inferred_recipients": n_rec,
                                                      "actions": len(c["actions"]), "scope": s.get("scope"), "stats": sorted(keep_p)}}
    db.commit()
    return v.meta["coding_published"]


# ------------------------------------------------------------------ automatic detection results
class VisionSummary(BaseModel):
    """Summary of an in-browser detection run (estimates). Raw frames never reach the engine."""
    model: str
    backend: str
    from_s: float
    to_s: float
    fps: float
    frames: int
    ms_per_frame: float
    calibrated: bool
    teams: dict = {}
    tracks: list[dict] = []
    heat: dict = {}
    ball_detections: int = 0
    tracks_total: int = 0
    timeline: list[dict] = []


class LocalVideo(BaseModel):
    title: str = Field(min_length=1)
    size_bytes: int | None = None
    duration_s: float | None = None


@router.post("/videos/local")
def register_local_video(body: LocalVideo, db: Session = Depends(get_db)):
    """A video analysed from the user's disk without being copied into the app: only its reference is kept."""
    for v in db.scalars(select(VideoAsset).where(VideoAsset.title == body.title)):
        if (v.meta or {}).get("local_file") and (v.meta or {}).get("size_bytes") == body.size_bytes:
            return {"id": v.id, "existing": True}
    v = VideoAsset(title=body.title, status="local_file", status_detail="Fichier analysé depuis l'ordinateur, non copié dans l'application.",
                   meta={"local_file": True, "size_bytes": body.size_bytes, "duration_s": body.duration_s})
    db.add(v)
    db.commit()
    return {"id": v.id, "existing": False}


@router.put("/videos/{vid}/vision")
def put_vision(vid: int, body: VisionSummary, db: Session = Depends(get_db)):
    v = _video(db, vid)
    if not v.stored_path and not (v.meta or {}).get("local_file"):
        raise HTTPException(400, "La détection automatique ne s'applique qu'aux fichiers vidéo importés")
    if len(body.tracks) > 2000:
        raise HTTPException(400, "Trop de pistes : réduisez la plage analysée")
    data = {**body.model_dump(), "saved_at": datetime.utcnow().isoformat(), "data_class": "estimated",
            "method": "Détection YOLOX (Apache-2.0) image par image, suivi par recouvrement, équipes par couleur de maillot ; "
                      "positions en mètres uniquement après calibrage d'une caméra fixe."}
    v.meta = {**(v.meta or {}), "vision": data}
    db.commit()
    return {"saved": True, "tracks": len(body.tracks)}


@router.get("/videos/{vid}/vision")
def get_vision(vid: int, db: Session = Depends(get_db)):
    v = _video(db, vid)
    vis = (v.meta or {}).get("vision")
    return {**vis, "published": (v.meta or {}).get("vision_published")} if vis else {"available": False}


@router.get("/xg/model")
def xg_model_info():
    """Open xG model used for coded shots: coefficients, training data and cross-validated metrics."""
    return xg_describe()


# ------------------------------------------------------------------ detection results -> match data
class VisionPublish(BaseModel):
    home: str = Field(min_length=1)
    away: str = Field(min_length=1)
    a_is: str = "home"                 # which side team A (first shirt colour) is: home | away
    date: str
    home_score: int | None = Field(None, ge=0)   # known from another source; detection cannot see the score
    away_score: int | None = Field(None, ge=0)
    competition: str | None = None
    season: str | None = None


@router.post("/videos/{vid}/vision/publish")
def publish_vision(vid: int, body: VisionPublish, db: Session = Depends(get_db)):
    """Turns a saved detection run into match data for both clubs (estimated possession), imported through the
    regular pipeline with its own source; the detailed tracking statistics stay attached to the match."""
    import tempfile
    from pathlib import Path

    from .connectors.statsbomb import season_label
    from .importers.stats import import_stats
    from .models import Club

    v = _video(db, vid)
    vis = (v.meta or {}).get("vision")
    if not vis:
        raise HTTPException(400, "Aucune détection enregistrée pour cette vidéo")
    if body.a_is not in ("home", "away") or body.home.strip().lower() == body.away.strip().lower():
        raise HTTPException(400, "Équipes invalides")
    try:
        datetime.fromisoformat(body.date)
    except ValueError as e:
        raise HTTPException(400, "Date du match au format AAAA-MM-JJ") from e
    season = season_label(body.season or body.date[:4])
    competition = body.competition or "Compétition non renseignée"
    poss = (vis.get("teams") or {}).get("possession") or {}
    side_of = {"A": body.a_is, "B": "away" if body.a_is == "home" else "home"}
    pct = {side_of["A"]: poss.get("pctA"), side_of["B"]: poss.get("pctB")}
    rows = []
    for side, team, opp in (("home", body.home, body.away), ("away", body.away, body.home)):
        row = {"Team": team, "Opponent": opp, "Date": body.date, "Venue": "Home" if side == "home" else "Away",
               "Competition": competition, "Season": season}
        if pct[side] is not None:
            row["Possession"] = pct[side]
        if body.home_score is not None and body.away_score is not None:
            gf, ga = (body.home_score, body.away_score) if side == "home" else (body.away_score, body.home_score)
            row["Goals For"], row["Goals Against"] = gf, ga
        rows.append(row)
    _remove_publication(db, v, key="vision_published")
    files: list[int] = []
    with tempfile.TemporaryDirectory() as tmp:
        if any("Possession" in r or "Goals For" in r for r in rows):
            path = Path(tmp) / f"detection_video_{vid}_team.csv"
            pd.DataFrame(rows).to_csv(path, index=False)
            rec = ImportedFile(filename=f"Détection vidéo — {v.title} (équipes)", category="stats", file_format="csv",
                               source="Détection vidéo automatique", source_reliability="unknown", season=season,
                               meta={"video_id": vid, "data_class": "estimated"}, issues=[],
                               history=[{"at": datetime.utcnow().isoformat(), "action": "vision_publish"}])
            db.add(rec)
            db.flush()
            import_stats(db, rec, path, competition=competition, default_season=season)
            files.append(rec.id)
    ids = {n: c.id for n, c in ((n, db.scalars(select(Club).where(Club.name == n)).first()) for n in (body.home, body.away)) if c}
    if len(ids) < 2:   # no possession to import: still register both clubs so the analysis can be attached
        for n in (body.home, body.away):
            if n not in ids:
                club = Club(name=n)
                db.add(club)
                db.flush()
                ids[n] = club.id
    db.flush()
    ev = db.scalars(select(TeamMatchStat).where(TeamMatchStat.source_file_id.in_(files or [-1]))).first()
    v.match_id = ev.match_id if ev else v.match_id
    v.meta = {**(v.meta or {}), "vision_published": {
        "at": datetime.utcnow().isoformat(), "files": files, "home": body.home, "away": body.away, "date": body.date,
        "competition": competition, "season": season, "a_is": body.a_is, "home_score": body.home_score, "away_score": body.away_score,
        "club_ids": {"home": ids[body.home], "away": ids[body.away]}, "match_id": v.match_id}}
    db.commit()
    return {"published": True, "match_id": v.match_id, "club_ids": v.meta["vision_published"]["club_ids"], "files": files}


@router.get("/clubs/{club_id}/video-analyses")
def club_video_analyses(club_id: int, db: Session = Depends(get_db)):
    """Automatic video analyses published for this club, seen from the club's side."""
    out = []
    for v in db.scalars(select(VideoAsset)):
        pub, vis = (v.meta or {}).get("vision_published"), (v.meta or {}).get("vision")
        if not pub or not vis or club_id not in (pub["club_ids"]["home"], pub["club_ids"]["away"]):
            continue
        side = "home" if pub["club_ids"]["home"] == club_id else "away"
        mine = "A" if pub["a_is"] == side else "B"
        other = "B" if mine == "A" else "A"
        teams = vis.get("teams") or {}
        poss = teams.get("possession") or {}
        timeline = [{"label": b.get("label"), "visible_us": b.get(mine.lower()), "visible_them": b.get(other.lower()),
                     "ball": b.get("ball"), "possession_us": b.get(f"poss{mine}"), "possession_them": b.get(f"poss{other}")}
                    for b in vis.get("timeline") or []]
        out.append({
            "video_id": v.id, "video": v.title, "date": pub["date"], "competition": pub["competition"],
            "opponent": pub["away"] if side == "home" else pub["home"], "venue": side, "match_id": pub.get("match_id"),
            "us": {"color": (teams.get(mine) or {}).get("color"), **((teams.get(mine) or {}).get("stats") or {})},
            "them": {"color": (teams.get(other) or {}).get("color"), **((teams.get(other) or {}).get("stats") or {})},
            "possession_us": poss.get(f"pct{mine}"), "possession_them": poss.get(f"pct{other}"),
            "possession_frames": (poss.get("A") or 0) + (poss.get("B") or 0), "frames": vis.get("frames"), "fps": vis.get("fps"),
            "ball_detections": vis.get("ball_detections"), "timeline": timeline, "calibrated": vis.get("calibrated"),
            "method": vis.get("method"), "data_class": "estimated",
        })
    return sorted(out, key=lambda x: x["date"], reverse=True)
