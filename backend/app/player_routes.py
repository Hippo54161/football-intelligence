"""Player Intelligence API: maps, ratings, development, comparison, report, clips, scouting fit, provenance."""
from __future__ import annotations

import re
from datetime import date, datetime
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from . import video as video_engine
from .analytics.events_engine import Filters, player_maps, public_xt, train_xt
from .analytics.player_suite import build_report, compare, llm_rewrite, similar_to_reference, tactical_fit
from .analytics.ratings import ROLE_COMPETENCES, ROLE_LABELS, compare_periods, ratings, timeline
from .db import get_db
from .models import Event, GpsSession, ImportedFile, Match, Player, PlayerStat, TeamMatchStat, VideoAsset, VideoTag
from .reports import table_export, written_report_pdf

router = APIRouter(prefix="/api")


def _ok(o):
    from .main import clean
    return JSONResponse(clean(o))


def _player(db: Session, pid: int) -> Player:
    p = db.get(Player, pid)
    if not p:
        raise HTTPException(404, "Joueur inconnu")
    return p


class PlayerPhoto(BaseModel):
    photo_url: str | None = None
    photo_credit: str | None = None
    photo_page: str | None = None
    # identity facts read on the same verified Wikidata item (CC0); they only fill empty fields
    wikidata_id: str | None = None
    birth_date: str | None = None
    height_cm: float | None = None
    foot: str | None = None


LOOKUP_VERSION = "3"   # must match frontend/src/photos.ts


@router.put("/players/{pid}/photo")
def set_player_photo(pid: int, body: PlayerPhoto, db: Session = Depends(get_db)):
    """Store a free-licence photo found by the browser (Wikimedia Commons via Wikidata), with its credit.
    An empty body records that no reliable free photo was found, so the lookup is not repeated."""
    p = db.get(Player, pid)
    if not p:
        raise HTTPException(404, "Joueur inconnu")
    if body.photo_url and not body.photo_url.startswith(("https://upload.wikimedia.org/", "https://thumb.wikimedia.org/")):
        raise HTTPException(422, "Seules les photos de Wikimedia Commons sont acceptées")
    if body.photo_url and not body.photo_credit:
        raise HTTPException(422, "Crédit (auteur et licence) obligatoire")
    p.photo_url, p.photo_credit, p.photo_page = body.photo_url, body.photo_credit, body.photo_page
    if body.wikidata_id and re.fullmatch(r"Q\d{1,12}", body.wikidata_id):
        p.wikidata_id = body.wikidata_id
        if body.birth_date and not p.birth_date:
            try:
                d = date.fromisoformat(body.birth_date)
                if 1940 <= d.year <= date.today().year - 14:
                    p.birth_date = d
            except ValueError:
                pass
        if body.height_cm and not p.height_cm and 140 <= body.height_cm <= 215:
            p.height_cm = round(float(body.height_cm))
        if body.foot in ("droit", "gauche", "les deux") and not p.foot:
            p.foot = body.foot
    p.photo_checked = f"{LOOKUP_VERSION}:{datetime.utcnow().date().isoformat()}"   # lookup rules version
    db.commit()
    return {"id": pid, "photo_url": p.photo_url, "photo_credit": p.photo_credit, "photo_page": p.photo_page, "photo_checked": p.photo_checked,
            "birth_date": p.birth_date.isoformat() if p.birth_date else None, "height_cm": p.height_cm, "foot": p.foot, "wikidata_id": p.wikidata_id}


@router.get("/players/{pid}/maps")
def maps(pid: int, season: str | None = None, match_id: int | None = None, period: int | None = None,
         minute_from: int | None = None, minute_to: int | None = None, phase: str | None = None,
         last_n: int | None = Query(None, ge=1, le=100), db: Session = Depends(get_db)):
    _player(db, pid)
    if phase not in (None, "", "offensive", "defensive"):
        raise HTTPException(400, "phase doit valoir offensive ou defensive")
    if minute_from is not None and minute_to is not None and minute_from > minute_to:
        raise HTTPException(400, "minute_from doit être ≤ minute_to")
    ids = None
    if last_n and not match_id:
        q = select(PlayerStat.match_id).where(PlayerStat.player_id == pid, PlayerStat.granularity == "match",
                                              PlayerStat.match_id.is_not(None))
        if season:
            q = q.where(PlayerStat.season == season)
        ids = tuple(m for m in db.scalars(q.order_by(PlayerStat.date.desc()).limit(last_n)))
        if not ids:
            return _ok({"available": False, "reason": "Aucun match enregistré pour ce joueur : « derniers matchs » inapplicable."})
    res = player_maps(db, pid, Filters(season or None, match_id, period, minute_from, minute_to, phase or None, ids))
    if ids is not None and res.get("available"):
        res["last_n"] = {"requested": last_n, "found": len(ids)}
    return _ok(res)


@router.get("/players/{pid}/matches")
def player_matches(pid: int, db: Session = Depends(get_db)):
    rows = db.scalars(select(PlayerStat).where(PlayerStat.player_id == pid, PlayerStat.granularity == "match").order_by(PlayerStat.date))
    return _ok([{"match_id": r.match_id, "date": r.date, "opponent": r.opponent, "venue": r.venue, "season": r.season,
                 "competition": r.competition, "minutes": (r.stats or {}).get("minutes")} for r in rows])


@router.get("/players/{pid}/ratings")
def player_ratings(pid: int, season: str | None = None, min_minutes: float = 450, db: Session = Depends(get_db)):
    _player(db, pid)
    return _ok(ratings(db, pid, season, min_minutes))


@router.get("/ratings/roles")
def roles():
    return {r: {"label": ROLE_LABELS[r], "competences": list(c),
                "video_competences": [k for k, (ind, _) in c.items() if not ind]} for r, c in ROLE_COMPETENCES.items()}


@router.get("/players/{pid}/timeline")
def player_timeline(pid: int, db: Session = Depends(get_db)):
    _player(db, pid)
    return _ok(timeline(db, pid))


@router.get("/players/{pid}/compare-periods")
def periods(pid: int, a_from: str, a_to: str, b_from: str, b_to: str, db: Session = Depends(get_db)):
    _player(db, pid)
    try:
        for d in (a_from, a_to, b_from, b_to):
            datetime.fromisoformat(d)
    except ValueError as e:
        raise HTTPException(400, "Dates au format AAAA-MM-JJ attendues") from e
    return _ok(compare_periods(db, pid, (a_from, a_to), (b_from, b_to)))


@router.get("/players-compare")
def players_compare(ids: str, season: str | None = None, min_minutes: float = 450, db: Session = Depends(get_db)):
    pids = [int(x) for x in ids.split(",") if x.strip().isdigit()]
    if len(pids) < 2:
        raise HTTPException(400, "Sélectionnez au moins deux joueurs")
    return _ok(compare(db, pids, season, min_minutes))


@router.get("/players/{pid}/report")
def report(pid: int, season: str | None = None, db: Session = Depends(get_db)):
    _player(db, pid)
    try:
        return _ok(build_report(db, pid, season))
    except ValueError as e:
        raise HTTPException(422, str(e)) from e


@router.post("/players/{pid}/report/ai")
def report_ai(pid: int, season: str | None = None, db: Session = Depends(get_db)):
    rep = build_report(db, pid, season)
    return _ok(llm_rewrite(rep))


@router.get("/players/{pid}/provenance")
def provenance(pid: int, db: Session = Depends(get_db)):
    """Where every block of the player file comes from: source, collection date, sample size, completeness."""
    _player(db, pid)
    stat_lines = list(db.scalars(select(PlayerStat).where(PlayerStat.player_id == pid)))
    ev_count = db.query(Event).filter(Event.player_id == pid).count()
    sessions = list(db.scalars(select(GpsSession).where(GpsSession.player_id == pid)))
    file_ids = {s.source_file_id for s in stat_lines} | {s.source_file_id for s in sessions}
    file_ids |= {e for (e,) in db.query(Event.source_file_id).filter(Event.player_id == pid).distinct()}
    files = {f.id: f for f in db.scalars(select(ImportedFile).where(ImportedFile.id.in_([i for i in file_ids if i])))}
    keys = set().union(*[set((s.stats or {}).keys()) for s in stat_lines]) if stat_lines else set()
    expected = {"minutes", "goals", "assists", "xg", "xa", "shots", "shots_on_target", "key_passes", "passes_completed",
                "passes_attempted", "progressive_passes", "tackles", "interceptions", "duels", "aerials"}
    return _ok({
        "statistics": {"lines": len(stat_lines), "matches": sum(1 for s in stat_lines if s.granularity == "match"),
                       "minutes": sum((s.stats or {}).get("minutes") or 0 for s in stat_lines if s.granularity == "match"),
                       "completeness_pct": round(len(keys & expected) / len(expected) * 100),
                       "missing_fields": sorted(expected - keys)},
        "events": {"count": ev_count}, "gps": {"sessions": len(sessions), "vendors": sorted({s.vendor for s in sessions})},
        "sources": [{"file_id": f.id, "filename": f.filename, "source": f.source, "reliability": f.source_reliability,
                     "imported_at": f.uploaded_at, "category": f.category,
                     "data_class": {"provider": "api", "synthetic": "fictive"}.get(f.source_reliability, "measured")}
                    for f in files.values()],
        "legend": {"measured": "Mesuré (fichier importé)", "api": "Fourni par une API", "calculated": "Calculé par la plateforme",
                   "estimated": "Estimé (approximation documentée)", "ai_generated": "Généré par IA", "fictive": "Donnée fictive (démo)"},
    })


# ------------------------------------------------------------------ video clip library
@router.get("/players/{pid}/clips")
def player_clips(pid: int, stat_key: str | None = None, category: str | None = None, validated: str | None = None,
                 db: Session = Depends(get_db)):
    q = select(VideoTag).where(VideoTag.player_id == pid)
    if stat_key:
        q = q.where(VideoTag.stat_key == stat_key)
    if category:
        q = q.where(VideoTag.action_type == category)
    if validated == "pending":
        q = q.where(VideoTag.validated.is_(None))
    elif validated in ("true", "false"):
        q = q.where(VideoTag.validated.is_(validated == "true"))
    vids = {v.id: v for v in db.scalars(select(VideoAsset))}
    return _ok([{"id": t.id, "video_id": t.video_id, "video": vids[t.video_id].title if t.video_id in vids else None,
                 "playable": bool(vids.get(t.video_id) and vids[t.video_id].stored_path),
                 "start_s": t.timestamp_s, "end_s": t.end_s, "category": t.action_type, "stat_key": t.stat_key,
                 "description": t.description, "match_id": t.match_id, "event_id": t.event_id, "origin": t.origin,
                 "confidence": t.confidence, "validated": t.validated} for t in db.scalars(q.order_by(VideoTag.timestamp_s))])


class BuildClips(BaseModel):
    player_id: int | None = None
    before_s: float = 6
    after_s: float = 4


@router.post("/videos/{vid}/build-clips")
def build_clips(vid: int, body: BuildClips, db: Session = Depends(get_db)):
    v = db.get(VideoAsset, vid)
    if not v:
        raise HTTPException(404, "Vidéo inconnue")
    res = video_engine.build_clips_from_events(db, v, body.player_id, body.before_s, body.after_s)
    db.commit()
    return res


class TagReview(BaseModel):
    validated: bool
    category: str | None = None
    description: str | None = None


@router.put("/videos/tags/{tid}")
def review_tag(tid: int, r: TagReview, db: Session = Depends(get_db)):
    t = db.get(VideoTag, tid)
    if not t:
        raise HTTPException(404, "Séquence inconnue")
    t.validated = r.validated
    if r.category:
        t.action_type = r.category
    if r.description:
        t.description = r.description
    db.commit()
    return {"id": tid, "validated": t.validated}


@router.get("/videos/{vid}/file")
def video_file(vid: int, db: Session = Depends(get_db)):
    v = db.get(VideoAsset, vid)
    if not v or not v.stored_path or not Path(v.stored_path).exists():
        raise HTTPException(404, "Aucun fichier vidéo stocké pour cette entrée (un lien n'est pas téléchargé).")
    return FileResponse(v.stored_path)  # supports HTTP range requests for seeking


# ------------------------------------------------------------------ scouting
class FitRequest(BaseModel):
    club_id: int
    role: str
    priorities: dict[str, float] = {}
    season: str | None = None
    min_minutes: float = 600
    age_max: int | None = None


@router.post("/scouting/fit")
def scouting_fit(r: FitRequest, db: Session = Depends(get_db)):
    return _ok(tactical_fit(db, r.club_id, r.role, r.priorities, r.season, r.min_minutes, r.age_max))


@router.get("/scouting/reference/{pid}")
def scouting_reference(pid: int, season: str | None = None, min_minutes: float = 600, age_max: int | None = None,
                       db: Session = Depends(get_db)):
    return _ok(similar_to_reference(db, pid, season, min_minutes, age_max=age_max))


@router.get("/xt")
def xt_grid(db: Session = Depends(get_db)):
    return _ok(public_xt(train_xt(db)))


# ------------------------------------------------------------------ exports
MIME = {"pdf": "application/pdf", "csv": "text/csv", "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}


def _file(data: bytes, name: str, fmt: str) -> Response:
    return Response(data, media_type=MIME[fmt], headers={"Content-Disposition": f'attachment; filename="{name}.{fmt}"'})


@router.get("/exports/player-report/{pid}")
def export_written(pid: int, season: str | None = None, db: Session = Depends(get_db)):
    from .main import clean
    return _file(written_report_pdf(clean(build_report(db, pid, season))), f"rapport_joueur_{pid}", "pdf")


@router.get("/exports/compare")
def export_compare(ids: str, format: str = Query("pdf"), season: str | None = None, db: Session = Depends(get_db)):
    if format not in MIME:
        raise HTTPException(400, "Format : pdf, csv ou xlsx")
    res = compare(db, [int(x) for x in ids.split(",") if x.strip().isdigit()], season)
    ps = res["players"]
    keys = list(ps[0]["per90"]) if ps else []
    comps = sorted({c for p in ps for c in p["rating"]["competences"]})
    rows = [["Note moyenne des matchs (/10)"] + [p["rating"].get("match") for p in ps],
            ["Profil au poste (centile moyen /100)"] + [p["rating"]["overall"] for p in ps], ["Minutes"] + [p["minutes"] for p in ps],
            ["Régularité"] + [p["regularity"] for p in ps], ["Progression"] + [p["progression"] for p in ps]]
    rows += [[f"Note {c}"] + [p["rating"]["competences"].get(c) for p in ps] for c in comps]
    rows += [[k] + [p["per90"][k] for p in ps] for k in keys]
    rows += [[k] + [p["physical"][k] for p in ps] for k in (list(ps[0]["physical"]) if ps else [])]
    return _file(table_export("Comparaison de joueurs", f"Saison {res['season']}", ["Indicateur"] + [p["name"] for p in ps], rows,
                              res["warnings"], format), "comparaison_joueurs", format)


@router.post("/exports/scouting")
def export_scouting(r: FitRequest, format: str = Query("pdf"), db: Session = Depends(get_db)):
    if format not in MIME:
        raise HTTPException(400, "Format : pdf, csv ou xlsx")
    res = tactical_fit(db, r.club_id, r.role, r.priorities, r.season, r.min_minutes, r.age_max)
    comps = list(res.get("priorities", {}))
    rows = [[x["name"], x["club"], x["age"], x["minutes"], x["fit"], x["coverage"]] + [x["competences"].get(c) for c in comps]
            for x in res["results"]]
    return _file(table_export(f"Rapport de scouting — {res['role_label']} pour {res['club']}", res["method"],
                              ["Joueur", "Club", "Âge", "Min", "Adéquation", "Couverture %"] + comps, rows, res["limits"], format),
                 "rapport_scouting", format)


@router.get("/exports/history/{pid}")
def export_history(pid: int, format: str = Query("csv"), db: Session = Depends(get_db)):
    if format not in MIME:
        raise HTTPException(400, "Format : pdf, csv ou xlsx")
    tl = timeline(db, pid)
    if not tl.get("available"):
        raise HTTPException(422, "Aucun historique")
    header = list(tl["matches"][0].keys())
    rows = [[m[h] for h in header] for m in tl["matches"]]
    p = _player(db, pid)
    return _file(table_export(f"Historique des performances — {p.name}", "Match par match", header, rows, [tl["note"]], format),
                 f"historique_{pid}", format)


# ------------------------------------------------------------------ StatsBomb Open Data
class StatsBombMatch(BaseModel):
    match: dict
    events: list[dict]
    lineups: list[dict]
    competition: str
    season: str
    event_teams: list[str] | None = None
    force: bool = False


def import_statsbomb_match(db: Session, match: dict, events: list[dict], lineups: list[dict], competition: str,
                           season: str, event_teams: set[str] | None = None, force: bool = False,
                           source: str = "StatsBomb Open Data") -> dict:
    """Import one StatsBomb match (team rows, player rows, events) as provider data. Shared by the online
    connector and by StatsBomb JSON files a user drops in the Data Center."""
    import tempfile

    from .connectors.statsbomb import convert_match, season_label
    from .importers.stats import import_stats

    mid = match.get("match_id")
    done = [f for f in db.scalars(select(ImportedFile).where(ImportedFile.source.like("StatsBomb%")))
            if (f.meta or {}).get("statsbomb_match_id") == mid] if mid is not None else []
    _set_short_names(db, lineups)
    if done and not force:
        _set_stage(db, match, [f.id for f in done])
        db.commit()
        return {"match_id": mid, "status": "already_imported", "files": [f.id for f in done]}
    for f in done:   # re-import: replace the previous rows of this match, never duplicate them
        for model in (PlayerStat, TeamMatchStat, Event):
            db.execute(delete(model).where(model.source_file_id == f.id))
        db.delete(f)
    db.flush()
    season = season_label(season)
    frames = convert_match(match, events, lineups, competition, season, event_teams)
    out = {"match_id": mid, "status": "imported", "rows": {}}
    with tempfile.TemporaryDirectory() as tmp:
        for kind in ("team", "players", "events"):
            df = frames[kind]
            if df.empty:
                continue
            path = Path(tmp) / f"statsbomb_{mid}_{kind}.csv"
            df.to_csv(path, index=False)
            rec = ImportedFile(filename=path.name, category="events" if kind == "events" else "stats", file_format="csv",
                               source=source, source_reliability="provider", season=season,
                               meta={"statsbomb_match_id": mid, "competition": competition}, issues=[],
                               history=[{"at": datetime.utcnow().isoformat(), "action": "statsbomb_import"}])
            db.add(rec)
            db.flush()
            res = import_stats(db, rec, path, competition=competition, default_season=season)
            rec.meta = {**rec.meta, "statsbomb_match_id": mid, "competition": competition}
            out["rows"][kind] = res.get("imported")
            out.setdefault("files", []).append(rec.id)
    _set_short_names(db, lineups)
    _set_stage(db, match, out.get("files", []))
    db.commit()
    return out


STAGES_FR = {"Group Stage": "Phase de groupes", "Round of 16": "Huitièmes de finale", "Quarter-finals": "Quarts de finale",
             "Semi-finals": "Demi-finales", "3rd Place Final": "Match pour la 3e place", "Final": "Finale",
             "Regular Season": "Saison régulière", "Round of 32": "Seizièmes de finale", "Play-offs": "Barrages"}


def _set_stage(db: Session, match: dict, file_ids: list[int]) -> None:
    """Store the competition phase (StatsBomb 'competition_stage') on the match created from these files."""
    name = ((match or {}).get("competition_stage") or {}).get("name")
    if not name or not file_ids:
        return
    db.flush()
    mids = {t.match_id for t in db.scalars(select(TeamMatchStat).where(TeamMatchStat.source_file_id.in_(file_ids)))}
    for m in db.scalars(select(Match).where(Match.id.in_(mids))):
        m.stage = STAGES_FR.get(name, name)


def _set_short_names(db: Session, lineups: list[dict]) -> None:
    """Store the provider's usual name (StatsBomb 'player_nickname') next to the full registered name."""
    for team in lineups or []:
        for p in team.get("lineup", []):
            nick = p.get("player_nickname")
            if not nick or nick == p.get("player_name"):
                continue
            for pl in db.scalars(select(Player).where(Player.name == p.get("player_name"))):
                pl.short_name = nick
    db.flush()


@router.post("/connectors/statsbomb/match")
def statsbomb_match(body: StatsBombMatch, db: Session = Depends(get_db)):
    return import_statsbomb_match(db, body.match, body.events, body.lineups, body.competition, body.season,
                                  set(body.event_teams) if body.event_teams else None, body.force)


# ------------------------------------------------------------------ AI video analysis results
class AiAction(BaseModel):
    t: float
    end: float | None = None
    action: str
    description: str | None = None
    tactical_note: str | None = None
    importance: int = 2
    confidence: float = 0.5
    is_target: bool = False


class AiCompetence(BaseModel):
    competence: str
    score: float | None = None
    observations: int = 0
    evidence: list[dict] = []
    rationale: str | None = None


class AiVideoResult(BaseModel):
    video_id: int
    player_id: int | None = None
    match_id: int | None = None
    model: str
    actions: list[AiAction] = []
    competences: list[AiCompetence] = []


@router.post("/ai/video-analysis")
def save_ai_video(r: AiVideoResult, db: Session = Depends(get_db)):
    """Store what the AI saw: timeline entries (to validate) and competence estimates (labelled as AI)."""
    from .models import AiAssessment

    if not db.get(VideoAsset, r.video_id):
        raise HTTPException(404, "Vidéo inconnue")
    for a in r.actions:
        db.add(VideoTag(video_id=r.video_id, timestamp_s=max(0.0, a.t - 3), end_s=(a.end or a.t) + 3,
                        action_type=a.action[:50], description=(a.description or "")[:500],
                        tactical_note=a.tactical_note, importance=max(1, min(3, a.importance)),
                        confidence=max(0.0, min(1.0, a.confidence)), player_id=r.player_id if a.is_target else None,
                        match_id=r.match_id, origin="ai_vision", validated=None))
    if r.player_id:
        for c in r.competences:
            db.add(AiAssessment(player_id=r.player_id, video_id=r.video_id, match_id=r.match_id, competence=c.competence,
                                score=None if c.score is None else max(0.0, min(100.0, c.score)),
                                observations=c.observations, evidence=c.evidence[:30], rationale=c.rationale, model=r.model))
    v = db.get(VideoAsset, r.video_id)
    v.status, v.status_detail = "ai_analyzed", f"Analysée par IA ({r.model}) : {len(r.actions)} action(s) à valider."
    db.commit()
    return {"actions": len(r.actions), "competences": len(r.competences)}


@router.get("/players/{pid}/ai-assessments")
def ai_assessments(pid: int, db: Session = Depends(get_db)):
    from .models import AiAssessment

    return _ok([{"id": a.id, "competence": a.competence, "score": a.score, "observations": a.observations,
                 "evidence": a.evidence, "rationale": a.rationale, "model": a.model, "video_id": a.video_id,
                 "created_at": a.created_at}
                for a in db.scalars(select(AiAssessment).where(AiAssessment.player_id == pid).order_by(AiAssessment.created_at))])


# ------------------------------------------------------------------ tactical shape & sources
@router.get("/clubs/{club_id}/shape")
def club_shape(club_id: int, match_id: int | None = None, db: Session = Depends(get_db)):
    """Average positions of the starting XI from located events (real data only)."""
    from .analytics.events_engine import ON_BALL
    from .models import Club, Match, TeamMatchStat
    from .stats_registry import position_group

    q = select(PlayerStat).where(PlayerStat.club_id == club_id, PlayerStat.granularity == "match")
    if match_id:
        q = q.where(PlayerStat.match_id == match_id)
    lines = list(db.scalars(q))
    starters = {ln.player_id for ln in lines if (ln.stats or {}).get("starts") in (1, 1.0)}
    match_ids = {ln.match_id for ln in lines if ln.match_id}
    evq = select(Event).where(Event.club_id == club_id, Event.x.is_not(None), Event.match_id.in_(match_ids or {-1}))
    pos: dict[int, list] = {}
    for e in db.scalars(evq):
        if e.player_id in starters and e.event_type in ON_BALL:
            pos.setdefault(e.player_id, []).append((e.x, e.y))
    if not pos:
        return {"available": False, "reason": "Aucun événement localisé pour les titulaires : le schéma ne peut pas être "
                                              "établi à partir de données réelles."}
    names = {p.id: p for p in db.scalars(select(Player).where(Player.id.in_(pos)))}
    nodes = []
    for pid, pts in pos.items():
        if len(pts) < 5:
            continue
        p = names.get(pid)
        nodes.append({"player_id": pid, "name": (p.short_name or p.name) if p else str(pid), "position": p.position if p else None,
                      "group": position_group(p.position) if p else None, "n": len(pts),
                      "x": round(sum(a for a, _ in pts) / len(pts), 1), "y": round(sum(b for _, b in pts) / len(pts), 1)})
    nodes.sort(key=lambda n: -n["n"])
    formations = [t.formation for t in db.scalars(select(TeamMatchStat).where(TeamMatchStat.club_id == club_id,
                  TeamMatchStat.match_id.in_(match_ids or {-1}))) if t.formation]
    club = db.get(Club, club_id)
    m = db.get(Match, match_id) if match_id else None
    return {"available": True, "club": club.name if club else None, "match": m.date.isoformat() if m else None,
            "matches": len(match_ids), "nodes": nodes[:11],
            "formation_declared": max(set(formations), key=formations.count) if formations else None,
            "provenance": "real" if match_id else "aggregated",
            "method": "Position moyenne des actions avec ballon de chaque titulaire (événements localisés). "
                      + ("Un seul match." if match_id else f"Moyenne sur {len(match_ids)} match(s) : schéma agrégé, pas une photo d'un instant.")}


SOURCES = [
    {"id": "statsbomb_open", "name": "StatsBomb Open Data", "url": "https://github.com/statsbomb/open-data",
     "license": "StatsBomb Public Data User Agreement (usage gratuit, attribution obligatoire)",
     "access": "Fichiers JSON publics sur GitHub, intégration automatisée autorisée", "integrated": True,
     "limits": "Compétitions et saisons choisies par StatsBomb ; pas de saison en cours",
     "data": "Événements localisés, xG, compositions, résultats"},
    {"id": "user_files", "name": "Vos fichiers", "url": None, "license": "Les vôtres", "access": "Import manuel (Données)",
     "integrated": True, "limits": "—", "data": "Stats, événements, GPS (Catapult, STATSports, Polar, GPX, TCX, FIT…), vidéos"},
    {"id": "fbref", "name": "FBref", "url": "https://fbref.com", "license": "Conditions Sports Reference",
     "access": "Pas d'API ; le scraping automatisé est restreint par leurs conditions : import manuel de tableaux exportés uniquement",
     "integrated": False, "limits": "Usage manuel", "data": "Stats agrégées par saison/match"},
    {"id": "understat", "name": "Understat", "url": "https://understat.com", "license": "Non précisée",
     "access": "Pas d'API publique documentée : non intégré automatiquement", "integrated": False, "limits": "—", "data": "xG par tir"},
    {"id": "wikidata", "name": "Wikidata", "url": "https://www.wikidata.org", "license": "CC0",
     "access": "API SPARQL publique gratuite", "integrated": False, "limits": "Données biographiques, pas de statistiques de match",
     "data": "Date de naissance, nationalité, clubs successifs"},
    {"id": "api_football", "name": "API-Football", "url": "https://www.api-football.com", "license": "Commerciale",
     "access": "Freemium : 100 requêtes/jour gratuites, au-delà payant (non gratuit au sens strict)", "integrated": False,
     "limits": "Quota quotidien", "data": "Résultats, compositions, stats"},
]


@router.get("/sources")
def sources(db: Session = Depends(get_db)):
    usage: dict[str, dict] = {}
    for f in db.scalars(select(ImportedFile)):
        key = "statsbomb_open" if f.source == "StatsBomb Open Data" else "user_files"
        u = usage.setdefault(key, {"files": 0, "first": None, "last": None})
        u["files"] += 1
        u["first"] = min(filter(None, [u["first"], f.uploaded_at]), default=None)
        u["last"] = max(filter(None, [u["last"], f.uploaded_at]), default=None)
    return _ok([{**s, "usage": usage.get(s["id"])} for s in SOURCES])


# ------------------------------------------------------------------ Match Center
@router.get("/match-center/matches")
def match_center_list(db: Session = Depends(get_db)):
    """Matches with located events, most recent first (selector of the Match Center)."""
    from sqlalchemy import func

    from .models import Club, Match
    counts = dict(db.execute(select(Event.match_id, func.count(Event.id)).where(Event.match_id.is_not(None)).group_by(Event.match_id)).all())
    names = {c.id: c.name for c in db.scalars(select(Club))}
    out = []
    for m in db.scalars(select(Match).where(Match.id.in_(list(counts) or [-1])).order_by(Match.date.desc())):
        out.append({"id": m.id, "date": m.date, "competition": m.competition, "stage": m.stage, "home": names.get(m.home_club_id), "away": names.get(m.away_club_id),
                    "score": f"{m.home_goals}-{m.away_goals}" if m.home_goals is not None else None, "events": counts[m.id]})
    return _ok(out)


@router.get("/matches/{mid}/center")
def match_center_view(mid: int, db: Session = Depends(get_db)):
    from .analytics.match_center import match_center
    try:
        return _ok(match_center(db, mid))
    except ValueError as e:
        raise HTTPException(404, str(e)) from e


@router.get("/matches/{mid}/players/{pid}")
def match_center_player(mid: int, pid: int, db: Session = Depends(get_db)):
    from .analytics.match_center import match_player
    return _ok(match_player(db, mid, pid))


@router.get("/matches/{mid}/events")
def match_center_events(mid: int, db: Session = Depends(get_db)):
    from .analytics.match_center import match_events
    try:
        return _ok(match_events(db, mid))
    except ValueError as e:
        raise HTTPException(404, str(e)) from e
